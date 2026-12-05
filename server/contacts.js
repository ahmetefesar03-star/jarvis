'use strict';

// JARVIS rehberi: kişiler yalnızca bu bilgisayarda (kullanıcı klasöründe kisiler.json) saklanır.
// Telefondaki rehber Google Kişiler'den .vcf olarak dışa aktarılıp içe aktarılabilir.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let FILE = null;
const MAX = 5000;

function setContactsFile(file) { FILE = file; }

function load() {
  if (!FILE) return [];
  try {
    const arr = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function save(list) {
  if (!FILE) throw new Error('Rehber dosyası ayarlanmamış.');
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(list.slice(0, MAX), null, 1));
}

const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const cleanPhone = (s) => clean(s, 30).replace(/[^\d+]/g, '');
const norm = (s) => String(s || '').toLocaleLowerCase('tr-TR')
  .replace(/[ıi̇]/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c').trim();

function add({ ad, telefon, eposta, not }) {
  const c = { id: crypto.randomUUID(), ad: clean(ad, 80), telefon: cleanPhone(telefon), eposta: clean(eposta, 120), not: clean(not, 200) };
  if (!c.ad) throw new Error('İsim gerekli.');
  if (!c.telefon && !c.eposta) throw new Error('Telefon ya da e-posta gerekli.');
  const list = load();
  if (list.some((x) => norm(x.ad) === norm(c.ad) && (x.telefon || '') === c.telefon && (x.eposta || '') === c.eposta)) {
    throw new Error(`${c.ad} zaten rehberde kayıtlı.`);
  }
  list.push(c);
  list.sort((a, b) => a.ad.localeCompare(b.ad, 'tr'));
  save(list);
  return c;
}

function remove(id) {
  const list = load();
  const next = list.filter((c) => c.id !== id);
  save(next);
  return list.length - next.length;
}

// vCard (.vcf) içe aktarma: FN/N, TEL, EMAIL alanları. Aynı isim+telefon tekrar eklenmez.
function unfold(text) { return String(text || '').replace(/\r\n/g, '\n').replace(/\n[ \t]/g, ''); }
function decodeValue(line) {
  const i = line.indexOf(':');
  let v = i >= 0 ? line.slice(i + 1) : '';
  if (/ENCODING=QUOTED-PRINTABLE/i.test(line.slice(0, i))) {
    v = Buffer.from(v.replace(/=\n/g, '').replace(/=([0-9A-F]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8');
  }
  return v.replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/gi, ' ').trim();
}
function importVcf(text) {
  const cards = unfold(text).split(/BEGIN:VCARD/i).slice(1);
  const list = load();
  const seen = new Set(list.map((c) => `${norm(c.ad)}|${c.telefon}`));
  let added = 0;
  for (const card of cards) {
    const lines = card.split('\n');
    let fn = '';
    let n = '';
    const tels = [];
    const mails = [];
    for (const l of lines) {
      const key = l.split(/[:;]/)[0].toUpperCase().replace(/^ITEM\d+\./, '');
      if (key === 'FN') fn = decodeValue(l);
      else if (key === 'N') n = decodeValue(l).split(';').filter(Boolean).reverse().join(' ');
      else if (key === 'TEL') tels.push(cleanPhone(decodeValue(l)));
      else if (key === 'EMAIL') mails.push(clean(decodeValue(l), 120));
    }
    const ad = clean(fn || n, 80);
    const telefon = tels.find(Boolean) || '';
    const eposta = mails.find(Boolean) || '';
    if (!ad || (!telefon && !eposta)) continue;
    const k = `${norm(ad)}|${telefon}`;
    if (seen.has(k)) continue;
    seen.add(k);
    list.push({ id: crypto.randomUUID(), ad, telefon, eposta, not: '' });
    added++;
    if (list.length >= MAX) break;
  }
  list.sort((a, b) => a.ad.localeCompare(b.ad, 'tr'));
  save(list);
  return { eklenen: added, toplam: list.length };
}

// İsimle arama: tam eşleşme, sonra baş harf, sonra içinde geçen.
function search(query, limit = 5) {
  const q = norm(query);
  if (!q) return [];
  const score = (c) => {
    const a = norm(c.ad);
    if (a === q) return 3;
    if (a.startsWith(q) || a.split(/\s+/).some((w) => w.startsWith(q))) return 2;
    return a.includes(q) ? 1 : 0;
  };
  return load().map((c) => [score(c), c]).filter(([s]) => s > 0).sort((x, y) => y[0] - x[0]).slice(0, limit).map(([, c]) => c);
}

// WhatsApp için uluslararası biçim (Türkiye varsayılan): 0532... → 90532...
function intlPhone(p) {
  let d = String(p || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) return d.slice(1);
  if (d.startsWith('00')) return d.slice(2);
  if (d.startsWith('0')) return '90' + d.slice(1);
  if (d.length === 10 && d.startsWith('5')) return '90' + d;
  return d;
}

module.exports = { setContactsFile, load, add, remove, importVcf, search, intlPhone };
