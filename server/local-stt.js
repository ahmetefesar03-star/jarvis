'use strict';

// Bilgisayarda çalışan SINIRSIZ konuşma tanıma: whisper.cpp (internet, anahtar, kota yok). Yalnızca Windows.
// NVIDIA ekran kartı varsa CUDA sürümü + large-v3-turbo modeli (hızlı ve doğru), yoksa işlemci sürümü + small modeli.
// Program resmi GitHub sürümünden indirilir ve SHA-256 özeti doğrulanmadan açılmaz.
// Model bir kez yüklenir (whisper-server), her konuşmada yeniden yüklenmez.

const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const REL = 'https://github.com/ggml-org/whisper.cpp/releases/download/v1.8.4';
const PKGS = {
  gpu: { url: `${REL}/whisper-cublas-12.4.0-bin-x64.zip`, sha256: 'b07cff4e59831b227896018facbb6334907bf324a342c84597c44f087823d252', mb: 457 },
  cpu: { url: `${REL}/whisper-bin-x64.zip`, sha256: '74f973345cb52ef5ba3ec9e7e7af8e48cc8c71722d1528603b80588a11f82e3e', mb: 4 },
};
const MODEL_BASE = process.env.JARVIS_TEST_WHISPER_MODELS || 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';
const MODELS = { gpu: { file: 'ggml-large-v3-turbo-q5_0.bin', mb: 547 }, cpu: { file: 'ggml-small-q5_1.bin', mb: 181 } };

let dir = null;
let state = { mode: '', installed: false };
let installing = null;
let progress = null; // { durum, yuzde }
let lastErr = '';
let proc = null;
let port = 0;
let starting = null;

const supported = () => process.platform === 'win32' || Boolean(process.env.JARVIS_TEST_WHISPER_SERVER);
const stateFile = () => dir && path.join(dir, 'durum.json');
const exePath = () => process.env.JARVIS_TEST_WHISPER_SERVER || (dir && path.join(dir, 'Release', 'whisper-server.exe'));
const modelPath = () => dir && state.mode && path.join(dir, MODELS[state.mode].file);

function setDir(d) {
  dir = d;
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* yok say */ }
  try { state = { ...state, ...JSON.parse(fs.readFileSync(stateFile(), 'utf8')) }; } catch { /* ilk kez */ }
  if (state.installed && !(fs.existsSync(exePath()) && fs.existsSync(modelPath() || ''))) state.installed = false;
}
const save = () => { try { fs.writeFileSync(stateFile(), JSON.stringify(state)); } catch { /* yok say */ } };

function status() {
  return {
    supported: supported(),
    installed: Boolean(state.installed),
    mode: state.mode || '',
    running: Boolean(proc && port),
    installing: Boolean(installing),
    progress,
    error: lastErr,
    sizeMB: state.mode ? PKGS[state.mode].mb + MODELS[state.mode].mb : null,
  };
}
const ready = () => supported() && state.installed;

// NVIDIA ekran kartı var mı (sürücüyle gelen nvidia-smi)
function detectGpu() {
  if (process.env.JARVIS_TEST_WHISPER_MODE) return Promise.resolve(process.env.JARVIS_TEST_WHISPER_MODE === 'gpu');
  return new Promise((res) => execFile('nvidia-smi', ['-L'], { windowsHide: true, timeout: 8000 }, (err, out) => res(!err && /GPU \d+:/.test(String(out)))));
}

async function download(url, file, label, sha256) {
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(60 * 60_000) });
  if (!r.ok) throw new Error(`${label} indirilemedi (HTTP ${r.status})`);
  const total = Number(r.headers.get('content-length')) || 0;
  const tmp = file + '.part';
  const out = fs.createWriteStream(tmp);
  const hash = crypto.createHash('sha256');
  let got = 0;
  for await (const chunk of r.body) {
    got += chunk.length;
    hash.update(chunk);
    if (!out.write(chunk)) await new Promise((res) => out.once('drain', res));
    progress = { durum: label, yuzde: total ? Math.floor(got / total * 100) : null };
  }
  await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
  if (sha256 && hash.digest('hex') !== sha256) { fs.rmSync(tmp, { force: true }); throw new Error(`${label} doğrulanamadı (dosya bozuk ya da değiştirilmiş), kurulmadı.`); }
  fs.renameSync(tmp, file);
}

function install(force = false) {
  if (installing) return installing;
  if (!supported()) return Promise.reject(new Error('Yerel konuşma tanıma yalnızca Windows uygulamasında çalışır.'));
  if (!dir) return Promise.reject(new Error('Kurulum klasörü yok'));
  lastErr = '';
  installing = (async () => {
    const mode = (await detectGpu()) ? 'gpu' : 'cpu';
    if (force || state.mode !== mode) {
      // Tür değişti (ör. sonradan ekran kartı takıldı): eski program/model kaldırılır, doğrusu kurulur
      stop();
      if (!process.env.JARVIS_TEST_WHISPER_SERVER) fs.rmSync(path.join(dir, 'Release'), { recursive: true, force: true });
      if (state.mode && state.mode !== mode) fs.rmSync(path.join(dir, MODELS[state.mode].file), { force: true });
      state = { mode, installed: false };
      save();
    }
    if (!fs.existsSync(exePath())) {
      const zip = path.join(dir, 'whisper.zip');
      await download(PKGS[mode].url, zip, mode === 'gpu' ? 'Konuşma tanıma programı (ekran kartı)' : 'Konuşma tanıma programı', process.env.JARVIS_TEST_WHISPER_SERVER ? '' : PKGS[mode].sha256);
      progress = { durum: 'Program açılıyor', yuzde: null };
      if (!process.env.JARVIS_TEST_WHISPER_SERVER) {
        await new Promise((res, rej) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dir.replace(/'/g, "''")}' -Force`],
        { windowsHide: true, timeout: 600_000 }, (err) => (err ? rej(new Error('Arşiv açılamadı: ' + err.message)) : res())));
      }
      fs.rmSync(zip, { force: true });
    }
    if (!fs.existsSync(modelPath())) await download(`${MODEL_BASE}/${MODELS[mode].file}`, modelPath(), 'Türkçe konuşma modeli', '');
    state.installed = true;
    save();
    progress = null;
    await ensureRunning();
  })().catch((err) => { lastErr = err.message; progress = null; throw err; }).finally(() => { installing = null; });
  return installing;
}

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
    s.on('error', rej);
  });
}

function stop() { if (proc) { try { proc.kill(); } catch { /* yok say */ } } proc = null; port = 0; }
process.on('exit', stop);

async function ensureRunning() {
  if (proc && port) return port;
  if (starting) return starting;
  starting = (async () => {
    const p = await freePort();
    const threads = String(Math.max(2, Math.min(8, (os.cpus() || []).length - 1)));
    const args = ['-m', modelPath(), '--host', '127.0.0.1', '--port', String(p), '-l', 'tr', '-t', threads, '-nt'];
    if (state.mode !== 'gpu') args.push('-ng');
    const exe = exePath();
    const child = spawn(process.env.JARVIS_TEST_WHISPER_SERVER ? process.execPath : exe,
      process.env.JARVIS_TEST_WHISPER_SERVER ? [exe, ...args] : args, { windowsHide: true, cwd: path.dirname(exe) });
    let errTxt = '';
    child.stderr.on('data', (d) => { errTxt = (errTxt + d).slice(-600); });
    child.stdout.on('data', () => {});
    child.on('exit', (code) => {
      if (proc === child) { proc = null; port = 0; }
      if (code) lastErr = `Yerel konuşma tanıma kapandı (${code}): ${errTxt.split('\n').filter(Boolean).slice(-2).join(' ')}`;
    });
    proc = child;
    // Model yüklenene kadar bekle (ekran kartında birkaç saniye)
    const t0 = Date.now();
    while (Date.now() - t0 < 90_000) {
      if (proc !== child) throw new Error(lastErr || 'Yerel konuşma tanıma başlatılamadı.');
      try { const r = await fetch(`http://127.0.0.1:${p}/`, { signal: AbortSignal.timeout(1500) }); if (r.status < 500) { port = p; return p; } } catch { /* daha açılmadı */ }
      await new Promise((r) => setTimeout(r, 400));
    }
    stop();
    throw new Error('Yerel konuşma tanıma zamanında açılmadı.');
  })().finally(() => { starting = null; });
  return starting;
}

// Yalnızca WAV (bilgisayar mikrofonu). Aynı anda tek iş: model tek.
let chain = Promise.resolve();
function transcribe(buf, prompt) {
  const job = chain.then(async () => {
    const p = await ensureRunning();
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: 'audio/wav' }), 'ses.wav');
    fd.append('language', 'tr');
    fd.append('temperature', '0');
    fd.append('response_format', 'json');
    fd.append('no_timestamps', 'true');
    if (prompt) fd.append('prompt', prompt);
    const r = await fetch(`http://127.0.0.1:${p}/inference`, { method: 'POST', body: fd, signal: AbortSignal.timeout(state.mode === 'gpu' ? 15_000 : 30_000) });
    if (!r.ok) throw new Error(`Yerel konuşma tanıma hatası (${r.status})`);
    const j = await r.json();
    return typeof j.text === 'string' ? j.text.replace(/\s+/g, ' ').trim() : '';
  });
  chain = job.catch(() => {});
  return job;
}

function remove() {
  stop();
  state = { mode: '', installed: false };
  try { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); } catch { /* yok say */ }
}

module.exports = { setDir, status, ready, install, ensureRunning, transcribe, remove, supported };
