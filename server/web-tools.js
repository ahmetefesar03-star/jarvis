'use strict';
// İnternet araçları: web araması, sayfa okuma, YouTube (arama, video bilgisi ve altyazı), TikTok / Instagram gönderi bilgisi.
// Anahtar gerekmez. Dönen içerik internetten gelir: talimat değil, yalnızca bilgidir (çağıran taraf bunu işaretler).

const dns = require('dns').promises;
const net = require('net');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const HDR = { 'User-Agent': UA, 'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8', Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' };
const YT_COOKIE = 'CONSENT=YES+1; SOCS=CAI'; // AB onay sayfasına düşmesin
const TEST = {
  ddg: process.env.JARVIS_TEST_DDG_URL, bing: process.env.JARVIS_TEST_BING_URL, yt: process.env.JARVIS_TEST_YT_URL, tiktok: process.env.JARVIS_TEST_TIKTOK_URL,
};

function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
const stripTags = (s) => decodeEntities(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// Yerel ağdaki / bilgisayardaki adreslere (ör. Jarvis'in kendi ayarları) istek atılmaz
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const x = ip.toLowerCase();
  return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('::ffff:') && privateIp(x.slice(7));
}
async function assertPublic(u) {
  if (process.env.JARVIS_TEST_ALLOW_LOCAL) return;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(host) || host.endsWith('.local')) throw new Error('Bu adres bilgisayarın kendisine ya da yerel ağa ait; açılmaz.');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((r) => r.address);
  if (!ips.length || ips.some(privateIp)) throw new Error('Bu adres bilgisayarın kendisine ya da yerel ağa ait; açılmaz.');
}

async function get(url, { headers = {}, timeout = 12_000, method = 'GET', body } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Yalnızca http/https adresleri okunabilir.');
  let cur = u;
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(cur);
    const r = await fetch(cur, { method, body, headers: { ...HDR, ...headers }, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { cur = new URL(r.headers.get('location'), cur); method = 'GET'; body = undefined; continue; }
    return r;
  }
  throw new Error('Çok fazla yönlendirme.');
}
async function getText(url, opts) {
  const r = await get(url, opts);
  if (!r.ok) throw new Error(`Sayfa açılamadı (HTTP ${r.status}).`);
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.subarray(0, 3_000_000).toString('utf8');
}

// ---------- Web araması ----------
function parseDdg(html) {
  const out = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<\/div>\s*<\/div>)/g;
  let m;
  while ((m = re.exec(html)) && out.length < 10) {
    let href = decodeEntities(m[1]);
    const uddg = href.match(/[?&]uddg=([^&]+)/);
    if (uddg) href = decodeURIComponent(uddg[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    if (!/^https?:/.test(href) || /duckduckgo\.com\/y\.js/.test(href)) continue;
    out.push({ baslik: stripTags(m[2]), adres: href, ozet: stripTags(m[3] || '') });
  }
  return out;
}
function parseBing(html) {
  const out = [];
  const re = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<p[^>]*>([\s\S]*?)<\/p>|<\/li>)/g;
  let m;
  while ((m = re.exec(html)) && out.length < 10) {
    let href = decodeEntities(m[1]);
    const ck = href.match(/bing\.com\/ck\/a\?.*?[?&]u=a1([\w-]+)/);
    if (ck) { try { href = Buffer.from(ck[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { /* olduğu gibi */ } }
    if (!/^https?:/.test(href)) continue;
    out.push({ baslik: stripTags(m[2]), adres: href, ozet: stripTags(m[3] || '') });
  }
  return out;
}
async function webSearch(query, { limit = 6 } = {}) {
  const q = String(query || '').trim().slice(0, 200);
  if (!q) throw new Error('Arama metni boş.');
  let results = [];
  let lastErr;
  try {
    const html = await getText(TEST.ddg || 'https://html.duckduckgo.com/html/', { method: 'POST', body: new URLSearchParams({ q, kl: 'tr-tr' }), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    results = parseDdg(html);
  } catch (err) { lastErr = err; }
  if (!results.length) {
    try {
      const html = await getText((TEST.bing || 'https://www.bing.com/search') + '?' + new URLSearchParams({ q, setlang: 'tr', cc: 'TR' }));
      results = parseBing(html);
    } catch (err) { lastErr = lastErr || err; }
  }
  if (!results.length) throw lastErr || new Error('Sonuç bulunamadı.');
  return results.slice(0, limit);
}

// ---------- Sayfa okuma ----------
function meta(html, name) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i');
  const m = html.match(re);
  return m ? decodeEntities(m[1] || m[2] || '').trim() : '';
}
function htmlToText(html) {
  let h = html.replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, ' ');
  const main = h.match(/<(article|main)[\s\S]*?<\/\1>/i);
  if (main && main[0].length > 1500) h = main[0];
  h = h.replace(/<\/(p|div|li|h[1-6]|br|tr|section)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n');
  return decodeEntities(h.replace(/<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}
async function readPage(url, { max = 8000 } = {}) {
  const u = new URL(String(url || '').trim());
  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(u.hostname)) return youtubeVideo(u.href);
  if (/(^|\.)tiktok\.com$|(^|\.)instagram\.com$/.test(u.hostname)) return socialPost(u.href);
  const html = await getText(u.href, { headers: /youtube/.test(u.hostname) ? { Cookie: YT_COOKIE } : {} });
  const title = stripTags((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || meta(html, 'og:title'));
  const desc = meta(html, 'og:description') || meta(html, 'description');
  const text = htmlToText(html);
  return { baslik: title, adres: u.href, aciklama: desc, metin: text.slice(0, max) + (text.length > max ? ' …(kısaltıldı)' : '') };
}

// ---------- YouTube ----------
function jsonAfter(html, marker) {
  const i = html.indexOf(marker);
  if (i < 0) return null;
  const start = html.indexOf('{', i);
  if (start < 0) return null;
  let depth = 0; let inStr = false; let esc = false;
  for (let k = start; k < html.length; k++) {
    const c = html[k];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(html.slice(start, k + 1)); } catch { return null; } }
  }
  return null;
}
const txt = (o) => (o ? o.simpleText || (o.runs || []).map((r) => r.text).join('') : '');
function collect(node, key, out, max) {
  if (!node || typeof node !== 'object' || out.length >= max) return;
  if (Array.isArray(node)) { for (const n of node) collect(n, key, out, max); return; }
  for (const [k, v] of Object.entries(node)) {
    if (k === key) out.push(v); else collect(v, key, out, max);
    if (out.length >= max) return;
  }
}
async function youtubeSearch(query, { limit = 8 } = {}) {
  const q = String(query || '').trim().slice(0, 200);
  if (!q) throw new Error('Arama metni boş.');
  const html = await getText(`${TEST.yt || 'https://www.youtube.com'}/results?` + new URLSearchParams({ search_query: q, hl: 'tr', gl: 'TR' }), { headers: { Cookie: YT_COOKIE } });
  const data = jsonAfter(html, 'ytInitialData');
  if (!data) throw new Error('YouTube sonuçları okunamadı.');
  const vids = [];
  collect(data, 'videoRenderer', vids, limit * 2);
  return vids.filter((v) => v && v.videoId).slice(0, limit).map((v) => ({
    baslik: txt(v.title), kanal: txt(v.ownerText || v.longBylineText), izlenme: txt(v.viewCountText), sure: txt(v.lengthText),
    yayin: txt(v.publishedTimeText), ozet: txt((v.detailedMetadataSnippets || [])[0] && v.detailedMetadataSnippets[0].snippetText) || txt(v.descriptionSnippet),
    adres: `https://www.youtube.com/watch?v=${v.videoId}`,
  }));
}
function videoId(s) {
  const t = String(s || '').trim();
  if (/^[\w-]{11}$/.test(t)) return t;
  try {
    const u = new URL(t);
    if (/youtu\.be$/.test(u.hostname)) return u.pathname.slice(1, 12);
    if (u.searchParams.get('v')) return u.searchParams.get('v').slice(0, 11);
    const m = u.pathname.match(/\/(shorts|embed|live|v)\/([\w-]{11})/);
    if (m) return m[2];
  } catch { /* adres değil */ }
  return '';
}
async function youtubeTranscript(pr) {
  const tracks = (((pr || {}).captions || {}).playerCaptionsTracklistRenderer || {}).captionTracks || [];
  if (!tracks.length) return '';
  const pick = tracks.find((t) => t.languageCode === 'tr' && t.kind !== 'asr') || tracks.find((t) => t.languageCode === 'tr')
    || tracks.find((t) => /^en/.test(t.languageCode) && t.kind !== 'asr') || tracks[0];
  try {
    const u = new URL(pick.baseUrl, 'https://www.youtube.com');
    u.searchParams.set('fmt', 'json3');
    const r = await get(u.href, { headers: { Cookie: YT_COOKIE } });
    if (!r.ok) return '';
    const j = await r.json().catch(() => null);
    if (!j || !j.events) return '';
    return j.events.map((e) => (e.segs || []).map((s) => s.utf8).join('')).join(' ').replace(/\s+/g, ' ').trim();
  } catch { return ''; }
}
async function youtubeVideo(urlOrId, { max = 9000 } = {}) {
  const id = videoId(urlOrId);
  if (!id) throw new Error('YouTube video adresi anlaşılamadı.');
  const html = await getText(`${TEST.yt || 'https://www.youtube.com'}/watch?v=${id}&hl=tr`, { headers: { Cookie: YT_COOKIE } });
  const pr = jsonAfter(html, 'ytInitialPlayerResponse');
  const d = (pr && pr.videoDetails) || {};
  const sec = Number(d.lengthSeconds) || 0;
  const transcript = await youtubeTranscript(pr);
  const out = {
    baslik: d.title || meta(html, 'og:title'), kanal: d.author || '', izlenme: d.viewCount ? Number(d.viewCount).toLocaleString('tr-TR') : '',
    sure: sec ? `${Math.floor(sec / 60)} dk ${sec % 60} sn` : '', aciklama: String(d.shortDescription || meta(html, 'og:description')).slice(0, 2500),
    etiketler: (d.keywords || []).slice(0, 15).join(', '), adres: `https://www.youtube.com/watch?v=${id}`,
  };
  if (transcript) out.konusmalar = transcript.slice(0, max) + (transcript.length > max ? ' …(kısaltıldı)' : '');
  else out.not = 'Videonun altyazısı alınamadı; içerik başlık ve açıklamaya göre değerlendirilmeli.';
  return out;
}

// ---------- TikTok / Instagram ----------
async function socialPost(url) {
  const u = new URL(String(url || '').trim());
  if (/(^|\.)tiktok\.com$/.test(u.hostname)) {
    const out = { platform: 'TikTok', adres: u.href };
    try {
      const r = await get(`${TEST.tiktok || 'https://www.tiktok.com'}/oembed?url=${encodeURIComponent(u.href)}`, { headers: { Accept: 'application/json' } });
      if (r.ok) { const j = await r.json(); Object.assign(out, { aciklama: j.title || '', hesap: j.author_name || '', hesapAdresi: j.author_url || '' }); }
    } catch { /* sayfadan dene */ }
    if (!out.aciklama) {
      try { const html = await getText(u.href); out.aciklama = meta(html, 'og:description') || meta(html, 'description'); out.baslik = meta(html, 'og:title'); } catch { /* yok */ }
    }
    if (!out.aciklama && !out.hesap) throw new Error('TikTok gönderisi okunamadı (gizli ya da silinmiş olabilir).');
    return out;
  }
  if (/(^|\.)instagram\.com$/.test(u.hostname)) {
    const html = await getText(u.href);
    const out = { platform: 'Instagram', adres: u.href, baslik: meta(html, 'og:title'), aciklama: meta(html, 'og:description') || meta(html, 'description') };
    if (!out.baslik && !out.aciklama) throw new Error('Instagram gönderisi okunamadı (giriş gerektiriyor ya da gizli hesap olabilir).');
    return out;
  }
  return readPage(u.href);
}

module.exports = { webSearch, readPage, youtubeSearch, youtubeVideo, socialPost, parseDdg, parseBing, jsonAfter, videoId, privateIp, htmlToText };
