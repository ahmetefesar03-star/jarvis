// Canvas küre: duruma göre renk/hareket, ses seviyesine göre nabız.

const STATES = {
  uyku:      { r: 70,  g: 92,  b: 104, breath: 0.03,  breathSpeed: 0.5, gain: 0.08, wobble: 0.006, spin: 0.15, glow: 0.22 },
  dinliyor:  { r: 72,  g: 190, b: 212, breath: 0.012, breathSpeed: 1.1, gain: 0.4,  wobble: 0.02,  spin: 0.5,  glow: 0.5  },
  dusunuyor: { r: 128, g: 116, b: 220, breath: 0.018, breathSpeed: 2.0, gain: 0.06, wobble: 0.05,  spin: 2.0,  glow: 0.45 },
  konusuyor: { r: 214, g: 140, b: 82,  breath: 0.01,  breathSpeed: 1.0, gain: 0.4,  wobble: 0.03,  spin: 0.9,  glow: 0.55 },
};

export const ORB_STATES = Object.keys(STATES);

// 3D: küreyi saran nokta bulutu (Fibonacci küresi) ve dönen jiroskop halkaları
const SPHERE = (() => {
  const pts = [];
  const N = 260;
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < N; i++) {
    const y = 1 - (i / (N - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    pts.push([Math.cos(ga * i) * r, y, Math.sin(ga * i) * r]);
  }
  return pts;
})();
const RINGS = [
  { tilt: 1.15, yaw: 0.0, speed: 0.35, scale: 1.55, dash: 0 },
  { tilt: 1.35, yaw: 1.2, speed: -0.25, scale: 1.75, dash: 1 },
  { tilt: 0.35, yaw: 2.3, speed: 0.18, scale: 1.95, dash: 2 },
];
function rot(p, ax, ay) {
  let [x, y, z] = p;
  const cy = Math.cos(ay), sy = Math.sin(ay);
  [x, z] = [x * cy + z * sy, -x * sy + z * cy];
  const cx = Math.cos(ax), sx = Math.sin(ax);
  [y, z] = [y * cx - z * sx, y * sx + z * cx];
  return [x, y, z];
}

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

    // Yerleşim: geniş HUD'da küre ortada kalır, kart gelince yukarı kayıp küçülür.
    const hud = w >= 1100;
    const wide = !hud && w >= 760;
    const sh = this.shift;
    const cx = wide ? w * (0.5 - 0.22 * sh) : w / 2;
    const cy = hud ? h * (0.44 - 0.2 * sh) : wide ? h * 0.45 : h * (0.42 - 0.16 * sh);
    const base = Math.min(w, h) * (hud ? 0.11 : 0.14) * (wide ? 1 - 0.12 * sh : 1 - 0.4 * sh);
    const breath = Math.sin(time * cur.breathSpeed * Math.PI * 2 * 0.5) * cur.breath;
    const R = base * (1 + breath + level * cur.gain + this.kick * 0.35);
    const r = cur.r | 0, g = cur.g | 0, b = cur.b | 0;

    // İnce halkalar (sakin HUD görünümü)
    ctx.save();
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(${r},${g},${b},0.10)`;
    ctx.beginPath(); ctx.arc(cx, cy, base * 1.9, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = `rgba(${r},${g},${b},0.07)`;
    ctx.setLineDash([2, 10]);
    ctx.lineDashOffset = -time * 6;
    ctx.beginPath(); ctx.arc(cx, cy, base * 2.6, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([40, 30]);
    ctx.lineDashOffset = time * 10;
    ctx.strokeStyle = `rgba(${r},${g},${b},${0.06 + level * 0.12})`;
    ctx.beginPath(); ctx.arc(cx, cy, base * 3.3, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();

    this._draw3d(cx, cy, R, r, g, b, level, -1); // arka yarı (kürenin arkasında)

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
    const lr = Math.min(255, r + 70), lg = Math.min(255, g + 70), lb = Math.min(255, b + 70);
    const a = Math.min(1, 0.45 + cur.glow); // uykuda daha soluk gövde
    body.addColorStop(0, `rgba(${lr},${lg},${lb},${0.95 * a})`);
    body.addColorStop(0.45, `rgba(${r},${g},${b},${0.9 * a})`);
    body.addColorStop(1, `rgba(${(r * 0.25) | 0},${(g * 0.25) | 0},${(b * 0.25) | 0},${0.95 * a})`);
    ctx.fillStyle = body;
    ctx.fill();

    // İnce kenar parlaması
    ctx.strokeStyle = `rgba(${lr},${lg},${lb},${0.25 + level * 0.5})`;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    this._draw3d(cx, cy, R, r, g, b, level, 1); // ön yarı
  }

  // side: -1 arkadaki, +1 öndeki parçalar. Basit perspektif izdüşümü.
  _draw3d(cx, cy, R, r, g, b, level, side) {
    const { ctx, time, cur } = this;
    const spin = time * (0.15 + cur.spin * 0.12);
    const persp = (z) => 1 / (1 - z * 0.25);
    // Nokta bulutu
    const SR = R * 1.32;
    for (const p of SPHERE) {
      const q = rot(p, 0.35 + Math.sin(time * 0.2) * 0.1, spin);
      if ((q[2] > 0 ? 1 : -1) !== side) continue;
      const k = persp(q[2]);
      const a = side > 0 ? 0.12 + q[2] * 0.35 + level * 0.3 : 0.05 + (1 + q[2]) * 0.05;
      ctx.fillStyle = `rgba(${r + 60},${g + 60},${b + 60},${Math.min(0.9, a)})`;
      ctx.fillRect(cx + q[0] * SR * k - 0.8, cy + q[1] * SR * k - 0.8, 1.6, 1.6);
    }
    // Jiroskop halkaları
    ctx.save();
    ctx.lineWidth = 1.2;
    for (const ring of RINGS) {
      const ang = time * ring.speed * (0.6 + cur.spin * 0.4);
      const M = 96;
      const RR = R * ring.scale;
      for (let i = 0; i < M; i++) {
        if (ring.dash === 1 && i % 6 > 3) continue;
        if (ring.dash === 2 && i % 12 > 1) continue;
        const a0 = (i / M) * Math.PI * 2 + ang;
        const a1 = ((i + 1) / M) * Math.PI * 2 + ang;
        const p0 = rot(rot([Math.cos(a0), 0, Math.sin(a0)], ring.tilt, 0), 0, ring.yaw + spin * 0.3);
        const p1 = rot(rot([Math.cos(a1), 0, Math.sin(a1)], ring.tilt, 0), 0, ring.yaw + spin * 0.3);
        if (((p0[2] + p1[2]) > 0 ? 1 : -1) !== side) continue;
        const k0 = persp(p0[2]), k1 = persp(p1[2]);
        const al = side > 0 ? 0.18 + p0[2] * 0.3 + level * 0.35 : 0.06;
        ctx.strokeStyle = `rgba(${r + 40},${g + 40},${b + 40},${Math.min(0.85, al)})`;
        ctx.beginPath();
        ctx.moveTo(cx + p0[0] * RR * k0, cy + p0[1] * RR * k0);
        ctx.lineTo(cx + p1[0] * RR * k1, cy + p1[1] * RR * k1);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
