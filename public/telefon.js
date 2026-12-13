'use strict';
// JARVIS telefon sayfası: bilgisayardaki Jarvis'le yazışır ya da bilgisayardaki gibi sesli konuşur.
// Ses: cevaplar bilgisayardaki Jarvis'in sesiyle (Microsoft / ElevenLabs / Piper) okunur.
// Sesli sohbet: küreye bir kez dokunulur; Jarvis dinler, sustuğunuzu anlar, cevaplar, yeniden dinler.
(function () {
  const $ = (id) => document.getElementById(id);
  const log = $('log');
  const KEY = 'jarvis.phone.key';
  const m = location.hash.match(/k=([\w-]+)/);
  if (m) { try { localStorage.setItem(KEY, m[1]); } catch (e) { /* yok say */ } history.replaceState(null, '', location.pathname); }
  let key = '';
  try { key = localStorage.getItem(KEY) || (m && m[1]) || ''; } catch (e) { key = (m && m[1]) || ''; }
  if (!key) { $('nokey').hidden = false; return; }

  let speakOn = true;
  try { speakOn = localStorage.getItem('jarvis.phone.speak') !== '0'; } catch (e) { /* yok say */ }
  const sp = $('speak-toggle');
  sp.classList.toggle('off', !speakOn);
  sp.onclick = () => {
    unlockAudio();
    speakOn = !speakOn;
    sp.classList.toggle('off', !speakOn);
    try { localStorage.setItem('jarvis.phone.speak', speakOn ? '1' : '0'); } catch (e) { /* yok say */ }
    if (!speakOn && voice) voice.stop();
  };

  const conn = $('conn');
  function api(path, body, signal) {
    return fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: Object.assign({ 'X-Jarvis-Key': key }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  }
  async function ping() {
    try {
      const r = await api('ping');
      if (r.status === 401) { conn.textContent = 'anahtar geçersiz: karekodu yeniden okutun'; conn.className = 'conn err'; return; }
      const j = await r.json();
      conn.textContent = '● bağlı · ' + j.ad;
      conn.className = 'conn ok';
    } catch (e) {
      conn.textContent = 'bilgisayara ulaşılamıyor (aynı Wi-Fi mi? Jarvis açık mı?)';
      conn.className = 'conn err';
    }
  }
  ping();
  setInterval(ping, 15000);

  function add(cls, text, img) {
    const d = document.createElement('div');
    d.className = 'msg ' + cls;
    if (img) { const i = document.createElement('img'); i.src = img; d.appendChild(i); }
    if (text) d.appendChild(document.createTextNode(text));
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
    return d;
  }

  // ---------- Küre durumu ----------
  const talk = $('talk');
  const talkLabel = $('talk-label');
  function setTalk(state, label, err) {
    talk.className = 'talk' + (state ? ' ' + state : '');
    talkLabel.textContent = label || '';
    talkLabel.className = 'talk-label' + (err ? ' err' : '');
  }

  // ---------- Ses çalma: bilgisayardaki Jarvis'in sesi ----------
  const player = new Audio();
  player.preload = 'auto';
  let audioUnlocked = false;
  function unlockAudio() { // iPhone: ses yalnızca bir dokunuştan sonra çalınabilir
    if (audioUnlocked) return;
    audioUnlocked = true;
    player.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
    player.play().catch(() => {});
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  }
  function fallbackSay(text) { // bilgisayardan ses alınamazsa telefonun kendi sesi
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) return resolve();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'tr-TR';
      const v = speechSynthesis.getVoices().find((x) => /^tr/i.test(x.lang));
      if (v) u.voice = v;
      u.onend = u.onerror = () => resolve();
      speechSynthesis.speak(u);
      setTimeout(resolve, 2000 + text.length * 120);
    });
  }
  // Bir cevabın sesi: cümleler geldikçe sese çevrilir (önden hazırlanır), sırayla çalınır.
  let voice = null;
  function makeVoice() {
    const q = [];
    let playing = false;
    let ended = false;
    let stopped = false;
    let prev = '';
    let wake = null;
    let doneResolve;
    const done = new Promise((r) => { doneResolve = r; });
    const self = {
      speaking: false,
      done,
      push(text) {
        const t = String(text || '').replace(/\s+/g, ' ').trim();
        if (stopped || !t) return;
        const ctl = new AbortController();
        const item = { text: t, ctl, audio: api('tts', { text: t.slice(0, 1000), previousText: prev }, ctl.signal).then((r) => (r.ok ? r.blob() : null)).catch(() => null) };
        prev = (prev + ' ' + t).slice(-400);
        q.push(item);
        pump();
      },
      end() { ended = true; if (!playing && !q.length) finish(); },
      stop() {
        stopped = true;
        q.splice(0).forEach((it) => it.ctl.abort());
        try { player.pause(); } catch (e) { /* yok say */ }
        if ('speechSynthesis' in window) speechSynthesis.cancel();
        if (wake) wake();
        finish();
      },
    };
    function finish() { self.speaking = false; doneResolve(); }
    function playBlob(blob) {
      return new Promise((resolve) => {
        const url = URL.createObjectURL(blob);
        const fin = () => { player.onended = player.onerror = null; wake = null; URL.revokeObjectURL(url); resolve(); };
        wake = fin;
        player.onended = fin;
        player.onerror = fin;
        player.src = url;
        const p = player.play();
        if (p && p.catch) p.catch(fin);
      });
    }
    async function pump() {
      if (playing) return;
      playing = true;
      while (q.length && !stopped) {
        const it = q.shift();
        const blob = await it.audio;
        if (stopped) break;
        self.speaking = true;
        if (onSpeakStart) onSpeakStart();
        if (blob && blob.size > 200) await playBlob(blob);
        else await fallbackSay(it.text);
      }
      playing = false;
      if (stopped || (ended && !q.length)) finish();
    }
    return self;
  }
  let onSpeakStart = null;

  // Gelen yazıyı cümlelere böler (ilk cümle hemen okunsun, sonrakiler birleşerek akıcı olsun)
  function makeSplitter(onSentence) {
    let buf = '';
    let first = true;
    return {
      add(t) {
        buf += t;
        for (;;) {
          const re = /[.!?…:;]+["')\]]?\s|\n+/g;
          let cut = -1;
          let mt;
          while ((mt = re.exec(buf))) {
            const end = mt.index + mt[0].length;
            if (end >= (first ? 12 : 60)) { cut = end; break; }
          }
          if (cut < 0) return;
          const s = buf.slice(0, cut);
          buf = buf.slice(cut);
          first = false;
          onSentence(s);
        }
      },
      flush() { if (buf.trim()) onSentence(buf); buf = ''; },
    };
  }

  // ---------- Mesaj gönderme ----------
  let busy = false;
  let photo = null;
  let chatCtl = null;
  async function send(text) {
    if (busy || (!text && !photo)) return;
    busy = true;
    $('send').disabled = true;
    const images = photo ? [photo.img] : [];
    add('me', text || '(fotoğraf)', photo ? photo.url : null);
    photo = null;
    const bot = add('bot', '…');
    let out = '';
    let status = null;
    if (voice) voice.stop();
    if (listener) listener.abort(); // yazarak gönderildi: Jarvis'in kendi sesi konuşma sanılmasın
    const v = speakOn ? makeVoice() : null;
    voice = v;
    const split = makeSplitter((s) => { if (v) v.push(s); });
    if (convo) setTalk('dusunuyor', 'Düşünüyor…');
    chatCtl = new AbortController();
    try {
      const r = await api('chat', { text: text || 'Bu fotoğrafta ne var?', images }, chatCtl.signal);
      if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.message || ('Hata ' + r.status)); }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          if (!line.trim()) continue;
          let ev; try { ev = JSON.parse(line); } catch (e) { continue; }
          if (ev.t === 'text' || ev.t === 'error') {
            const piece = (ev.t === 'error' && out ? ' ' : '') + ev.v;
            out += piece;
            split.add(piece);
            bot.textContent = out.trim() || '…';
          } else if (ev.t === 'status') { if (!status) status = add('status', ''); status.textContent = ev.v; }
          else if (ev.t === 'visual' && ev.v && ev.v.baslik && !out) { bot.textContent = ev.v.baslik + '…'; }
          else if (ev.t === 'confirm') askConfirm(ev);
          log.scrollTop = log.scrollHeight;
        }
      }
    } catch (e) {
      if (e.name !== 'AbortError') {
        const msg = 'Bağlantı sorunu: ' + e.message;
        out += (out ? ' ' : '') + msg;
        split.add(' ' + msg + ' ');
        bot.textContent = out;
      }
    } finally {
      chatCtl = null;
      if (status) status.remove();
      if (!out.trim()) bot.textContent = '(cevap yok)';
      split.flush();
      if (v) v.end();
      busy = false;
      $('send').disabled = false;
    }
    if (v) await v.done;
  }
  function askConfirm(ev) {
    const d = add('bot', '⚙️ ' + (ev.title || 'Onay') + (ev.detail ? '\n' + ev.detail : ''));
    const a = document.createElement('div');
    a.className = 'actions';
    const mk = (label, ok) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = () => { a.remove(); api('confirm', { id: ev.id, ok }); }; return b; };
    a.append(mk('✓ Onayla', true), mk('✕ Vazgeç', false));
    d.appendChild(a);
  }

  // ---------- Mikrofon: ses seviyesi, geriye dönük kayıt ----------
  let audioCtx = null;
  let micStream = null;
  let level = 0;
  const pre = [];        // son ~1,3 sn (söz kesilince ilk kelimeler kaybolmasın)
  let preLen = 0;
  let listener = null;   // dinlenen konuşma
  let bargeTicks = 0;
  let speakFloor = 1;
  async function micInit() {
    if (audioCtx && micStream) { if (audioCtx.state === 'suspended') await audioCtx.resume(); return; }
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC();
    if (audioCtx.state === 'suspended') await audioCtx.resume();
    const src = audioCtx.createMediaStreamSource(micStream);
    const proc = audioCtx.createScriptProcessor(2048, 1, 1);
    src.connect(proc);
    proc.connect(audioCtx.destination); // çıkış sessizdir; bazı tarayıcılar bağlı değilse işlemez
    proc.onaudioprocess = (e) => {
      const d = new Float32Array(e.inputBuffer.getChannelData(0));
      let sum = 0;
      for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      const db = 20 * Math.log10(Math.sqrt(sum / d.length) + 1e-9);
      level = Math.max(0, Math.min(1, (db + 60) / 50));
      const ms = d.length / audioCtx.sampleRate * 1000;
      pre.push(d); preLen += d.length;
      while (preLen - pre[0].length > audioCtx.sampleRate * 1.3) preLen -= pre.shift().length;
      if (listener) listener.tick(d, level, ms);
      else bargeCheck(level);
    };
  }
  // Jarvis konuşurken siz konuşmaya başlarsanız susar ve sizi dinler (telefonun yankı engellemesiyle)
  function bargeCheck(lv) {
    if (!convo || !voice || !voice.speaking) { bargeTicks = 0; speakFloor = 1; return; }
    speakFloor = Math.min(speakFloor, lv) + 0.0005;
    if (lv > Math.max(0.5, speakFloor + 0.28)) {
      if (++bargeTicks >= 8) { bargeTicks = 0; bargeNow = true; if (chatCtl) chatCtl.abort(); voice.stop(); }
    } else bargeTicks = Math.max(0, bargeTicks - 1);
  }
  let bargeNow = false;

  const UNF = new Set(['ve', 'veya', 'ya', 'ile', 'ama', 'fakat', 'ancak', 'çünkü', 'yani', 'şey', 'mesela', 'örneğin', 'sonra', 'ki', 'için', 'gibi', 'kadar', 'eğer', 'hem', 'bir', 'bu', 'şu', 'daha', 'en', 'çok', 'benim', 'senin', 'bana', 'beni', 'onu', 'bunu', 'şunu', 'hangi', 'ayrıca', 'hatta', 'yoksa']);
  function unfinished(text) {
    const t = String(text || '').trim();
    if (/(,|…|\.\.\.|-|:)\s*$/.test(t)) return true;
    const w = (t.toLocaleLowerCase('tr-TR').replace(/[.!?;"']+$/u, '').match(/[\p{L}']+$/u) || [''])[0];
    if (!w) return false;
    if (UNF.has(w)) return true;
    return w.length > 4 && /(r|y|maz|mez)(sa|se)$|(ınca|ince|unca|ünce)$|(ıp|ip|up|üp)$|(arak|erek)$|(dığında|diğinde|duğunda|düğünde)$/u.test(w);
  }

  // Bir konuşmayı dinler: { samples, rate } ya da (konuşulmadıysa) null
  function listenOnce(opts) {
    return new Promise((resolve) => {
      const rate = audioCtx.sampleRate;
      const chunks = opts.barge ? pre.slice() : [];
      let heard = Boolean(opts.barge);
      let heardT = opts.barge ? -300 : 0;
      let t = 0;
      let base = 1;
      let above = 0;
      let silent = 0;
      let peak = heard ? level : 0;
      const done = (ok) => {
        listener = null;
        if (!ok || !heard) return resolve(null);
        let n = 0;
        chunks.forEach((c) => { n += c.length; });
        const all = new Float32Array(n);
        let o = 0;
        chunks.forEach((c) => { all.set(c, o); o += c.length; });
        resolve({ samples: all, rate });
      };
      listener = {
        abort: () => done(false),
        tick(d, lv, ms) {
          t += ms;
          base = lv < base ? lv : base + (lv - base) * 0.003;
          const th = Math.min(0.5, Math.max(0.2, base + 0.14));
          if (!heard) {
            chunks.push(d);
            let len = 0;
            for (const c of chunks) len += c.length;
            while (chunks.length > 1 && len - chunks[0].length > rate * 0.8) len -= chunks.shift().length; // konuşmadan önceki 0,8 sn
            if (t < 300) return;
            if (lv > th) { if (++above >= 3) { heard = true; heardT = t; peak = lv; } } else above = 0;
            if (t > opts.wait) done(false);
            return;
          }
          chunks.push(d);
          peak = lv > peak ? peak + (lv - peak) * 0.4 : peak - (peak - lv) * 0.004;
          const quiet = lv < th - 0.05 || (peak - base > 0.2 && lv < base + (peak - base) * 0.42);
          silent = quiet ? silent + ms : 0;
          if (silent >= (t - heardT > 5000 ? 1550 : 1300)) done(true); // kısa duraklamada söz kesilmesin
          else if (t - heardT > 30000) done(true);
        },
      };
    });
  }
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
      const a = Math.floor(i * ratio);
      const b = Math.min(samples.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let k = a; k < b; k++) sum += samples[k];
      const x = Math.max(-1, Math.min(1, b > a ? sum / (b - a) : samples[a] || 0));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7FFF, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }
  async function stt(rec) {
    const r = await fetch('/api/stt', { method: 'POST', headers: { 'X-Jarvis-Key': key, 'Content-Type': 'audio/wav' }, body: encodeWav(rec.samples, rec.rate) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || ('Hata ' + r.status));
    return typeof j.text === 'string' ? j.text.trim() : '';
  }

  // ---------- Sesli sohbet döngüsü ----------
  let convo = false;
  let convoRun = 0;
  const secureHelp = 'Sesli konuşma için güvenli bağlantı gerekiyor. Bilgisayarda AYARLAR → Telefon bölümündeki karekodu yeniden okutun (adres https:// ile başlamalı).';
  talk.onclick = async () => {
    unlockAudio();
    if (convo) { stopConvo(); return; }
    if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setTalk('', 'Güvenli bağlantı gerekiyor', true);
      add('status', secureHelp);
      return;
    }
    try { await micInit(); } catch (e) {
      setTalk('', 'Mikrofon izni verilmedi', true);
      add('status', 'Mikrofona izin verin: adres çubuğundaki kilit simgesi → İzinler → Mikrofon.');
      return;
    }
    convo = true;
    loop(++convoRun);
  };
  function stopConvo() {
    convo = false;
    convoRun++;
    if (listener) listener.abort();
    if (voice) voice.stop();
    setTalk('', 'Dokun, konuşalım');
  }
  onSpeakStart = () => { if (convo) setTalk('konusuyor', 'Konuşuyor… (söze girebilirsiniz)'); };
  async function loop(run) {
    let idle = 0;
    while (convo && run === convoRun) {
      if (busy) { await new Promise((r) => setTimeout(r, 200)); continue; }
      const barge = bargeNow;
      bargeNow = false;
      setTalk('dinliyor', barge ? 'Dinliyorum…' : 'Dinliyorum… (bitirmek için küreye dokunun)');
      const rec = await listenOnce({ wait: 15000, barge });
      if (!convo || run !== convoRun) return;
      if (!rec) {
        if (++idle >= 8) { stopConvo(); setTalk('', 'Uzun süre konuşulmadı. Dokun, devam edelim'); return; } // ~2 dk
        continue;
      }
      idle = 0;
      setTalk('anlasiliyor', 'Anlaşılıyor…');
      let text = '';
      try {
        text = await stt(rec);
        // Cümle yarım kaldıysa ("… ve", "… ama", "… olursa"): biraz daha dinle, hepsini birlikte yazıya çevir
        for (let k = 0; k < 2 && text && unfinished(text) && convo && run === convoRun; k++) {
          setTalk('dinliyor', 'Dinliyorum… devam edin');
          const more = await listenOnce({ wait: 2500, barge: false });
          if (!more) break;
          const all = new Float32Array(rec.samples.length + more.samples.length);
          all.set(rec.samples); all.set(more.samples, rec.samples.length);
          rec.samples = all;
          setTalk('anlasiliyor', 'Anlaşılıyor…');
          text = await stt(rec);
        }
      } catch (e) {
        setTalk('', e.message, true);
        await new Promise((r) => setTimeout(r, 2500));
        continue;
      }
      if (!convo || run !== convoRun) return;
      if (!text) continue;
      await send(text);
    }
  }

  $('form').onsubmit = (e) => { e.preventDefault(); unlockAudio(); const t = $('text').value.trim(); $('text').value = ''; send(t); };
  document.querySelectorAll('#quick button').forEach((b) => { b.onclick = () => { unlockAudio(); send(b.dataset.q); }; });
  $('photo').onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const bmp = await createImageBitmap(f);
    const k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', 0.85);
    photo = { url, img: { type: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) } };
    $('text').placeholder = 'Fotoğraf hazır: sorunuzu yazın, ya da ➤';
    $('text').focus();
  };
  if (!window.isSecureContext) setTalk('', 'Sesli konuşma için karekodu yeniden okutun (https)', true);
})();
