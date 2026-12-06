'use strict';

// Telefondan bağlanma: aynı Wi-Fi ağındaki telefon, bağlantı anahtarıyla Jarvis'e yazabilir.
// Yalnızca kullanıcı AYARLAR'dan açınca çalışır. Telefon sayfası ve birkaç uç nokta dışında hiçbir şey sunulmaz.

const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const PHONE_PORT = Number(process.env.JARVIS_PHONE_PORT) || 8765;
const PAGES = new Set(['telefon.html', 'telefon.js', 'telefon.css', 'icons.svg']);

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

function startPhoneServer({ publicDir, getKey, chatHandler, confirmHandler, onActivity }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'",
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
    if (req.method === 'POST' && !req.is('application/json')) return res.status(415).json({ message: 'Geçersiz istek.' });
    next();
  });

  app.get('/api/ping', (req, res) => res.json({ ok: true, ad: os.hostname() }));
  app.post('/api/chat', (req, res) => {
    if (onActivity && req.body && typeof req.body.text === 'string') onActivity(req.body.text);
    chatHandler(req, res);
  });
  app.post('/api/confirm', confirmHandler);
  app.use((req, res) => res.status(404).json({ error: 'not_found' }));

  return new Promise((resolve, reject) => {
    const server = app.listen(PHONE_PORT, '0.0.0.0', () => resolve(server));
    server.on('error', reject);
  });
}

module.exports = { startPhoneServer, lanAddresses, PHONE_PORT };
