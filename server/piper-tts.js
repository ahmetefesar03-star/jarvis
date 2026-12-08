'use strict';

// Bilgisayarda çalışan sınırsız ses: Piper (internet, anahtar, sınır yok). Yalnızca Windows.
// İlk kullanımda program (~22 MB) ve Türkçe ses modeli (~63 MB) bir kez indirilir.

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const ZIP_URL = process.env.JARVIS_TEST_PIPER_ZIP || 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip';
const VOICE_BASE = process.env.JARVIS_TEST_PIPER_VOICES || 'https://huggingface.co/rhasspy/piper-voices/resolve/main/tr/tr_TR';
const VOICES = [
  { id: 'tr_TR-fahrettin-medium', ad: 'Fahrettin (erkek)' },
  { id: 'tr_TR-fettah-medium', ad: 'Fettah (erkek)' },
  { id: 'tr_TR-dfki-medium', ad: 'Dfki (erkek, tok)' },
];

let dir = null;
function setDir(d) { dir = d; }
const exePath = () => dir && path.join(dir, 'piper', process.platform === 'win32' ? 'piper.exe' : 'piper');
const voicePath = (v) => dir && path.join(dir, 'sesler', `${v}.onnx`);

function status(voice) {
  const exe = exePath();
  return {
    supported: process.platform === 'win32' || Boolean(process.env.JARVIS_TEST_PIPER_EXE),
    program: Boolean(exe && (fs.existsSync(exe) || process.env.JARVIS_TEST_PIPER_EXE)),
    voice: Boolean(voice && voicePath(voice) && fs.existsSync(voicePath(voice)) && fs.existsSync(voicePath(voice) + '.json')),
  };
}
const ready = (voice) => { const s = status(voice); return s.program && s.voice; };

async function download(url, file, onProgress, label) {
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok) throw new Error(`${label} indirilemedi (HTTP ${r.status})`);
  const total = Number(r.headers.get('content-length')) || 0;
  const tmp = file + '.part';
  const out = fs.createWriteStream(tmp);
  let got = 0;
  let last = -1;
  for await (const chunk of r.body) {
    got += chunk.length;
    if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
    const p = total ? Math.floor(got / total * 100) : null;
    if (p !== last) { last = p; onProgress({ durum: label, yuzde: p }); }
  }
  await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
  fs.renameSync(tmp, file);
}

let installing = null;
const listeners = new Set();
function install(voice, onProg = () => {}) {
  listeners.add(onProg);
  const done = () => listeners.delete(onProg);
  if (installing) return installing.finally(done);
  const onProgress = (p) => { for (const l of listeners) { try { l(p); } catch { /* yok say */ } } };
  installing = (async () => {
    if (!dir) throw new Error('Kurulum klasörü yok');
    fs.mkdirSync(path.join(dir, 'sesler'), { recursive: true });
    if (!status(voice).program) {
      const zip = path.join(dir, 'piper.zip');
      await download(ZIP_URL, zip, onProgress, 'Ses programı');
      onProgress({ durum: 'Ses programı açılıyor', yuzde: null });
      await new Promise((res, rej) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`],
      { windowsHide: true, timeout: 120_000 }, (err) => (err ? rej(new Error('Arşiv açılamadı: ' + err.message)) : res())));
      fs.rmSync(zip, { force: true });
    }
    if (!status(voice).voice) {
      await download(`${VOICE_BASE}/${voice.split('-')[1]}/medium/${voice}.onnx.json`, voicePath(voice) + '.json', onProgress, 'Ses ayarları');
      await download(`${VOICE_BASE}/${voice.split('-')[1]}/medium/${voice}.onnx`, voicePath(voice), onProgress, 'Türkçe ses');
    }
    if (!ready(voice)) throw new Error('Kurulum tamamlanamadı');
  })().finally(() => { installing = null; });
  return installing.finally(done);
}

// Aynı anda en fazla 2 seslendirme (bilgisayar zorlanmasın)
let active = 0;
const waiting = [];
async function slot(fn) {
  while (active >= 2) await new Promise((r) => waiting.push(r));
  active++;
  try { return await fn(); } finally { active--; const n = waiting.shift(); if (n) n(); }
}

function speak(text, voice, { rate = 1.0 } = {}) {
  return slot(() => new Promise((resolve, reject) => {
    const exe = process.env.JARVIS_TEST_PIPER_EXE || exePath();
    const out = path.join(os.tmpdir(), `jarvis-piper-${crypto.randomUUID()}.wav`);
    const args = ['--model', voicePath(voice), '--output_file', out, '--length_scale', String((1 / rate).toFixed(2)), '--sentence_silence', '0.15'];
    const p = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe) });
    let err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('Bilgisayardaki ses zaman aşımı')); }, 30_000);
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      try {
        if (code !== 0 || !fs.existsSync(out)) return reject(new Error(`Bilgisayardaki ses çalışmadı (${code}): ${err.slice(-200)}`));
        const wav = fs.readFileSync(out);
        fs.rmSync(out, { force: true });
        resolve(wav);
      } catch (e) { reject(e); }
    });
    p.stdin.end(text.replace(/\s+/g, ' ') + '\n', 'utf8');
  }));
}

module.exports = { VOICES, setDir, status, ready, install, speak };
