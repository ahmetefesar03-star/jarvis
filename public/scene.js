// Sahne görselleri: Jarvis konuşurken o cümleye ait kart ekranda canlanır.
// Tüm metinler textContent ile yazılır (sunucudan/modelden gelen veri asla HTML olarak eklenmez).

const SVG_NS = 'http://www.w3.org/2000/svg';
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== '') e.textContent = String(text);
  return e;
};
const svg = (tag, attrs = {}) => {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

function icon(name, cls = 'sc-icon') {
  const i = document.createElement('i');
  i.setAttribute('data-lucide', name || 'sparkles');
  i.className = cls;
  return i;
}
function hydrateIcons(root) {
  if (window.lucide && window.lucide.createIcons) {
    try { window.lucide.createIcons({ icons: window.lucide.icons, root }); } catch { /* ikon yoksa boş kalır */ }
  }
}

const fmt = (n) => {
  const abs = Math.abs(n);
  const digits = abs >= 1000 ? 0 : abs >= 100 ? 1 : abs >= 10 ? 2 : 4;
  return Number(n).toLocaleString('tr-TR', { maximumFractionDigits: digits });
};
const reduced = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- Türkiye haritası (şematik) ----------
const TR_OUTLINE = [
  [41.24, 29.12], [41.18, 29.6], [41.1, 30.7], [41.28, 31.42], [41.45, 31.8], [41.75, 32.4], [41.92, 33.0], [41.98, 33.76],
  [42.03, 35.15], [41.7, 35.9], [41.3, 36.33], [41.13, 37.28], [40.98, 37.88], [40.92, 38.39], [41.0, 39.72], [41.02, 40.52],
  [41.4, 41.43], [41.52, 41.55], [41.2, 42.5], [41.1, 43.2], [40.6, 43.6], [40.1, 43.7], [39.75, 44.3], [39.4, 44.8],
  [39.0, 44.25], [38.3, 44.3], [37.7, 44.6], [37.2, 44.8], [37.1, 43.4], [37.3, 42.4], [37.1, 41.2], [36.8, 40.0],
  [36.65, 38.5], [36.6, 37.6], [36.8, 36.7], [36.2, 36.6], [35.85, 35.95], [36.2, 35.8], [36.6, 36.2], [36.75, 35.6],
  [36.7, 34.9], [36.8, 34.6], [36.2, 33.7], [36.05, 32.8], [36.5, 32.0], [36.85, 31.0], [36.9, 30.6], [36.3, 30.5],
  [36.2, 29.6], [36.6, 29.1], [36.8, 28.3], [36.7, 27.6], [37.03, 27.4], [37.3, 27.25], [37.85, 27.25], [38.3, 26.3],
  [38.7, 26.75], [39.07, 26.9], [39.3, 26.7], [39.6, 26.95], [39.48, 26.07], [40.15, 26.4], [40.05, 26.2], [40.45, 26.6],
  [40.6, 26.8], [40.72, 26.05], [41.3, 26.3], [41.72, 26.36], [41.95, 26.55], [42.0, 27.5], [41.98, 28.0], [41.6, 28.1],
  [41.25, 28.9],
];
const MARMARA = [[40.95, 27.5], [40.98, 28.6], [40.85, 29.2], [40.72, 29.9], [40.42, 29.05], [40.36, 27.8], [40.42, 27.2], [40.62, 27.0]];
const MAP_W = 600;
const MAP_H = 260;
const project = ([lat, lon]) => [((lon - 25.6) / (45.2 - 25.6)) * MAP_W, ((42.4 - lat) / (42.4 - 35.6)) * MAP_H];
const pathOf = (pts) => 'M' + pts.map((p) => project(p).map((n) => n.toFixed(1)).join(',')).join('L') + 'Z';

// ---------- Görsel tipleri ----------
const RENDER = {
  ikon(v) {
    const c = el('div', 'sc sc-ikon');
    c.append(icon(v.ikon, 'sc-icon sc-icon-big'));
    c.append(el('div', 'sc-title', v.baslik));
    if (v.alt) c.append(el('div', 'sc-sub', v.alt));
    return c;
  },

  kart(v) {
    const c = el('div', 'sc sc-kart');
    if (v.baslik) c.append(el('div', 'sc-title', v.baslik));
    const ul = el('ul', 'sc-rows');
    v.maddeler.forEach((m, i) => {
      const li = el('li', 'sc-row');
      li.style.animationDelay = `${0.12 * i}s`;
      li.append(icon(m.ikon), el('span', '', m.metin));
      ul.append(li);
    });
    c.append(ul);
    return c;
  },

  liste(v, numbered) {
    const c = el('div', 'sc sc-liste');
    if (v.baslik) c.append(el('div', 'sc-title', v.baslik));
    const list = el(numbered ? 'ol' : 'ul', 'sc-list');
    v.maddeler.forEach((m, i) => {
      const li = el('li', '', m);
      li.style.animationDelay = `${0.12 * i}s`;
      list.append(li);
    });
    c.append(list);
    return c;
  },

  adimlar(v) { return RENDER.liste(v, true); },

  baslik(v) {
    const c = el('div', 'sc sc-baslik');
    if (v.kategori) c.append(el('div', 'sc-eyebrow', v.kategori));
    c.append(icon('newspaper'), el('div', 'sc-headline', v.metin));
    if (v.kaynaklar && v.kaynaklar.length) c.append(el('div', 'sc-source', v.kaynaklar.join(' · ')));
    return c;
  },

  sayi(v) {
    const c = el('div', 'sc sc-sayi');
    c.append(el('div', 'sc-eyebrow', v.etiket));
    const row = el('div', 'sc-num-row');
    const num = el('span', 'sc-num', fmt(0));
    row.append(num);
    if (v.birim) row.append(el('span', 'sc-unit', v.birim));
    if (v.yon) row.append(icon(v.yon === 'yukari' ? 'trending-up' : v.yon === 'asagi' ? 'trending-down' : 'info', `sc-icon sc-dir sc-dir-${v.yon}`));
    c.append(row);
    if (v.kaynak) c.append(el('div', 'sc-source', 'Kaynak: ' + v.kaynak));
    // Sayarak belirme
    const target = v.deger;
    if (reduced()) num.textContent = fmt(target);
    else {
      const t0 = performance.now();
      const step = (t) => {
        const k = Math.min(1, (t - t0) / 900);
        const e = 1 - Math.pow(1 - k, 3);
        num.textContent = fmt(target * e);
        if (k < 1) requestAnimationFrame(step); else num.textContent = fmt(target);
      };
      requestAnimationFrame(step);
    }
    return c;
  },

  grafik(v) {
    const c = el('div', 'sc sc-grafik');
    if (v.baslik) c.append(el('div', 'sc-eyebrow', v.baslik));
    const W = 360; const H = 150; const P = 24;
    const vals = v.seri.map((p) => p.deger);
    const min = Math.min(...vals); const max = Math.max(...vals);
    const span = max - min || Math.abs(max) || 1;
    const x = (i) => P + (i * (W - 2 * P)) / (v.seri.length - 1);
    const y = (d) => H - P - ((d - min) / span) * (H - 2 * P);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H + 18}`, class: 'sc-chart', role: 'img', 'aria-label': v.baslik || 'grafik' });
    for (let g = 0; g <= 2; g++) {
      const gy = P + (g * (H - 2 * P)) / 2;
      s.append(svg('line', { x1: P, x2: W - P, y1: gy, y2: gy, class: 'sc-grid' }));
    }
    const pts = v.seri.map((p, i) => `${x(i).toFixed(1)},${y(p.deger).toFixed(1)}`).join(' ');
    s.append(svg('polygon', { points: `${x(0)},${H - P} ${pts} ${x(v.seri.length - 1)},${H - P}`, class: 'sc-area' }));
    const line = svg('polyline', { points: pts, class: 'sc-line', fill: 'none' });
    s.append(line);
    v.seri.forEach((p, i) => {
      const last = i === v.seri.length - 1;
      s.append(svg('circle', { cx: x(i), cy: y(p.deger), r: last ? 4.5 : 2.5, class: last ? 'sc-dot sc-dot-last' : 'sc-dot' }));
      const lab = svg('text', { x: x(i), y: H + 12, class: 'sc-axis', 'text-anchor': 'middle' });
      lab.textContent = p.etiket;
      s.append(lab);
    });
    const lastP = v.seri[v.seri.length - 1];
    const val = svg('text', { x: x(v.seri.length - 1), y: y(lastP.deger) - 10, class: 'sc-val', 'text-anchor': 'end' });
    val.textContent = fmt(lastP.deger) + (v.birim ? ' ' + v.birim : '');
    s.append(val);
    c.append(s);
    if (v.kaynak) c.append(el('div', 'sc-source', 'Kaynak: ' + v.kaynak));
    // Çizgi soldan sağa çizilir
    requestAnimationFrame(() => {
      try {
        const len = line.getTotalLength();
        line.style.strokeDasharray = String(len);
        line.style.strokeDashoffset = reduced() ? '0' : String(len);
        requestAnimationFrame(() => { line.style.transition = 'stroke-dashoffset 1.1s ease-out'; line.style.strokeDashoffset = '0'; });
      } catch { /* yok say */ }
    });
    return c;
  },

  harita(v) {
    const c = el('div', 'sc sc-harita');
    if (v.etiket) c.append(el('div', 'sc-eyebrow', v.etiket));
    const s = svg('svg', { viewBox: `0 0 ${MAP_W} ${MAP_H}`, class: 'sc-map', role: 'img', 'aria-label': 'Türkiye haritası' });
    s.append(svg('path', { d: pathOf(TR_OUTLINE), class: 'sc-land' }));
    s.append(svg('path', { d: pathOf(MARMARA), class: 'sc-sea' }));
    v.noktalar.forEach((n, i) => {
      const [px, py] = project([n.lat, n.lon]);
      const g = svg('g', { class: 'sc-pin' });
      g.style.animationDelay = `${0.2 * i}s`;
      g.append(svg('circle', { cx: px, cy: py, r: 14, class: 'sc-pulse' }));
      g.append(svg('circle', { cx: px, cy: py, r: 5, class: 'sc-pin-dot' }));
      const t = svg('text', { x: px, y: py - 12, class: 'sc-pin-label', 'text-anchor': 'middle' });
      t.textContent = n.ad;
      g.append(t);
      s.append(g);
    });
    c.append(s);
    return c;
  },

  kisi_yer(v) {
    const c = el('div', 'sc sc-kisi');
    if (v.gorsel) {
      const img = el('img', 'sc-photo');
      img.alt = v.baslik;
      img.referrerPolicy = 'no-referrer';
      img.src = v.gorsel;
      img.onerror = () => img.remove();
      c.append(img);
    }
    const body = el('div', 'sc-kisi-body');
    body.append(el('div', 'sc-title', v.baslik), el('div', 'sc-sub', v.ozet), el('div', 'sc-source', 'Kaynak: Wikipedia'));
    c.append(body);
    return c;
  },
};

export class SceneView {
  constructor(container) {
    this.root = container;
    this.onChange = null; // görünür olup olmadığı değişince
  }

  get visible() {
    return this.root.classList.contains('show');
  }

  show(v) {
    const render = RENDER[v && v.tip];
    if (!render) return;
    const card = render(v);
    this.root.replaceChildren(card);
    hydrateIcons(card);
    this.root.classList.remove('show');
    void this.root.offsetWidth; // animasyonu yeniden başlat
    this.root.classList.add('show');
    if (this.onChange) this.onChange(true);
  }

  clear() {
    if (!this.visible) return;
    this.root.classList.remove('show');
    if (this.onChange) this.onChange(false);
  }
}

// Sağ sütundaki küçük harita: kullanıcının şehri işaretli Türkiye.
export function drawHomeMap(svgEl, lat, lon, name) {
  svgEl.replaceChildren();
  const land = svg('path', { d: pathOf(TR_OUTLINE), class: 'land' });
  const sea = svg('path', { d: pathOf(MARMARA), class: 'sea' });
  svgEl.append(land, sea);
  if (!(lat > 35 && lat < 43 && lon > 25 && lon < 46)) return; // Türkiye dışı
  const [x, y] = project([lat, lon]);
  svgEl.append(svg('circle', { cx: x, cy: y, r: 16, class: 'pulse' }), svg('circle', { cx: x, cy: y, r: 5, class: 'pin' }));
  const t = svg('text', { x, y: y - 14, class: 'pin-label', 'text-anchor': 'middle' });
  t.textContent = name;
  svgEl.append(t);
}
