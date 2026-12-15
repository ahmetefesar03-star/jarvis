// Mikrofon, ses seviyesi ve alkış worklet'i.

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.analyser = null;
    this.clapNode = null;
    this.buf = null;
    this.onClap = null;
    this.onDoubleClap = null;
    this.onDebug = null;
    this.onEnded = null;
    this.micId = '';   // seçilen mikrofon (boşsa Windows varsayılanı)
    // Konuşma tanıma kaydı: son 30 saniyenin ham sesi (halka tampon). Söz kesilince baştaki kelimeler kaybolmaz.
    this.ring = null;
    this.ringPos = 0;   // şimdiye kadar yazılan toplam örnek
    this.tap = null;
  }

  get pcmReady() { return Boolean(this.ring && this.tap); }
  get pcmRate() { return this.ctx ? this.ctx.sampleRate : 48000; }
  pcmNow() { return this.ringPos; }
  // [from, to) aralığındaki örnekler (tampondan taşmış kısım atlanır)
  pcmRange(from, to = this.ringPos) {
    if (!this.ring) return new Float32Array(0); // mikrofon kapatıldı / yeniden bağlanıyor
    const size = this.ring.length;
    from = Math.max(from, to - size + 1, 0);
    const out = new Float32Array(Math.max(0, to - from));
    for (let i = 0; i < out.length; i++) out[i] = this.ring[(from + i) % size];
    return out;
  }

  _startTap(source) {
    try {
      this.ring = new Float32Array(Math.round(this.ctx.sampleRate * 30));
      this.ringPos = 0;
      this.tap = new AudioWorkletNode(this.ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      this.tap.port.onmessage = (e) => {
        const d = e.data;
        if (!this.ring) return; // mikrofon kapanırken yolda kalan parça
        const size = this.ring.length;
        for (let i = 0; i < d.length; i++) this.ring[(this.ringPos + i) % size] = d[i];
        this.ringPos += d.length;
      };
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      source.connect(this.tap).connect(mute).connect(this.ctx.destination);
    } catch {
      this.tap = null;
    }
  }

  // Seçilen mikrofonla açar; o mikrofon yoksa (çıkarılmışsa) varsayılana döner.
  async _open(audio) {
    if (this.micId) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: this.micId } } });
      } catch (err) {
        if (!/Overconstrained|NotFound/.test(err.name)) throw err;
      }
    }
    return navigator.mediaDevices.getUserMedia({ audio });
  }

  get running() {
    return Boolean(this.stream && this.ctx && this.ctx.state === 'running');
  }

  async start() {
    if (this.stream) { // zaten kurulu: yalnızca sesi sürdür (kullanıcı tıklamasıyla)
      await this.ctx.resume();
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Bu tarayıcı mikrofon erişimini desteklemiyor (localhost üzerinden açtığınızdan emin olun).');
    }
    if (!window.AudioWorkletNode) {
      throw new Error('Bu tarayıcı AudioWorklet desteklemiyor. Güncel Chrome, Edge veya Firefox kullanın.');
    }

    // Gürültü bastırma / otomatik kazanç alkışları ezer, kapatıyoruz.
    this.stream = await this._open({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    });
    const track = this.stream.getAudioTracks()[0];
    if (track) track.addEventListener('ended', () => this.onEnded && this.onEnded());

    // Ses bağlamı mikrofon kapatılınca da korunur (Jarvis'in sesi onu kullanır).
    if (!this.ctx) {
      this.ctx = new AudioContext();
      await this.ctx.audioWorklet.addModule('clap-worklet.js');
    }

    const src = this.ctx.createMediaStreamSource(this.stream);

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Float32Array(this.analyser.fftSize);
    src.connect(this.analyser);

    this.clapNode = new AudioWorkletNode(this.ctx, 'clap-detector', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    // Worklet'in her tarayıcıda çalışması için hedefe bağlı olmalı; sessiz kazançla bağlıyoruz.
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    src.connect(this.clapNode).connect(mute).connect(this.ctx.destination);

    this.clapNode.port.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'clap' && this.onClap) this.onClap(m);
      else if (m.type === 'double-clap' && this.onDoubleClap) this.onDoubleClap(m);
      else if (m.type === 'debug' && this.onDebug) this.onDebug(m);
    };

    // Konuşma tanıma için ikinci akış: gürültü bastırma + otomatik kazanç açık (alçak sesi de duyar).
    try {
      this.speechStream = await this._open({ echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 });
      const ssrc = this.ctx.createMediaStreamSource(this.speechStream);
      this.speechAnalyser = this.ctx.createAnalyser();
      this.speechAnalyser.fftSize = 1024;
      // Seviye yalnızca konuşma bandından ölçülür (fan uğultusu, klima, tıslama konuşma sanılmaz)
      const hp = this.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 170;
      const lp = this.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200;
      ssrc.connect(hp).connect(lp).connect(this.speechAnalyser);
      this._startTap(ssrc);
    } catch {
      this.speechStream = null; // olmazsa ham akış kullanılır
      this._startTap(src);
    }

    if (this.ctx.state === 'suspended') {
      // Kullanıcı tıklaması olmadan izin verilmeyebilir; takılmamak için kısa süre bekle.
      await Promise.race([this.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
    }
  }

  // Mikrofonu tamamen bırakır (Windows'taki mikrofon simgesi de kapanır). start() ile yeniden açılır.
  stop() {
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.speechStream) this.speechStream.getTracks().forEach((t) => t.stop());
    if (this.clapNode) { try { this.clapNode.disconnect(); } catch { /* yok say */ } }
    if (this.tap) { try { this.tap.disconnect(); } catch { /* yok say */ } }
    this.tap = null;
    this.ring = null;
    this.stream = null;
    this.speechStream = null;
    this.analyser = null;
    this.speechAnalyser = null;
    this.clapNode = null;
  }

  setSensitivity(value) {
    if (this.clapNode) this.clapNode.port.postMessage({ type: 'sensitivity', value: Number(value) });
  }

  // 0..1 arası mikrofon seviyesi (-60 dB → 0, -10 dB → 1). speech=true: konuşma akışından.
  getLevel(speech = false) {
    const an = speech && this.speechAnalyser ? this.speechAnalyser : this.analyser;
    if (!an) return 0;
    an.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / this.buf.length);
    const db = 20 * Math.log10(rms + 1e-9);
    return Math.max(0, Math.min(1, (db + 60) / 50));
  }
}
