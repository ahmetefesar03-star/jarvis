// AudioWorkletProcessor: çift alkış algılama.
//
// Her blokta (128 örnek ≈ 2,7 ms) tepe ve RMS hesaplanır.
// Alkış adayı: ani yükseliş + tepe arka plan gürültüsünün çok üstünde.
// Onay: aday ~150 ms içinde hızla sönmeli (sürekli sesler elenir) ve
//       sesi "parlak" olmalı (alkış tiz/geniş bantlı, konuşma ağırlıklı pes).
// İki onaylı alkış arası 0,2–0,8 sn ise 'double-clap' mesajı gönderilir.

const MIN_GAP = 0.12;
const MAX_GAP = 1.2;
const ATTACK_WINDOW = 0.02;  // tepe RMS'inin toplandığı süre
const DECAY_DEADLINE = 0.26; // bu süre içinde sönmezse alkış değil (yankılı odada biraz uzun sürebilir)
const DECAY_RATIO = 0.35;    // tepe RMS'inin bu oranının altına düşmeli
const REFRACTORY = 0.12;     // yankının ikinci alkış sayılmaması için
const RISE_FACTOR = 2.5;     // ~10 ms öncesine göre RMS en az bu kat artmalı
const QUIET_AFTER = 0.45;   // ikinci alkıştan sonra bu kadar sessizlik (üçüncü vuruş yoksa çift alkış)
const LEAD_QUIET = 0.7;     // ilk alkıştan önce bu kadar süre vuruş olmamalı
const HISTORY = 4;           // ~10 ms (4 blok)
// Parlaklık: türev enerjisi / sinyal enerjisi = 4·sin²(π·f/sr).
// Ağırlık merkezi ~1,5 kHz'in altındaki sesler (konuşma, vurma, tok darbeler) elenir.
const MIN_CENTROID_HZ = 1000; // dizüstü mikrofonları tizleri kısar: eşik biraz düşük
const MIN_BRIGHTNESS = 4 * Math.sin((Math.PI * MIN_CENTROID_HZ) / sampleRate) ** 2;

class ClapDetector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.floor = 0.002;            // arka plan RMS (yavaş EMA)
    this.peakFloor = 0.005;        // arka planın tipik tepe seviyesi (müzik/konuşma varken eşik makul kalsın)
    this.hist = new Float32Array(HISTORY);
    this.histIdx = 0;
    this.prevSample = 0;
    this.candidate = null;         // { t, maxRms, peak }
    this.lastClapT = -10;
    this.prevClapT = -20;
    this.pending = null;
    this.streamUntil = 0;
    this.hits = [];                // son vuruşlar (alkış eşiğinin altındakiler de): seri tıkırtıyı tanımak için
    this.lastHitT = -10;
    this.refractoryUntil = 0;
    this.debugPeak = 0;
    this.lastDebugT = 0;
    this.setSensitivity(5);

    this.port.onmessage = (e) => {
      const msg = e.data || {};
      if (msg.type === 'sensitivity') this.setSensitivity(Number(msg.value));
    };
  }

  // 1 (az hassas) … 10 (çok hassas)
  setSensitivity(v) {
    const s = (Math.min(10, Math.max(1, v || 5)) - 1) / 9;
    this.ratio = 30 * Math.pow(5 / 30, s);         // tepe / taban oranı: 30 → 5
    this.peakRatio = 6 * Math.pow(2.5 / 6, s);     // alkış tepesi / arka plan tepesi: 6 → 2,5
    this.minPeak = 0.2 * Math.pow(0.006 / 0.2, s);  // mutlak alt sınır: 0.2 → 0.006 (uzaktaki alkış da duyulsun)
  }

  threshold() {
    // Sürekli ses (müzik) RMS tabanını yükseltir; tepe tabanına göre sınır, eşiğin aşırı yükselmesini önler
    return Math.max(this.minPeak, Math.min(this.floor * this.ratio, this.peakFloor * this.peakRatio));
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;

    let peak = 0;
    let sum = 0;
    let dsum = 0;
    let prev = this.prevSample;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
      sum += v * v;
      const d = v - prev;
      dsum += d * d;
      prev = v;
    }
    this.prevSample = prev;
    const rms = Math.sqrt(sum / ch.length);
    const t = currentTime;
    const oldRms = this.hist[this.histIdx]; // HISTORY blok önceki RMS
    if (peak > this.threshold() * 0.35 && rms > this.floor * 4 && rms > oldRms * 2 + 1e-4 && t - this.lastHitT > 0.1) {
      this.lastHitT = t;
      this.hits.push(t);
      if (this.hits.length > 16) this.hits.shift();
    }
    this.flushPending(t);

    if (peak > this.debugPeak) this.debugPeak = peak;

    if (this.candidate) {
      this.checkCandidate(t, rms, peak, sum, dsum);
    } else if (
      t >= this.refractoryUntil &&
      peak > this.threshold() &&
      rms > oldRms * RISE_FACTOR + 1e-4
    ) {
      this.candidate = { t, maxRms: rms, peak, e: sum, de: dsum };
    } else {
      // Taban: yavaş yükselir (alkışlar şişirmesin), hızlı düşer.
      const alpha = rms > this.floor ? 0.002 : 0.02;
      this.floor += (rms - this.floor) * alpha;
      if (this.floor < 1e-4) this.floor = 1e-4;
      const pa = peak > this.peakFloor ? 0.004 : 0.01;
      this.peakFloor += (peak - this.peakFloor) * pa;
      if (this.peakFloor < 3e-4) this.peakFloor = 3e-4;
    }

    this.hist[this.histIdx] = rms;
    this.histIdx = (this.histIdx + 1) % HISTORY;

    if (t - this.lastDebugT > 0.1) {
      this.port.postMessage({
        type: 'debug',
        peak: this.debugPeak,
        threshold: this.threshold(),
        floor: this.floor,
      });
      this.debugPeak = 0;
      this.lastDebugT = t;
    }
    return true;
  }

  checkCandidate(t, rms, peak, e, de) {
    const c = this.candidate;
    const age = t - c.t;

    if (age < ATTACK_WINDOW) {
      if (rms > c.maxRms) c.maxRms = rms;
      if (peak > c.peak) c.peak = peak;
      c.e += e;
      c.de += de;
      return;
    }
    if (!c.checkedBrightness) {
      c.checkedBrightness = true;
      if (c.de < c.e * MIN_BRIGHTNESS) {
        this.candidate = null;
        this.refractoryUntil = t + 0.05;
        this.port.postMessage({ type: 'rejected', reason: 'dull' });
        return;
      }
    }
    if (rms < c.maxRms * DECAY_RATIO) {
      this.candidate = null;
      this.refractoryUntil = Math.max(c.t + REFRACTORY, t + 0.03);
      this.onClap(c);
      return;
    }
    if (age > DECAY_DEADLINE) {
      // Sürekli ses: alkış değil. Bir süre yeni aday arama.
      this.candidate = null;
      this.refractoryUntil = t + 0.05;
      this.port.postMessage({ type: 'rejected', reason: 'sustained' });
    }
  }

  onClap(c) {
    this.port.postMessage({ type: 'clap', peak: c.peak, t: c.t });
    const prev = this.lastClapT;
    const gap = c.t - prev;
    if (gap < MIN_GAP) return; // çok yakın: yankı veya titreşim, yok say
    if (this.pending) { this.pending = null; this.streamUntil = c.t + QUIET_AFTER; } // 3. vuruş: yazı / kapı vurma, sayma
    // Tam olarak İKİ alkış: öncesinde ve sonrasında vuruş olmamalı (klavye, tıkırtı elenir)
    const lead = this.hits.some((h) => h < prev - 0.08 && h > prev - LEAD_QUIET);
    if (gap <= MAX_GAP && !lead && prev - this.prevClapT > LEAD_QUIET && c.t > this.streamUntil) {
      this.pending = { t: c.t, gap };
    }
    this.prevClapT = prev;
    this.lastClapT = c.t;
  }

  flushPending(t) {
    if (!this.pending) return;
    if (this.hits.some((h) => h > this.pending.t + 0.08)) { // ikinciden sonra yine vuruş: alkış değil
      this.pending = null;
      this.streamUntil = t + QUIET_AFTER;
      return;
    }
    if (t - this.pending.t > QUIET_AFTER) {
      this.port.postMessage({ type: 'double-clap', gap: this.pending.gap });
      this.pending = null;
      this.lastClapT = -10;
      this.prevClapT = -20;
    }
  }
}

registerProcessor('clap-detector', ClapDetector);

// Konuşma tanıma için mikrofonun ham sesini parçalar halinde ana iş parçacığına yollar.
// Sayfa son ~30 saniyeyi tutar; böylece söz kesildiğinde konuşmanın başı da kayda girer.
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(2048);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) {
          this.port.postMessage(this.buf.slice(0));
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('pcm-tap', PcmTap);
