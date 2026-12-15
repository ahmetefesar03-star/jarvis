'use strict';

// Ekrandaki yazıları BİLGİSAYARDA okur (Windows'un yerleşik OCR motoru: ücretsiz, internetsiz, kurulum yok)
// ve hassas bilgileri (kart numarası, IBAN, TC kimlik no, CVV, şifre, API anahtarı) bulur.
// Bulunan yerlerin koordinatları sayfaya döner; sayfa görüntüyü yapay zekâya göndermeden önce oraları karartır.
// Görüntü yalnızca okuma süresince geçici klasörde durur, hemen silinir.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PS = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op)); [void]$t.Wait(20000); $t.Result }
$lang = New-Object Windows.Globalization.Language 'tr-TR'
$engine = $null
if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang) }
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
[Console]::WriteLine((@{ ready = [bool]$engine; lang = $(if ($engine) { $engine.RecognizerLanguage.LanguageTag } else { '' }) } | ConvertTo-Json -Compress))
while ($true) {
  $p = [Console]::In.ReadLine()
  if ($p -eq $null) { break }
  try {
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($p)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bmp = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    foreach ($l in $res.Lines) {
      $ws = @()
      foreach ($w in $l.Words) { $r = $w.BoundingRect; $ws += ,@([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height, $w.Text) }
      $lines += ,@{ t = $l.Text; w = $ws }
    }
    $stream.Dispose(); $bmp.Dispose()
    [Console]::WriteLine((@{ ok = $true; lines = $lines } | ConvertTo-Json -Compress -Depth 6))
  } catch {
    [Console]::WriteLine((@{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress))
  }
}
`;

let proc = null;
let ready = null;     // Promise<{ready, lang}>
let queue = [];       // bekleyen cevaplar
let buf = '';
let failed = '';

const supported = () => process.platform === 'win32' || Boolean(process.env.JARVIS_TEST_OCR_JSON || process.env.JARVIS_TEST_OCR_CMD);

function startWorker() {
  if (proc) return ready;
  ready = new Promise((resolve) => {
    const enc = Buffer.from(PS, 'utf16le').toString('base64');
    try {
      proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (e) { failed = e.message; proc = null; return resolve({ ready: false }); }
    let first = true;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let j = null;
        try { j = JSON.parse(line); } catch { j = { ok: false, error: 'okunamadı' }; }
        if (first) { first = false; if (!j.ready) failed = 'Windows OCR motoru yok (Ayarlar → Dil → Türkçe/İngilizce dil paketi)'; resolve(j); continue; }
        const q = queue.shift();
        if (q) q(j);
      }
    });
    const dead = () => { proc = null; for (const q of queue) q({ ok: false, error: 'OCR kapandı' }); queue = []; if (first) resolve({ ready: false }); };
    proc.on('exit', dead);
    proc.on('error', (e) => { failed = e.message; dead(); });
    setTimeout(() => { if (first) { failed = 'OCR zamanında açılmadı'; resolve({ ready: false }); } }, 20000);
  });
  return ready;
}
process.on('exit', () => { if (proc) try { proc.kill(); } catch { /* yok say */ } });

// Bir JPEG'i okur: { ok, lines: [{ t, w: [[x,y,w,h,text], ...] }] }
async function recognize(jpeg) {
  if (process.env.JARVIS_TEST_OCR_JSON) return JSON.parse(fs.readFileSync(process.env.JARVIS_TEST_OCR_JSON, 'utf8'));
  if (process.env.JARVIS_TEST_OCR_CMD) { // test: Windows OCR yerine aynı biçimde çıktı veren komut
    const f = path.join(os.tmpdir(), `jarvis-ocr-${crypto.randomUUID()}.jpg`);
    fs.writeFileSync(f, jpeg);
    try {
      return await new Promise((resolve) => {
        const p = spawn(process.execPath, [process.env.JARVIS_TEST_OCR_CMD, f]);
        let out = '';
        p.stdout.on('data', (d) => { out += d; });
        p.on('close', () => { try { resolve(JSON.parse(out)); } catch { resolve({ ok: false, error: 'test OCR' }); } });
      });
    } finally { fs.rmSync(f, { force: true }); }
  }
  if (process.platform !== 'win32') return { ok: false, error: 'OCR yalnızca Windows uygulamasında' };
  const st = await startWorker();
  if (!st || !st.ready || !proc) return { ok: false, error: failed || 'OCR hazır değil' };
  const file = path.join(os.tmpdir(), `jarvis-ocr-${crypto.randomUUID()}.jpg`);
  fs.writeFileSync(file, jpeg);
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => { const k = queue.indexOf(done); if (k >= 0) queue.splice(k, 1); resolve({ ok: false, error: 'OCR zaman aşımı' }); }, 15000);
      function done(j) { clearTimeout(timer); resolve(j); }
      queue.push(done);
      proc.stdin.write(file + '\n');
    });
  } finally { try { fs.rmSync(file, { force: true }); } catch { /* yok say */ } }
}

// ---------- Hassas bilgi bulma (saf JS: test edilebilir) ----------
const digits = (s) => s.replace(/\D/g, '');
function luhn(n) {
  let sum = 0;
  for (let i = 0; i < n.length; i++) {
    let d = +n[n.length - 1 - i];
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return n.length >= 13 && sum % 10 === 0;
}
function tcKimlik(n) {
  if (!/^[1-9]\d{10}$/.test(n)) return false;
  const d = n.split('').map(Number);
  const odd = d[0] + d[2] + d[4] + d[6] + d[8];
  const even = d[1] + d[3] + d[5] + d[7];
  return ((odd * 7 - even) % 10 + 10) % 10 === d[9] && d.slice(0, 10).reduce((a, b) => a + b, 0) % 10 === d[10];
}
const LABEL_SECRET = /^(şifre|sifre|parola|password|passwd|pin|cvv|cvc|cvv2|güvenlik|guvenlik|token|secret|anahtar|key)\b/i;
const API_KEY = /^(sk-[\w-]{10,}|sk-ant-[\w-]{10,}|gsk_\w{10,}|AIza[\w-]{20,}|xi-?[\w]{20,}|ghp_\w{20,}|github_pat_\w{20,}|eyJ[\w-]{20,}\.[\w-]+)/;
const LONG_SECRET = /^(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_\-+/=]{32,}$/;

// lines → { rects: [[x,y,w,h]], text: maskeli düz metin, kinds: Set }
function findSensitive(lines) {
  const rects = [];
  const kinds = new Set();
  const outLines = [];
  for (const line of lines || []) {
    const words = (line.w || []).map((w) => ({ r: w.slice(0, 4), t: String(w[4] || '') }));
    const hide = new Array(words.length).fill(false);
    // 1) Ardışık sayı grupları: kart (Luhn), IBAN, TC kimlik
    for (let i = 0; i < words.length; i++) {
      if (!/\d/.test(words[i].t) && !/^TR\d/i.test(words[i].t)) continue;
      let acc = '';
      for (let j = i; j < Math.min(words.length, i + 8); j++) {
        if (!/^[\dTRtr\-.]+$/.test(words[j].t)) break;
        acc += words[j].t;
        const n = digits(acc);
        const isIban = /^TR\d{24}$/i.test(acc.replace(/[\s\-.]/g, ''));
        const isCard = n.length >= 13 && n.length <= 19 && luhn(n);
        const isTc = n.length === 11 && tcKimlik(n);
        if (isIban || isCard || isTc) {
          for (let k = i; k <= j; k++) hide[k] = true;
          kinds.add(isIban ? 'IBAN' : isCard ? 'kart numarası' : 'TC kimlik no');
        }
      }
    }
    for (let i = 0; i < words.length; i++) {
      const t = words[i].t;
      // 2) API anahtarları / uzun gizli diziler
      if (API_KEY.test(t) || LONG_SECRET.test(t)) { hide[i] = true; kinds.add('anahtar'); }
      // 3) "Şifre: xxxx", "CVV 123": etiketin sağındaki 1-2 kelime
      // Genel etiketler (şifre, token, anahtar…) yalnızca iki noktayla ("Şifre:") sayılır; CVV/PIN'de ardından rakam yeter
      const label = t.replace(/[:：]$/, '');
      const colon = /[:：]$/.test(t) || (words[i + 1] && /^[:：]$/.test(words[i + 1].t));
      const numLabel = /^(cvv2?|cvc|pin)$/i.test(label) && words[i + 1] && /^\d{3,6}$/.test(words[i + 1].t);
      if (LABEL_SECRET.test(label) && (colon || numLabel)) {
        for (let k = i + 1; k < Math.min(words.length, i + 3); k++) {
          if (/^[:：]$/.test(words[k].t)) continue;
          if (/^[•●*·.]+$/.test(words[k].t)) continue; // zaten gizli (noktalar)
          if (LABEL_SECRET.test(words[k].t)) break;
          hide[k] = true;
          kinds.add(/cvv|cvc|güvenlik|guvenlik/i.test(t) ? 'CVV' : /pin/i.test(t) ? 'PIN' : 'şifre');
        }
      }
    }
    words.forEach((w, i) => { if (hide[i]) rects.push(w.r); });
    outLines.push(words.length ? words.map((w, i) => (hide[i] ? '█████' : w.t)).join(' ') : String(line.t || ''));
  }
  return { rects, text: outLines.join('\n'), kinds: [...kinds] };
}

module.exports = { supported, recognize, findSensitive, startWorker, _luhn: luhn, _tc: tcKimlik };
