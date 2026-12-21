'use strict';

// Görsel bilgisayar kontrolü (Windows): ekrana bak → numaralı öğeler + ekran görüntüsü, tıkla, kaydır.
// Ekran görüntüsü diske yazılmaz; hassas yazılar (kart, IBAN, şifre…) yapay zekâya gitmeden karartılır.
// Banka, ödeme ve şifre ekranlarında tıklama/yazma YAPILMAZ (safety.js: visualAllowed / canType).

const win = require('./win-control');
const safety = require('./safety');
const screenOcr = require('./screen-ocr');

const IS_WIN = process.platform === 'win32';
const MAX_IMG_W = 1366;
const UI_TYPE = {
  Button: 'düğme', SplitButton: 'düğme', Hyperlink: 'bağlantı', Edit: 'metin kutusu', ComboBox: 'açılır liste', CheckBox: 'onay kutusu',
  RadioButton: 'seçenek', MenuItem: 'menü', TabItem: 'sekme', ListItem: 'liste öğesi', TreeItem: 'ağaç öğesi', Text: 'yazı',
};

let worker = null;
function ps() {
  if (!worker) worker = new win.PsWorker(win.PRELUDE);
  return worker;
}
function warm() { if (IS_WIN) ps().warm(); }

// Son "ekrana bak" sonucu: tıklarken numara → koordinat çözülür.
let last = null; // { at, scale, elements, app, title }

function toElements(raw, physW, physH) {
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out = [];
  for (const r of arr) {
    const x = Number(r.x), y = Number(r.y), w = Number(r.w), h = Number(r.h);
    if (![x, y, w, h].every(Number.isFinite) || w < 4 || h < 4) continue;
    const cx = x + w / 2, cy = y + h / 2;
    if (cx < 0 || cy < 0 || cx >= physW || cy >= physH) continue; // yalnızca birincil ekran
    const type = String(r.type || '');
    out.push({ name: String(r.name || '').replace(/\s+/g, ' ').trim().slice(0, 120), type: UI_TYPE[type] || type, x, y, w, h });
  }
  return out.sort((a, b) => (Math.abs(a.y - b.y) < 8 ? a.x - b.x : a.y - b.y));
}

// BGRA bit eşleminde dikdörtgenleri siyaha boyar (OCR'ın bulduğu hassas yazılar).
function blackout(bitmap, width, height, rects) {
  for (const r of rects) {
    const [rx, ry, rw, rh] = r.map(Number);
    const x0 = Math.max(0, Math.floor(rx) - 3), y0 = Math.max(0, Math.floor(ry) - 3);
    const x1 = Math.min(width, Math.ceil(rx + rw) + 3), y1 = Math.min(height, Math.ceil(ry + rh) + 3);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        bitmap[i] = 0; bitmap[i + 1] = 0; bitmap[i + 2] = 0; bitmap[i + 3] = 255;
      }
    }
  }
}

async function capture() {
  const { desktopCapturer, screen, nativeImage } = require('electron');
  const d = screen.getPrimaryDisplay();
  const physW = Math.round(d.size.width * d.scaleFactor), physH = Math.round(d.size.height * d.scaleFactor);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: physW, height: physH } });
  const src = sources.find((s) => s.display_id === String(d.id)) || sources[0];
  if (!src || src.thumbnail.isEmpty()) throw new Error('Ekran görüntüsü alınamadı.');
  let img = src.thumbnail;
  if (img.getSize().width > MAX_IMG_W) img = img.resize({ width: MAX_IMG_W, quality: 'good' });
  const size = img.getSize();
  let jpg = img.toJPEG(70);
  let ocrText = '';
  let hidden = [];
  // Hassas yazıları bilgisayarda (OCR) bul ve karart; OCR yoksa görüntü olduğu gibi kalır.
  try {
    const r = await screenOcr.recognize(jpg);
    if (r && r.ok) {
      const f = screenOcr.findSensitive(r.lines);
      ocrText = f.text.slice(0, 4000);
      hidden = f.kinds;
      if (f.rects.length) {
        const bmp = Buffer.from(img.toBitmap());
        blackout(bmp, size.width, size.height, f.rects);
        img = nativeImage.createFromBitmap(bmp, { width: size.width, height: size.height });
        jpg = img.toJPEG(70);
      }
    }
  } catch { /* OCR isteğe bağlı */ }
  if (jpg.length > 600_000) jpg = img.toJPEG(45);
  return { jpg, width: size.width, height: size.height, scale: size.width / physW, physW, physH, ocrText, hidden };
}

// Öndeki pencere: program, başlık, adres, odaktaki alan şifre kutusu mu.
async function focus(signal) {
  if (!IS_WIN) return null;
  const r = await ps().run(win.FOCUS, { self: process.pid }, { signal, timeoutMs: 8000 });
  return { app: r.app || undefined, title: r.title || undefined, url: r.url || undefined, fieldIsPassword: r.password === true, self: r.self === true };
}

async function snapshot(signal) {
  if (!IS_WIN) throw new Error('Ekran kontrolü yalnızca Windows uygulamasında.');
  const shot = await capture();
  let r = { app: '', title: '', elements: [] };
  try { r = await ps().run(win.UI_ELEMENTS, { self: process.pid }, { signal, timeoutMs: 15_000 }); } catch (e) {
    r = { app: '', title: '', elements: [], err: e.message };
  }
  const elements = toElements(r.elements, shot.physW, shot.physH);
  last = { at: Date.now(), scale: shot.scale, physW: shot.physW, physH: shot.physH, elements, app: r.app, title: r.title };
  return { ...shot, elements, app: r.app, title: r.title, err: r.err };
}

async function elementAt(x, y, signal) {
  const r = await ps().run(win.ELEMENT_AT, { x, y, self: process.pid }, { signal, timeoutMs: 8000 });
  if (!r) return null;
  if (r.self) return { name: 'JARVIS penceresi', type: 'pencere', self: true };
  return { name: String(r.name || ''), type: UI_TYPE[r.type] || r.type };
}

async function click(x, y, o, signal) {
  await ps().run(win.MOUSE_CLICK, { x, y, right: Boolean(o.right), dbl: Boolean(o.double), self: process.pid }, { signal, timeoutMs: 8000 });
}

async function scroll(x, y, n, signal) {
  await ps().run(win.MOUSE_WHEEL, { x, y, n }, { signal, timeoutMs: 8000 });
}

// Numara ya da görüntü koordinatı → fiziksel piksel + beklenen ad.
function resolveTarget(inp) {
  if (inp.no != null) {
    if (!last || Date.now() - last.at > 5 * 60_000) return { error: 'Önce ekrana_bak ile ekrana bak; öğe numaraları ondan gelir.' };
    const el = last.elements[Number(inp.no) - 1];
    if (!el) return { error: `${inp.no} numaralı öğe yok (1-${Math.min(last.elements.length, 80)}).` };
    return { x: Math.round(el.x + el.w / 2), y: Math.round(el.y + el.h / 2), expected: el.name, stale: Date.now() - last.at > 60_000 };
  }
  const x = Number(inp.x), y = Number(inp.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { error: 'Öğe numarası (no) ya da x,y ver.' };
  const scale = last ? last.scale : 1;
  return { x: Math.round(x / scale), y: Math.round(y / scale), expected: '' };
}

function lastShot() { return last; }

// Kaydırma noktası: son bakılan ekranın ortası (yoksa birincil ekranın ortası).
function center() {
  if (last && last.physW) return { x: Math.round(last.physW / 2), y: Math.round(last.physH / 2) };
  try {
    const d = require('electron').screen.getPrimaryDisplay();
    return { x: Math.round((d.size.width * d.scaleFactor) / 2), y: Math.round((d.size.height * d.scaleFactor) / 2) };
  } catch { return { x: 600, y: 400 }; }
}
function markStale() { if (last) last.at = Math.min(last.at, Date.now() - 61_000); }

module.exports = { _capture: capture, supported: () => IS_WIN, warm, focus, snapshot, elementAt, click, scroll, resolveTarget, lastShot, center, markStale, toElements, blackout, safety };
