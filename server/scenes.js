'use strict';

// Sahneli anlatım: Jarvis cevabının içine tek satırlık görsel işaretleri yazar:
//   [[{"tip":"sayi","deger":42.1,"birim":"₺","etiket":"Dolar"}]]
// Bu dosya akan metinden bu işaretleri ayıklar, doğrular ve ayrı "visual" olayı olarak gönderir.
// Rakam içeren görseller (sayi, grafik) yalnızca araç verisinde birebir geçen rakamlarla gösterilir;
// geçmeyen rakam ekrana çıkmaz (görsel başlık kartına düşer).

const ICONS = new Set(['sun', 'cloud', 'cloud-rain', 'cloud-snow', 'cloud-lightning', 'cloud-fog', 'moon', 'thermometer',
  'trending-up', 'trending-down', 'wallet', 'landmark', 'globe', 'newspaper', 'cpu', 'rocket', 'atom', 'heart-pulse',
  'trophy', 'book-open', 'music', 'film', 'car', 'plane', 'coffee', 'utensils', 'alarm-clock', 'clock', 'calendar',
  'map-pin', 'lightbulb', 'shield', 'zap', 'users', 'briefcase', 'graduation-cap', 'hand', 'smile', 'star', 'info',
  'message-circle', 'sparkles', 'wind', 'droplets', 'banknote', 'search', 'monitor', 'folder', 'terminal', 'timer']);

// Türkiye haritası için il merkezleri (yaklaşık koordinatlar).
const CITIES = {
  'adana': [37.00, 35.32], 'ankara': [39.93, 32.86], 'antalya': [36.90, 30.70], 'aydın': [37.85, 27.85],
  'balıkesir': [39.65, 27.88], 'bursa': [40.19, 29.06], 'çanakkale': [40.15, 26.41], 'denizli': [37.78, 29.09],
  'diyarbakır': [37.91, 40.24], 'edirne': [41.68, 26.56], 'erzurum': [39.90, 41.27], 'eskişehir': [39.78, 30.52],
  'gaziantep': [37.07, 37.38], 'hatay': [36.20, 36.16], 'isparta': [37.76, 30.55], 'istanbul': [41.01, 28.97],
  'izmir': [38.42, 27.14], 'kahramanmaraş': [37.58, 36.94], 'kars': [40.60, 43.10], 'kayseri': [38.73, 35.48],
  'kocaeli': [40.77, 29.92], 'konya': [37.87, 32.48], 'malatya': [38.35, 38.31], 'manisa': [38.61, 27.43],
  'mardin': [37.31, 40.74], 'mersin': [36.80, 34.63], 'muğla': [37.22, 28.36], 'ordu': [40.98, 37.88],
  'rize': [41.02, 40.52], 'sakarya': [40.78, 30.40], 'samsun': [41.29, 36.33], 'şanlıurfa': [37.16, 38.79],
  'sivas': [39.75, 37.02], 'tekirdağ': [40.98, 27.51], 'trabzon': [41.00, 39.72], 'van': [38.50, 43.38],
  'zonguldak': [41.45, 31.79], 'bolu': [40.73, 31.61], 'elazığ': [38.67, 39.22], 'batman': [37.89, 41.13],
  'adıyaman': [37.76, 38.28], 'osmaniye': [37.07, 36.25], 'kütahya': [39.42, 29.98], 'afyonkarahisar': [38.76, 30.54],
  'sinop': [42.03, 35.15], 'giresun': [40.91, 38.39], 'artvin': [41.18, 41.82], 'hakkari': [37.57, 43.74],
  'bodrum': [37.04, 27.43], 'alanya': [36.54, 32.00], 'iskenderun': [36.59, 36.17], 'kapadokya': [38.64, 34.83],
};
// 81 il ve sık kullanılan ilçeler de haritada gösterilebilir.
for (const [k, v] of Object.entries(require('./places').PROVINCES)) if (!CITIES[k]) CITIES[k] = [v[1], v[2]];
const cityKey = (s) => String(s || '').toLocaleLowerCase('tr-TR').trim();

// Araç çıktılarındaki tüm sayıları (TR ve EN biçimleri) bir kümeye çıkarır.
function extractNumbers(text) {
  const out = new Set();
  const re = /-?\d[\d.,]*/g;
  let m;
  while ((m = re.exec(text))) {
    const raw = m[0].replace(/[.,]$/, '');
    const add = (v) => { if (Number.isFinite(v)) out.add(Math.round(v * 1e6) / 1e6); };
    add(Number(raw.replace(/,/g, '')));                          // 1,234.56 veya 42.1234
    add(Number(raw.replace(/\./g, '').replace(',', '.')));       // 1.234,56 veya 5.910.320
    if (/^-?\d+$/.test(raw)) add(Number(raw));
  }
  return out;
}

function numberAllowed(v, numbers) {
  const n = Number(v);
  if (!Number.isFinite(n)) return false;
  return numbers.has(Math.round(n * 1e6) / 1e6);
}

const str = (v, max = 160) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// evidence: { text: string (araç çıktıları), wiki: Map(başlık->sonuç) }
function validateVisual(v, evidence) {
  if (!v || typeof v !== 'object') return null;
  const tip = str(v.tip, 20);
  const numbers = extractNumbers(evidence.text);
  const fallback = (metin) => ({ tip: 'baslik', metin: str(metin) || 'Bilgi', kategori: str(v.kategori, 30) });

  switch (tip) {
    case 'ikon':
      return { tip, ikon: ICONS.has(v.ikon) ? v.ikon : 'sparkles', baslik: str(v.baslik, 80), alt: str(v.alt, 120) };
    case 'kart': {
      const maddeler = (Array.isArray(v.maddeler) ? v.maddeler : []).slice(0, 5)
        .map((x) => ({ ikon: ICONS.has(x && x.ikon) ? x.ikon : 'sparkles', metin: str(x && x.metin, 120) }))
        .filter((x) => x.metin);
      return maddeler.length ? { tip, baslik: str(v.baslik, 80), maddeler } : null;
    }
    case 'liste':
    case 'adimlar': {
      const arr = (Array.isArray(v.maddeler) ? v.maddeler : Array.isArray(v.adimlar) ? v.adimlar : [])
        .map((x) => str(x, 140)).filter(Boolean).slice(0, 7);
      return arr.length ? { tip, baslik: str(v.baslik, 80), maddeler: arr } : null;
    }
    case 'baslik':
      return { tip, metin: str(v.metin, 160), kategori: str(v.kategori, 30),
        kaynaklar: (Array.isArray(v.kaynaklar) ? v.kaynaklar : []).map((x) => str(x, 40)).filter(Boolean).slice(0, 4) };
    case 'sayi':
      if (!numberAllowed(v.deger, numbers)) return fallback(v.etiket);
      return { tip, deger: Number(v.deger), birim: str(v.birim, 8), etiket: str(v.etiket, 80),
        yon: ['yukari', 'asagi', 'sabit'].includes(v.yon) ? v.yon : '', kaynak: str(v.kaynak, 40) };
    case 'grafik': {
      const seri = (Array.isArray(v.seri) ? v.seri : []).slice(0, 14)
        .map((p) => ({ etiket: str(p && p.etiket, 12), deger: Number(p && p.deger) }));
      if (seri.length < 3 || !seri.every((p) => numberAllowed(p.deger, numbers))) return fallback(v.baslik);
      return { tip, baslik: str(v.baslik, 80), birim: str(v.birim, 8), kaynak: str(v.kaynak, 40), seri };
    }
    case 'harita': {
      const lower = evidence.text.toLocaleLowerCase('tr-TR');
      const noktalar = (Array.isArray(v.sehirler) ? v.sehirler : []).slice(0, 8)
        .map((s) => str(s, 30)).filter((s) => CITIES[cityKey(s)] && lower.includes(cityKey(s)))
        .map((s) => ({ ad: s, lat: CITIES[cityKey(s)][0], lon: CITIES[cityKey(s)][1] }));
      if (!noktalar.length) return fallback(v.etiket);
      return { tip, noktalar, etiket: str(v.etiket, 100) };
    }
    case 'kisi_yer': {
      // Fotoğraf ve özet yalnızca bu turda yapılan Wikipedia aramasından alınır.
      const w = evidence.wiki.get(cityKey(v.baslik));
      if (!w) return fallback(v.baslik);
      return { tip, baslik: w.baslik, ozet: str(v.ozet, 260) || str(w.ozet, 260), gorsel: w.gorsel || null };
    }
    default:
      return null;
  }
}

// Akan metni işaretlerden ayırır. emitText(text), emitVisual(v) çağırır.
function createSceneFilter({ emitText, emitVisual, evidence }) {
  let buf = '';
  let inDirective = false;
  const MAX_DIRECTIVE = 6000;

  function handleDirective(raw) {
    let v = null;
    try { v = JSON.parse(raw.trim()); } catch { return; }
    const ok = validateVisual(v, evidence);
    if (ok) emitVisual(ok);
  }

  function push(delta) {
    buf += delta;
    for (;;) {
      if (!inDirective) {
        const i = buf.indexOf('[[');
        if (i < 0) {
          // Sonda "[" kalmışsa işaretin başı olabilir; bir sonraki parçaya kadar tut.
          const keep = buf.endsWith('[') ? 1 : 0;
          if (buf.length > keep) emitText(buf.slice(0, buf.length - keep));
          buf = buf.slice(buf.length - keep);
          return;
        }
        if (i > 0) emitText(buf.slice(0, i));
        buf = buf.slice(i + 2);
        inDirective = true;
      } else {
        const j = buf.indexOf(']]');
        if (j < 0) {
          if (buf.length > MAX_DIRECTIVE) { buf = ''; inDirective = false; }
          return;
        }
        handleDirective(buf.slice(0, j));
        buf = buf.slice(j + 2).replace(/^[ \t]*\n?/, '');
        inDirective = false;
      }
    }
  }

  function flush() {
    if (!inDirective && buf) emitText(buf);
    buf = '';
    inDirective = false;
  }

  return { push, flush };
}

module.exports = { createSceneFilter, validateVisual, extractNumbers, CITIES, ICONS };
