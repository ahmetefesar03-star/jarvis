'use strict';

// Telefondan bağlanma: aynı Wi-Fi ağındaki telefon, bağlantı anahtarıyla Jarvis'e yazabilir.
// Yalnızca kullanıcı AYARLAR'dan açınca çalışır. Telefon sayfası ve birkaç uç nokta dışında hiçbir şey sunulmaz.

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const PHONE_PORT = Number(process.env.JARVIS_PHONE_PORT) || 8765;
// Telefonun mikrofonu yalnızca güvenli (https) sayfada açılır: aynı Wi-Fi için kendinden imzalı sertifikayla ikinci kapı
const PHONE_TLS_PORT = Number(process.env.JARVIS_PHONE_TLS_PORT) || PHONE_PORT + 1;
const PAGES = new Set(['telefon.html', 'telefon.js', 'telefon.css', 'icons.svg', 'icon-192.png', 'favicon.png']);

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue; // bağlantısız ağ
      out.push(a.address);
    }
  }
  // Ev ağları önce (192.168.x.x), sonra diğerleri
  return out.sort((x, y) => (y.startsWith('192.168.') ? 1 : 0) - (x.startsWith('192.168.') ? 1 : 0));
}

// Sertifika bir kez üretilip saklanır (telefon "devam et" onayını hatırlasın diye). Ağ adresi değişirse yenilenir.
function loadCert(certDir) {
  const fs = require('fs');
  const ips = lanAddresses();
  const file = certDir ? path.join(certDir, 'telefon-sertifika.json') : null;
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (c.key && c.cert && ips.every((ip) => (c.ips || []).includes(ip)) && Date.now() - (c.at || 0) < 3 * 365 * 86400_000) return c;
  } catch { /* yok ya da bozuk: yeniden üret */ }
  const selfsigned = require('selfsigned');
  const all = [...new Set([...ips, '127.0.0.1'])];
  const pems = selfsigned.generate([{ name: 'commonName', value: 'JARVIS ' + os.hostname() }], {
    days: 3650, keySize: 2048, algorithm: 'sha256',
    extensions: [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames: [...all.map((ip) => ({ type: 7, ip })), { type: 2, value: 'localhost' }] }],
  });
  const c = { key: pems.private, cert: pems.cert, ips: all, at: Date.now() };
  if (file) { try { fs.mkdirSync(certDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(c), { mode: 0o600 }); } catch { /* yok say */ } }
  return c;
}

function startPhoneServer({ publicDir, getKey, chatHandler, confirmHandler, ttsHandler, sttHandler, onActivity, certDir }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; frame-ancestors 'none'",
      'Permissions-Policy': 'microphone=(self), camera=(self)',
    });
    next();
  });

  app.get('/', (req, res) => res.sendFile(path.join(publicDir, 'telefon.html')));
  app.get('/:f', (req, res, next) => {
    if (!PAGES.has(req.params.f)) return next();
    res.sendFile(path.join(publicDir, req.params.f));
  });

  // Anahtar denetimi (yanlış anahtar denemeleri yavaşlatılır)
  const fails = new Map();
  app.use('/api', express.json({ limit: '12mb' }), (req, res, next) => {
    let ip = req.socket.remoteAddress || '?';
    // Tünelden gelenler bilgisayarın içinden (127.0.0.1) görünür: gerçek adres Cloudflare başlığında
    if (/^(::ffff:)?127\.0\.0\.1$|^::1$/.test(ip) && req.headers['cf-connecting-ip']) ip = String(req.headers['cf-connecting-ip']);
    const f = fails.get(ip) || { n: 0, t: 0 };
    if (f.n >= 10 && Date.now() - f.t < 60_000) return res.status(429).json({ message: 'Çok fazla yanlış deneme. Bir dakika bekleyin.' });
    const given = Buffer.from(String(req.headers['x-jarvis-key'] || ''));
    const key = Buffer.from(getKey() || '');
    if (!key.length || given.length !== key.length || !crypto.timingSafeEqual(given, key)) {
      fails.set(ip, { n: f.n + 1, t: Date.now() });
      return res.status(401).json({ message: 'Bağlantı anahtarı geçersiz. Bilgisayardaki AYARLAR → Telefon bölümündeki kodu yeniden okutun.' });
    }
    fails.delete(ip);
    const audioOk = req.path === '/stt' && req.is('audio/*');
    if (req.method === 'POST' && !req.is('application/json') && !audioOk) return res.status(415).json({ message: 'Geçersiz istek.' });
    next();
  });

  app.get('/api/ping', (req, res) => res.json({ ok: true, ad: os.hostname() }));
  app.post('/api/chat', (req, res) => {
    if (onActivity && req.body && typeof req.body.text === 'string') onActivity(req.body.text);
    chatHandler(req, res);
  });
  app.post('/api/confirm', confirmHandler);
  // Bilgisayardaki Jarvis'in sesi ve konuşma tanıması telefonda da kullanılır
  if (ttsHandler) {
    app.post('/api/tts', (req, res) => {
      const b = req.body || {};
      req.body = { text: typeof b.text === 'string' ? b.text : '', previousText: typeof b.previousText === 'string' ? b.previousText : '' }; // ses önizlemesi (voiceId) telefondan yapılamaz
      ttsHandler(req, res);
    });
  }
  if (sttHandler) app.post('/api/stt', express.raw({ type: 'audio/*', limit: '15mb' }), sttHandler);
  app.use((req, res) => res.status(404).json({ error: 'not_found' }));

  return new Promise((resolve, reject) => {
    const server = app.listen(PHONE_PORT, '0.0.0.0', () => {
      // Güvenli kapı açılamazsa (sertifika, kapı dolu) düz bağlantı yine çalışır; yalnızca telefon mikrofonu açılmaz
      try {
        const c = loadCert(certDir);
        const tls = require('https').createServer({ key: c.key, cert: c.cert }, app);
        tls.on('error', (err) => { console.error('Telefon güvenli bağlantısı açılamadı:', err.message); server.tls = null; });
        tls.listen(PHONE_TLS_PORT, '0.0.0.0');
        server.tls = tls;
        const close = server.close.bind(server);
        server.close = (cb) => { try { tls.close(); } catch { /* yok say */ } return close(cb); };
      } catch (err) { console.error('Telefon sertifikası üretilemedi:', err.message); }
      resolve(server);
    });
    server.on('error', reject);
  });
}

module.exports = { startPhoneServer, lanAddresses, PHONE_PORT, PHONE_TLS_PORT };
