'use strict';
// Veri takibi: "Dolar 45'i geçince haber ver", "altın %2 değişirse söyle", "haberlerde deprem geçerse söyle".
// Takipler diske kaydedilir (Jarvis kapanıp açılınca sürer). Tetiklenince olay kuyruğa girer; sayfa alıp sesli bildirir.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const data = require('./data-tools');

const CODES = { USD: 'Dolar', EUR: 'Euro', GBP: 'Sterlin', ALTIN: 'Gram altın', BTC: 'Bitcoin', ETH: 'Ethereum' };
const ALIAS = { DOLAR: 'USD', EURO: 'EUR', AVRO: 'EUR', STERLIN: 'GBP', POUND: 'GBP', GOLD: 'ALTIN', 'GRAM ALTIN': 'ALTIN', BITCOIN: 'BTC', ETHEREUM: 'ETH' };
const MAX = 30;

let file = null;
let list = [];
const events = [];
let timer = null;
let tick = 0;

function load() {
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(list)) list = []; } catch { list = []; }
}
function save() {
  if (!file) return;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(list, null, 2)); } catch { /* yok say */ }
}
const fmt = (n, code) => (code === 'BTC' || code === 'ETH' ? `${Math.round(n).toLocaleString('tr-TR')} dolar` : `${n.toLocaleString('tr-TR', { maximumFractionDigits: 2 })} lira`);
function push(text, w) {
  events.push({ id: crypto.randomUUID(), at: Date.now(), text, watchId: w && w.id });
  if (events.length > 50) events.splice(0, events.length - 50);
}

async function checkRates() {
  const rw = list.filter((w) => w.tur === 'kur');
  if (!rw.length) return;
  let r;
  try { r = await data.getLiveRates(); } catch { return; }
  const k = (r && r.kurlar) || {};
  let changed = false;
  for (const w of rw) {
    const p = k[w.kod] && k[w.kod].fiyat;
    if (!Number.isFinite(p)) continue;
    const ad = CODES[w.kod] || w.kod;
    let hit = '';
    if (w.kosul === 'ustune_cikarsa' && p >= w.deger) hit = `${ad} ${fmt(w.deger, w.kod)} seviyesini geçti, şu an ${fmt(p, w.kod)}.`;
    else if (w.kosul === 'altina_duserse' && p <= w.deger) hit = `${ad} ${fmt(w.deger, w.kod)} seviyesinin altına düştü, şu an ${fmt(p, w.kod)}.`;
    else if (w.kosul === 'yuzde_degisirse' && w.baz) {
      const ch = (p / w.baz - 1) * 100;
      if (Math.abs(ch) >= w.deger) hit = `${ad} takip başladığından beri yüzde ${Math.abs(ch).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} ${ch > 0 ? 'yükseldi' : 'düştü'}, şu an ${fmt(p, w.kod)}.`;
    }
    if (hit) {
      push('📈 ' + hit, w);
      if (w.tekrar) { w.baz = p; } else { w.bitti = true; }
      changed = true;
    }
  }
  if (changed) { list = list.filter((w) => !w.bitti); save(); }
}

async function checkNews() {
  const nw = list.filter((w) => w.tur === 'haber');
  if (!nw.length) return;
  let r;
  try { r = await data.getNews({ limit: 60 }); } catch { return; }
  const items = (r && (r.haberler || r.items)) || [];
  let changed = false;
  for (const w of nw) {
    const kw = String(w.kelime || '').toLocaleLowerCase('tr-TR');
    if (!kw) continue;
    w.gorulen = Array.isArray(w.gorulen) ? w.gorulen : [];
    const first = !w.ilkTarama;
    for (const it of items) {
      const title = String(it.baslik || it.title || '');
      const key = title.slice(0, 120);
      if (!title || w.gorulen.includes(key)) continue;
      const hay = (title + ' ' + String(it.ozet || it.summary || '')).toLocaleLowerCase('tr-TR');
      if (!hay.includes(kw)) continue;
      w.gorulen.push(key);
      changed = true;
      if (!first) push(`📰 "${w.kelime}" ile ilgili yeni haber: ${title}`, w);
    }
    if (first) { w.ilkTarama = true; changed = true; }
    if (w.gorulen.length > 200) w.gorulen.splice(0, w.gorulen.length - 200);
  }
  if (changed) save();
}

async function poll() {
  tick++;
  await checkRates().catch(() => {});
  if (tick % 5 === 1) await checkNews().catch(() => {}); // haberler 5 dakikada bir
}

function start(dir) {
  file = dir ? path.join(dir, 'takipler.json') : null;
  load();
  if (timer) clearInterval(timer);
  const every = Number(process.env.JARVIS_TEST_WATCH_MS) || 60_000;
  timer = setInterval(poll, every);
  timer.unref();
  setTimeout(poll, 5000).unref();
}

function normCode(c) {
  const u = String(c || '').trim().replace(/İ/g, 'I').replace(/ı/g, 'i').toUpperCase().replace(/\s+/g, ' ');
  return CODES[u] ? u : ALIAS[u] || '';
}

// Araç: ekle / listele / sil
async function tool(inp) {
  const islem = inp.islem || 'listele';
  if (islem === 'listele') {
    if (!list.length) return { takipler: [], not: 'Şu an takip edilen bir şey yok.' };
    return { takipler: list.map(describe) };
  }
  if (islem === 'sil') {
    if (inp.hepsi) { const n = list.length; list = []; save(); return { sonuc: `${n} takip silindi.` }; }
    const before = list.length;
    const q = String(inp.id || inp.kelime || inp.kod || '').toLocaleLowerCase('tr-TR');
    list = list.filter((w) => !(w.id === inp.id || (q && (String(w.kelime || '').toLocaleLowerCase('tr-TR') === q || String(w.kod || '').toLowerCase() === q || normCode(q) === w.kod))));
    save();
    return { sonuc: before === list.length ? 'Böyle bir takip bulunamadı.' : `${before - list.length} takip silindi.` };
  }
  if (list.length >= MAX) return { hata: `En fazla ${MAX} takip olabilir; önce birkaçını silin.` };
  const tur = inp.tur === 'haber' ? 'haber' : 'kur';
  const w = { id: crypto.randomBytes(4).toString('hex'), tur, olusturma: new Date().toISOString() };
  if (tur === 'haber') {
    const kelime = String(inp.kelime || '').trim().slice(0, 40);
    if (kelime.length < 2) return { hata: 'Takip edilecek kelime verilmedi.' };
    w.kelime = kelime;
  } else {
    w.kod = normCode(inp.kod);
    if (!w.kod) return { hata: `Takip edilebilenler: ${Object.entries(CODES).map(([k, v]) => `${v} (${k})`).join(', ')}.` };
    w.kosul = ['ustune_cikarsa', 'altina_duserse', 'yuzde_degisirse'].includes(inp.kosul) ? inp.kosul : 'yuzde_degisirse';
    w.deger = Number(inp.deger);
    if (!Number.isFinite(w.deger) || w.deger <= 0) w.deger = w.kosul === 'yuzde_degisirse' ? 1 : NaN;
    if (!Number.isFinite(w.deger)) return { hata: 'Eşik değeri verilmedi (ör. 45).' };
    w.tekrar = Boolean(inp.tekrar);
    try {
      const r = await data.getLiveRates();
      const p = r.kurlar[w.kod] && r.kurlar[w.kod].fiyat;
      if (Number.isFinite(p)) {
        w.baz = p;
        w.basta = fmt(p, w.kod);
        if (w.kosul === 'ustune_cikarsa' && p >= w.deger) return { hata: `${CODES[w.kod]} zaten ${fmt(p, w.kod)}; eşik şu anki fiyatın üstünde olmalı.` };
        if (w.kosul === 'altina_duserse' && p <= w.deger) return { hata: `${CODES[w.kod]} zaten ${fmt(p, w.kod)}; eşik şu anki fiyatın altında olmalı.` };
      }
    } catch { /* fiyat sonra alınır */ }
  }
  list.push(w);
  save();
  if (tur === 'haber') setTimeout(() => checkNews().catch(() => {}), 100); // mevcut haberler "görüldü" sayılsın
  return { sonuc: 'Takip başladı.', takip: describe(w) };
}

function describe(w) {
  if (w.tur === 'haber') return { id: w.id, ne: `Haberlerde "${w.kelime}" geçerse bildir` };
  const ad = CODES[w.kod] || w.kod;
  const ne = w.kosul === 'ustune_cikarsa' ? `${ad} ${fmt(w.deger, w.kod)} üstüne çıkarsa bildir`
    : w.kosul === 'altina_duserse' ? `${ad} ${fmt(w.deger, w.kod)} altına düşerse bildir`
      : `${ad} yüzde ${w.deger} değişirse bildir${w.tekrar ? ' (her seferinde)' : ''}`;
  return { id: w.id, ne, basladigindaki_fiyat: w.basta || null };
}

function takeEvents(after = 0) { return events.filter((e) => e.at > after); }

module.exports = { start, tool, takeEvents, poll, describe, list: () => list.map(describe), _events: events };
