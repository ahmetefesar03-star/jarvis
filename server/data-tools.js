'use strict';

// Anahtar gerektirmeyen gerçek veri kaynakları: Open-Meteo (hava), TCMB (döviz),
// Wikipedia (kişi/yer/kavram) ve Türkçe haber RSS akışları.
// Sonuçlar kısa süre bellekte tutulur; her istek 8 sn'de zaman aşımına uğrar.

const UA = 'JARVIS/2.2 (kisisel sesli asistan)';
const TIMEOUT_MS = 8000;
const cache = new Map(); // anahtar -> { at, ttl, value }

// Test için adresler değiştirilebilir; varsayılanlar gerçek servisler.
const URLS = {
  geocode: process.env.JARVIS_TEST_GEOCODE_URL || 'https://geocoding-api.open-meteo.com/v1/search',
  forecast: process.env.JARVIS_TEST_FORECAST_URL || 'https://api.open-meteo.com/v1/forecast',
  tcmb: process.env.JARVIS_TEST_TCMB_URL || 'https://www.tcmb.gov.tr/kurlar',
  wiki: process.env.JARVIS_TEST_WIKI_URL || 'https://tr.wikipedia.org',
  binance: process.env.JARVIS_TEST_BINANCE_URL || 'https://api.binance.com',
  erapi: process.env.JARVIS_TEST_ERAPI_URL || 'https://open.er-api.com',
  nominatim: process.env.JARVIS_TEST_NOMINATIM_URL || 'https://nominatim.openstreetmap.org',
};
const { lookupPlace } = require('./places');

const NEWS_SOURCES = [
  { ad: 'BBC Türkçe', url: 'https://feeds.bbci.co.uk/turkce/rss.xml', kategori: 'gundem' },
  { ad: 'DW Türkçe', url: 'https://rss.dw.com/rdf/rss-tur-all', kategori: 'dunya' },
  { ad: 'Euronews Türkçe', url: 'https://tr.euronews.com/rss', kategori: 'dunya' },
  { ad: 'TRT Haber', url: 'https://www.trthaber.com/sondakika.rss', kategori: 'gundem' },
  { ad: 'NTV', url: 'https://www.ntv.com.tr/gundem.rss', kategori: 'gundem' },
  { ad: 'NTV Ekonomi', url: 'https://www.ntv.com.tr/ekonomi.rss', kategori: 'ekonomi' },
  { ad: 'NTV Teknoloji', url: 'https://www.ntv.com.tr/teknoloji.rss', kategori: 'teknoloji' },
  { ad: 'NTV Spor', url: 'https://www.ntv.com.tr/spor.rss', kategori: 'spor' },
];
if (process.env.JARVIS_TEST_NEWS_URL) {
  NEWS_SOURCES.splice(0, NEWS_SOURCES.length,
    { ad: 'Test Haber', url: process.env.JARVIS_TEST_NEWS_URL, kategori: 'gundem' },
    { ad: 'Test Ekonomi', url: process.env.JARVIS_TEST_NEWS_URL + '?ekonomi', kategori: 'ekonomi' });
}

async function fetchText(url, timeoutMs = TIMEOUT_MS) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: ac.signal });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    return await r.text();
  } finally {
    clearTimeout(timer);
  }
}

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), ttl: ttlMs, value });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return value;
}

// Harita arama kutusu: dünya genelinde en fazla 8 sonuç.
async function searchPlaces(name) {
  const q = String(name || '').trim().slice(0, 80);
  if (q.length < 2) return [];
  const out = [];
  const hit = lookupPlace(q);
  if (hit) out.push({ ad: hit.ad, bolge: '', ulke: 'Türkiye', lat: hit.lat, lon: hit.lon });
  const list = await cached('ara:' + q.toLocaleLowerCase('tr-TR'), 3600_000, async () => {
    const g = JSON.parse(await fetchText(`${URLS.geocode}?name=${encodeURIComponent(q)}&count=10&language=tr&format=json`));
    return g && Array.isArray(g.results) ? g.results : [];
  });
  const rank = (r) => ({ PPLC: 4, PPLA: 3, PPLA2: 2, PPL: 1 }[r.feature_code] || 0);
  const sorted = list.slice().sort((a, b) => (rank(b) - rank(a)) || ((b.population || 0) - (a.population || 0)));
  for (const r of sorted) {
    if (out.length >= 5) break;
    if (out.some((o) => Math.abs(o.lat - r.latitude) < 0.05 && Math.abs(o.lon - r.longitude) < 0.05)) continue;
    out.push({ ad: r.name, bolge: r.admin1 || '', ulke: r.country || '', lat: r.latitude, lon: r.longitude });
  }
  // Mahalle, sokak ve yapılar için OpenStreetMap (ayrıntılı adreste en üste)
  const osm = await nominatimSearch(q, 6).catch(() => []);
  const fresh = osm.filter((p) => !out.some((o) => Math.abs(o.lat - p.lat) < 0.002 && Math.abs(o.lon - p.lon) < 0.002));
  return (DETAIL_RE.test(q) ? [...fresh, ...out] : [...out, ...fresh]).slice(0, 10);
}

// ---------- Hava (Open-Meteo) ----------
const WMO = {
  0: ['açık', 'sun'], 1: ['az bulutlu', 'sun'], 2: ['parçalı bulutlu', 'cloud'], 3: ['kapalı', 'cloud'],
  45: ['sisli', 'cloud-fog'], 48: ['kırağılı sis', 'cloud-fog'],
  51: ['hafif çisenti', 'cloud-rain'], 53: ['çisenti', 'cloud-rain'], 55: ['yoğun çisenti', 'cloud-rain'],
  56: ['dondurucu çisenti', 'cloud-rain'], 57: ['dondurucu çisenti', 'cloud-rain'],
  61: ['hafif yağmurlu', 'cloud-rain'], 63: ['yağmurlu', 'cloud-rain'], 65: ['şiddetli yağmurlu', 'cloud-rain'],
  66: ['dondurucu yağmur', 'cloud-rain'], 67: ['dondurucu yağmur', 'cloud-rain'],
  71: ['hafif karlı', 'cloud-snow'], 73: ['karlı', 'cloud-snow'], 75: ['yoğun karlı', 'cloud-snow'], 77: ['kar taneli', 'cloud-snow'],
  80: ['sağanak', 'cloud-rain'], 81: ['kuvvetli sağanak', 'cloud-rain'], 82: ['şiddetli sağanak', 'cloud-rain'],
  85: ['kar sağanağı', 'cloud-snow'], 86: ['yoğun kar sağanağı', 'cloud-snow'],
  95: ['gök gürültülü fırtına', 'cloud-lightning'], 96: ['dolu ve fırtına', 'cloud-lightning'], 99: ['şiddetli dolu ve fırtına', 'cloud-lightning'],
};
const wmo = (code) => WMO[code] || ['bilinmiyor', 'cloud'];

// Yer adını koordinata çevirir: önce Türkiye il/ilçe tablosu, sonra Open-Meteo (en uygun sonuç).
// ---------- Ayrıntılı adres arama (OpenStreetMap Nominatim): mahalle, sokak, yapı ----------
// Kullanım kuralı gereği saniyede en fazla bir istek ve sonuçlar önbellekte tutulur.
let lastNominatim = 0;
const DETAIL_RE = /mahalle|mah\.|sokak|sok\.|cadde|cad\.|bulvar|köy|mevki|site|apartman|park|meydan|kulesi|camii|müze|üniversite|hastane|havaliman|istasyon|,/i;
function zoomForRank(rank) {
  const r = Number(rank) || 16;
  return r <= 4 ? 5 : r <= 8 ? 6 : r <= 12 ? 8 : r <= 16 ? 11 : r <= 20 ? 14 : r <= 25 ? 15 : 17;
}
async function nominatimSearch(q, limit = 6) {
  return cached(`osm:${limit}:${q.toLocaleLowerCase('tr-TR')}`, 24 * 3600_000, async () => {
    const wait = 1100 - (Date.now() - lastNominatim);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNominatim = Date.now();
    const u = `${URLS.nominatim}/search?format=jsonv2&addressdetails=1&limit=${limit}&accept-language=tr&q=${encodeURIComponent(q)}`;
    const r = await fetch(u, { headers: { 'User-Agent': 'JARVIS-masaustu-asistani/2.7', Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`adres araması HTTP ${r.status}`);
    const list = await r.json();
    return (Array.isArray(list) ? list : []).map((x) => {
      const a = x.address || {};
      const ad = x.name || String(x.display_name || '').split(',')[0];
      const bolge = [a.suburb || a.neighbourhood || a.quarter, a.town || a.city_district || a.county, a.city || a.province || a.state]
        .filter((v) => v && v !== ad).filter((v, i, arr) => arr.indexOf(v) === i).slice(0, 2).join(', ');
      return { ad, bolge, ulke: a.country || '', lat: Number(x.lat), lon: Number(x.lon), zoom: zoomForRank(x.place_rank) };
    }).filter((p) => p.ad && Number.isFinite(p.lat) && Number.isFinite(p.lon));
  });
}

async function resolvePlace(name) {
  const q = String(name || '').trim() || 'İstanbul';
  const hit = lookupPlace(q);
  if (hit) return { ad: hit.ad, ulke: 'Türkiye', lat: hit.lat, lon: hit.lon };
  // Mahalle, sokak, yapı gibi ayrıntılı adresler doğrudan OpenStreetMap'te aranır.
  if (DETAIL_RE.test(q)) {
    const d = await nominatimSearch(q, 1).catch(() => []);
    if (d[0]) return d[0];
  }
  const found = await cached('yer:' + q.toLocaleLowerCase('tr-TR'), 24 * 3600_000, async () => {
    const g = JSON.parse(await fetchText(`${URLS.geocode}?name=${encodeURIComponent(q)}&count=10&language=tr&format=json`));
    const list = g && Array.isArray(g.results) ? g.results : [];
    if (!list.length) return null;
    // Başkent / il merkezi önce, sonra nüfusu en büyük olan (aynı adlı köyler elensin).
    const rank = (r) => ({ PPLC: 4, PPLA: 3, PPLA2: 2, PPL: 1 }[r.feature_code] || 0);
    list.sort((a, b) => (rank(b) - rank(a)) || ((b.population || 0) - (a.population || 0)));
    const r = list[0];
    return { ad: r.name, bolge: r.admin1, ulke: r.country, lat: r.latitude, lon: r.longitude };
  });
  if (found) return found;
  const d = await nominatimSearch(q, 1).catch(() => []);
  return d[0] || null;
}

const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const DAYS_SHORT = ['PAZ', 'PZT', 'SAL', 'ÇAR', 'PER', 'CUM', 'CMT'];

async function forecastFor(place, days, hourly) {
  const q = new URLSearchParams({
    latitude: String(place.lat),
    longitude: String(place.lon),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    timezone: 'auto',
    forecast_days: String(days),
  });
  if (hourly) {
    q.set('hourly', 'temperature_2m,precipitation_probability,weather_code');
    q.set('forecast_hours', '24');
  }
  return JSON.parse(await fetchText(`${URLS.forecast}?${q}`));
}

// Şehir adı ya da haritadan seçilmiş { ad, lat, lon } kabul eder.
const isPlace = (x) => x && typeof x === 'object' && Number.isFinite(Number(x.lat)) && Number.isFinite(Number(x.lon));
const placeKey = (x) => (isPlace(x)
  ? `@${Number(x.lat).toFixed(3)},${Number(x.lon).toFixed(3)}`
  : (String(x || '').trim() || 'İstanbul').toLocaleLowerCase('tr-TR'));
async function placeOf(x) {
  if (isPlace(x)) return { ad: String(x.ad || 'Seçilen konum').slice(0, 60), ulke: x.ulke, lat: Number(x.lat), lon: Number(x.lon) };
  return resolvePlace(String(x || '').trim() || 'İstanbul');
}

async function getWeather(city) {
  const name = isPlace(city) ? city.ad : (String(city || '').trim() || 'İstanbul');
  return cached('hava:' + placeKey(city), 10 * 60_000, async () => {
    const place = await placeOf(city);
    if (!place) return { hata: `"${name}" adlı yer bulunamadı.` };
    const f = await forecastFor(place, 3, false);
    const c = f.current || {};
    const d = f.daily || {};
    const days = (d.time || []).map((t, i) => ({
      tarih: t,
      durum: wmo(d.weather_code && d.weather_code[i])[0],
      en_yuksek: d.temperature_2m_max && d.temperature_2m_max[i],
      en_dusuk: d.temperature_2m_min && d.temperature_2m_min[i],
      yagis_olasiligi: d.precipitation_probability_max ? d.precipitation_probability_max[i] : null,
    }));
    return {
      kaynak: 'Open-Meteo',
      yer: [place.ad, place.bolge, place.ulke].filter(Boolean).join(', '),
      sehir: place.ad,
      koordinat: { lat: place.lat, lon: place.lon },
      simdi: {
        zaman: c.time,
        sicaklik: c.temperature_2m,
        hissedilen: c.apparent_temperature,
        nem: c.relative_humidity_2m,
        ruzgar_kmh: c.wind_speed_10m,
        durum: wmo(c.weather_code)[0],
        ikon: wmo(c.weather_code)[1],
      },
      gunler: days,
    };
  });
}

// Hava detayı penceresi: 24 saatlik ve 7 günlük tahmin.
async function getForecast(city) {
  const name = isPlace(city) ? city.ad : (String(city || '').trim() || 'İstanbul');
  return cached('tahmin:' + placeKey(city), 15 * 60_000, async () => {
    const place = await placeOf(city);
    if (!place) return { hata: `"${name}" adlı yer bulunamadı.` };
    const f = await forecastFor(place, 7, true);
    const d = f.daily || {};
    const h = f.hourly || {};
    return {
      sehir: place.ad,
      gunler: (d.time || []).map((t, i) => {
        const [durum, ikon] = wmo(d.weather_code && d.weather_code[i]);
        const wd = new Date(t + 'T12:00:00').getDay();
        return {
          tarih: t,
          gun: DAYS[wd],
          kisa: i === 0 ? 'BUGÜN' : DAYS_SHORT[wd],
          durum, ikon,
          en_yuksek: d.temperature_2m_max ? d.temperature_2m_max[i] : null,
          en_dusuk: d.temperature_2m_min ? d.temperature_2m_min[i] : null,
          yagis: d.precipitation_probability_max ? d.precipitation_probability_max[i] : null,
          gun_dogumu: d.sunrise ? String(d.sunrise[i] || '').slice(11, 16) : null,
          gun_batimi: d.sunset ? String(d.sunset[i] || '').slice(11, 16) : null,
        };
      }),
      saatlik: (h.time || []).slice(0, 24).map((t, i) => ({
        saat: String(t).slice(11, 16),
        sicaklik: h.temperature_2m ? h.temperature_2m[i] : null,
        yagis: h.precipitation_probability ? h.precipitation_probability[i] : null,
        ikon: wmo(h.weather_code && h.weather_code[i])[1],
      })),
    };
  });
}

// ---------- Döviz (TCMB) ----------
const CURRENCIES = ['USD', 'EUR', 'GBP'];

function parseTcmb(xml) {
  const dateM = xml.match(/Tarih="([\d.]+)"/);
  const out = { tarih: dateM ? dateM[1] : null, kurlar: {} };
  const re = /<Currency\b[^>]*CurrencyCode="([A-Z]{3})"[^>]*>([\s\S]*?)<\/Currency>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (!CURRENCIES.includes(m[1])) continue;
    const sell = (m[2].match(/<ForexSelling>([\d.]+)<\/ForexSelling>/) || [])[1];
    const buy = (m[2].match(/<ForexBuying>([\d.]+)<\/ForexBuying>/) || [])[1];
    if (sell) out.kurlar[m[1]] = { satis: Number(sell), alis: buy ? Number(buy) : null };
  }
  return out;
}

const GRAM_PER_OUNCE = 31.1035;

async function binanceTicker(symbol) {
  const t = JSON.parse(await fetchText(`${URLS.binance}/api/v3/ticker/24hr?symbol=${symbol}`, 6000));
  const last = Number(t.lastPrice);
  if (!Number.isFinite(last) || last <= 0) throw new Error(`${symbol} fiyatı yok`);
  return { fiyat: last, degisim: Number(t.priceChangePercent) || 0 };
}

// ---------- Döviz (canlı) ----------
// Binance'te işlem gören kurlar saniyelik güncellenir; diğerleri doları canlı, çaprazı günlük kurdan hesaplanır.
const BINANCE_PAIRS = {
  USD: ['USDTTRY'], EUR: ['EURUSDT', 'USDTTRY'], GBP: ['GBPUSDT', 'USDTTRY'],
  ALTIN: ['PAXGUSDT', 'USDTTRY'], BTC: ['BTCUSDT'], ETH: ['ETHUSDT'],
};
const EXTRA = ['CHF', 'JPY', 'CAD', 'AUD', 'SAR', 'AED', 'CNY', 'RUB', 'AZN'];

async function erRates() {
  return cached('erapi', 3600_000, async () => {
    const j = JSON.parse(await fetchText(`${URLS.erapi}/v6/latest/USD`, 8000));
    if (!j || !j.rates || !j.rates.TRY) throw new Error('günlük kur yok');
    return j;
  });
}

async function getLiveRates() {
  return cached('canli-kur', 4_000, async () => {
    try {
      const syms = ['USDTTRY', 'EURUSDT', 'GBPUSDT', 'PAXGUSDT', 'BTCUSDT', 'ETHUSDT'];
      const res = await Promise.allSettled(syms.map(binanceTicker));
      const t = Object.fromEntries(syms.map((sym, i) => [sym, res[i].status === 'fulfilled' ? res[i].value : null]));
      const u = t.USDTTRY;
      if (!u) throw res[0].reason;
      const cross = (r) => (r ? { fiyat: r.fiyat * u.fiyat, degisim: ((1 + r.degisim / 100) * (1 + u.degisim / 100) - 1) * 100, canli: true } : null);
      const rates = { USD: { fiyat: u.fiyat, degisim: u.degisim, canli: true }, EUR: cross(t.EURUSDT), GBP: cross(t.GBPUSDT) };
      const g = cross(t.PAXGUSDT);
      if (g) rates.ALTIN = { ...g, fiyat: g.fiyat / GRAM_PER_OUNCE };
      if (t.BTCUSDT) rates.BTC = { fiyat: t.BTCUSDT.fiyat, degisim: t.BTCUSDT.degisim, birim: '$', canli: true };
      if (t.ETHUSDT) rates.ETH = { fiyat: t.ETHUSDT.fiyat, degisim: t.ETHUSDT.degisim, birim: '$', canli: true };
      try {
        const er = await erRates();
        for (const c of EXTRA) if (er.rates[c]) rates[c] = { fiyat: u.fiyat / er.rates[c], degisim: null, canli: false };
      } catch { /* ek kurlar olmadan devam */ }
      let gecmis = [];
      try { gecmis = (await getRateHistory('USD', '24h')).noktalar.map((p) => p.v); } catch { /* grafik olmadan */ }
      return { kaynak: 'Binance (canlı piyasa)', zaman: new Date().toISOString(), kurlar: rates, gecmis };
    } catch (err) {
      const j = await erRates().catch(() => { throw err; });
      const tr = j.rates.TRY;
      const kurlar = { USD: { fiyat: tr, degisim: null, canli: false } };
      for (const c of ['EUR', 'GBP', ...EXTRA]) if (j.rates[c]) kurlar[c] = { fiyat: tr / j.rates[c], degisim: null, canli: false };
      return {
        kaynak: 'ExchangeRate-API (günlük)',
        zaman: j.time_last_update_utc ? new Date(j.time_last_update_utc).toISOString() : new Date().toISOString(),
        kurlar,
        gecmis: [],
      };
    }
  });
}

// Grafik verisi: aralık → Binance mum aralığı ve sayısı.
const RANGES = { '1h': ['1m', 60, 30_000], '24h': ['15m', 96, 120_000], '7d': ['2h', 84, 600_000], '30d': ['12h', 60, 1800_000] };
async function getRateHistory(code, range) {
  const pairs = BINANCE_PAIRS[code];
  const r = RANGES[range] || RANGES['24h'];
  if (!pairs) return { kod: code, aralik: range, noktalar: [], not: 'Bu kur için grafik yok (günlük kur).' };
  return cached(`gecmis:${code}:${range}`, r[2], async () => {
    const series = await Promise.all(pairs.map(async (sym) => {
      const k = JSON.parse(await fetchText(`${URLS.binance}/api/v3/klines?symbol=${sym}&interval=${r[0]}&limit=${r[1]}`, 6000));
      return new Map((Array.isArray(k) ? k : []).map((row) => [Number(row[0]), Number(row[4])]).filter(([, v]) => Number.isFinite(v)));
    }));
    const [first, ...rest] = series;
    const noktalar = [];
    for (const [t, v] of first) {
      let val = v;
      let ok = true;
      for (const m of rest) { if (m.has(t)) val *= m.get(t); else ok = false; }
      if (!ok) continue;
      if (code === 'ALTIN') val /= GRAM_PER_OUNCE;
      noktalar.push({ t, v: val });
    }
    return { kod: code, aralik: range, noktalar };
  });
}

// Merkez Bankası resmi kuru (yalnızca bugün; kısa zaman aşımı).
async function getTcmb() {
  return cached('tcmb', 30 * 60_000, async () => {
    const t = parseTcmb(await fetchText(`${URLS.tcmb}/today.xml`, 6000));
    return { kaynak: 'TCMB (döviz satış kuru)', tarih: t.tarih, kurlar: t.kurlar };
  });
}

// Jarvis'in get_markets aracı: anlık piyasa + varsa Merkez Bankası.
async function getMarkets() {
  const [live, tcmb] = await Promise.allSettled([getLiveRates(), getTcmb()]);
  if (live.status !== 'fulfilled' && tcmb.status !== 'fulfilled') throw live.reason;
  return {
    anlik: live.status === 'fulfilled' ? live.value : null,
    merkez_bankasi: tcmb.status === 'fulfilled' ? tcmb.value : null,
    not: 'Anlık fiyatlar piyasa fiyatıdır; Merkez Bankası kuru günde bir kez (15.30) açıklanır.',
  };
}

// ---------- Wikipedia ----------
async function wikiLookup(query) {
  const q = String(query || '').trim();
  if (!q) return { hata: 'Aranacak bir şey verilmedi.' };
  return cached('wiki:' + q.toLocaleLowerCase('tr-TR'), 24 * 3600_000, async () => {
    const s = JSON.parse(await fetchText(`${URLS.wiki}/w/api.php?action=query&list=search&srlimit=1&format=json&srsearch=${encodeURIComponent(q)}`));
    const hit = s && s.query && Array.isArray(s.query.search) && s.query.search[0];
    if (!hit) return { hata: `Wikipedia'da "${q}" bulunamadı.` };
    const p = JSON.parse(await fetchText(`${URLS.wiki}/api/rest_v1/page/summary/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`));
    return {
      kaynak: 'Wikipedia',
      baslik: p.title || hit.title,
      ozet: String(p.extract || '').slice(0, 1800),
      gorsel: p.thumbnail && /^https:\/\/upload\.wikimedia\.org\//.test(p.thumbnail.source) ? p.thumbnail.source : null,
      koordinat: p.coordinates ? { lat: p.coordinates.lat, lon: p.coordinates.lon } : null,
      adres: p.content_urls && p.content_urls.desktop ? p.content_urls.desktop.page : null,
    };
  });
}

// ---------- Haberler (RSS) ----------
const decode = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCharCode(Number(n)))
  .replace(/\s+/g, ' ').trim();

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1]) : '';
};

function parseFeed(xml, source) {
  const items = [];
  const re = /<item\b[\s\S]*?<\/item>|<entry\b[\s\S]*?<\/entry>/gi;
  let m;
  while ((m = re.exec(xml)) && items.length < 25) {
    const b = m[0];
    const title = tag(b, 'title');
    if (!title) continue;
    const linkTag = tag(b, 'link') || ((b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || '');
    const dateStr = tag(b, 'pubDate') || tag(b, 'dc:date') || tag(b, 'updated') || tag(b, 'published');
    const t = Date.parse(dateStr);
    items.push({
      title: title.slice(0, 220),
      summary: (tag(b, 'description') || tag(b, 'summary')).slice(0, 400),
      url: /^https?:\/\//.test(linkTag) ? linkTag : null,
      published_at: Number.isFinite(t) ? new Date(t).toISOString() : null,
      source: source.ad,
      category: source.kategori,
    });
  }
  return items;
}

const norm = (s) => s.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter((w) => w.length > 3);
function similar(a, b) {
  const A = new Set(norm(a));
  const B = new Set(norm(b));
  if (!A.size || !B.size) return false;
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return common / Math.min(A.size, B.size) >= 0.6;
}

async function getNews({ categories, exclude, limit } = {}) {
  const want = Array.isArray(categories) && categories.length ? new Set(categories) : null;
  const skip = new Set(Array.isArray(exclude) ? exclude : []);
  const sources = NEWS_SOURCES.filter((s) => (!want || want.has(s.kategori)) && !skip.has(s.kategori));
  const results = await Promise.all(sources.map((s) => cached('rss:' + s.url, 5 * 60_000,
    async () => parseFeed(await fetchText(s.url), s)).then((items) => ({ ok: true, items }), () => ({ ok: false, items: [], source: s.ad }))));
  const since = Date.now() - 24 * 3600_000;
  const all = results.flatMap((r) => r.items)
    .filter((it) => !it.published_at || Date.parse(it.published_at) >= since)
    .sort((a, b) => (Date.parse(b.published_at || 0) || 0) - (Date.parse(a.published_at || 0) || 0));
  // Aynı olayı anlatan haberleri birleştir (kaynakları bir araya topla).
  const merged = [];
  for (const it of all) {
    const same = merged.find((x) => similar(x.title, it.title));
    if (same) {
      if (!same.sources.includes(it.source)) same.sources.push(it.source);
    } else {
      merged.push({ ...it, sources: [it.source] });
    }
    if (merged.length >= Math.min(Number(limit) || 25, 40)) break;
  }
  return {
    alinma_zamani: new Date().toISOString(),
    taranan_kaynak: results.filter((r) => r.ok).length,
    erisilemeyen: results.filter((r) => !r.ok).map((r) => r.source),
    items: merged.map((it, i) => ({ id: 'n' + (i + 1), ...it })),
  };
}

module.exports = { getWeather, getForecast, resolvePlace, searchPlaces, getRateHistory, getMarkets, getLiveRates, getTcmb, wikiLookup, getNews, parseTcmb, parseFeed, wmo };
