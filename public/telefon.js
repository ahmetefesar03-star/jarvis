'use strict';
// JARVIS telefon sayfası: aynı Wi-Fi'deki bilgisayardaki Jarvis'e yazar.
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
  sp.onclick = () => { speakOn = !speakOn; sp.classList.toggle('off', !speakOn); try { localStorage.setItem('jarvis.phone.speak', speakOn ? '1' : '0'); } catch (e) { /* yok say */ } if (!speakOn) speechSynthesis.cancel(); };

  const conn = $('conn');
  async function api(path, body) {
    return fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: Object.assign({ 'X-Jarvis-Key': key }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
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
  function say(text) {
    if (!speakOn || !('speechSynthesis' in window) || !text) return;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'tr-TR';
    const v = speechSynthesis.getVoices().find((x) => /^tr/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }

  let busy = false;
  let photo = null;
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
    try {
      const r = await api('chat', { text: text || 'Bu fotoğrafta ne var?', images });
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
          if (ev.t === 'text' || ev.t === 'error') { out += (ev.t === 'error' && out ? ' ' : '') + ev.v; bot.textContent = out.trim() || '…'; }
          else if (ev.t === 'status') { if (!status) status = add('status', ''); status.textContent = ev.v; }
          else if (ev.t === 'visual' && ev.v && ev.v.baslik && !out) { bot.textContent = ev.v.baslik + '…'; }
          else if (ev.t === 'confirm') askConfirm(ev);
          log.scrollTop = log.scrollHeight;
        }
      }
    } catch (e) {
      out = 'Bağlantı sorunu: ' + e.message;
      bot.textContent = out;
    } finally {
      if (status) status.remove();
      if (!out.trim()) bot.textContent = '(cevap yok)';
      say(out.trim());
      busy = false;
      $('send').disabled = false;
    }
  }
  function askConfirm(ev) {
    const d = add('bot', '⚙️ ' + (ev.title || 'Onay') + (ev.detail ? '\n' + ev.detail : ''));
    const a = document.createElement('div');
    a.className = 'actions';
    const mk = (label, ok) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.onclick = () => { a.remove(); api('confirm', { id: ev.id, ok }); }; return b; };
    a.append(mk('✓ Onayla', true), mk('✕ Vazgeç', false));
    d.appendChild(a);
  }

  // Güvenli bağlantıda (uzaktan, https) telefonun kendi konuşma tanıması kullanılabilir.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR && window.isSecureContext) {
    const mic = $('mic');
    mic.hidden = false;
    let rec = null;
    mic.onclick = () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = 'tr-TR';
      rec.interimResults = true;
      let final = '';
      mic.classList.add('on');
      rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) final += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
        }
        $('text').value = (final + interim).trim();
      };
      rec.onend = () => { mic.classList.remove('on'); rec = null; const t = $('text').value.trim(); $('text').value = ''; if (t) send(t); };
      rec.onerror = () => {};
      try { speechSynthesis.cancel(); rec.start(); } catch (e) { mic.classList.remove('on'); rec = null; }
    };
  }

  $('form').onsubmit = (e) => { e.preventDefault(); const t = $('text').value.trim(); $('text').value = ''; send(t); };
  document.querySelectorAll('#quick button').forEach((b) => { b.onclick = () => send(b.dataset.q); });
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
})();
