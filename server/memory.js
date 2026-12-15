'use strict';
// Kalıcı hafıza: kullanıcı hakkında öğrenilen bilgiler (adı, tercihleri, "bundan sonra şöyle yap"…),
// son konuşmalar ve eski konuşmaların özeti. Diskte durur; Jarvis kapanıp açılınca kaybolmaz.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_FACTS = 200;
const MAX_TURNS = 24; // bu kadar tur birikince eskileri özetlenir
const KEEP_TURNS = 12;
const MAX_SUMMARY = 1200;
const CATS = ['kisisel', 'tercih', 'is', 'aile', 'saglik', 'diger'];
// Gizli bilgiler hafızaya yazılmaz
const SECRET_RE = /(şifre|parola|password|pin kod|cvv|iban|kart numara|kimlik numara|tc kimlik)|\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b|\b[1-9]\d{10}\b|\bsk-[A-Za-z0-9_-]{10,}/i;

let file = null;
let histFile = null;
let hist = []; // yazılanların tam geçmişi (geçmiş ekranı: kopyala / tekrar sor)
const MAX_HIST = 400;
let histTimer = null;
let st = { bilgiler: [], ozet: '', son: [] };
let saveTimer = null;
let summarizer = null;
let summarizing = false;

const fold = (s) => String(s || '').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    st = {
      bilgiler: Array.isArray(j.bilgiler) ? j.bilgiler.filter((b) => b && typeof b.metin === 'string').slice(-MAX_FACTS) : [],
      ozet: typeof j.ozet === 'string' ? j.ozet.slice(0, MAX_SUMMARY * 2) : '',
      son: Array.isArray(j.son) ? j.son.filter((t) => t && typeof t.u === 'string').slice(-MAX_TURNS) : [],
      yeniSohbet: Number(j.yeniSohbet) || 0,
    };
  } catch (err) {
    // Bozuk dosya: yedeklenir, boş başlanır (Jarvis çalışmaya devam eder)
    if (err && err.code !== 'ENOENT' && file) { try { fs.copyFileSync(file, file + '.bozuk'); } catch { /* yok say */ } }
    st = { bilgiler: [], ozet: '', son: [] };
  }
}
function saveNow() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(st, null, 1));
    fs.renameSync(file + '.tmp', file); // yarım yazılmış dosya kalmasın
  } catch (err) { console.error('Hafıza kaydedilemedi:', err.message); }
}
function save() { if (!saveTimer) { saveTimer = setTimeout(saveNow, 400); if (saveTimer.unref) saveTimer.unref(); } }

function start(dir, opts = {}) {
  file = dir ? path.join(dir, 'hafiza.json') : null;
  histFile = dir ? path.join(dir, 'gecmis.json') : null;
  summarizer = opts.summarize || null;
  if (file) load();
  hist = [];
  if (histFile) { try { const j = JSON.parse(fs.readFileSync(histFile, 'utf8')); if (Array.isArray(j)) hist = j.filter((h) => h && typeof h.u === 'string').slice(-MAX_HIST); } catch { /* yok ya da bozuk */ } }
}
function saveHist() {
  if (!histFile || histTimer) return;
  histTimer = setTimeout(() => {
    histTimer = null;
    try { fs.writeFileSync(histFile + '.tmp', JSON.stringify(hist)); fs.renameSync(histFile + '.tmp', histFile); } catch (err) { console.error('Geçmiş kaydedilemedi:', err.message); }
  }, 400);
  if (histTimer.unref) histTimer.unref();
}
function history(q, limit = 200) {
  const f = fold(q);
  const list = f ? hist.filter((h) => fold(h.u + ' ' + h.b).includes(f)) : hist;
  return list.slice(-limit).reverse();
}
function clearHistory() { hist = []; saveHist(); }
function deleteHistory(id) { const n = hist.length; hist = hist.filter((h) => h.id !== id); saveHist(); return n !== hist.length; }

// ---------- Araç: kaydet / listele / düzenle / sil ----------
function tool(inp = {}) {
  const islem = inp.islem || 'listele';
  if (islem === 'listele' || islem === 'ara') {
    const q = fold(inp.metin);
    const list = st.bilgiler.filter((b) => !q || fold(b.metin).includes(q));
    if (!list.length) return { bilgiler: [], not: q ? 'Bununla ilgili kayıtlı bilgi yok.' : 'Henüz kalıcı hafızada bir şey yok.' };
    return { bilgiler: list.map((b) => ({ id: b.id, metin: b.metin, kategori: b.kategori, tarih: b.tarih })) };
  }
  if (islem === 'sil') {
    if (inp.hepsi) { const n = st.bilgiler.length; st.bilgiler = []; save(); return { sonuc: `${n} bilgi silindi.` }; }
    const q = fold(inp.metin);
    const before = st.bilgiler.length;
    st.bilgiler = st.bilgiler.filter((b) => !(b.id === inp.id || (q && q.length >= 3 && fold(b.metin).includes(q))));
    save();
    return { sonuc: before === st.bilgiler.length ? 'Silinecek bilgi bulunamadı. Önce listele ile bakın.' : `${before - st.bilgiler.length} bilgi silindi.` };
  }
  const metin = String(inp.metin || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (metin.length < 3) return { hata: 'Kaydedilecek bilgi verilmedi.' };
  if (SECRET_RE.test(metin)) return { hata: 'Şifre, kart, kimlik numarası gibi gizli bilgiler güvenlik için hafızaya kaydedilmez.' };
  const kategori = CATS.includes(inp.kategori) ? inp.kategori : 'diger';
  if (islem === 'duzenle') {
    const b = st.bilgiler.find((x) => x.id === inp.id);
    if (!b) return { hata: 'Bu kimlikte bilgi yok; önce listele ile doğru kimliği bulun.' };
    b.metin = metin; b.kategori = inp.kategori ? kategori : b.kategori; b.tarih = new Date().toISOString().slice(0, 10);
    save();
    return { sonuc: 'Bilgi güncellendi.', bilgi: b };
  }
  // kaydet: aynısı varsa tekrar eklenmez
  const f = fold(metin);
  const same = st.bilgiler.find((b) => fold(b.metin) === f);
  if (same) return { sonuc: 'Bu zaten hafızada.', bilgi: same };
  if (st.bilgiler.length >= MAX_FACTS) st.bilgiler.shift();
  const b = { id: crypto.randomBytes(3).toString('hex'), metin, kategori, tarih: new Date().toISOString().slice(0, 10) };
  st.bilgiler.push(b);
  save();
  return { sonuc: 'Hafızaya kaydedildi.', bilgi: b };
}

// ---------- Konuşma geçmişi ----------
const clip = (s, n) => { const t = String(s || '').replace(/\[\[[\s\S]*?\]\]/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// Sayfanın soruya eklediği iç notlar (ekran / kamera görüntüsü) geçmişe yazılmaz
const NOTE_RE = /\s*\((Ekran canlı paylaşılıyor|Canlı kamera açık|Ekteki görüntü)[^\n]*\)\s*$/u;
function addTurn(user, bot) {
  // Sayfanın eklediği iç notlar (ekran/kamera/OCR/karşılaştırma) geçmişe yazılmaz: yalnızca kullanıcının sözü
  user = String(user || '').split(/\n[([](?:Ekran canlı|Ekteki görüntü|Canlı kamera|Ekrandaki yazılar|Karşılaştırma|Ekran geçmişi|Kullanıcı bu soruda|Önündeki pencere)/u)[0];
  user = user.replace(NOTE_RE, '').replace(NOTE_RE, '');
  const u = clip(String(user || '').replace(/^\[Şu an:[^\]]*\]\s*/, ''), 500);
  const b = clip(bot, 700);
  if (!u) return;
  // Geçmiş ekranı için tam metin (sahne işaretleri temizlenir)
  const full = (x, n) => String(x || '').replace(/\[\[[\s\S]*?\]\]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
  hist.push({ id: crypto.randomBytes(4).toString('hex'), at: Date.now(), u: full(String(user || '').replace(/^\[Şu an:[^\]]*\]\s*/, ''), 4000), b: full(bot, 12000) });
  if (hist.length > MAX_HIST) hist.splice(0, hist.length - MAX_HIST);
  saveHist();
  st.son.push({ u, b, at: Date.now() });
  if (st.son.length > MAX_TURNS && !summarizing) {
    const old = st.son.splice(0, st.son.length - KEEP_TURNS);
    summarize(old);
  }
  save();
}

async function summarize(old) {
  const convo = old.map((t) => `Kullanıcı: ${t.u}\nJarvis: ${t.b}`).join('\n');
  const fallback = () => {
    const pts = old.map((t) => clip(t.u, 90)).filter(Boolean).join('; ');
    st.ozet = clip(`${st.ozet ? st.ozet + ' ' : ''}Konuşulanlar: ${pts}.`, MAX_SUMMARY);
    if (st.ozet.length >= MAX_SUMMARY - 1) st.ozet = '…' + st.ozet.slice(-MAX_SUMMARY + 1);
  };
  if (!summarizer) { fallback(); save(); return; }
  summarizing = true;
  try {
    const prompt = `Aşağıda bir kullanıcıyla asistanı Jarvis arasındaki eski konuşmalar ve önceki özet var. Bunları, ileride bağlamı hatırlamak için tek bir kısa Türkçe özete dönüştür: konuşulan konular, verilen kararlar, yarım kalan işler, kullanıcının belirttiği istekler. Gereksiz ayrıntı ve selamlaşmayı at. En fazla 8 kısa cümle, ${MAX_SUMMARY} karakteri geçme. Yalnızca özeti yaz.

Önceki özet: ${st.ozet || '(yok)'}

Eski konuşmalar:
${convo.slice(0, 9000)}`;
    const out = clip(await summarizer(prompt), MAX_SUMMARY);
    if (out.length > 20) st.ozet = out; else fallback();
  } catch {
    fallback();
  } finally {
    summarizing = false;
    save();
  }
}

// Sistem talimatına eklenen bölüm. fresh: elde konuşma yoksa (yeniden başlama / uzun ara) son turlar da eklenir.
function promptBlock(fresh) {
  const parts = [];
  if (st.bilgiler.length) {
    parts.push('# Kullanıcı hakkında bildiklerin (kalıcı hafıza)\n' + st.bilgiler.slice(-60).map((b) => `- ${b.metin}`).join('\n'));
  }
  if (st.ozet) parts.push('# Önceki konuşmaların özeti\n' + st.ozet);
  const after = st.son.filter((t) => !(st.yeniSohbet && t.at <= st.yeniSohbet));
  if (fresh && after.length) {
    const recent = after.slice(-6);
    const ago = Date.now() - recent[recent.length - 1].at;
    const when = ago < 3600_000 ? 'az önce' : ago < 86_400_000 ? 'bugün' : `${Math.round(ago / 86_400_000)} gün önce`;
    parts.push(`# En son konuşmanız (${when}; bağlam için, kullanıcı değinirse kaldığın yerden devam et)\n` + recent.map((t) => `Kullanıcı: ${t.u}\nSen: ${t.b}`).join('\n'));
  }
  if (!parts.length) return '';
  return '\n\n' + parts.join('\n\n') + '\n(Hafızadaki bilgileri doğal kullan; her cevapta tekrar etme, "hafızamda" deme.)';
}

function newChat() { st.yeniSohbet = Date.now(); save(); }
function forgetHistory() { st.son = []; st.ozet = ''; saveNow(); }
function stats() { return { bilgi: st.bilgiler.length, tur: st.son.length, ozet: st.ozet.length }; }
function exportAll() { return JSON.parse(JSON.stringify(st)); }

module.exports = { start, tool, addTurn, promptBlock, newChat, forgetHistory, history, clearHistory, deleteHistory, stats, exportAll, saveNow, _summarize: summarize, SECRET_RE };
