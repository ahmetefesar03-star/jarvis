'use strict';

// Otomatik güncelleme: GitHub'daki son sürümü denetler, yeni JARVIS.exe'yi arka planda indirir,
// kullanıcı "Yeniden başlat" deyince uygulama kapanır, dosya değiştirilir ve yeni sürüm açılır.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const UA = 'JARVIS-guncelleyici';
const ASSET = 'JARVIS.exe';
// Yalnızca test içindir; uygulamada her zaman gerçek GitHub adresi kullanılır.
const GITHUB_API = process.env.JARVIS_TEST_GITHUB_API || 'https://api.github.com';
const DOWNLOAD_RE = process.env.JARVIS_TEST_GITHUB_API ? /^http:\/\/127\.0\.0\.1:\d+\// : /^https:\/\/github\.com\//;

function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

class Updater {
  constructor({ repo, currentVersion, installDir, onQuit }) {
    this.repo = repo;
    this.current = currentVersion;
    this.installDir = installDir;
    this.target = path.join(installDir, ASSET);
    this.download = path.join(installDir, 'JARVIS.yeni.exe');
    this.onQuit = onQuit;
    this.status = { state: 'idle', current: currentVersion };
    this.busy = false;
  }

  get supported() {
    if (process.env.JARVIS_TEST_GITHUB_API) return Boolean(this.repo);
    return Boolean(this.repo) && process.platform === 'win32' && Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
  }

  getStatus() {
    return { ...this.status, supported: this.supported, current: this.current };
  }

  async check() {
    if (!this.supported || this.busy || this.status.state === 'ready') return this.getStatus();
    this.busy = true;
    this.status = { state: 'checking' };
    try {
      const r = await fetch(`${GITHUB_API}/repos/${this.repo}/releases/latest`, {
        headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
      });
      if (r.status === 404) { this.status = { state: 'none', message: 'Henüz yayımlanmış sürüm yok.' }; return this.getStatus(); }
      if (!r.ok) throw new Error(`GitHub yanıtı ${r.status}`);
      const rel = await r.json();
      const version = String(rel.tag_name || '').replace(/^v/, '');
      if (!version || !newer(version, this.current)) {
        this.status = { state: 'none', latest: version || this.current };
        return this.getStatus();
      }
      const asset = (rel.assets || []).find((a) => a.name === ASSET);
      if (!asset || !DOWNLOAD_RE.test(asset.browser_download_url)) throw new Error('Sürümde JARVIS.exe yok.');
      await this.fetchAsset(asset, version);
      this.status = { state: 'ready', version, notes: String(rel.body || '').slice(0, 600) };
    } catch (err) {
      this.status = { state: 'error', message: err.message };
      await fs.promises.unlink(this.download).catch(() => {});
    } finally {
      this.busy = false;
    }
    return this.getStatus();
  }

  async fetchAsset(asset, version) {
    this.status = { state: 'downloading', version, progress: 0 };
    await fs.promises.mkdir(this.installDir, { recursive: true });
    const r = await fetch(asset.browser_download_url, { headers: { 'User-Agent': UA } });
    if (!r.ok || !r.body) throw new Error(`İndirme başarısız (${r.status}).`);
    const total = Number(asset.size) || Number(r.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(this.download);
    let got = 0;
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
        if (total) this.status.progress = Math.round((got / total) * 100);
      }
    } finally {
      await new Promise((res) => out.end(res));
    }
    if (total && got !== total) throw new Error('İndirilen dosya eksik.');
    // GitHub, sürüm dosyaları için SHA-256 özeti veriyorsa doğrula.
    const digest = String(asset.digest || '');
    if (digest.startsWith('sha256:') && digest.slice(7).toLowerCase() !== hash.digest('hex')) {
      throw new Error('İndirilen dosya doğrulanamadı.');
    }
  }

  // Uygulamayı kapatır; küçük bir betik dosyayı değiştirip yeni sürümü açar.
  apply() {
    if (this.status.state !== 'ready') return false;
    const script = path.join(os.tmpdir(), `jarvis-guncelle-${Date.now()}.cmd`);
    const q = (p) => p.replace(/"/g, '');
    const lines = [
      '@echo off',
      'chcp 65001 >nul',
      'set /a n=0',
      ':dene',
      'timeout /t 1 /nobreak >nul',
      `move /y "${q(this.download)}" "${q(this.target)}" >nul 2>&1 && goto tamam`,
      'set /a n+=1',
      'if %n% lss 60 goto dene',
      'exit /b 1',
      ':tamam',
      `start "" "${q(this.target)}"`,
      'del "%~f0"',
    ];
    fs.writeFileSync(script, lines.join('\r\n') + '\r\n', 'utf8');
    spawn('cmd.exe', ['/d', '/c', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    if (this.onQuit) this.onQuit();
    return true;
  }
}

module.exports = { Updater, newer };
