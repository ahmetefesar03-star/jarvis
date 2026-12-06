'use strict';

// Uzaktan (mobil veriyle, evin dışından) bağlanma: Cloudflare'in ücretsiz ve hesapsız "hızlı tüneli".
// cloudflared.exe ilk kullanımda Cloudflare'in GitHub sayfasından indirilir. Adres her açılışta değişir.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DL_URL = 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';

const state = { status: 'kapali', url: '', error: '' };
let proc = null;
let binDir = null;

function setBinDir(dir) { binDir = dir; }

function exePath() {
  if (process.env.JARVIS_TEST_CLOUDFLARED) return process.env.JARVIS_TEST_CLOUDFLARED;
  return binDir ? path.join(binDir, 'cloudflared.exe') : null;
}

async function download(file) {
  state.status = 'indiriliyor';
  const r = await fetch(DL_URL, { signal: AbortSignal.timeout(180_000) });
  if (!r.ok) throw new Error(`indirilemedi (HTTP ${r.status})`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 5_000_000 || buf[0] !== 0x4d || buf[1] !== 0x5a) throw new Error('indirilen dosya bozuk');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', buf);
  fs.renameSync(file + '.tmp', file);
}

async function start(localPort) {
  if (proc) return state;
  const file = exePath();
  if (!file) { Object.assign(state, { status: 'hata', error: 'Klasör ayarlanmamış.' }); return state; }
  if (process.platform !== 'win32' && !process.env.JARVIS_TEST_CLOUDFLARED) { Object.assign(state, { status: 'hata', error: 'Yalnızca Windows.' }); return state; }
  Object.assign(state, { status: 'baslatiliyor', url: '', error: '' });
  try {
    if (!fs.existsSync(file)) await download(file);
  } catch (err) {
    Object.assign(state, { status: 'hata', error: 'Tünel programı ' + err.message + '. İnternet bağlantısını kontrol edin.' });
    return state;
  }
  state.status = 'baslatiliyor';
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(state); } };
    proc = spawn(file, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${localPort}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (d) => {
      const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !state.url) { Object.assign(state, { status: 'acik', url: m[0], error: '' }); finish(); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (err) => { Object.assign(state, { status: 'hata', error: err.message }); proc = null; finish(); });
    proc.on('exit', () => {
      proc = null;
      if (state.status === 'acik' || state.status === 'baslatiliyor') Object.assign(state, { status: 'hata', url: '', error: 'Tünel kapandı. Tekrar açmayı deneyin.' });
      finish();
    });
    setTimeout(() => { if (!state.url) { Object.assign(state, { status: 'hata', error: 'Tünel 40 saniyede açılamadı (internet ya da güvenlik duvarı).' }); stop(true); } finish(); }, 40_000);
  });
}

function stop(keepError) {
  if (!keepError) Object.assign(state, { status: 'kapali', url: '', error: '' });
  if (proc) { try { proc.kill(); } catch { /* yok say */ } proc = null; }
}

process.on('exit', () => { if (proc) try { proc.kill(); } catch { /* yok say */ } }); // Jarvis kapanınca tünel de kapansın

module.exports = { setBinDir, start, stop, state };
