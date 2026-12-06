// El hareketleriyle kontrol (MediaPipe el takibi, tamamen bu bilgisayarda çalışır).
//
//  ☝️ İşaret parmağı      → imleç
//  🤏 Başparmak + işaret   → tıkla (basılı tutup gezdirirsen sürükle)
//  ✌️ İki parmak yukarı/aşağı → kaydır
//  ✋ Elini hızla sağa/sola → sayfa çevir (sonraki / önceki)
//  ✋ Elini hızla yukarı/aşağı → sayfa yukarı / aşağı
//  ✋ Açık el yarım sn sabit → Jarvis dinlesin
//  ✊ Yumruk                → Jarvis sussun
//  👍 Başparmak yukarı      → onayla · yoksa oynat/duraklat
//  👎 Başparmak aşağı       → vazgeç · yoksa Esc
//  🤟 İşaret + serçe        → Jarvis ekrana baksın
//  🤙 Başparmak + serçe     → sonraki şarkı
//  🖖 Üç parmak yukarı/aşağı → sesi aç / kıs
//  🙌 İki açık el yarım sn  → holografik kontrol paneli (işaret parmağıyla seç, 🤏 ile bas, iki yumruk kapatır)

export const PANEL_ITEMS = [
  { id: 'vol_up', i: '🔊', t: 'SES +' }, { id: 'vol_down', i: '🔉', t: 'SES −' },
  { id: 'play', i: '⏯', t: 'OYNAT' }, { id: 'next', i: '⏭', t: 'SONRAKİ' },
  { id: 'look', i: '👁', t: 'EKRANA BAK' }, { id: 'cam', i: '📷', t: 'KAMERA' },
  { id: 'map', i: '🗺', t: 'HARİTA' }, { id: 'weather', i: '⛅', t: 'HAVA' },
  { id: 'news', i: '📰', t: 'HABERLER' }, { id: 'full', i: '⛶', t: 'TAM EKRAN' },
  { id: 'desk', i: '🖥', t: 'MASAÜSTÜ' }, { id: 'listen', i: '🎤', t: 'DİNLE' },
];
const REPEAT = new Set(['vol_up', 'vol_down']);

const TIP = [4, 8, 12, 16, 20];
const PIP = [3, 6, 10, 14, 18];
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export class GestureControl {
  constructor({ openCamera, onAction, onStatus }) {
    this.openCamera = openCamera; // () => Promise<MediaStream>
    this.onAction = onAction;     // (name, data) => void
    this.onStatus = onStatus;     // (text) => void
    this.mode = 'jarvis';         // 'jarvis': Jarvis penceresinde imleç · 'pc': bilgisayarın faresi
    this.running = false;
    this.landmarker = null;
    this.video = null;
    this.stream = null;
    this.cursor = { x: 0.5, y: 0.5, ok: false };
    this.pinch = false;
    this.pinchAt = 0;
    this.dragging = false;
    this.hist = [];
    this.lastSwipe = 0;
    this.poseSince = 0;
    this.pose = '';
    this.poseFired = false;
    this.scrollY = null;
    this.lastSeen = 0;
    this.overlay = null;
    this.timer = 0;
    this.lastVideoTime = -1;
    this.panel = null;      // açık holografik panel
    this.duoSince = 0;      // iki açık el ne zamandır görünüyor
    this.duoFist = 0;
    this.noHandSince = 0;
  }

  async _load() {
    if (this.landmarker) return;
    this.onStatus('✋ El takibi yükleniyor…');
    const { FilesetResolver, HandLandmarker } = await import('/vendor/mediapipe/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: '/vendor/hand_landmarker.task', delegate },
      runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.4,
    });
    try {
      this.landmarker = await HandLandmarker.createFromOptions(files, opts('GPU'));
    } catch {
      this.landmarker = await HandLandmarker.createFromOptions(files, opts('CPU')); // ekran kartı kullanılamazsa
    }
  }

  async start() {
    if (this.running) return;
    await this._load();
    this.stream = await this.openCamera();
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    await v.play();
    this.video = v;
    this._makeOverlay();
    this.running = true;
    // Pencere arkada kalsa da çalışsın diye zamanlayıcıyla (≈30 kare/sn)
    this.timer = setInterval(() => this._tick(), 16); // yeni kare gelir gelmez işlenir
    this.onStatus('');
  }

  stop() {
    this.running = false;
    clearInterval(this.timer);
    if (this.dragging) { this.onAction('up'); this.dragging = false; }
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video = null;
    this._closePanel(true);
    if (this.overlay) { this.overlay.root.remove(); this.overlay = null; }
  }

  _makeOverlay() {
    const root = document.createElement('div');
    root.className = 'gesture-layer';
    const ar = document.createElement('canvas');
    ar.className = 'gesture-ar';
    const mini = document.createElement('canvas');
    mini.className = 'gesture-mini';
    mini.width = 220; mini.height = 165;
    const cur = document.createElement('div');
    cur.className = 'gesture-cursor';
    cur.hidden = true;
    const hint = document.createElement('div');
    hint.className = 'gesture-hint';
    root.append(ar, mini, cur, hint);
    document.body.appendChild(root);
    this.overlay = { root, mini, cur, hint, ctx: mini.getContext('2d'), ar, actx: ar.getContext('2d') };
  }

  _flash(text) {
    if (!this.overlay) return;
    const h = this.overlay.hint;
    h.textContent = text;
    h.classList.remove('show');
    void h.offsetWidth;
    h.classList.add('show');
  }

  _tick() {
    const v = this.video;
    if (!this.running || !v || v.readyState < 2 || v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    let res;
    try { res = this.landmarker.detectForVideo(v, performance.now()); } catch { return; }
    const hands = (res && res.landmarks) || [];
    const lm = hands[0];
    this._drawMini(lm, hands[1]);
    const now = performance.now();
    this._drawAR(hands, now);
    if (this._twoHands(hands, now)) return;
    if (!lm) {
      this.cursor.ok = false;
      if (this.overlay) this.overlay.cur.hidden = true;
      if (this.dragging && now - this.lastSeen > 400) { this.onAction('up'); this.dragging = false; }
      this.pose = '';
      this.hist = [];
      return;
    }
    this.lastSeen = now;
    // Ayna görüntüsü: kullanıcının sağı ekranın sağı olsun
    const P = lm.map((p) => ({ x: 1 - p.x, y: p.y }));
    const size = d2(P[0], P[9]) || 0.1;
    const ext = TIP.map((t, i) => d2(P[t], P[0]) > d2(P[PIP[i]], P[0]) * 1.12);
    const [, iE, mE, rE, pE] = ext;
    const thumbOut = d2(P[4], P[17]) > size * 0.9;
    const pinchD = d2(P[4], P[8]) / size;
    const thumbUp = thumbOut && P[4].y < P[3].y && P[3].y < P[2].y && P[2].y - P[4].y > size * 0.45;
    const thumbDown = thumbOut && P[4].y > P[3].y && P[3].y > P[2].y && P[4].y - P[2].y > size * 0.45;
    let pose = 'other';
    if (iE && mE && rE && pE) pose = 'palm';
    else if (!iE && !mE && !rE && !pE) pose = thumbUp ? 'like' : thumbDown ? 'dislike' : thumbOut ? 'other' : 'fist';
    else if (iE && mE && rE && !pE) pose = 'three';
    else if (iE && !mE && !rE && pE) pose = 'rock';
    else if (!iE && !mE && !rE && pE && thumbOut) pose = 'shaka';
    else if (iE && mE && !rE && !pE) pose = 'two';
    else if (iE && !rE && !pE) pose = 'point';

    // --- Sayfa çevirme: açık elin hızlı hareketi (sağ/sol: sayfa, yukarı/aşağı: sayfa yukarı/aşağı) ---
    const c = P[9];
    this.hist.push({ x: c.x, y: c.y, t: now, pose });
    while (this.hist.length && now - this.hist[0].t > 260) this.hist.shift();
    if (pose === 'palm' && now - this.lastSwipe > 600 && this.hist.length > 3) {
      const h0 = this.hist[0];
      const dx = c.x - h0.x;
      const dy = c.y - h0.y;
      const allPalm = this.hist.every((h) => h.pose === 'palm');
      let dir = '';
      if (allPalm && Math.abs(dx) > 0.15 && Math.abs(dy) < Math.abs(dx) * 0.6) dir = dx > 0 ? 'right' : 'left';
      else if (allPalm && Math.abs(dy) > 0.15 && Math.abs(dx) < Math.abs(dy) * 0.6) dir = dy > 0 ? 'down' : 'up';
      if (dir) {
        this.lastSwipe = now;
        this.poseSince = now;
        this.poseFired = true; // kaydırma "açık el bekleme" sayılmasın
        this._flash({ right: '⟶ Sonraki sayfa', left: '⟵ Önceki sayfa', up: '⇡ Sayfa yukarı', down: '⇣ Sayfa aşağı' }[dir]);
        this.onAction('swipe', { dir });
        return;
      }
    }

    // --- Sabit duruşlar ---
    if (pose !== this.pose) { this.pose = pose; this.poseSince = now; this.poseFired = false; }
    const still = this.hist.length > 2 && Math.hypot(c.x - this.hist[0].x, c.y - this.hist[0].y) < 0.05;
    const held = now - this.poseSince;
    const fire = (name, text) => { this.poseFired = true; this._flash(text); this.onAction(name); };
    if (!this.poseFired) {
      if (pose === 'palm' && still && held > 550) fire('listen', '✋ Dinliyorum');
      else if (pose === 'fist' && held > 400) fire('stop', '✊ Sustum');
      else if (pose === 'like' && held > 350) fire('like', '👍 Tamam');
      else if (pose === 'dislike' && held > 350) fire('dislike', '👎 Vazgeç');
      else if (pose === 'rock' && held > 450) fire('look', '🤟 Ekrana bakıyorum');
      else if (pose === 'shaka' && held > 400) fire('next', '🤙 Sonraki şarkı');
    }

    // --- Üç parmak: ses aç/kıs ---
    if (pose === 'three') {
      const y = P[12].y;
      if (this.volY == null) this.volY = y;
      if (Math.abs(y - this.volY) > 0.035) {
        const up = y < this.volY;
        this.onAction('volume', { up });
        this._flash(up ? '🔊 Ses +' : '🔉 Ses −');
        this.volY = y;
      }
    } else this.volY = null;

    // --- İki parmak: kaydırma ---
    if (pose === 'two') {
      const y = (P[8].y + P[12].y) / 2;
      if (this.scrollY != null) {
        const dy = y - this.scrollY;
        if (Math.abs(dy) > 0.004) this.onAction('scroll', { d: Math.round(-dy * 4000) });
      }
      this.scrollY = y;
    } else this.scrollY = null;

    // --- İmleç ve tıklama ---
    if (pose === 'point' || this.pinch || pinchD < 0.3) {
      // Kameranın orta bölgesi tüm ekrana yayılır (kol yorulmasın)
      const tx = Math.max(0, Math.min(1, (P[8].x - 0.2) / 0.6));
      const ty = Math.max(0, Math.min(1, (P[8].y - 0.15) / 0.55));
      const dist = Math.hypot(tx - this.cursor.x, ty - this.cursor.y);
      const a = Math.min(0.9, 0.3 + dist * 8); // küçük titremeleri yut, büyük hareketi hemen izle
      if (!this.cursor.ok) { this.cursor.x = tx; this.cursor.y = ty; }
      // Tıklarken imleç kaymasın
      const k = this.pinch && !this.dragging ? 0.05 : a;
      this.cursor.x += (tx - this.cursor.x) * k;
      this.cursor.y += (ty - this.cursor.y) * k;
      this.cursor.ok = true;
      this.onAction('move', { x: this.cursor.x, y: this.cursor.y });
      if (this.overlay) {
        const cur = this.overlay.cur;
        cur.hidden = this.mode !== 'jarvis';
        cur.style.transform = `translate(${this.cursor.x * window.innerWidth}px, ${this.cursor.y * window.innerHeight}px)`;
        cur.classList.toggle('pinch', this.pinch);
      }
    } else if (this.overlay) {
      this.overlay.cur.hidden = true;
      this.cursor.ok = false;
    }

    if (!this.pinch && pinchD < 0.28) {
      this.pinch = true;
      this.pinchAt = now;
    } else if (this.pinch && pinchD > 0.36) {
      this.pinch = false;
      if (this.dragging) { this.onAction('up'); this.dragging = false; }
      else if (now - this.pinchAt < 600) { this.onAction('click', { x: this.cursor.x, y: this.cursor.y }); }
    }
    if (this.pinch && !this.dragging && now - this.pinchAt > 600 && this.mode === 'pc') {
      this.dragging = true;
      this.onAction('down');
    }
  }

  // Bir elin duruşu (ayna görüntüsünde)
  _feat(lm) {
    const P = lm.map((p) => ({ x: 1 - p.x, y: p.y }));
    const size = d2(P[0], P[9]) || 0.1;
    const ext = TIP.map((t, i) => d2(P[t], P[0]) > d2(P[PIP[i]], P[0]) * 1.12);
    const [, iE, mE, rE, pE] = ext;
    const thumbOut = d2(P[4], P[17]) > size * 0.9;
    let pose = 'other';
    if (iE && mE && rE && pE) pose = 'palm';
    else if (!iE && !mE && !rE && !pE && !thumbOut) pose = 'fist';
    else if (iE && !rE && !pE) pose = 'point';
    return { P, size, pose, pinchD: d2(P[4], P[8]) / size };
  }

  // İki el: paneli aç/kapat ve panelde seçim. true dönerse tek el mantığı çalışmaz.
  _twoHands(hands, now) {
    const F = hands.map((h) => this._feat(h));
    if (!this.panel) {
      const duo = F.length >= 2 && F[0].pose === 'palm' && F[1].pose === 'palm';
      if (!duo) { this.duoSince = 0; return false; }
      if (!this.duoSince) this.duoSince = now;
      if (now - this.duoSince > 450) { this.duoSince = 0; this._openPanel(now); }
      return true; // iki açık el varken tek el hareketleri (dinle vb.) tetiklenmesin
    }
    const p = this.panel;
    if (!F.length) {
      if (!this.noHandSince) this.noHandSince = now;
      if (now - this.noHandSince > 1500) this._closePanel();
      this._panelHover(null, now);
      return true;
    }
    this.noHandSince = 0;
    if (F.length >= 2 && F[0].pose === 'fist' && F[1].pose === 'fist') {
      if (!this.duoFist) this.duoFist = now;
      if (now - this.duoFist > 350) { this.duoFist = 0; this._closePanel(); return true; }
    } else this.duoFist = 0;
    // İşaretçi: işaret eden (yoksa ilk) el
    let k = F.findIndex((f) => f.pose === 'point' || f.pinchD < 0.4);
    if (k < 0) k = 0;
    const f = F[k];
    const tx = Math.max(0, Math.min(1, (f.P[8].x - 0.15) / 0.7)) * window.innerWidth;
    const ty = Math.max(0, Math.min(1, (f.P[8].y - 0.1) / 0.65)) * window.innerHeight;
    p.px = p.px == null ? tx : p.px + (tx - p.px) * 0.5;
    p.py = p.py == null ? ty : p.py + (ty - p.py) * 0.5;
    p.ptr.style.transform = `translate(${p.px}px, ${p.py}px)`;
    // En yakın düğme
    let best = null, bd = Infinity;
    for (const it of p.items) {
      const r = it.el.getBoundingClientRect();
      const d = Math.hypot(r.left + r.width / 2 - p.px, r.top + r.height / 2 - p.py);
      if (d < bd) { bd = d; best = it; }
    }
    const hit = best && bd < Math.max(60, best.el.offsetWidth * 0.75) ? best : null;
    this._panelHover(hit, now);
    // 🤏 bas (ya da 1,2 sn üstünde bekle)
    const pinchNow = p.pinch ? f.pinchD < 0.36 : f.pinchD < 0.27;
    p.ptr.classList.toggle('pinch', pinchNow);
    if (pinchNow && !p.pinch && hit) this._panelFire(hit, now);
    else if (pinchNow && hit && REPEAT.has(hit.id) && now - p.firedAt > 350) this._panelFire(hit, now);
    else if (hit && !pinchNow && now - p.hoverSince > 1200 && now - p.firedAt > 900) this._panelFire(hit, now);
    p.pinch = pinchNow;
    return true;
  }

  _openPanel(now) {
    if (this.panel || !this.overlay) return;
    const root = document.createElement('div');
    root.className = 'holo-panel';
    root.innerHTML = '<svg class="holo-rings" viewBox="-200 -200 400 400" aria-hidden="true">'
      + '<circle r="190" class="r1"/><circle r="150" class="r2"/><circle r="104" class="r3"/><circle r="62" class="r4"/>'
      + '<g class="ticks">' + Array.from({ length: 72 }, (_, i) => `<line x1="0" y1="-178" x2="0" y2="${i % 6 ? -172 : -166}" transform="rotate(${i * 5})"/>`).join('') + '</g></svg>'
      + '<div class="holo-core"><b>J.A.R.V.I.S</b><span>KONTROL</span><small class="holo-time"></small></div>';
    const items = [];
    const all = [...PANEL_ITEMS, { id: 'close', i: '✕', t: 'KAPAT' }];
    all.forEach((it, i) => {
      const el = document.createElement('div');
      el.className = 'holo-item' + (it.id === 'close' ? ' holo-close' : '');
      el.dataset.id = it.id;
      if (it.id !== 'close') {
        const a = (i / PANEL_ITEMS.length) * Math.PI * 2 - Math.PI / 2;
        el.style.setProperty('--x', Math.cos(a).toFixed(3));
        el.style.setProperty('--y', Math.sin(a).toFixed(3));
        el.style.animationDelay = `${i * 25}ms`;
      }
      el.innerHTML = `<i>${it.i}</i><span>${it.t}</span>`;
      root.appendChild(el);
      items.push({ id: it.id, t: it.t, el });
    });
    const ptr = document.createElement('div');
    ptr.className = 'holo-ptr';
    root.appendChild(ptr);
    this.overlay.root.appendChild(root);
    this.overlay.cur.hidden = true;
    const t = root.querySelector('.holo-time');
    const tick = () => { t.textContent = new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
    tick();
    this.panel = { root, items, ptr, hover: null, hoverSince: 0, firedAt: now, pinch: true, px: null, py: null, clock: setInterval(tick, 1000) };
    this.noHandSince = 0;
    this._flash('🙌 KONTROL PANELİ');
    this.onAction('panel_open');
  }

  _closePanel(silent) {
    const p = this.panel;
    if (!p) return;
    this.panel = null;
    clearInterval(p.clock);
    p.root.classList.add('out');
    setTimeout(() => p.root.remove(), 260);
    if (!silent) { this._flash('PANEL KAPANDI'); this.onAction('panel_close'); }
  }

  _panelHover(it, now) {
    const p = this.panel;
    if (!p || p.hover === it) {
      if (p && it) it.el.style.setProperty('--p', Math.min(1, (now - p.hoverSince) / 1200).toFixed(2));
      return;
    }
    if (p.hover) { p.hover.el.classList.remove('hover'); p.hover.el.style.setProperty('--p', 0); }
    p.hover = it;
    p.hoverSince = now;
    if (it) it.el.classList.add('hover');
  }

  _panelFire(it, now) {
    const p = this.panel;
    p.firedAt = now;
    p.hoverSince = now + 600; // bekleme halkası yeniden dolsun
    it.el.classList.remove('fire'); void it.el.offsetWidth; it.el.classList.add('fire');
    if (it.id === 'close') { this._closePanel(); return; }
    this._flash(it.t);
    this.onAction('panel', { id: it.id });
    if (!REPEAT.has(it.id) && !['play', 'next'].includes(it.id)) setTimeout(() => this._closePanel(true), 350);
  }

  // Tam ekran holografik el iskeletleri
  _drawAR(hands, now) {
    if (!this.overlay) return;
    const { ar, actx: ctx } = this.overlay;
    const W = window.innerWidth, H = window.innerHeight;
    if (ar.width !== W || ar.height !== H) { ar.width = W; ar.height = H; }
    ctx.clearRect(0, 0, W, H);
    if (!hands.length) return;
    const strong = !!this.panel;
    const map = (p) => ({ x: (1 - p.x) * W, y: p.y * H });
    hands.forEach((lm, h) => {
      const pts = lm.map(map);
      const col = h ? '224,164,106' : '95,208,228';
      ctx.lineWidth = strong ? 3 : 2;
      ctx.strokeStyle = `rgba(${col},${strong ? 0.85 : 0.35})`;
      ctx.shadowColor = `rgb(${col})`;
      ctx.shadowBlur = strong ? 16 : 8;
      ctx.beginPath();
      for (const [a, b] of BONES) { ctx.moveTo(pts[a].x, pts[a].y); ctx.lineTo(pts[b].x, pts[b].y); }
      ctx.stroke();
      ctx.fillStyle = `rgba(232,251,255,${strong ? 0.95 : 0.5})`;
      for (let i = 0; i < pts.length; i++) {
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, TIP.includes(i) ? 5 : 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      // Avuç içi: dönen hedef halkası ve veri etiketi
      const c = pts[9];
      const r = Math.max(26, Math.hypot(pts[0].x - pts[9].x, pts[0].y - pts[9].y) * 0.55);
      const rot = now / 600 * (h ? -1 : 1);
      ctx.lineWidth = 1.5;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, rot + k * 2.094, rot + k * 2.094 + 1.3);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(c.x, c.y, r * 0.55, -rot, -rot + 4.2);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillStyle = `rgba(${col},${strong ? 0.9 : 0.5})`;
      ctx.fillText(`EL-${h + 1} · ${(lm[9].x * 100).toFixed(0)}:${(lm[9].y * 100).toFixed(0)}`, c.x + r + 8, c.y - 4);
      ctx.fillText(`Z ${(lm[8].z * -100).toFixed(1)}`, c.x + r + 8, c.y + 10);
    });
  }

  _drawMini(lm, lm2) {
    if (!this.overlay) return;
    const { ctx, mini } = this.overlay;
    const W = mini.width, H = mini.height;
    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = 0.55;
    ctx.translate(W, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(this.video, 0, 0, W, H);
    ctx.restore();
    ctx.fillStyle = 'rgba(5,12,16,0.35)';
    ctx.fillRect(0, 0, W, H);
    if (!lm) {
      ctx.fillStyle = 'rgba(95,208,228,0.8)';
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText('EL ARANIYOR…', 10, H - 10);
      return;
    }
    const pts = lm.map((p) => ({ x: (1 - p.x) * W, y: p.y * H }));
    ctx.strokeStyle = 'rgba(95,208,228,0.9)';
    ctx.lineWidth = 2;
    ctx.shadowColor = '#5fd0e4';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    for (const [a, b] of BONES) { ctx.moveTo(pts[a].x, pts[a].y); ctx.lineTo(pts[b].x, pts[b].y); }
    ctx.stroke();
    ctx.fillStyle = '#e8fbff';
    for (const i of TIP) { ctx.beginPath(); ctx.arc(pts[i].x, pts[i].y, 3, 0, Math.PI * 2); ctx.fill(); }
    if (lm2) {
      const q = lm2.map((p) => ({ x: (1 - p.x) * W, y: p.y * H }));
      ctx.strokeStyle = 'rgba(224,164,106,0.9)';
      ctx.shadowColor = '#e0a46a';
      ctx.beginPath();
      for (const [a, b] of BONES) { ctx.moveTo(q[a].x, q[a].y); ctx.lineTo(q[b].x, q[b].y); }
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(95,208,228,0.9)';
    ctx.font = '11px ui-monospace, monospace';
    const names = { palm: 'AÇIK EL', fist: 'YUMRUK', two: 'KAYDIR', point: 'İMLEÇ', three: 'SES', like: 'ONAY', dislike: 'VAZGEÇ', rock: 'EKRANA BAK', shaka: 'SONRAKİ', other: 'EL' };
    if (this.panel) { ctx.fillText('PANEL · 🤏 SEÇ · ✊✊ KAPAT', 10, H - 10); return; }
    ctx.fillText((lm2 ? '2 EL · ' : '') + (this.pinch ? 'TIKLA' : names[this.pose] || 'EL') + (this.mode === 'pc' ? ' · FARE' : ''), 10, H - 10);
  }
}
