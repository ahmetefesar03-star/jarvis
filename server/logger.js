'use strict';
// Hata günlüğü ve çökme koruması: console.error / console.warn ve yakalanmamış hatalar
// logs/jarvis.log dosyasına yazılır (1 MB'ı aşınca döndürülür, son 3 dosya tutulur).
// API kullanımı (sağlayıcı başına günlük istek sayısı) da burada sayılır.

const fs = require('fs');
const path = require('path');
const util = require('util');

const MAX_SIZE = 1_000_000;
const KEEP = 3;
let file = null;
let usageFile = null;
let usage = { gun: '', sayac: {} };
let usageTimer = null;
const recent = []; // son hatalar (sağlık ekranı için)
const started = Date.now();

// Anahtar benzeri dizeler günlüğe açık yazılmaz
const redact = (s) => String(s)
  .replace(/\b(sk-(?:ant-)?[A-Za-z0-9_-]{6})[A-Za-z0-9_-]{10,}/g, '$1…')
  .replace(/\b(gsk_|AIza|s2_|xi-)[A-Za-z0-9_-]{8,}/g, '$1…')
  .replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1…')
  .replace(/([?&](key|api_key|token)=)[^&\s]+/gi, '$1…');

function rotate() {
  try {
    if (fs.statSync(file).size < MAX_SIZE) return;
    for (let i = KEEP - 1; i >= 1; i--) { try { fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`); } catch { /* yok */ } }
    fs.renameSync(file, `${file}.1`);
  } catch { /* dosya yok */ }
}

function write(level, args) {
  const line = `${new Date().toISOString()} [${level}] ${redact(args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 3, breakLength: 200 }))).join(' '))}`;
  if (level !== 'BİLGİ') { recent.push(line.slice(0, 400)); if (recent.length > 30) recent.shift(); }
  if (!file) return;
  try { rotate(); fs.appendFileSync(file, line + '\n'); } catch { /* disk dolu vb.: Jarvis çalışmaya devam eder */ }
}

function start(dir) {
  if (!dir) return;
  try {
    const logDir = path.join(dir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    file = path.join(logDir, 'jarvis.log');
    usageFile = path.join(dir, 'kullanim.json');
    try { usage = JSON.parse(fs.readFileSync(usageFile, 'utf8')); } catch { usage = { gun: '', sayac: {} }; }
  } catch { file = null; }
  for (const [m, level] of [['error', 'HATA'], ['warn', 'UYARI'], ['log', 'BİLGİ']]) {
    const orig = console[m].bind(console);
    console[m] = (...a) => { orig(...a); write(level, a); };
  }
  write('BİLGİ', ['Jarvis sunucusu başladı']);
}

// Tek bir modülün hatası bütün Jarvis'i çökertmesin: yakalanmamış hatalar günlüğe yazılır, uygulama sürer.
function guard() {
  process.on('uncaughtException', (err) => { write('ÇÖKME', [err && err.stack ? err.stack : String(err)]); });
  process.on('unhandledRejection', (err) => { write('HATA', ['Yakalanmamış söz (promise):', err && err.stack ? err.stack : String(err)]); });
}

const today = () => new Date().toISOString().slice(0, 10);
function count(provider, kind = 'istek') {
  const d = today();
  if (usage.gun !== d) { usage = { gun: d, sayac: {}, dun: usage.gun ? { gun: usage.gun, sayac: usage.sayac } : undefined }; }
  const k = `${provider}:${kind}`;
  usage.sayac[k] = (usage.sayac[k] || 0) + 1;
  if (usageFile && !usageTimer) {
    usageTimer = setTimeout(() => { usageTimer = null; try { fs.writeFileSync(usageFile, JSON.stringify(usage)); } catch { /* yok say */ } }, 2000);
    if (usageTimer.unref) usageTimer.unref();
  }
}

function status() {
  const m = process.memoryUsage();
  return {
    calismaSuresiDk: Math.round((Date.now() - started) / 60000),
    bellekMB: Math.round(m.rss / 1048576),
    heapMB: Math.round(m.heapUsed / 1048576),
    kullanimBugun: usage.gun === today() ? usage.sayac : {},
    sonHatalar: recent.slice(-8),
    logDosyasi: file,
  };
}

module.exports = { start, guard, count, status, write, redact };
