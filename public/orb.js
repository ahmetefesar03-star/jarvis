// Canvas küre: duruma göre renk/hareket, ses seviyesine göre nabız.

const STATES = {
  uyku:      { r: 40,  g: 60,  b: 140, breath: 0.035, breathSpeed: 0.6, gain: 0.12, wobble: 0.012, spin: 0.25, glow: 0.35 },
  dinliyor:  { r: 0,   g: 210, b: 230, breath: 0.015, breathSpeed: 1.2, gain: 0.55, wobble: 0.03,  spin: 0.6,  glow: 0.85 },
  dusunuyor: { r: 150, g: 90,  b: 255, breath: 0.02,  breathSpeed: 2.2, gain: 0.08, wobble: 0.08,  spin: 2.6,  glow: 0.7  },
  konusuyor: { r: 255, g: 170, b: 40,  breath: 0.01,  breathSpeed: 1.0, gain: 0.55, wobble: 0.045, spin: 1.1,  glow: 0.9  },
};

export const ORB_STATES = Object.keys(STATES);

export class Orb {
  constructor(canvas, getLevel = () => 0) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.getLevel = getLevel;
    this.target = STATES.uyku;
    this.cur = { ...STATES.uyku };
    this.level = 0;
    this.time = 0;
    this.shift = 0;        // 0: ortada, 1: sahne kartı için kenara kaymış
    this.shiftTarget = 0;
    this.kick = 0;         // uyanışta kısa parlama
    this.last = performance.now();
    this._resize = this._resize.bind(this);
    this._frame = this._frame.bind(this);
    window.addEventListener('resize', this._resize);
    this._resize();
  }

  setState(name) {
    if (STATES[name]) this.target = STATES[name];
  }

  // Sahne kartı görünürken küre kenara kayar.
  setShift(on) {
    this.shiftTarget = on ? 1 : 0;
  }

  // Uyanış anında kısa bir parlama.
  pulse() {
    this.kick = 1;
  }

  start() {
    requestAnimationFrame(this._frame);
  }

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _frame(now) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.time += dt;

    // Durum parametrelerine yumuşak geçiş
    const k = Math.min(1, dt * 4);
    for (const key in this.cur) this.cur[key] += (this.target[key] - this.cur[key]) * k;

    this.shift += (this.shiftTarget - this.shift) * Math.min(1, dt * 3);
    this.kick = Math.max(0, this.kick - dt * 1.4);

    // Seviye: hızlı yükselme, yavaş düşme
    const raw = Math.max(0, Math.min(1, this.getLevel(this.time) || 0));
    const rate = raw > this.level ? 25 : 4;
    this.level += (raw - this.level) * Math.min(1, dt * rate);

    this._draw();
    requestAnimationFrame(this._frame);
  }

  _draw() {
    const { ctx, w, h, cur, level, time } = this;
    ctx.clearRect(0, 0, w, h);

    const wide = w >= 760;
    const sh = this.shift;
    const cx = wide ? w * (0.5 - 0.22 * sh) : w / 2;
    const cy = wide ? h * 0.45 : h * (0.45 - 0.17 * sh);
    const base = Math.min(w, h) * 0.17 * (wide ? 1 - 0.12 * sh : 1 - 0.3 * sh);
    const breath = Math.sin(time * cur.breathSpeed * Math.PI * 2 * 0.5) * cur.breath;
    const R = base * (1 + breath + level * cur.gain + this.kick * 0.35);
    const r = cur.r | 0, g = cur.g | 0, b = cur.b | 0;

    // Dış parıltı
    const glowR = R * (2.0 + level * 0.6);
    const glow = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, glowR);
    glow.addColorStop(0, `rgba(${r},${g},${b},${0.45 * cur.glow})`);
    glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
    ctx.fill();

    // Dalgalı kenarlı gövde
    const N = 120;
    const sp = time * cur.spin;
    const wob = cur.wobble * (1 + level * 1.5);
    ctx.beginPath();
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const n =
        Math.sin(3 * a + sp) * 0.5 +
        Math.sin(5 * a - sp * 1.3) * 0.3 +
        Math.sin(7 * a + sp * 0.7) * 0.2;
      const rr = R * (1 + wob * n);
      const x = cx + Math.cos(a) * rr;
      const y = cy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();

    const body = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.35, R * 0.05, cx, cy, R * 1.1);
    const lr = Math.min(255, r + 120), lg = Math.min(255, g + 120), lb = Math.min(255, b + 120);
    body.addColorStop(0, `rgba(${lr},${lg},${lb},0.95)`);
    body.addColorStop(0.45, `rgba(${r},${g},${b},0.9)`);
    body.addColorStop(1, `rgba(${(r * 0.25) | 0},${(g * 0.25) | 0},${(b * 0.25) | 0},0.95)`);
    ctx.fillStyle = body;
    ctx.fill();

    // İnce kenar parlaması
    ctx.strokeStyle = `rgba(${lr},${lg},${lb},${0.25 + level * 0.5})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}
