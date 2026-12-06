// El hareketleriyle kontrol (MediaPipe el takibi, tamamen bu bilgisayarda çalışır).
//
//  ☝️ İşaret parmağı      → imleç
//  🤏 Başparmak + işaret   → tıkla (basılı tutup gezdirirsen sürükle)
//  ✌️ İki parmak yukarı/aşağı → kaydır
//  ✋ Elini hızla sağa/sola → sayfa çevir (sonraki / önceki)
//  ✋ Açık el 1 sn sabit    → Jarvis dinlesin
//  ✊ Yumruk 0,7 sn         → Jarvis sussun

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
  }

  async _load() {
    if (this.landmarker) return;
    this.onStatus('✋ El takibi yükleniyor…');
    const { FilesetResolver, HandLandmarker } = await import('/vendor/mediapipe/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks('/vendor/mediapipe/wasm');
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: '/vendor/hand_landmarker.task', delegate },
      runningMode: 'VIDEO', numHands: 1,
      minHandDetectionConfidence: 0.6, minHandPresenceConfidence: 0.6, minTrackingConfidence: 0.5,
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
    this.timer = setInterval(() => this._tick(), 33);
    this.onStatus('');
  }

  stop() {
    this.running = false;
    clearInterval(this.timer);
    if (this.dragging) { this.onAction('up'); this.dragging = false; }
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video = null;
    if (this.overlay) { this.overlay.root.remove(); this.overlay = null; }
  }

  _makeOverlay() {
    const root = document.createElement('div');
    root.className = 'gesture-layer';
    const mini = document.createElement('canvas');
    mini.className = 'gesture-mini';
    mini.width = 220; mini.height = 165;
    const cur = document.createElement('div');
    cur.className = 'gesture-cursor';
    cur.hidden = true;
    const hint = document.createElement('div');
    hint.className = 'gesture-hint';
    root.append(mini, cur, hint);
    document.body.appendChild(root);
    this.overlay = { root, mini, cur, hint, ctx: mini.getContext('2d') };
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
    const lm = res && res.landmarks && res.landmarks[0];
    this._drawMini(lm);
    const now = performance.now();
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
    let pose = 'other';
    if (iE && mE && rE && pE) pose = 'palm';
    else if (!iE && !mE && !rE && !pE && !thumbOut) pose = 'fist';
    else if (iE && mE && !rE && !pE) pose = 'two';
    else if (iE && !rE && !pE) pose = 'point';

    // --- Sayfa çevirme: açık elin hızlı yatay hareketi ---
    const c = P[9];
    this.hist.push({ x: c.x, y: c.y, t: now, pose });
    while (this.hist.length && now - this.hist[0].t > 320) this.hist.shift();
    if (pose === 'palm' && now - this.lastSwipe > 900 && this.hist.length > 4) {
      const h0 = this.hist[0];
      const dx = c.x - h0.x;
      const dy = c.y - h0.y;
      if (Math.abs(dx) > 0.2 && Math.abs(dy) < 0.12 && this.hist.every((h) => h.pose === 'palm')) {
        this.lastSwipe = now;
        this.poseSince = now;
        this.poseFired = true; // kaydırma "açık el bekleme" sayılmasın
        const dir = dx > 0 ? 'right' : 'left';
        this._flash(dir === 'right' ? '⟶ Sonraki sayfa' : '⟵ Önceki sayfa');
        this.onAction('swipe', { dir });
        return;
      }
    }

    // --- Sabit duruşlar: açık el (dinle), yumruk (sus) ---
    if (pose !== this.pose) { this.pose = pose; this.poseSince = now; this.poseFired = false; }
    const still = this.hist.length > 3 && Math.hypot(c.x - this.hist[0].x, c.y - this.hist[0].y) < 0.04;
    if (!this.poseFired && pose === 'palm' && still && now - this.poseSince > 1000) {
      this.poseFired = true;
      this._flash('✋ Dinliyorum');
      this.onAction('listen');
    }
    if (!this.poseFired && pose === 'fist' && now - this.poseSince > 700) {
      this.poseFired = true;
      this._flash('✊ Sustum');
      this.onAction('stop');
    }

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
      const a = Math.min(0.85, 0.18 + dist * 6); // küçük titremeleri yut, büyük hareketi hemen izle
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

    if (!this.pinch && pinchD < 0.25) {
      this.pinch = true;
      this.pinchAt = now;
    } else if (this.pinch && pinchD > 0.38) {
      this.pinch = false;
      if (this.dragging) { this.onAction('up'); this.dragging = false; }
      else if (now - this.pinchAt < 600) { this.onAction('click', { x: this.cursor.x, y: this.cursor.y }); }
    }
    if (this.pinch && !this.dragging && now - this.pinchAt > 600 && this.mode === 'pc') {
      this.dragging = true;
      this.onAction('down');
    }
  }

  _drawMini(lm) {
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
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(95,208,228,0.9)';
    ctx.font = '11px ui-monospace, monospace';
    const names = { palm: 'AÇIK EL', fist: 'YUMRUK', two: 'KAYDIR', point: 'İMLEÇ', other: 'EL' };
    ctx.fillText((this.pinch ? 'TIKLA' : names[this.pose] || 'EL') + (this.mode === 'pc' ? ' · FARE' : ''), 10, H - 10);
  }
}
