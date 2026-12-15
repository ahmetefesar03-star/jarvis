// Konuşma tanıma (Web Speech API) ve seslendirme (speechSynthesis).

const RECOGNITION_ERRORS = {
  'not-allowed': 'Konuşma tanıma izni verilmedi. Adres çubuğundaki kilit simgesinden mikrofona izin verin.',
  'service-not-allowed': 'Bu tarayıcıda konuşma tanıma kullanılamıyor. Chrome veya Edge deneyin.',
  'network': 'Konuşma tanıma için internet bağlantısı gerekiyor.',
  'audio-capture': 'Mikrofon bulunamadı.',
  'language-not-supported': 'Bu tarayıcı Türkçe konuşma tanımayı desteklemiyor.',
};

export function recognitionErrorMessage(code, message) {
  if (code === 'cloud' && message) return message;
  return RECOGNITION_ERRORS[code] || `Konuşma tanıma hatası (${code}).`;
}

// Bağımsız uygulamada (Electron) tarayıcının konuşma tanıması çalışmaz.
// Bu sınıf mikrofonu kaydeder, sustuğunuzu ses seviyesinden anlar ve kaydı
// ElevenLabs'e (sunucu üzerinden) yazıya çevirtir.
export class CloudRecognizer {
  constructor(engine) {
    this.engine = engine;
    this.enabled = false; // ElevenLabs anahtarı varsa true
    this.active = null;
  }

  get supported() {
    return this.enabled && typeof MediaRecorder !== 'undefined';
  }

  // opts.barge: kullanıcı Jarvis'in sözünü kesti; zaten konuşuyor, beklemeden kaydet.
  // opts.wake: uyku modunda "Jarvis" diye seslenilmesini bekler: uzun süre sessiz bekler, çok kısa sesleri (tık, öksürük) göndermez.
  //            opts.onSend() yalnızca kayıt gerçekten yazıya çevrilmeye gönderilirken çağrılır.
  listen(onInterim, opts = {}) {
    return new Promise((resolve, reject) => {
      const stream = this.engine.speechStream || this.engine.stream;
      if (!stream) return reject(Object.assign(new Error('mic'), { code: 'audio-capture' }));
      const eng = this.engine;
      // Ham ses tamponu varsa kayıt geriye dönük başlar: söz kesilince ilk kelimeler, normalde ilk hece kaybolmaz.
      const usePcm = eng.pcmReady;
      const pcmFrom = usePcm ? eng.pcmNow() - Math.round(eng.pcmRate * (opts.barge ? 1.3 : 0.5)) : 0;
      let rec;
      if (usePcm) {
        rec = { state: 'recording', mimeType: 'audio/wav', stop() { this.state = 'inactive'; setTimeout(() => this.onstop && this.onstop(), 0); }, start() {} };
      } else {
        const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
        try {
          rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        } catch (err) {
          return reject(Object.assign(err, { code: 'audio-capture' }));
        }
      }

      const chunks = [];
      const t0 = performance.now();
      let heard = Boolean(opts.barge);
      let heardAt = 0; // konuşmanın başladığı an (tampondaki örnek sırası)
      let aborted = false;
      let finished = false;
      let base = opts.base ?? 1; // ortam gürültüsü (en düşük seviye)
      let above = 0;
      let silentMs = 0;
      let peak = 0;     // konuşmanın (yavaşça sönen) en yüksek seviyesi: sessizlik buna göre de anlaşılır
      let heardT = 0;   // konuşmanın başladığı an (ms)
      let timer = 0;

      const finish = () => {
        if (finished) return;
        finished = true;
        this.hearing = false;
        clearInterval(timer);
        try { if (rec.state !== 'inactive') rec.stop(); } catch { /* yok say */ }
      };

      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };

      // Konuşmadan önceki uzun sessizlik gönderilmez (daha hızlı tanıma, daha az "uydurma" cümle)
      const rangeFrom = () => (heardAt ? Math.max(pcmFrom, heardAt - Math.round(eng.pcmRate * 0.8)) : pcmFrom);
      const sttPost = async (body, type, signal, isSpec = false) => {
        const headers = { 'Content-Type': type };
        if (isSpec) headers['X-Jarvis-Spec'] = '1'; // erken tanıma: ücretsiz sınır doluysa sunucu hiç denemez
        const r = await fetch('/api/stt', { method: 'POST', headers, body, signal });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw Object.assign(new Error(j.message || 'stt'), { code: 'cloud', message: j.message, soft: Boolean(j.soft) });
        return typeof j.text === 'string' ? j.text.trim() : '';
      };
      const sttPcm = (signal, isSpec = false) => {
        const pcm = eng.pcmRange(rangeFrom());
        if (!pcm.length) return Promise.resolve(''); // mikrofon kapandı: gönderilecek ses yok
        return sttPost(encodeWav(pcm, eng.pcmRate), 'audio/wav', signal, isSpec);
      };
      let specLeft = 2; // bir konuşmada en fazla 2 erken tanıma (ücretsiz dakikalık sınır çabuk dolmasın)

      // Erken tanıma: kısa bir duraklamada kayıt arka planda yazıya çevrilmeye başlar. Konuşma sürerse sonucu atılır;
      // gerçekten susulduysa hazır sonuç kullanılır (beklemeden cevap, ama söz de kesilmez).
      let spec = null; // { p, ctl }
      const dropSpec = () => { if (spec) { try { spec.ctl.abort(); } catch { /* yok say */ } spec = null; } };
      let extendLeft = opts.wake ? 0 : 2; // yarım cümlede en fazla 2 kez daha dinlenir
      let extending = 0;                  // yarım cümle sonrası bekleme süresi (ms), 0 = beklemiyor
      let lastText = '';
      let resolving = false;

      const finalize = async () => {
        // PCM ile: kayıt durmaz, gerekirse dinlemeye geri dönülebilir
        if (resolving) return;
        resolving = true;
        if (opts.wake && performance.now() - heardT - silentMs < 350) { stopAll(); return resolve(''); }
        if (opts.onSend) opts.onSend();
        const sp = spec;
        const fail = (e) => { stopAll(); reject(e && e.code ? e : Object.assign(new Error('stt'), { code: 'cloud', message: 'Konuşma tanımaya ulaşılamadı.' })); };
        let text = '';
        try {
          text = sp ? await sp.p : await sttPcm();
        } catch (err) {
          if (aborted) { stopAll(); return resolve(''); }
          if (silentMs === 0 && !finished) { resolving = false; return; } // yeniden konuşmaya başladı: dinlemeye devam
          if (!sp) return fail(err);
          // Erken tanıma olmadı (sınır/yoğunluk): cümle atılmaz, tamamı bir kez normal yoldan yazıya çevrilir
          try { text = await sttPcm(); } catch (e2) { return fail(e2); }
        }
        if (spec === sp) spec = null;
        if (aborted) { stopAll(); return resolve(''); }
        // Konuşma tanınırken kullanıcı yeniden konuşmaya başladıysa: dinlemeye devam (sonuç atılır)
        if (silentMs === 0 && !finished) { resolving = false; return; }
        if (text && extendLeft > 0 && looksUnfinished(text) && performance.now() - heardT < 28000) {
          extendLeft--;
          lastText = text;
          extending = 1;
          resolving = false;
          if (onInterim) onInterim('🎙️ … devam edin');
          return;
        }
        stopAll();
        if (onInterim && text) onInterim('Anlaşılıyor…');
        resolve(text);
      };
      const stopAll = () => {
        if (finished) { clearInterval(timer); return; }
        finished = true;
        this.hearing = false;
        this.active = null;
        clearInterval(timer);
        dropSpec();
      };

      if (usePcm) {
        rec.onstop = () => {
          this.active = null;
          if (aborted || !heard) { stopAll(); return resolve(''); }
          if (!resolving) finalize();
        };
      } else {
        rec.onstop = async () => {
          this.active = null;
          if (aborted || !heard) return resolve('');
          if (opts.wake && performance.now() - heardT - silentMs < 350) return resolve('');
          if (opts.onSend) opts.onSend();
          if (onInterim) onInterim('Anlaşılıyor…');
          try {
            const type = (rec.mimeType || 'audio/webm').split(';')[0];
            resolve(await sttPost(new Blob(chunks, { type }), type));
          } catch (err) {
            reject(err && err.code ? err : Object.assign(new Error('stt'), { code: 'cloud', message: 'Konuşma tanımaya ulaşılamadı.' }));
          }
        };
      }

      const hold = () => {
        const p = this.pauseMs || 1300; // kullanıcı ayarı: cümle sonu için beklenen sessizlik
        return performance.now() - heardT > 5000 ? p + 250 : p; // uzun konuşmada (düşünerek konuşurken) biraz daha sabırlı
      };

      timer = setInterval(() => {
        const lv = this.engine.getLevel(true);
        const elapsed = performance.now() - t0;
        // Ortam gürültüsü: ilk 300 ms'nin ve sessiz anların en düşük seviyesi (yavaşça yükselebilir).
        base = lv < base ? lv : base + (lv - base) * 0.002;
        if (elapsed < 300 && !opts.barge) return;
        const th = Math.min(0.5, Math.max(0.15, base + (this.sens || 0.12))); // hassasiyet ayarı: ortam gürültüsünün ne kadar üstü konuşma sayılır
        this.lastTh = th; this.lastBase = base;
        if (!heard) {
          if (lv > th) {
            if (++above >= 3) { heard = true; this.hearing = true; heardT = performance.now(); heardAt = usePcm ? eng.pcmNow() : 0; peak = lv; if (onInterim) onInterim('🎙️ …'); }
          } else above = 0;
          if (elapsed > (opts.wake ? 30000 : 8000)) finish(); // hiç konuşulmadı
          return;
        }
        peak = lv > peak ? peak + (lv - peak) * 0.4 : peak - (peak - lv) * 0.004;
        // Sessizlik: eşiğin altı YA DA konuşma seviyesinin belirgin altı (fan, TV gibi sürekli gürültüde de cümle sonu anlaşılır)
        const quiet = lv < th - 0.05 || (peak - base > 0.2 && lv < base + (peak - base) * 0.42);
        if (quiet) {
          silentMs += 50;
          if (usePcm) {
            if (extending) {
              // Yarım kalan cümle: biraz daha bekle, konuşma gelmezse duyulanı gönder
              extending += 50;
              if (extending >= 2200) { extending = 0; extendLeft = 0; this.hearing = false; stopAll(); if (onInterim) onInterim('Anlaşılıyor…'); resolve(lastText); }
            } else if (!resolving) {
              if (!spec && specLeft > 0 && silentMs >= 550 && !opts.wake) { specLeft--; const ctl = new AbortController(); spec = { ctl, p: sttPcm(ctl.signal, true) }; spec.p.catch(() => {}); }
              if (silentMs >= (opts.wake ? 900 : hold())) { this.hearing = false; finalize(); }
            }
          } else if (silentMs >= hold()) finish();
        } else {
          if (silentMs) { dropSpec(); this.hearing = true; }
          silentMs = 0;
          if (extending) { extending = 0; if (onInterim) onInterim('🎙️ …'); }
        }
        const maxTalk = opts.wake ? 9000 : 30000; // en fazla 30 sn tek seferde konuşma
        if (performance.now() - heardT > maxTalk) { if (usePcm) { if (!resolving) { extendLeft = 0; finalize(); } } else finish(); }
        if (elapsed > (opts.wake ? 40000 : 45000) && !resolving) { if (usePcm) { extendLeft = 0; extending = 0; finalize(); } else finish(); }
      }, 50);

      this.active = {
        stop: () => { if (usePcm) { if (!heard) { stopAll(); resolve(''); } else if (!resolving) { extendLeft = 0; extending = 0; finalize(); } } else finish(); },
        abort: () => { aborted = true; if (usePcm) { stopAll(); dropSpec(); resolve(''); } else finish(); },
      };
      rec.start(250);
      if (onInterim) onInterim(opts.barge ? '🎙️ …' : '…');
    });
  }

  stop() { if (this.active) this.active.stop(); }
  abort() { if (this.active) this.active.abort(); }
}

// Cümle yarım mı kaldı? ("… ve", "… ama", "… olursa", "… gidip" gibi bitenler): o zaman biraz daha dinlenir.
const UNFINISHED_WORDS = new Set(['ve', 'veya', 'ya', 'yada', 'ile', 'ama', 'fakat', 'ancak', 'lakin', 'çünkü', 'yani', 'şey', 'mesela', 'örneğin', 'sonra', 'ki', 'için', 'gibi', 'kadar', 'eğer', 'hem', 'bir', 'bu', 'şu', 'daha', 'en', 'çok', 'benim', 'senin', 'bana', 'beni', 'sana', 'seni', 'onu', 'bunu', 'şunu', 'bunun', 'onun', 'hangi', 'iki', 'üç', 'ayrıca', 'hatta', 'yoksa', 'and', 'or', 'but', 'the', 'to', 'of']);
export function looksUnfinished(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/(,|…|\.\.\.|-|:)\s*$/.test(t)) return true;
  const w = (t.toLocaleLowerCase('tr-TR').replace(/[.!?;"'”]+$/u, '').match(/[\p{L}']+$/u) || [''])[0];
  if (!w) return false;
  if (UNFINISHED_WORDS.has(w)) return true;
  // Bağlaç ekleri: -ırsa/-erse (şart), -ınca/-ince, -ıp/-üp, -arak/-erek, -dığında
  return w.length > 4 && /(r|y|maz|mez)(sa|se)$|(ınca|ince|unca|ünce|yınca|yince)$|(ıp|ip|up|üp)$|(arak|erek)$|(dığında|diğinde|duğunda|düğünde|tığında|tiğinde)$/u.test(w);
}

// 16 kHz, 16 bit tek kanallı WAV (Whisper için ideal; küçük dosya).
function encodeWav(samples, rate) {
  const out = 16000;
  const n = Math.floor(samples.length * out / rate);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, out, true); v.setUint32(28, out * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  const ratio = rate / out;
  for (let i = 0; i < n; i++) {
    // basit ortalama ile örnek azaltma (kenar yumuşatma)
    const a = Math.floor(i * ratio);
    const b = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let k = a; k < b; k++) sum += samples[k];
    const x = Math.max(-1, Math.min(1, b > a ? sum / (b - a) : samples[a] || 0));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7FFF, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export class Recognizer {
  constructor() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    this.supported = Boolean(SR);
    this.active = false;
    if (!SR) return;
    this.rec = new SR();
    this.rec.lang = 'tr-TR';
    this.rec.interimResults = true;
    this.rec.continuous = false; // sustuğunuzda kendiliğinden biter
    this.rec.maxAlternatives = 1;
  }

  // Söylenen cümleyi döndürür; hiç konuşulmadıysa ''.
  listen(onInterim) {
    return new Promise((resolve, reject) => {
      if (!this.supported) return reject(Object.assign(new Error('unsupported'), { code: 'service-not-allowed' }));
      let finalText = '';
      let settled = false;
      const r = this.rec;

      r.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const res = e.results[i];
          if (res.isFinal) finalText += res[0].transcript;
          else interim += res[0].transcript;
        }
        if (onInterim) onInterim((finalText + interim).trim());
      };
      r.onerror = (e) => {
        if (settled || e.error === 'no-speech' || e.error === 'aborted') return;
        settled = true;
        reject(Object.assign(new Error(e.error), { code: e.error }));
      };
      r.onend = () => {
        this.active = false;
        if (!settled) {
          settled = true;
          resolve(finalText.trim());
        }
      };

      try {
        r.start();
        this.active = true;
      } catch (err) {
        settled = true;
        reject(Object.assign(err, { code: err.name }));
      }
    });
  }

  // Şimdiye kadar duyulanı göndererek bitirir.
  stop() {
    if (this.active) try { this.rec.stop(); } catch { /* yok say */ }
  }

  // Duyulanı atarak iptal eder.
  abort() {
    if (this.active) try { this.rec.abort(); } catch { /* yok say */ }
  }
}

// Akış halinde gelen metni cümle cümle seslendirir.
export class Speaker {
  constructor() {
    this.supported = 'speechSynthesis' in window;
    this.voice = null;
    this.pending = 0;
    this.speaking = false;
    this.buffer = '';
    this.ended = true;
    this.onStart = null;
    this.onIdle = null;   // cevap sürerken okunacak cümle kalmadığında
    this.onError = null;  // ElevenLabs hatası (tarayıcı sesine geçilir)
    this.onSay = null;    // (metin, saniye): bir parça okunmaya başladığında; ekrandaki yazı sesle birlikte akar
    this._resolveDone = null;
    // ElevenLabs modu
    this.xi = false;
    this.ctx = null;
    this.analyser = null;
    this.queue = [];
    this.current = null;
    this.gen = 0;
    this.abortCtl = new AbortController();
    this.marks = [];      // bir sonraki cümle okunmaya başlayınca çalışacak işler (sahne görselleri)
    this.prevText = '';   // ElevenLabs'e tonlama bağlamı olarak verilen önceki cümle
    if (this.supported) {
      this._pickVoice();
      speechSynthesis.addEventListener('voiceschanged', () => this._pickVoice());
    }
  }

  // fn, sıradaki cümle okunmaya başladığı an çalışır (o cümleye ait görseli göstermek için).
  mark(fn) {
    this.marks.push(fn);
  }

  // ElevenLabs sesini etkinleştirir; ses, verilen AudioContext üzerinden çalınır.
  useElevenLabs(ctx) {
    this.xi = true;
    if (this.ctx === ctx && this.analyser) return;
    this.ctx = ctx;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.levelBuf = new Float32Array(this.analyser.fftSize);
    this.analyser.connect(ctx.destination);
  }

  disableElevenLabs() {
    this.xi = false;
  }

  get usingElevenLabs() {
    return this.xi;
  }

  // Çalan ElevenLabs sesinin seviyesi (0..1); çalmıyorsa null.
  getLevel() {
    if (!this.xi || !this.current || !this.current.src) return null;
    this.analyser.getFloatTimeDomainData(this.levelBuf);
    let sum = 0;
    for (let i = 0; i < this.levelBuf.length; i++) sum += this.levelBuf[i] * this.levelBuf[i];
    const db = 20 * Math.log10(Math.sqrt(sum / this.levelBuf.length) + 1e-9);
    return Math.max(0, Math.min(1, (db + 50) / 40));
  }

  get hasTurkishVoice() {
    return Boolean(this.voice);
  }

  _pickVoice() {
    const voices = speechSynthesis.getVoices().filter((v) => /^tr([-_]|$)/i.test(v.lang));
    const score = (v) => (/natural|online|neural/i.test(v.name) ? 2 : 0) + (v.localService ? 0 : 1);
    voices.sort((a, b) => score(b) - score(a));
    this.voice = voices[0] || null;
  }

  // Kuyruğu beklemeden kısa bir duyuru okur (zamanlayıcı vb.).
  announce(text) {
    if (this.xi) {
      fetchTts(text).then((ab) => this.ctx.decodeAudioData(ab)).then((buf) => {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        src.connect(this.ctx.destination);
        src.start();
      }).catch(() => this._announceBrowser(text));
      return;
    }
    this._announceBrowser(text);
  }

  _announceBrowser(text) {
    if (!this.supported) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'tr-TR';
      if (this.voice) u.voice = this.voice;
      speechSynthesis.speak(u);
    } catch { /* yok say */ }
  }

  // Tarayıcının seslendirmeye izin vermesi için kullanıcı tıklamasıyla bir kez çağrılır.
  unlock() {
    if (!this.supported) return;
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
  }

  // Yeni bir cevap başlatır; tüm cümleler okununca çözülen bir Promise döner.
  begin() {
    this.cancel();
    this.buffer = '';
    this.ended = false;
    return new Promise((resolve) => { this._resolveDone = resolve; });
  }

  push(text) {
    this.buffer += text;
    for (;;) {
      // Önde zaten 2+ cümle bekliyorsa kısa cümleler birleştirilir: daha az parça = cümle arası boşluk yok.
      const ahead = this.queue.length >= 2;
      const re = /[.!?…]+["'”’)\]]*\s+|\n+/g;
      let cut = -1;
      for (let m; (m = re.exec(this.buffer));) {
        cut = m.index + m[0].length;
        if (!ahead || cut >= 140) break;
      }
      if (ahead && cut >= 0 && cut < 140 && this.buffer.length < 240) cut = -1;
      else if (cut < 0 && this.pending === 0 && !this.speaking && this.buffer.length > 45) {
        // İlk parça: uzun cümlenin bitmesini beklemeden virgülden (yoksa boşluktan) başla: Jarvis daha çabuk konuşur.
        const i = this.buffer.lastIndexOf(', ');
        if (i > 20) cut = i + 2;
        else if (this.buffer.length > 90) { const j = this.buffer.lastIndexOf(' ', 80); if (j > 30) cut = j + 1; }
      }
      if (cut < 0 && this.buffer.length > 220) {
        // Noktalama yoksa uzun parçayı virgül/boşluktan böl.
        const i = Math.max(this.buffer.lastIndexOf(', ', 220), this.buffer.lastIndexOf(' ', 220));
        if (i > 40) cut = i + 1;
      }
      if (cut < 0) break;
      this._speak(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut);
    }
  }

  end() {
    if (this.buffer.trim()) this._speak(this.buffer);
    fireAll(this.marks.splice(0)); // ardından cümle gelmeyen görseller
    this.buffer = '';
    this.ended = true;
    this._checkDone();
  }

  cancel() {
    this.gen++;
    this.abortCtl.abort();
    this.abortCtl = new AbortController();
    if (this.current && this.current.src) { try { this.current.src.stop(); } catch { /* yok say */ } }
    this.current = null;
    this.queue = [];
    this.marks = [];
    this.prevText = '';
    if (this.supported) speechSynthesis.cancel();
    this.pending = 0;
    this.speaking = false;
    this.buffer = '';
    this.ended = true;
    this._checkDone();
  }

  _checkDone() {
    if (this.pending === 0 && !this.ended && this.onIdle) this.onIdle();
    if (this.ended && this.pending === 0 && this._resolveDone) {
      const r = this._resolveDone;
      this._resolveDone = null;
      r();
    }
  }

  _speak(raw) {
    const text = raw.replace(/[*_#`>|~]/g, ' ').replace(/\s+/g, ' ').trim();
    // Okunmayan parçalar (yalnızca işaret) bir sonraki cümleyle birlikte ekrana yazılır
    if (!/[\p{L}\p{N}]/u.test(text)) { this.marks.push(() => this._say(raw, 0)); return; }
    const marks = this.marks.splice(0);
    marks.say = raw;
    if (this.xi) return this._speakXi(text, marks);
    this._speakBrowser(text, marks);
  }

  _say(raw, sec) {
    if (this.onSay) { try { this.onSay(raw, sec); } catch (err) { console.warn(err); } }
  }

  // ---------- ElevenLabs: cümleler hemen indirilmeye başlar, sırayla çalınır ----------
  _speakXi(text, marks = []) {
    this.pending++;
    const prev = this.prevText;
    this.prevText = text;
    const item = { text, marks, data: fetchTts(text, this.abortCtl.signal, prev), src: null };
    // Ses gelir gelmez çözülür: sırası gelince beklemeden çalar (cümleler arasında boşluk kalmaz)
    item.decoded = item.data.then((ab) => this.ctx.decodeAudioData(ab));
    item.data.catch(() => {}); // hata, sırası gelince ele alınır
    item.decoded.catch(() => {});
    this.queue.push(item);
    if (!this.current) this._playNext();
  }

  async _playNext() {
    const item = this.queue.shift();
    if (!item) return;
    const gen = this.gen;
    this.current = item;
    let buf;
    try {
      buf = await item.decoded;
      if (gen !== this.gen) return;
    } catch (err) {
      if (gen !== this.gen) return;
      if (err.kind === 'busy' || err.kind === 'bad' || err.kind === 'other' || err.name === 'EncodingError') {
        // Geçici sorun: yalnızca bu cümleyi bilgisayar sesiyle oku, ElevenLabs açık kalsın.
        this.current = null;
        this.pending = Math.max(0, this.pending - 1);
        this._speakBrowser(item.text, item.marks);
        this._checkDone();
        this._playNext();
        return;
      }
      // Kalıcı sorun (anahtar, kota, izin): bu ve kalan cümleleri bilgisayar sesiyle oku.
      this.xi = false;
      if (this.onError) this.onError(err.message || 'Bilinmeyen hata');
      const rest = [item, ...this.queue];
      this.queue = [];
      this.current = null;
      this.pending = Math.max(0, this.pending - rest.length);
      for (const r of rest) this._speakBrowser(r.text, r.marks);
      this._checkDone();
      return;
    }
    if (gen !== this.gen) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.analyser);
    item.src = src;
    src.onended = () => {
      if (gen !== this.gen) return;
      this.current = null;
      this.pending = Math.max(0, this.pending - 1);
      if (this.pending === 0) this.speaking = false;
      this._checkDone();
      this._playNext();
    };
    this.speaking = true;
    if (this.onStart) this.onStart();
    fireAll(item.marks);
    if (item.marks.say != null) this._say(item.marks.say, buf.duration);
    src.start();
  }

  // ---------- Tarayıcı sesi ----------
  _speakBrowser(text, marks = []) {
    const say = marks.say;
    const sayNow = () => { if (say != null && !marks.said) { marks.said = true; this._say(say, text.length / 14); } };
    if (!this.supported) { fireAll(marks); sayNow(); return; }

    let u;
    try {
      u = new SpeechSynthesisUtterance(text);
      u.lang = 'tr-TR';
      u.rate = 1.05 * (this.rate || 1);
      if (this.voice) u.voice = this.voice;
    } catch (err) {
      console.warn('Seslendirme ayarlanamadı:', err);
      if (!u) { fireAll(marks); sayNow(); return; }
    }
    this.pending++;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      fireAll(marks.splice(0)); // okunmadan biten cümlenin görseli de gösterilsin
      sayNow();
      clearTimeout(watchdog);
      this.pending = Math.max(0, this.pending - 1);
      if (this.pending === 0) this.speaking = false;
      this._checkDone();
    };
    // Bazı tarayıcılarda onend hiç gelmeyebilir; takılmamak için cömert bir üst süre.
    const watchdog = setTimeout(finish, 4000 + text.length * 120 + this.pending * 2000);

    u.onstart = () => {
      this.speaking = true;
      if (this.onStart) this.onStart();
      fireAll(marks.splice(0));
      sayNow();
    };
    u.onend = finish;
    u.onerror = finish;
    try {
      speechSynthesis.speak(u);
    } catch (err) {
      console.warn('Seslendirme başarısız:', err);
      finish();
    }
  }
}

function fireAll(fns) {
  for (const f of fns) { try { f(); } catch (err) { console.warn(err); } }
}

// ElevenLabs'in ücretsiz planı aynı anda yalnızca birkaç isteğe izin verir: en fazla 2 istek.
let ttsActive = 0;
const ttsWaiting = [];
async function limited(fn) {
  while (ttsActive >= 2) await new Promise((r) => ttsWaiting.push(r));
  ttsActive++;
  try { return await fn(); } finally {
    ttsActive--;
    const next = ttsWaiting.shift();
    if (next) next();
  }
}

function fetchTts(text, signal, previousText = '') {
  return limited(() => fetchTtsNow(text, signal, previousText));
}

async function fetchTtsNow(text, signal, previousText = '') {
  if (signal && signal.aborted) throw Object.assign(new Error('iptal'), { name: 'AbortError' });
  const r = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, previousText }),
    signal,
  });
  if (!r.ok) {
    let msg = `Ses alınamadı (${r.status}).`;
    let kind = 'other';
    try { const j = await r.json(); msg = j.message || msg; kind = j.kind || kind; } catch { /* yok say */ }
    throw Object.assign(new Error(msg), { kind });
  }
  return r.arrayBuffer();
}
