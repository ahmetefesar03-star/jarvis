import { Orb } from './orb.js';
import { AudioEngine } from './audio.js';
import { Recognizer, CloudRecognizer, Speaker, recognitionErrorMessage } from './speech.js';
import { askClaude, sendConfirm, resetChat, ChatError } from './chat.js';
import { SceneView } from './scene.js';
import { GestureControl } from './gesture.js';

const LABELS = {
  uyku: 'Uykuda',
  dinliyor: 'Dinliyor…',
  dusunuyor: 'Düşünüyor…',
  konusuyor: 'Konuşuyor…',
};
const SENS_KEY = 'asistan.sensitivity';

const JSON_POST = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }; // sunucu yalnızca JSON POST kabul eder
const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const youEl = $('caption-you');
const botEl = $('caption-bot');
const activityEl = $('activity');
const noticeEl = $('notice');
const timersEl = $('timers');
const overlay = $('start-overlay');
const startBtn = $('start-btn');
const startErr = $('start-error');
const panel = $('panel');
const sens = $('sens');
const sensVal = $('sens-val');
const sleepBtn = $('sleep-btn');
const newChatBtn = $('new-chat-btn');
const debugEl = $('debug');
const askForm = $('ask-form');
const askText = $('ask-text');
const confirmBox = $('confirm');
const confirmTitle = $('confirm-title');
const confirmDetail = $('confirm-detail');
const confirmYes = $('confirm-yes');
const confirmNo = $('confirm-no');

const IS_APP = /Electron/i.test(navigator.userAgent); // JARVIS.exe içinde mi?
const engine = new AudioEngine();
// Bağımsız uygulamada tarayıcının konuşma tanıması çalışmadığı için ElevenLabs kullanılır.
const recognizer = (IS_APP || !(window.SpeechRecognition || window.webkitSpeechRecognition))
  ? new CloudRecognizer(engine)
  : new Recognizer();
const NO_STT_MSG = 'Konuşarak kullanmak için AYARLAR → Beyin bölümünden ücretsiz Groq anahtarı (ya da Gemini anahtarı) girin. Şimdilik alttaki kutuya yazabilirsiniz.';
const speaker = new Speaker();
fetch('/api/settings').then((r) => r.json()).then((st) => { speaker.rate = Number(st.speechRate) || 1.15; }).catch(() => {});
let state = 'uyku';
let session = 0;        // her iptalde artar; eski işlerin sonuçları yok sayılır
let sceneOwner = -1;    // ekrandaki görseli hangi tur açtı (tur bitince o kapatır)
// Konuşma bitince görsel kısa süre sonra kapanır (bu arada yeni bir tur yeni görsel açtıysa dokunulmaz)
function clearSceneSoon(turn) { setTimeout(() => { if (sceneOwner === turn) { scene.clear(); sceneOwner = -1; } }, 1500); }
let chatAbort = null;

// ---------- Küre ----------
function levelFor(time) {
  if (state === 'konusuyor') {
    const xl = speaker.getLevel(); // ElevenLabs çalıyorsa gerçek ses seviyesi
    if (xl !== null) return xl;
    // Tarayıcı sesi ses verisi vermediği için konuşurken simülasyon
    if (!speaker.speaking) return 0.1;
    return (Math.sin(time * 9) * 0.5 + 0.5) * (Math.sin(time * 2.3) * 0.3 + 0.7);
  }
  return engine.getLevel();
}
const orb = new Orb($('orb'), levelFor);
const scene = new SceneView($('scene'));
scene.onChange = (on) => orb.setShift(on);
let micOff = false;  // kullanıcı üstteki MİKROFON düğmesiyle kapattı mı
let lastActive = 0; // son etkileşim zamanı (uzun aradan sonra uyanınca karşılama yapılır)
orb.start();

function setState(next) {
  if (!LABELS[next] || next === state) return;
  state = next;
  orb.setState(next);
  if (next === 'uyku') setTimeout(startWakeLoop, 500); // uykudayken "Jarvis" diye seslenince uyanır
  statusEl.textContent = LABELS[next];
  document.body.dataset.state = next;
  videoDuck(next === 'dinliyor' || next === 'konusuyor');
}
window.asistan = { get state() { return state; } }; // konsoldan inceleme için

// ---------- Altyazı ----------
function setYou(text) { youEl.textContent = text ? `Siz: ${text}` : ''; }
function setBot(text) { stopReveal(); botEl.textContent = text ? `Jarvis: ${text}` : ''; }

// Yazı sesle birlikte gelir: her cümle okunmaya başlayınca hızla (en fazla 0,6 sn'de) ekrana yazılır.
const reveal = { done: '', cur: '', shown: 0, t0: 0, ms: 0, raf: 0 };
function stopReveal() { cancelAnimationFrame(reveal.raf); reveal.raf = 0; Object.assign(reveal, { done: '', cur: '', shown: 0 }); }
function revealDraw() {
  const r = reveal;
  const k = r.ms > 0 ? Math.min(1, (performance.now() - r.t0) / r.ms) : 1;
  r.shown = Math.max(r.shown, Math.round(r.cur.length * k));
  const t = (r.done + r.cur.slice(0, r.shown)).replace(/\s+/g, ' ').trim();
  botEl.textContent = t ? `Jarvis: ${t}` : '';
  r.raf = k < 1 ? requestAnimationFrame(revealDraw) : 0;
}
function revealPush(text, sec) {
  const r = reveal;
  r.done += r.cur; // önceki parça bitmediyse hemen tamamlanır
  r.cur = text;
  r.shown = 0;
  r.t0 = performance.now();
  r.ms = Math.min(600, Math.max(0, (sec || 0) * 1000 * 0.3)); // cümle sesle başlar, yazı hızlıca tamamlanır
  cancelAnimationFrame(r.raf);
  revealDraw();
}
function revealFinish(full) {
  cancelAnimationFrame(reveal.raf);
  reveal.raf = 0;
  const t = (full != null ? full : reveal.done + reveal.cur).replace(/\s+/g, ' ').trim();
  reveal.done = full != null ? full : reveal.done + reveal.cur;
  reveal.cur = '';
  botEl.textContent = t ? `Jarvis: ${t}` : '';
}
function setActivity(text) { activityEl.textContent = text || ''; }
let noticeTimer = 0;
function showNotice(text) {
  clearTimeout(noticeTimer);
  noticeEl.textContent = text || '';
  noticeEl.hidden = !text;
}
// Geçici uyarı: bir kez görünür, birkaç saniye sonra kaybolur; aynı uyarı 10 dk içinde tekrar gösterilmez
const flashSeen = new Map();
function flashNotice(text, ms = 5000) {
  const k = text.replace(/\d+/g, '#'); // "12 sn sonra" / "8 sn sonra" aynı uyarı sayılır
  const last = flashSeen.get(k) || 0;
  if (Date.now() - last < 600_000) return;
  flashSeen.set(k, Date.now());
  showNotice(text);
  noticeTimer = setTimeout(() => { if (noticeEl.textContent === text) { noticeEl.textContent = ''; noticeEl.hidden = true; } }, ms);
}

// ---------- Onay penceresi ----------
let confirmId = null;
let confirmTimer = 0;
function openConfirm(ev) {
  confirmId = ev.id;
  confirmTitle.textContent = ev.title;
  confirmDetail.textContent = ev.detail;
  confirmBox.hidden = false;
  confirmNo.focus();
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => closeConfirm(), (ev.timeoutSec || 60) * 1000);
  speaker.announce('Onaylıyor musunuz efendim? Evet ya da hayır deyin.');
  listenConfirm(ev.id);
}
// Onay sesle de verilebilir: "evet / onayla / yap" ya da "hayır / iptal / vazgeç".
const YES_RE = /(?<!\p{L})(evet|onayla\p{L}*|onaylı\p{L}*|tamam|yap|yapabilirsin|olur|kabul|devam|aynen|eyvallah|tabii|tabi)(?!\p{L})/iu;
const NO_RE = /(?<!\p{L})(hayır|hayir|iptal|vazgeç\p{L}*|dur|durdur|yapma|istemiyorum|reddet\p{L}*|olmaz|sakın)(?!\p{L})/iu;
async function listenConfirm(id) {
  if (micOff || !recognizer.supported) return;
  await new Promise((r) => setTimeout(r, 2200)); // "Onaylıyor musunuz" bitsin
  for (let i = 0; i < 3 && confirmId === id; i++) {
    let heard = '';
    try { heard = await recognizer.listen(null, { base: idleBase }); } catch { return; }
    if (confirmId !== id) return;
    heard = String(heard || '').toLocaleLowerCase('tr-TR');
    if (NO_RE.test(heard)) { answerConfirm(false); return; }
    if (YES_RE.test(heard)) { answerConfirm(true); return; }
  }
}
function closeConfirm(id) {
  if (id && id !== confirmId) return;
  clearTimeout(confirmTimer);
  confirmId = null;
  confirmBox.hidden = true;
}
function answerConfirm(ok) {
  if (!confirmId) return;
  const local = localConfirms.get(confirmId);
  if (local) { localConfirms.delete(confirmId); closeConfirm(); local(ok); return; }
  sendConfirm(confirmId, ok);
  closeConfirm();
  setActivity(ok ? '⚙️ Onaylandı' : '✋ Reddedildi');
}
confirmYes.addEventListener('click', () => answerConfirm(true));
confirmNo.addEventListener('click', () => answerConfirm(false));

// ---------- Zamanlayıcılar (sol sütundaki halka) ----------
const timers = new Set();
const RING_LEN = 2 * Math.PI * 52;
const timerArc = $('timer-arc');
const timerMain = $('timer-main');
const timerLabel = $('timer-label');
timerArc.style.strokeDasharray = String(RING_LEN);
timerArc.style.strokeDashoffset = String(RING_LEN);
let stopwatch = null; // { start }

function mmss(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${String(m).padStart(2, '0')}:${r}`;
}

function addTimer(seconds, label) {
  const t = { label, total: seconds, end: Date.now() + seconds * 1000 };
  t.handle = setTimeout(() => {
    timers.delete(t);
    renderTimers();
    beep();
    showNotice(`⏰ ${label}`);
    speaker.announce(`Efendim, hatırlatma: ${label}`);
  }, seconds * 1000);
  timers.add(t);
  renderTimers();
}

function renderTimers() {
  const now = Date.now();
  const list = [...timers].sort((a, b) => a.end - b.end);
  timersEl.replaceChildren(...list.slice(1).map((t) => {
    const d = document.createElement('div');
    d.textContent = `⏰ ${t.label} · ${mmss((t.end - now) / 1000)}`;
    return d;
  }));
  if (list.length) {
    const t = list[0];
    const left = (t.end - now) / 1000;
    timerMain.textContent = mmss(left);
    timerLabel.textContent = t.label.slice(0, 14).toLocaleUpperCase('tr-TR');
    timerArc.style.strokeDashoffset = String(RING_LEN * (1 - Math.max(0, left) / t.total));
  } else if (stopwatch) {
    const el = (now - stopwatch.start) / 1000;
    timerMain.textContent = mmss(el);
    timerLabel.textContent = 'KRONOMETRE';
    timerArc.style.strokeDashoffset = String(RING_LEN * (1 - (el % 60) / 60));
  } else {
    timerMain.textContent = '--:--';
    timerLabel.textContent = 'HAZIR';
    timerArc.style.strokeDashoffset = String(RING_LEN);
  }
}
setInterval(() => {
  if (timers.size || stopwatch) renderTimers();
  if (stopwatch) $('stopwatch-btn').textContent = `⏹ DURDUR · ${mmss((Date.now() - stopwatch.start) / 1000)}`;
}, 500);

document.querySelectorAll('.presets button').forEach((b) => {
  b.addEventListener('click', () => {
    const m = Number(b.dataset.min);
    addTimer(m * 60, `${m} dakika`);
  });
});
$('stopwatch-btn').addEventListener('click', () => {
  if (stopwatch) {
    const el = (Date.now() - stopwatch.start) / 1000;
    stopwatch = null;
    showNotice(`⏱ Kronometre durdu: ${mmss(el)}`);
    $('stopwatch-btn').textContent = '⏱ KRONOMETRE';
  } else {
    stopwatch = { start: Date.now() };
    $('stopwatch-btn').textContent = '⏹ DURDUR · 00:00';
  }
  renderTimers();
});

function beep() {
  const ctx = engine.ctx;
  if (!ctx) return;
  for (let i = 0; i < 3; i++) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.15;
    o.connect(g).connect(ctx.destination);
    const t0 = ctx.currentTime + i * 0.35;
    o.start(t0);
    o.stop(t0 + 0.18);
  }
}

// ---------- Akış ----------
function cancelAll() {
  session++;
  recognizer.abort();
  speaker.cancel();
  if (chatAbort) chatAbort.abort();
  chatAbort = null;
  closeConfirm();
  setActivity('');
}

function goSleep() {
  cancelAll();
  scene.clear();
  setState('uyku');
}

function greeting() {
  const h = new Date().getHours();
  if (h >= 5 && h < 12) return { metin: 'Günaydın efendim. Sizi dinliyorum.', ikon: 'coffee', baslik: 'Günaydın' };
  if (h >= 12 && h < 18) return { metin: 'İyi günler efendim. Buyurun.', ikon: 'sun', baslik: 'İyi günler' };
  if (h >= 18 && h < 23) return { metin: 'İyi akşamlar efendim. Buyurun.', ikon: 'moon', baslik: 'İyi akşamlar' };
  return { metin: 'Bu saatte mi efendim? Peki, buyurun.', ikon: 'moon', baslik: 'Gece mesaisi' };
}

// Alkışla uyanış: küre parlar; uzun bir aradan sonraysa saate göre karşılar, sonra dinler.
async function wake() {
  orb.pulse();
  const longBreak = Date.now() - lastActive > 10 * 60_000;
  lastActive = Date.now();
  if (!longBreak) return listenTurn();
  cancelAll();
  const my = session;
  const g = greeting();
  setYou('');
  setBot(g.metin);
  setState('konusuyor');
  const done = speaker.begin();
  speaker.onStart = null;
  speaker.onIdle = null;
  speaker.onSay = null;
  speaker.mark(() => { if (my === session) { sceneOwner = my; scene.show({ tip: 'ikon', ikon: g.ikon, baslik: g.baslik }); } });
  speaker.push(g.metin);
  speaker.end();
  await done;
  clearSceneSoon(my);
  if (my === session) listenTurn();
}

// Konuşmanız bitince kısa, yumuşak bir "tık" (duyulduğunuzu anlarsınız). Ayarlardan kapatılabilir.
const EARCON_KEY = 'jarvis.earcon';
function earcon() {
  if (pref(EARCON_KEY, '1') !== '1' || !engine.ctx) return;
  try {
    const c = engine.ctx;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(880, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(1320, c.currentTime + 0.06);
    g.gain.setValueAtTime(0.0001, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.06, c.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.12);
    o.connect(g).connect(c.destination);
    o.start();
    o.stop(c.currentTime + 0.13);
  } catch { /* ses yok */ }
}

// Dinle → (konuşma varsa) Claude'a sor → seslendir → tekrar dinle. Sessizlikte uyku.
async function listenTurn(opts = {}) {
  cancelAll();
  const my = session;
  if (micOff) {
    showNotice('Mikrofon kapalı. Üstteki MİKROFON yazısına tıklayarak açın ya da alttaki kutuya yazın.');
    setState('uyku');
    return;
  }
  setState('dinliyor');
  if (!recognizer.supported) {
    showNotice(recognizer instanceof CloudRecognizer ? NO_STT_MSG
      : 'Bu tarayıcı konuşma tanımayı desteklemiyor. Chrome veya Edge kullanın ya da alttaki kutuya yazın.');
    setState('uyku');
    return;
  }
  setYou('…');
  let text;
  try {
    text = await recognizer.listen((t) => {
      if (my !== session) return;
      setYou(t || '…');
      if (t === 'Anlaşılıyor…') { setState('dusunuyor'); earcon(); } // sustuğunuz an: hemen işleme geçildiği belli olsun
    }, opts);
  } catch (err) {
    if (my !== session) return;
    setYou('');
    if (err.code === 'cloud') {
      // Konuşma tanıma bir anlık olmadı (kota, yoğunluk, bağlantı): uyarı bir kez görünüp kaybolur, dinleme sürer
      const m = recognitionErrorMessage(err.code, err.message);
      if (err.soft === false) showNotice(m); else flashNotice(m); // çözüm gerektiren hata ekranda kalır
      if (/kuruluyor/.test(m)) pollLocalStt(); // yerel tanıma kuruluyor: ilerleme ekranda, bitince haber verilir
      if (stayAwake()) {
        setTimeout(() => { if (my === session && state === 'dinliyor') listenTurn(); }, 1500);
        return;
      }
    } else showNotice(recognitionErrorMessage(err.code, err.message));
    setState('uyku');
    return;
  }
  if (my !== session) return;
  if (text && /^(Konuşma tanıma|Groq)/.test(noticeEl.textContent)) showNotice(''); // tanıma yeniden çalıştı: eski uyarı kalkar
  if (!text) {
    setYou('');
    if (stayAwake()) { // uyumadan dinlemeye devam et
      setTimeout(() => { if (my === session && state === 'dinliyor') listenTurn(); }, 250);
      return;
    }
    setState('uyku'); // kimse konuşmadı
    return;
  }
  await handleUserText(text, my);
}

// Kısa panel komutları: yapay zekâya sorulmadan anında yapılır ("harita", "haritayı aç", "kurları göster"…)
const AC = 'a[çc](ar m[ıi]s[ıi]n|abilir misin|s[ıi]na|sana|[ıi]n)?';
const GO = `(${AC}|g[öo]ster(ir misin|sene)?|getir)`;
const QUICK = [
  { re: new RegExp(`^(harita|haritay[ıi]|haritaya bak|harita ${AC}|haritay[ıi] ${GO}|b[üu]y[üu]k harita(y[ıi])?( ${GO})?)$`, 'u'), act: () => openMap(), say: 'Haritayı açtım efendim.' },
  { re: /^haritay[ıi] kapa(t)?$/u, act: () => closeMap(), say: 'Haritayı kapattım efendim.' },
  { re: new RegExp(`^(hava durum\\p{L}*|hava panel\\p{L}*|hava tahmin\\p{L}*) ${GO}$`, 'u'), act: () => openWeather(), say: 'Hava durumunu açtım efendim.' },
  { re: new RegExp(`^((d[öo]viz|kur|piyasa|alt[ıi]n|borsa)\\p{L}*)( (d[öo]viz|kur|piyasa|alt[ıi]n)\\p{L}*)?( panel\\p{L}*)? ${GO}$`, 'u'), act: () => openFx(), say: 'Kurları açtım efendim.' },
  { re: new RegExp(`^sistem\\p{L}*( (bilgi|panel)\\p{L}*)? ${GO}$`, 'u'), act: () => openSys(), say: 'Sistem bilgisini açtım efendim.' },
  { re: new RegExp(`^(takvim\\p{L}*|saat(i|leri)?|d[üu]nya saat\\p{L}*) ${GO}$`, 'u'), act: () => openClock(), say: 'Takvimi açtım efendim.' },
  { re: /^(kapat|kapa|paneli kapat|pencereyi kapat|hepsini kapat|panelleri kapat|geri d[öo]n)$/u, when: () => anyPanelOpen(), act: () => closePanels(), say: 'Kapattım efendim.' },
  { re: /^(ekran\p{L}* sürekli (izle|takip et)\p{L}*|sürekli ekran farkındalığı\p{L}* (aç|başlat)\p{L}*)$/u, act: () => { setScreenAccess(screenAccess() === 'off' ? 'ask' : screenAccess()); setWatch(true).catch((err) => showNotice('Ekran izlenemedi: ' + errorMessage(err))); }, say: 'Sürekli ekran farkındalığını açtım efendim. Değişiklikleri bilgisayarda takip ediyorum; görüntü yalnızca siz sorunca gider.' },
  { re: /^(sürekli (izlemeyi|farkındalığı|ekran farkındalığını) (kapat|durdur|bırak)\p{L}*)$/u, act: () => setWatch(false), say: 'Sürekli ekran farkındalığını kapattım efendim.' },
  { re: /^(ekran erişimini? (tamamen )?(kapat|durdur|kes|engelle)\p{L}*|ekranıma (hiç )?bakma)$/u, act: () => setScreenAccess('off'), say: 'Ekran erişimini tamamen kapattım efendim. Artık ekranınıza bakmayacağım.' },
  { re: /^(ekran erişimini? (aç|ver|etkinleştir)\p{L}*)$/u, act: () => setScreenAccess('ask'), say: 'Ekran erişimi açık efendim. Sorduğunuzda ekranınıza bakarım.' },
  { re: /^(ekran\p{L}* (canlı )?(izle|takip et|paylaş|göster|seyret)\p{L}*|ekran paylaşımı\p{L}* (aç|başlat)\p{L}*|canlı ekran\p{L}*( aç\p{L}*)?)$/u, act: () => { startScreen().then(() => {}, (err) => showNotice('Ekran paylaşılamadı: ' + errorMessage(err))); }, say: 'Ekranınızı izliyorum efendim. Ne sormak isterseniz sorun.' },
  { re: /^(ekran\p{L}* (izlemeyi|paylaşmayı|takibi|paylaşımı) (bırak|durdur|kapat|kes)\p{L}*|ekran paylaşımı\p{L}* (kapat|durdur|bitir)\p{L}*|ekrana bakmayı bırak)$/u, act: () => stopScreen(), say: 'Ekranı izlemeyi bıraktım efendim.' },
  { re: /^(tam yetki\p{L}*|sınırsız erişim\p{L}*|onaysız mod\p{L}*) (aç|ver|etkinleştir)\p{L}*$/u, act: () => setFullAccess(true), say: '' },
  { re: /^(tam yetki\p{L}*|sınırsız erişim\p{L}*|onaysız mod\p{L}*) (kapat|kaldır|geri al)\p{L}*$/u, act: () => setFullAccess(false), say: 'Tam yetkiyi kapattım efendim. Riskli işlerde yine onay soracağım.' },
  // Video kutusu (yalnızca açıkken)
  { re: /^(videoyu|oynatıcıyı|videoyu tamamen) (kapat|kapa|kaldır)\p{L}*$|^video\p{L}* kapat\p{L}*$/u, when: () => videoOpen(), act: () => closeVideo(), say: 'Videoyu kapattım efendim.' },
  { re: /^(videoyu )?(dur|durdur|duraklat|dondur|beklet)$|^videoyu (durdur|duraklat|dondur)\p{L}*$|^(pause|pozla)$/u, when: () => videoOpen() && !video.paused, act: () => videoCmd('pauseVideo'), say: '' },
  { re: /^(videoyu )?(oynat|başlat|devam ettir)$|^videoya devam( et)?$|^(devam|devam et)$/u, when: () => videoOpen() && video.paused, act: () => videoCmd('playVideo'), say: '' },
  { re: /^(videoyu )?(tam ekran( yap)?|büyüt|genişlet)$|^tam ekran yap$/u, when: () => videoOpen(), act: () => videoBig(true), say: '' },
  { re: /^(videoyu )?(küçült|tam ekrandan çık|normal boyut)$/u, when: () => videoOpen(), act: () => videoBig(false), say: '' },
  { re: /^(videoyu )?(baştan (başlat|oynat|al)|başa sar)$/u, when: () => videoOpen(), act: () => { videoCmd('seekTo', [0, true]); videoCmd('playVideo'); }, say: '' },
  { re: /^(videoyu )?tarayıcıda aç$/u, when: () => videoOpen(), act: () => videoInBrowser(), say: 'Tarayıcıda açtım efendim.' },
  // Konuşmayı yönetme: "dur" → susar, "devam et" → kaldığı yerden sürdürür, "tekrar söyle" → son cevabı baştan okur
  { re: /^(dur|sus|durdur|yeter|kes|sessiz ol|tamam yeter|bekle|bir dakika|şşt|sus artık)$/u, act: () => {}, say: 'Peki efendim.', stop: true },
  { re: /^(devam|devam et|devam eder misin|devam edebilirsin|kaldığın yerden devam( et)?|sen devam et|anlatmaya devam et|devam et bakalım)$/u, when: () => remainingAnswer().length > 3, long: () => remainingAnswer() },
  { re: /^(tekrar et|tekrar söyle|tekrarla|tekrarlar mısın|bir daha söyle|bir daha söyler misin|baştan (söyle|anlat|başla|oku)|ne dedin|ne demiştin|anlamadım tekrar(la)?)$/u, when: () => lastAnswer.text.trim().length > 3, long: () => lastAnswer.text },
];
// Son cevap ve ne kadarının sesli okunduğu ("devam et" kaldığı cümleden sürdürür)
const lastAnswer = { text: '', said: 0, cur: 0 };
function trackSaid(t) { lastAnswer.said = lastAnswer.cur; lastAnswer.cur += String(t || '').length; }
function remainingAnswer() {
  const t = lastAnswer.text;
  if (!t || lastAnswer.cur >= t.replace(/\s+$/, '').length) return '';
  // yarıda kalan cümleyi de baştan oku: son okunmaya başlanan parçanın başından
  return t.slice(Math.min(lastAnswer.said, t.length)).trim();
}
async function speakLong(text, my) {
  setBot('');
  setState('konusuyor');
  const done = speaker.begin();
  lastAnswer.text = text; lastAnswer.said = 0; lastAnswer.cur = 0;
  speaker.onStart = () => { if (my === session) setState('konusuyor'); };
  speaker.onIdle = null;
  speaker.onSay = (t, sec) => { trackSaid(t); if (my === session) revealPush(t, sec); };
  speaker.push(text);
  speaker.end();
  await done;
  if (my !== session) return;
  revealFinish(text);
  listenTurn();
}
const PANEL_IDS = ['map-modal', 'wx-modal', 'fx-modal', 'sys-modal', 'clock-modal', 'contacts-modal'];
const anyPanelOpen = () => PANEL_IDS.some((id) => $(id) && !$(id).hidden) || videoOpen();
function closePanels() { closeVideo(); closeMap(); closeWeather(); closeFx(); closeSys(); closeClock(); closeContacts(); }
function quickCommand(text) {
  const t = String(text).toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^((hey|hi|tamam|peki|şimdi|simdi) )?(jarvis|carvis|çarvis|jarvıs)( |$)/u, '').replace(/( (lütfen|lutfen|efendim|hemen|bakalım|bakalim))+$/u, '').trim();
  if (!t || t.length > 40) return null;
  return QUICK.find((q) => q.re.test(t) && (!q.when || q.when())) || null;
}

const APP_OPEN_RE = /(^|\s)(a[çc](ar m[ıi]s[ıi]n|abilir misin|ar m[ıi]|sana|s[ıi]na|[ıi]n)?|ba[şs]lat\p{L}*|[çc]al[ıi][şs]t[ıi]r\p{L}*)[\s.!?]*$/iu;
const APP_WEB_RE = /(site|web|tarayıcı|tarayici|(youtube|google|spotify|instagram|tiktok|twitter|netflix|twitch|kick)'?\s?(da|de|ta|te|dan|den)\b|\s(ara|bul)[\s.!?]*$|internet|video|şarkı|sarki|müzik|muzik|haber|link|adres|dosyasını|resim|fotoğraf)/iu;
async function handleUserText(text, my) {
  if (my !== session) return;
  const qc = quickCommand(text);
  if (qc) {
    lastActive = Date.now();
    showNotice('');
    setYou(text);
    if (qc.long) { const body = qc.long(); speakLong(body, my); return; }
    try { const r = qc.act(); if (r && typeof r.then === 'function') await r.catch((err) => console.error(err)); } catch (err) { console.error(err); }
    if (my !== session) return;
    if (qc.say) { setBot(qc.say); speaker.announce(qc.say); }
    if (stayAwake()) setTimeout(() => { if (my === session) listenTurn(); }, 1200);
    else setState('uyku');
    return;
  }
  // "WhatsApp'ı aç", "Steam'i başlat": bilgisayardaki uygulama yapay zekâya sorulmadan açılır (iyi eşleşmezse yapay zekâ halleder)
  if (APP_OPEN_RE.test(text) && text.length < 70 && !APP_WEB_RE.test(text)) {
    setYou(text);
    const r = await postJson('/api/open-app', { text }).catch(() => null);
    if (my !== session) return;
    if (r && r.ok) {
      lastActive = Date.now();
      showNotice('');
      const msg = `${r.name} açılıyor efendim.`;
      setBot(msg);
      speaker.announce(msg);
      if (stayAwake()) setTimeout(() => { if (my === session) listenTurn(); }, 1200);
      else setState('uyku');
      return;
    }
  }
  const cz = text.match(/kamera\S*\s*(büyüt|tam ekran|küçült)/i);
  if (cz && text.length < 50) { // "kamerayı büyüt / küçült"
    const big = !/küçült/i.test(cz[1]);
    if (big && !liveStream) await startLive().catch((err) => showNotice(errorMessage(err)));
    setCamBig(big && Boolean(liveStream));
    setYou(text);
    const msg = big ? (liveStream ? 'Kamerayı büyüttüm efendim.' : 'Kamera açılamadı efendim.') : 'Kamerayı küçülttüm efendim.';
    setBot(msg);
    speaker.announce(msg);
    if (stayAwake()) setTimeout(() => { if (my === session) listenTurn(); }, 1200);
    else setState('uyku');
    return;
  }
  const gm = text.match(/el (kontrol|hareket)\S*\s*(aç|kapat|kapa)/i);
  if (gm && text.length < 50) {
    const on = gm[2].toLowerCase().startsWith('aç');
    setGesture(on);
    setYou(text);
    setBot(on ? 'El kontrolünü açtım efendim.' : 'El kontrolünü kapattım efendim.');
    speaker.announce(on ? 'El kontrolünü açtım efendim.' : 'El kontrolünü kapattım efendim.');
    if (stayAwake()) setTimeout(() => { if (my === session) listenTurn(); }, 1500);
    else setState('uyku');
    return;
  }
  if (CAMERA_OFF_RE.test(text) && text.length < 40) { // "kamerayı kapat": Claude'a sormadan kapat
    stopLive();
    setYou(text);
    setBot('Kamerayı kapattım efendim.');
    speaker.announce('Kamerayı kapattım efendim.');
    if (stayAwake()) setTimeout(() => { if (my === session) listenTurn(); }, 1500);
    else setState('uyku');
    return;
  }
  lastActive = Date.now();
  scene.clear();
  showNotice('');
  setYou(text);
  setBot('');
  setActivity('');
  setState('dusunuyor');

  chatAbort = new AbortController();
  let turnDone = false;
  const spoken = speaker.begin();
  speaker.onStart = () => { if (my === session) setState('konusuyor'); };
  speaker.onIdle = () => { if (my === session && !turnDone) setState('dusunuyor'); };
  lastAnswer.text = ''; lastAnswer.said = 0; lastAnswer.cur = 0;
  speaker.onSay = (t, sec) => { trackSaid(t); if (my === session) revealPush(t, sec); };
  let visualTurn = false;

  let shown = '';
  const onEvent = (ev) => {
    if (my !== session) return;
    switch (ev.t) {
      case 'text':
        shown += ev.v; // ekrana, sesle birlikte speaker.onSay yazar
        lastAnswer.text = shown;
        speaker.push(ev.v);
        break;
      case 'status':
        setActivity(ev.v);
        break;
      case 'confirm':
        openConfirm(ev);
        break;
      case 'confirm_end':
        closeConfirm(ev.id);
        break;
      case 'timer':
        addTimer(ev.seconds, ev.label);
        break;
      case 'video':
        openVideo(ev);
        break;
      case 'map':
        openMap({ lat: ev.lat, lon: ev.lon, ad: ev.ad, zoom: ev.zoom });
        break;
      case 'visual': {
        const v = ev.v;
        visualTurn = true;
        speaker.mark(() => { if (my === session) { sceneOwner = my; scene.show(v); } }); // ilgili cümle okunurken göster
        break;
      }
      case 'error':
        shown += (shown ? ' ' : '') + ev.v;
        speaker.push(' ' + ev.v + ' ');
        break;
      default:
        break;
    }
  };

  try {
    if (/kamera\S*\s*aç/i.test(text) && !liveStream) await startLive().catch((err) => showNotice(errorMessage(err)));
    if (my !== session) return;
    let images = takeAttachments();
    let sendText = text;
    let autoImg = false;
    let camShot = false;
    let winShot = false; // ekran gönderildi: önündeki pencere/site adı da eklensin
    if (!images.length && !(liveStream && CAMERA_RE.test(text))) {
      // Ekranla ilgili soru (ya da canlı paylaşım açık): ekran alınır, yazılar bilgisayarda okunur, hassas yerler karartılır
      const scr = await screenForQuestion(text).catch(() => null);
      if (my !== session) return;
      if (scr) { images = scr.images; winShot = scr.win; sendText = text + scr.note; }
    }
    if (!images.length && liveStream) { // canlı kamera açıkken her mesajda güncel kare gider
      const shot = await liveFrame().catch(() => null);
      if (shot) { images = [shot]; autoImg = true; sendText = text + '\n(Canlı kamera açık: ekteki görüntü şu anki kamera karesi.)'; }
    } else if (!images.length && CAMERA_RE.test(text)) {
      setActivity('🎥 Kameradan görüntü alınıyor…');
      const shot = await captureCamera().catch((err) => { showNotice('Kamera açılamadı: ' + errorMessage(err)); return null; });
      if (my !== session) return;
      if (shot) { images = [shot]; camShot = true; sendText = text + '\n(Ekteki görüntü kullanıcının kamerasından şimdi alındı.)'; }
    }
    await askClaude(autoImg ? text : sendText, onEvent, chatAbort.signal, images, autoImg, camShot, winShot);
  } catch (err) {
    if (my !== session || err.name === 'AbortError') return;
    const msg = err instanceof ChatError ? err.message : 'Bağlantı kesildi.';
    console.error(err);
    shown += (shown ? ' ' : '') + msg;
    speaker.push(' ' + msg + ' ');
  }
  if (my !== session) return;
  turnDone = true;
  chatAbort = null;
  closeConfirm();
  setActivity('');
  speaker.end();
  await spoken;
  if (my !== session) return;
  revealFinish(shown); // ses bitti: yazının tamamı ekranda
  // Sohbet bitti: ekrandaki görsel (kart, liste, grafik…) kısa süre sonra kapanır
  if (visualTurn) clearSceneSoon(my);
  if (videoOpen() && !video.paused) { setState('uyku'); return; } // video oynuyor: videonun sesini komut sanmasın, "Jarvis" deyince uyanır
  listenTurn(); // takip sorusu için dinle
}

// ---------- Kontroller ----------
function onTalkKey() {
  if (state === 'dinliyor') recognizer.stop(); // duyulanı hemen gönder
  else listenTurn();                           // uyandır ya da sözü kes
}

// Çift alkış: uykudaysa uyandırır; konuşuyor, düşünüyor ya da dinliyorsa susturup uyutur.
engine.onDoubleClap = () => {
  if (micOff) return;
  if (state === 'uyku') { wake(); return; }
  goSleep();
  setBot('');
  setYou('');
  showNotice('👏 Durduruldu. Tekrar çift alkışla uyandırabilirsiniz.');
};

sleepBtn.addEventListener('click', goSleep);
newChatBtn.addEventListener('click', async () => {
  cancelAll();
  setState('uyku');
  setYou('');
  setBot('');
  await resetChat();
  showNotice('Yeni sohbet başladı.');
});
const anyModalOpen = () => Boolean(document.querySelector('.modal:not([hidden])'));
$('orb').addEventListener('click', () => { if (overlay.hidden && confirmBox.hidden && !anyModalOpen()) onTalkKey(); });

document.addEventListener('keydown', (e) => {
  if (['map-modal', 'wx-modal', 'fx-modal', 'sys-modal', 'clock-modal', 'contacts-modal', 'history-modal'].some((id) => !$(id).hidden)) {
    if (e.key === 'Escape') { closeMap(); closeWeather(); closeFx(); closeSys(); closeClock(); closeContacts(); closeHistory(); }
    return;
  }
  if (!settingsBox.hidden) {
    if (e.key === 'Escape') closeSettings();
    return;
  }
  if (!confirmBox.hidden) {
    if (e.key === 'Escape') { e.preventDefault(); answerConfirm(false); }
    return; // onay açıkken diğer kısayollar devre dışı (yanlışlıkla onay olmasın)
  }
  if (e.target === askText) {
    if (e.key === 'Escape') askText.blur();
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); recallTyped(e.key === 'ArrowUp' ? 1 : -1); }
    return;
  }
  if (!overlay.hidden) return;
  if (e.key === 'Escape') goSleep();
  else if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault();
    onTalkKey();
  }
});

askForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = askText.value.trim();
  if (!text) return;
  askText.value = '';
  rememberTyped(text);
  cancelAll();
  handleUserText(text, session);
});

// ---------- Hassasiyet ----------
function loadSensitivity() {
  try {
    const v = Number(localStorage.getItem(SENS_KEY));
    if (v >= 1 && v <= 10) return v;
  } catch { /* depolama kapalı olabilir */ }
  return 7;
}
function saveSensitivity(v) {
  try { localStorage.setItem(SENS_KEY, String(v)); } catch { /* yok say */ }
}
const initialSens = loadSensitivity();
sens.value = String(initialSens);
sensVal.textContent = String(initialSens);
sens.addEventListener('input', () => {
  sensVal.textContent = sens.value;
  engine.setSensitivity(sens.value);
  saveSensitivity(sens.value);
});

// ---------- Hata ayıklama göstergesi ----------
let clapFlashTimer = 0;
let lastClapText = '';
engine.onClap = () => {
  if (state === 'uyku' && !micOff) orb.pulse(); // ilk alkış duyuldu: ikincisini bekliyor
  lastClapText = ' · alkış!';
  debugEl.classList.add('clap');
  clearTimeout(clapFlashTimer);
  clapFlashTimer = setTimeout(() => {
    lastClapText = '';
    debugEl.classList.remove('clap');
  }, 400);
};
engine.onDebug = (m) => {
  debugEl.textContent =
    `tepe: ${m.peak.toFixed(3)} · eşik: ${m.threshold.toFixed(3)} · taban: ${m.floor.toFixed(4)}${lastClapText}`;
};
// Mikrofon koparsa (kablo çıktı, Bluetooth kulaklık uyudu, sürücü yeniden başladı) kendiliğinden yeniden bağlanır.
let micRetry = 0;
let micRetryTimer = 0;
async function reconnectMic() {
  clearTimeout(micRetryTimer);
  if (micOff || !overlay.hidden) return;
  engine.stop();
  try {
    await engine.start();
    engine.setSensitivity(sens.value);
    if (micRetry) showNotice('🎙️ Mikrofon yeniden bağlandı.');
    micRetry = 0;
  } catch {
    micRetry++;
    if (micRetry === 1) showNotice('🎙️ Mikrofon bağlantısı koptu, yeniden bağlanmaya çalışıyorum…');
    micRetryTimer = setTimeout(reconnectMic, micRetry < 20 ? 3000 : 15000); // ilk dakika sık, sonra seyrek dene
  }
}
engine.onEnded = () => {
  goSleep();
  if (micOff) return;
  micRetry = Math.max(micRetry, 1);
  showNotice('🎙️ Mikrofon bağlantısı koptu, yeniden bağlanıyorum…');
  micRetryTimer = setTimeout(reconnectMic, 1000);
};
// Yeni mikrofon takılınca (ya da çıkarılınca) bekleyen yeniden bağlanma hemen denenir
if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => { if (micRetry) { micRetryTimer = setTimeout(reconnectMic, 700); } });
}

// ---------- Başlat ----------
function errorMessage(err) {
  switch (err && err.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Mikrofon izni reddedildi. Adres çubuğundaki kilit simgesinden izin verip tekrar deneyin.';
    case 'NotFoundError':
      return 'Mikrofon bulunamadı.';
    case 'NotReadableError':
      return 'Mikrofon başka bir uygulama tarafından kullanılıyor olabilir.';
    default:
      return (err && err.message) || 'Bilinmeyen hata.';
  }
}

let starting = false;
async function startAssistant(fromClick) {
  if (starting) return;
  starting = true;
  try { await startAssistantInner(fromClick); } finally { starting = false; }
}

async function startAssistantInner(fromClick) {
  startBtn.disabled = true;
  startErr.hidden = true;
  if (fromClick) speaker.unlock(); // tıklama anında seslendirme iznini al
  try {
    await engine.start();
    if (engine.ctx.state !== 'running') {
      // Tarayıcı tıklama olmadan sesi başlatmaya izin vermedi.
      startBtn.disabled = false;
      return;
    }
    engine.setSensitivity(sens.value);
    overlay.hidden = true;
    panel.hidden = false;
    checkSetup();
  } catch (err) {
    console.error(err);
    if (fromClick) {
      startErr.textContent = errorMessage(err);
      startErr.hidden = false;
    }
    startBtn.disabled = false;
  }
}

startBtn.addEventListener('click', () => startAssistant(true));

// Mikrofon izni daha önce verildiyse Başlat'a basmadan aç (masaüstü uygulaması gibi).
if (navigator.permissions && navigator.permissions.query) {
  navigator.permissions.query({ name: 'microphone' })
    .then((st) => { if (st.state === 'granted') startAssistant(false); })
    .catch(() => {});
}


// Sunucu durumuna göre ses/konuşma tanımayı ayarla; eksik ayarları bildir.
async function checkSetup() {
  const notes = [];
  let health = null;
  try {
    health = await (await fetch('/api/health')).json();
  } catch {
    notes.push('Jarvis sunucusuna ulaşılamadı.');
  }
  if (health) {
    if (health.brain === 'claude' && (!health.keysConfigured || !health.keysConfigured.claude)) {
      notes.push('Claude API anahtarı girilmemiş: AYARLAR\'dan ekleyin ya da bedava beyni seçin.');
    }
    if (recognizer instanceof CloudRecognizer) {
      recognizer.enabled = Boolean(health.stt);
      if (!health.stt) notes.push(NO_STT_MSG);
    }
    if (health.tts && engine.ctx) {
      speaker.useElevenLabs(engine.ctx);
      speaker.onError = (msg) => showNotice(`Ses: ${msg} Şimdilik bilgisayarın kendi sesi kullanılıyor.`);
    } else {
      speaker.disableElevenLabs();
    }
  }
  if (!(recognizer instanceof CloudRecognizer) && !recognizer.supported) {
    notes.push('Bu tarayıcı konuşma tanımayı desteklemiyor; Chrome veya Edge kullanın.');
  }
  showNotice(notes.join(' '));
  updateIndicators(health);
  // Sesler geç yüklenebilir; kısa bir süre bekleyip kontrol et.
  setTimeout(() => {
    if (speaker.supported && !speaker.hasTurkishVoice && !speaker.usingElevenLabs) {
      showNotice([...notes, 'Türkçe bilgisayar sesi bulunamadı; daha iyi ses için Ayarlar\'dan ElevenLabs sesi seçin.'].join(' '));
    }
  }, 1500);
  return health;
}

// ---------- Ayarlar ekranı ----------
const settingsBox = $('settings');
const setClaudeKey = $('set-claude-key');
const setModel = $('set-model');
const setXiKey = $('set-xi-key');
const setVoice = $('set-voice');
const setXiModel = $('set-xi-model');
const setWeb = $('set-web');
const setConfirm = $('set-confirm');
const setCity = $('set-city');
const setMsg = $('set-msg');

function settingsMessage(text, kind) {
  setMsg.textContent = text || '';
  setMsg.className = 'set-msg' + (kind ? ' ' + kind : '');
}

function setVoiceOptions(voices, selectedId, selectedName) {
  setVoice.innerHTML = '';
  const list = voices.slice();
  if (selectedId && !list.some((v) => v.id === selectedId)) list.unshift({ id: selectedId, name: selectedName || selectedId });
  if (!list.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = 'Önce seslerinizi getirin';
    setVoice.appendChild(o);
    return;
  }
  for (const v of list) {
    const o = document.createElement('option');
    o.value = v.id;
    o.textContent = v.name + (v.category === 'premade' ? ' (hazır ses)' : '');
    if (v.id === selectedId) o.selected = true;
    setVoice.appendChild(o);
  }
}

async function refreshXiStatus() {
  const el = $('xi-status');
  try {
    const st = await (await fetch('/api/xi/status')).json();
    if (!st.ok) { el.textContent = 'Durum: anahtar girilmemiş.'; el.className = 'xi-status'; return; }
    const parts = [];
    if (st.tier) parts.push(`Plan: ${String(st.tier).toUpperCase()}`);
    if (st.limit) parts.push(`${Number(st.used).toLocaleString('tr-TR')} / ${Number(st.limit).toLocaleString('tr-TR')} karakter kullanıldı`);
    if (st.reset) parts.push(`yenilenme: ${new Date(st.reset).toLocaleDateString('tr-TR')}`);
    if (st.voiceName) parts.push(`Ses: ${st.voiceName}`);
    const full = st.limit && st.used >= st.limit;
    el.textContent = (full ? 'Kota doldu · ' : 'Durum: ') + (parts.join(' · ') || 'anahtar kayıtlı');
    el.className = 'xi-status ' + (full ? 'err' : 'ok');
  } catch {
    el.textContent = '';
  }
}

// ---------- Bedava beyin (Ollama) ayarları ----------
async function refreshLocal() {
  const el = $('local-status');
  try {
    const st = await (await fetch('/api/local/status')).json();
    $('local-install').hidden = st.running;
    $('local-pull').hidden = !st.running || st.modelReady;
    $('local-pull').textContent = `2) Modeli indir (${$('set-local-model').value || st.model})`;
    $('local-vision').hidden = !st.running || st.visionReady;
    if (!st.running) { el.textContent = '✗ Ollama kurulu değil ya da kapalı. 1. düğmeyle indirip kurun; kurulunca burası kendiliğinden yenilenir.'; el.className = 'test-line err'; }
    else if (!st.modelReady) { el.textContent = `Ollama çalışıyor (${st.version}). Şimdi modeli indirin.`; el.className = 'test-line'; }
    else { el.textContent = `✓ Bedava beyin hazır (${st.model})${st.visionReady ? ' · görüntü modeli de hazır' : ''}. Sınırsız konuşabilirsiniz.`; el.className = 'test-line ok'; }
    return st;
  } catch {
    el.textContent = 'Durum alınamadı.';
    return null;
  }
}
let localPoll = 0;
$('local-install').addEventListener('click', async () => {
  await fetch('/api/local/install', JSON_POST).catch(() => {});
  $('local-status').textContent = 'İndirme sayfası açıldı: OllamaSetup.exe\'yi indirip kurun. Kurulum bitince burası kendiliğinden yenilenir…';
  clearInterval(localPoll);
  localPoll = setInterval(async () => {
    if (settingsBox.hidden) return clearInterval(localPoll);
    const st = await refreshLocal();
    if (st && st.running) clearInterval(localPoll);
  }, 4000);
});
async function pullModel(model, btn) {
  btn.disabled = true;
  const bar = $('local-bar');
  const fill = $('local-bar-fill');
  const el = $('local-status');
  bar.hidden = false;
  fill.style.width = '0%';
  try {
    const r = await fetch('/api/local/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || 'İndirilemedi.');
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
        const p = JSON.parse(line);
        if (p.hata) throw new Error(p.hata);
        if (p.yuzde != null) { fill.style.width = p.yuzde + '%'; el.textContent = `⬇ ${model} iniyor… %${p.yuzde}`; el.className = 'test-line'; }
      }
    }
    await refreshLocal();
  } catch (err) {
    el.textContent = '✗ ' + err.message;
    el.className = 'test-line err';
  } finally {
    btn.disabled = false;
    bar.hidden = true;
  }
}
$('cloud-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const el = $('cloud-line');
  if ($('set-cloud-key').value.trim()) {
    try { await saveSettings(); } catch (err) { el.textContent = '✗ ' + err.message; el.className = 'test-line err'; return; }
    $('set-cloud-key').placeholder = 'Kayıtlı';
  } else if (!$('set-cloud-key').placeholder.startsWith('Kayıtlı')) {
    el.textContent = '✗ Önce anahtarı kutuya yapıştırın (aistudio.google.com/apikey → Create API key → Copy).';
    el.className = 'test-line err';
    return;
  }
  el.textContent = '⏳ Bütün Gemini modelleri aynı anda deneniyor…';
  el.className = 'test-line';
  const box = $('cloud-results');
  box.hidden = true;
  const j = await (await fetch('/api/cloud/test', JSON_POST)).json();
  el.textContent = j.ok ? `✓ Seçilen: ${j.model} · ${j.sn} sn: "${j.text}"` : `✗ ${j.message || 'Hiçbir Gemini modeli çalışmadı. Aşağıdaki nedenlere bakın; en kolayı Groq anahtarı eklemek.'}`;
  el.className = 'test-line ' + (j.ok ? 'ok' : 'err');
  if (Array.isArray(j.results)) {
    box.replaceChildren(...j.results.map((r) => {
      const row = document.createElement('div');
      row.className = r.ok ? 'ok' : 'err';
      const b = document.createElement('b');
      b.textContent = `${r.ok ? '✓' : '✗'} ${r.model}`;
      const sp = document.createElement('span');
      sp.textContent = r.ok ? `${r.sn} sn` : r.err;
      row.append(b, sp);
      return row;
    }));
    box.hidden = false;
  }
  if (j.ok) speaker.announce(j.text);
}));
$('free-voice-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const el = $('free-voice-line');
  await saveSettings();
  el.textContent = '⏳ Ses hazırlanıyor…';
  el.className = 'test-line';
  const r = await fetch('/api/tts/free-test', JSON_POST);
  if (!r.ok) { let m = 'Ses alınamadı.'; try { m = (await r.json()).message || m; } catch { /* */ } el.textContent = '✗ ' + m; el.className = 'test-line err'; return; }
  const eng = r.headers.get('X-TTS-Engine');
  const note = decodeURIComponent(r.headers.get('X-TTS-Note') || '');
  const engineName = { edge: 'Microsoft doğal sesi', google: 'Google sesi (yedek)', cache: 'kayıtlı ses', piper: 'bilgisayardaki sınırsız ses' }[eng] || 'ücretsiz ses';
  const ab = await r.arrayBuffer();
  const ctx = engine.ctx || new AudioContext();
  const buf = await ctx.decodeAudioData(ab);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  if (eng === 'google') {
    el.textContent = `⚠ Google sesi (yedek) çalıyor. Microsoft sesi açılamadı${note ? ': ' + note : ''}. Jarvis şimdi bilgisayara sınırsız sesi kendiliğinden kuruyor; birkaç dakika sonra tekrar deneyin.`;
    setTimeout(async () => { try { showPiper((await (await fetch('/api/settings')).json()).piper); } catch { /* */ } }, 1500);
    el.className = 'test-line err';
  } else {
    el.textContent = `✓ Çalışıyor: ${engineName}`;
    el.className = 'test-line ok';
  }
}));
// ---------- Sınırsız yerel konuşma tanıma (whisper.cpp) ----------
function showLocalStt(p) {
  const el = $('lstt-status');
  if (!p) return;
  if (!p.supported) { el.textContent = 'Bilgisayarda konuşma tanıma yalnızca Windows uygulamasında çalışır.'; el.className = 'test-line'; $('lstt-install').hidden = true; return; }
  const kind = p.mode === 'gpu' ? 'ekran kartıyla (hızlı)' : p.mode === 'cpu' ? 'işlemciyle' : '';
  const pr = p.progress || {};
  el.textContent = p.installing ? `⏳ Kuruluyor: ${pr.durum || 'hazırlanıyor'}${pr.yuzde != null ? ' %' + pr.yuzde : ''}`
    : p.installed ? `✓ Kurulu ${kind}: sınırsız, internetsiz, ücretsiz.${p.error ? ' Son hata: ' + p.error : ''}`
      : p.error ? `✗ Kurulamadı: ${p.error}` : 'Kurulu değil. Groq sınırı dolunca kendiliğinden kurulur ya da şimdi kurun (NVIDIA ekran kartı varsa ~1 GB, yoksa ~190 MB).';
  el.className = 'test-line' + (p.installed && !p.error ? ' ok' : p.error ? ' err' : '');
  $('lstt-install').hidden = p.installed || p.installing;
  $('lstt-bar').hidden = !p.installing;
  $('lstt-bar-fill').style.width = `${pr.yuzde || 0}%`;
}
let lsttPoll = 0;
async function pollLocalStt() {
  clearTimeout(lsttPoll);
  let p = null;
  try { p = await (await fetch('/api/stt/local')).json(); } catch { return; }
  showLocalStt(p);
  if (p.installing) {
    const pr = p.progress || {};
    showNotice(`⏳ Sınırsız konuşma tanıma kuruluyor: ${pr.durum || 'hazırlanıyor'}${pr.yuzde != null ? ' %' + pr.yuzde : ''}. Bitince sınır kalmaz.`);
    lsttPoll = setTimeout(pollLocalStt, 2000);
  } else if (/kuruluyor/.test(noticeEl.textContent)) {
    if (p.installed) { showNotice(''); flashNotice('✓ Sınırsız konuşma tanıma hazır: artık sınır yok, istediğiniz kadar konuşun.', 7000); }
    else if (p.error) showNotice('Yerel konuşma tanıma kurulamadı: ' + p.error);
  }
}
$('lstt-install').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  await fetch('/api/stt/local/install', JSON_POST);
  pollLocalStt();
}));
$('set-stt-engine').addEventListener('change', () => saveSettings().catch(() => {}));

function showPiper(p) {
  const el = $('piper-status');
  if (!p) { el.textContent = ''; return; }
  if (!p.supported) { el.textContent = 'Bilgisayardaki ses yalnızca Windows\'ta çalışır.'; el.className = 'test-line'; $('piper-install').hidden = true; return; }
  const ok = p.program && p.voice;
  el.textContent = ok ? '✓ Bilgisayardaki ses kurulu: sınırsız ve internetsiz.'
    : p.auto === 'kuruluyor' ? '⏳ Bilgisayardaki ses kendiliğinden kuruluyor…'
      : p.auto && p.auto.startsWith('hata') ? `✗ Otomatik kurulum olmadı (${p.auto.slice(6)}). Aşağıdaki düğmeyle tekrar deneyin.` : 'Bilgisayardaki ses kurulu değil.';
  el.className = 'test-line' + (ok ? ' ok' : '');
  $('piper-install').hidden = ok;
}
$('set-piper-voice').addEventListener('change', async () => { await saveSettings(); const st = await (await fetch('/api/settings')).json(); showPiper(st.piper); });
$('piper-install').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  await saveSettings();
  const el = $('piper-status');
  const bar = $('piper-bar');
  bar.hidden = false;
  el.textContent = '⏳ İndiriliyor…';
  el.className = 'test-line';
  try {
    const r = await fetch('/api/piper/install', JSON_POST);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let fail = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const j = JSON.parse(line);
        if (j.hata) fail = j.hata;
        else if (j.durum) { el.textContent = `⏳ ${j.durum}${j.yuzde != null ? ` %${j.yuzde}` : ''}`; $('piper-bar-fill').style.width = `${j.yuzde || 0}%`; }
      }
    }
    if (fail) { el.textContent = '✗ ' + fail; el.className = 'test-line err'; return; }
    $('set-tts-engine').value = 'piper';
    await saveSettings();
    const st = await (await fetch('/api/settings')).json();
    showPiper(st.piper);
    $('free-voice-test').click();
  } finally {
    bar.hidden = true;
  }
}));
$('groq-get').addEventListener('click', () => window.open('https://console.groq.com/keys', '_blank'));
$('abacus-get').addEventListener('click', () => window.open('https://abacus.ai/app/route-llm-apis', '_blank'));
function fillAbacusModels(models, chosen) {
  const sel = $('set-abacus-model');
  const list = [...new Set([...(models || []), chosen].filter(Boolean))];
  sel.replaceChildren(Object.assign(document.createElement('option'), { value: '', textContent: 'Otomatik (hızlı ve akıllı olan seçilir)' }),
    ...list.map((m) => Object.assign(document.createElement('option'), { value: m, textContent: m })));
  sel.value = chosen || '';
}
$('set-abacus-model').addEventListener('change', () => { saveSettings().catch(() => {}); });
$('set-speech-rate').addEventListener('change', () => { saveSettings().catch(() => {}); }); // hız hemen geçerli olur
$('set-intel').addEventListener('change', () => { saveSettings().catch(() => {}); });
$('abacus-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const el = $('abacus-line');
  if ($('set-abacus-key').value.trim()) {
    try { await saveSettings(); } catch (err) { el.textContent = '✗ ' + err.message; el.className = 'test-line err'; return; }
  } else if (!$('set-abacus-key').placeholder.startsWith('Kayıtlı')) {
    el.textContent = '✗ Önce anahtarı kutuya yapıştırın (abacus.ai → RouteLLM API → anahtarı kopyala).';
    el.className = 'test-line err';
    return;
  } else await saveSettings();
  el.textContent = '⏳ Abacus modelleri aynı anda deneniyor…';
  el.className = 'test-line';
  const box = $('abacus-results');
  box.hidden = true;
  const j = await (await fetch('/api/abacus/test', JSON_POST)).json();
  const best = j.ok && j.results.find((r) => r.model === j.model);
  el.textContent = j.ok ? `✓ Konuşacak model: ${j.model} · ${best ? best.sn : '?'} sn: "${best ? best.text : ''}"` : `✗ ${j.message || 'Abacus cevap vermedi.'}`;
  el.className = 'test-line ' + (j.ok ? 'ok' : 'err');
  if (Array.isArray(j.models) && j.models.length) fillAbacusModels(j.models, $('set-abacus-model').value);
  if (Array.isArray(j.results)) {
    box.replaceChildren(...j.results.map((r) => {
      const row = document.createElement('div');
      row.className = r.ok ? 'ok' : 'err';
      const b = document.createElement('b');
      b.textContent = `${r.ok ? '✓' : '✗'} ${r.model}`;
      const sp = document.createElement('span');
      sp.textContent = r.ok ? `${r.sn} sn` : r.err;
      row.append(b, sp);
      return row;
    }));
    box.hidden = false;
  }
  if (j.ok) { speaker.announce(best ? best.text : 'Abacus hazır efendim.'); $('set-brain').value = 'bulut'; saveSettings().catch(() => {}); }
}));
$('groq-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const el = $('groq-line');
  if ($('set-groq-key').value.trim()) {
    try { await saveSettings(); } catch (err) { el.textContent = '✗ ' + err.message; el.className = 'test-line err'; return; }
  } else if (!$('set-groq-key').placeholder.startsWith('Kayıtlı')) {
    el.textContent = '✗ Önce anahtarı kutuya yapıştırın (console.groq.com/keys → Create API Key → kopyala).';
    el.className = 'test-line err';
    return;
  }
  el.textContent = '⏳ Deneniyor…';
  el.className = 'test-line';
  const j = await (await fetch('/api/groq/test', JSON_POST)).json();
  el.textContent = j.ok ? `✓ ${j.model} · ${j.sn} sn: "${j.text}"` : `✗ ${j.message || j.text}`;
  el.className = 'test-line ' + (j.ok ? 'ok' : 'err');
  if (j.ok) { speaker.announce(j.text); $('set-brain').value = 'bulut'; }
}));
$('cloud-get').addEventListener('click', () => window.open('https://aistudio.google.com/apikey', '_blank'));
$('local-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const el = $('local-test-line');
  el.textContent = '⏳ Deneniyor… (ilk açılışta 10-30 sn sürebilir)';
  el.className = 'test-line';
  const j = await (await fetch('/api/local/test', JSON_POST)).json();
  el.textContent = j.ok ? `✓ ${j.sn} sn'de cevap verdi: "${j.text}"` : `✗ ${j.message || j.text}`;
  el.className = 'test-line ' + (j.ok ? 'ok' : 'err');
  if (j.ok) speaker.announce(j.text);
}));
$('local-pull').addEventListener('click', (e) => pullModel($('set-local-model').value, e.currentTarget));
$('local-vision').addEventListener('click', (e) => pullModel('qwen2.5vl:7b', e.currentTarget));
$('set-local-model').addEventListener('change', async () => {
  await postJson('/api/settings', { localModel: $('set-local-model').value }).catch(() => {});
  refreshLocal();
});

// ---------- Telefon bağlantısı ----------
async function refreshPhone() {
  try {
    const j = await (await fetch('/api/phone/info')).json();
    $('set-phone').checked = j.on;
    $('phone-box').hidden = !j.on;
    if (j.qr) $('phone-qr').src = j.qr;
    $('phone-url').textContent = j.urls.length ? j.urls[0].replace(/#k=.*/, '  (karekodda anahtar da var)') : '';
    const lanTls = j.urls.length && /^https:\/\/\d/.test(j.urls[0]);
    $('phone-tls').hidden = !lanTls;
    $('phone-msg').textContent = j.error ? '✗ ' + j.error : j.on && !j.urls.length ? 'Bilgisayar bir Wi-Fi ağına bağlı görünmüyor.' : j.on ? '✓ Telefondan bağlanmaya hazır.' : '';
    $('phone-msg').className = 'test-line ' + (j.error ? 'err' : 'ok');
    const r = j.remote || {};
    $('set-phone-remote').checked = Boolean(r.on);
    const rm = $('phone-remote-msg');
    const texts = { indiriliyor: '⬇ Tünel programı indiriliyor (ilk sefer, ~1 dk)…', baslatiliyor: '⏳ Uzak bağlantı açılıyor…', acik: '🌍 Her yerden bağlanabilirsiniz. Karekod artık uzak adresi gösteriyor (Jarvis her açıldığında adres değişir, karekodu yeniden okutun).', hata: '✗ ' + (r.error || 'Uzak bağlantı açılamadı.') };
    rm.textContent = r.on ? (texts[r.status] || '') : '';
    rm.className = 'test-line ' + (r.status === 'hata' ? 'err' : r.status === 'acik' ? 'ok' : '');
    clearTimeout(phonePoll);
    if (r.on && (r.status === 'indiriliyor' || r.status === 'baslatiliyor') && !settingsBox.hidden) phonePoll = setTimeout(refreshPhone, 2000);
  } catch { /* yok say */ }
}
$('set-phone').addEventListener('change', async (e) => {
  try { await postJson('/api/phone/enable', { on: e.target.checked }); } catch (err) { $('phone-msg').textContent = '✗ ' + err.message; }
  refreshPhone();
});
let phonePoll = 0;
$('set-phone-remote').addEventListener('change', async (e) => {
  try { await postJson('/api/phone/remote', { on: e.target.checked }); } catch (err) { $('phone-remote-msg').textContent = '✗ ' + err.message; }
  refreshPhone();
});
$('phone-newkey').addEventListener('click', async () => { await postJson('/api/phone/newkey', {}).catch(() => {}); refreshPhone(); });
let lastPhoneAt = 0;
function notePhone(h) {
  if (h && h.lastPhone && h.lastPhone.at > lastPhoneAt) {
    if (lastPhoneAt) showNotice('📱 Telefondan: ' + h.lastPhone.text);
    lastPhoneAt = h.lastPhone.at;
  }
}

async function openSettings() {
  settingsMessage('');
  refreshMemory();
  refreshStatus();
  refreshPhone();
  fillDevices();
  refreshXiStatus();
  $('test-claude').textContent = '';
  $('test-xi').textContent = '';
  try {
    const st = await (await fetch('/api/settings')).json();
    setClaudeKey.value = '';
    setClaudeKey.placeholder = st.claudeKeySet ? `Kayıtlı (${st.claudeKeyHint}). Değiştirmek için yenisini yapıştırın` : 'sk-ant-...';
    setXiKey.value = '';
    setXiKey.placeholder = st.xiKeySet ? `Kayıtlı (${st.xiKeyHint}). Değiştirmek için yenisini yapıştırın` : 'ElevenLabs anahtarı';
    setModel.value = st.model;
    $('set-brain').value = st.brain || 'karma';
    $('set-cloud-key').value = '';
    $('set-cloud-key').placeholder = st.cloudKeySet ? `Kayıtlı (${st.cloudKeyHint}). Değiştirmek için yenisini yapıştırın` : 'AIza...';
    $('cloud-line').textContent = st.cloudKeySet ? `Model: ${st.cloudModel || 'ilk soruda otomatik seçilecek'}` + (st.cloudErr ? ` · Son hata: ${st.cloudErr}` : '') : '';
    $('cloud-line').className = 'test-line' + (st.cloudErr ? ' err' : st.cloudKeySet ? ' ok' : '');
    $('set-tts-engine').value = st.ttsEngine || 'auto';
    $('set-stt-engine').value = st.sttEngine || 'auto';
    showLocalStt(st.localStt);
    $('set-free-voice').value = st.freeVoice || 'tr-TR-AhmetNeural';
    $('set-piper-voice').value = st.piperVoice || 'tr_TR-fahrettin-medium';
    $('set-speech-rate').value = String(st.speechRate || 1.15);
    $('set-intel').value = st.intelligence || 'auto';
    speaker.rate = Number(st.speechRate) || 1.15;
    showPiper(st.piper);
    $('set-abacus-key').value = '';
    $('set-abacus-key').placeholder = st.abacusKeySet ? `Kayıtlı (${st.abacusKeyHint}). Değiştirmek için yenisini yapıştırın` : 'Abacus RouteLLM API anahtarı';
    fillAbacusModels(st.abacusModels, st.abacusModel);
    $('abacus-line').textContent = st.abacusKeySet ? `Model: ${st.abacusModel || st.abacusLast || 'ilk soruda otomatik seçilecek'}` + (st.abacusErr ? ` · Son hata: ${st.abacusErr}` : '') : '';
    $('abacus-line').className = 'test-line' + (st.abacusErr ? ' err' : st.abacusKeySet ? ' ok' : '');
    $('set-groq-key').value = '';
    $('set-groq-key').placeholder = st.groqKeySet ? `Kayıtlı (${st.groqKeyHint}). Değiştirmek için yenisini yapıştırın` : 'gsk_...';
    $('groq-line').textContent = st.groqKeySet ? `Model: ${st.groqModel || 'ilk soruda otomatik seçilecek'}` + (st.groqErr ? ` · Son hata: ${st.groqErr}` : '') : '';
    $('groq-line').className = 'test-line' + (st.groqErr ? ' err' : st.groqKeySet ? ' ok' : '');
    const lm = $('set-local-model');
    lm.replaceChildren(...(st.localModels || []).map((m) => Object.assign(document.createElement('option'), { value: m.id, textContent: m.ad })));
    lm.value = st.localModel;
    refreshLocal();
    setXiModel.value = st.xiModel;
    setWeb.checked = Boolean(st.web);
    setCity.value = st.homeCity || '';
    setConfirm.checked = Boolean(st.confirmAlways);
    $('set-full').checked = Boolean(st.fullAccess);
    $('set-video-in').checked = st.videoInApp !== false;
    setVoiceOptions([], st.xiVoiceId, st.xiVoiceName);
  } catch {
    settingsMessage('Ayarlar okunamadı.', 'err');
  }
  settingsBox.hidden = false;
}

function closeSettings() {
  stopPreview();
  settingsBox.hidden = true;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // Boşluk tuşu tekrar çalışsın
}

async function postJson(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `Hata (${r.status})`);
  return j;
}

async function saveSettings() {
  const sel = setVoice.selectedOptions[0];
  const body = {
    model: setModel.value,
    brain: $('set-brain').value,
    cloudKey: $('set-cloud-key').value.trim() || undefined,
    groqKey: $('set-groq-key').value.trim() || undefined,
    abacusKey: $('set-abacus-key').value.trim() || undefined,
    abacusModel: $('set-abacus-model').value,
    ttsEngine: $('set-tts-engine').value,
    sttEngine: $('set-stt-engine').value,
    freeVoice: $('set-free-voice').value,
    piperVoice: $('set-piper-voice').value,
    speechRate: Number($('set-speech-rate').value) || 1.15,
    intelligence: $('set-intel').value,
    localModel: $('set-local-model').value || undefined,
    xiModel: setXiModel.value,
    web: setWeb.checked,
    confirmAlways: setConfirm.checked,
    fullAccess: $('set-full').checked,
    videoInApp: $('set-video-in').checked,
    homeCity: setCity.value.trim() || undefined,
    xiVoiceId: setVoice.value,
    xiVoiceName: sel && setVoice.value ? sel.textContent.replace(/ \(hazır ses\)$/, '') : '',
  };
  if (setClaudeKey.value.trim()) body.claudeKey = setClaudeKey.value.trim();
  if (setXiKey.value.trim()) body.xiKey = setXiKey.value.trim();
  await postJson('/api/settings', body);
  fullAccess = body.fullAccess;
  if (body.speechRate) speaker.rate = body.speechRate;
  if (body.claudeKey) setClaudeKey.placeholder = `Kayıtlı (…${body.claudeKey.slice(-4)})`;
  if (body.xiKey) setXiKey.placeholder = `Kayıtlı (…${body.xiKey.slice(-4)})`;
  setClaudeKey.value = '';
  setXiKey.value = '';
  if (body.abacusKey) {
    $('set-abacus-key').value = '';
    $('set-abacus-key').placeholder = 'Kayıtlı';
    $('set-brain').value = 'bulut';
  }
  if (body.groqKey || /^gsk_/.test(body.claudeKey || '') || /^gsk_/.test(body.cloudKey || '')) {
    $('set-groq-key').value = '';
    $('set-groq-key').placeholder = 'Kayıtlı';
    $('set-brain').value = 'bulut';
  }
  if (body.cloudKey && !/^gsk_/.test(body.cloudKey) || /^AIza/.test(body.claudeKey || '') || /^AIza/.test(body.xiKey || '')) {
    $('set-cloud-key').value = '';
    $('set-cloud-key').placeholder = 'Kayıtlı';
    if (!body.cloudKey) { $('set-brain').value = 'bulut'; setClaudeKey.placeholder = 'sk-ant-...'; setXiKey.placeholder = ''; }
  }
  await checkSetup();
  refreshHud();
}

async function withBusy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (err) {
    settingsMessage(err.message, 'err');
    // ElevenLabs bölümündeki hatalar o bölümün içinde de gösterilsin (ayarların altına inmeden görülsün)
    if (btn.closest && btn.closest('section') && btn.closest('section').querySelector('#xi-line')) xiMsg('✗ ' + err.message, 'err');
  } finally { btn.disabled = false; }
}
function xiMsg(text, kind) {
  const el = $('xi-line');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'test-line' + (kind ? ' ' + kind : '');
}
$('set-xi-voiceid-add').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const id = $('set-xi-voiceid').value.trim();
  if (!id) throw new Error('Önce ses kimliğini (Voice ID) yapıştırın.');
  if (setXiKey.value.trim()) await saveSettings();
  xiMsg('⏳ Ses kontrol ediliyor…');
  const res = await postJson('/api/xi/voice-id', { id });
  setVoiceOptions([], res.voiceId, res.voiceName);
  $('set-xi-voiceid').value = '';
  await saveSettings();
  xiMsg(`✓ Jarvis artık "${res.voiceName}" sesiyle konuşacak. "Sesi dene" ile dinleyin.`, 'ok');
  settingsMessage('');
  refreshXiStatus();
}));

$('set-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const lineC = $('test-claude');
  const lineX = $('test-xi');
  if (setClaudeKey.value.trim() || setXiKey.value.trim()) await saveSettings(); // yeni yapıştırılanı önce kaydet
  lineC.textContent = 'Claude: deneniyor…';
  lineX.textContent = 'ElevenLabs: deneniyor…';
  lineC.className = lineX.className = 'test-line';
  const r = await postJson('/api/test-keys', {});
  lineC.textContent = 'Claude: ' + r.claude.message;
  lineC.className = 'test-line ' + (r.claude.ok ? 'ok' : 'err');
  lineX.textContent = 'ElevenLabs: ' + r.xi.message;
  lineX.className = 'test-line ' + (r.xi.ok ? 'ok' : 'err');
  settingsMessage('');
}));

// ---------- Türkçe ses önerileri ----------
const xiLib = $('xi-lib');
let previewAudio = null;
function playPreview(url) {
  if (previewAudio) previewAudio.pause();
  previewAudio = new Audio('/api/xi/preview?u=' + encodeURIComponent(url));
  previewAudio.play().catch(() => settingsMessage('Önizleme çalınamadı.', 'err'));
}

$('set-xi-lib').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  if (setXiKey.value.trim()) await saveSettings();
  settingsMessage('ElevenLabs kütüphanesi taranıyor…');
  const r = await fetch('/api/xi/library');
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || 'Sesler alınamadı.');
  xiLib.replaceChildren();
  if (!j.voices.length) { settingsMessage('Kütüphanede Türkçe erkek ses bulunamadı.', 'err'); return; }
  for (const v of j.voices) {
    const row = document.createElement('div');
    row.className = 'xi-row';
    const name = document.createElement('div');
    name.className = 'xi-name';
    name.textContent = v.name;
    const info = document.createElement('span');
    info.className = 'xi-info';
    info.textContent = v.info;
    name.append(info);
    const play = document.createElement('button');
    play.type = 'button';
    play.textContent = '▶';
    play.title = 'Önizle';
    play.disabled = !v.preview;
    play.addEventListener('click', () => playPreview(v.preview));
    const use = document.createElement('button');
    use.type = 'button';
    use.textContent = 'Bunu kullan';
    use.addEventListener('click', () => withBusy(use, async () => {
      const res = await postJson('/api/xi/use', { owner: v.owner, id: v.id, name: v.name });
      setVoiceOptions([], res.voiceId, res.voiceName);
      xiLib.querySelectorAll('.xi-row').forEach((x) => x.classList.remove('sel'));
      row.classList.add('sel');
      await checkSetup();
      settingsMessage(`Jarvis artık "${res.voiceName}" sesiyle konuşacak ✓`, 'ok');
      xiMsg(`✓ Jarvis artık "${res.voiceName}" sesiyle konuşacak.`, 'ok');
    }));
    row.append(name, play, use);
    xiLib.append(row);
  }
  settingsMessage(`${j.voices.length} Türkçe ses bulundu. ▶ ile dinleyin, beğendiğinize "Bunu kullan" deyin.`, 'ok');
}));

// ---------- Güncelleme ----------
const updLine = $('upd-line');
const banner = $('update-banner');
function showUpdate(st) {
  if (!st) return;
  const cur = st.current ? `Sürüm ${st.current}` : 'Sürüm';
  const text = {
    checking: 'denetleniyor…',
    downloading: `yeni sürüm ${st.version} indiriliyor… %${st.progress || 0}`,
    ready: `yeni sürüm ${st.version} hazır`,
    none: 'güncel ✓',
    error: `denetlenemedi (${st.message || 'hata'})`,
  }[st.state];
  updLine.textContent = !st.supported ? `${cur} · otomatik güncelleme bu kurulumda kapalı` : `${cur} · ${text || 'hazır'}`;
  if (st.state === 'ready') {
    $('update-text').textContent = `Yeni sürüm (${st.version}) indirildi.`;
    banner.hidden = false;
  }
}
async function pollUpdate() {
  try { showUpdate(await (await fetch('/api/update')).json()); } catch { /* yok say */ }
}
$('upd-check').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  updLine.textContent = 'Denetleniyor…';
  showUpdate(await postJson('/api/update/check', {}));
}));
$('update-apply').addEventListener('click', async () => {
  $('update-apply').disabled = true;
  $('update-text').textContent = 'Güncelleniyor; Jarvis birkaç saniye içinde yeniden açılacak…';
  try { await postJson('/api/update/apply', {}); } catch { /* uygulama kapanıyor */ }
});
pollUpdate();
setInterval(pollUpdate, 60_000);

$('settings-btn').addEventListener('click', openSettings);
$('set-close').addEventListener('click', closeSettings);
$('set-save').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  await saveSettings();
  settingsMessage('Kaydedildi ✓', 'ok');
}));

$('set-xi-load').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  if (!setXiKey.value.trim() && !/Kayıtlı/.test(setXiKey.placeholder)) throw new Error('Önce ElevenLabs anahtarını yapıştırın.');
  settingsMessage('Size uygun Türkçe ses aranıyor…');
  await saveSettings();
  let auto = null;
  try { auto = await postJson('/api/xi/auto', {}); } catch (err) { settingsMessage(err.message, 'err'); }
  const { voices } = await postJson('/api/xi/voices', {});
  const current = (auto && auto.voiceId) || setVoice.value;
  setVoiceOptions(voices, current || (voices[0] && voices[0].id), auto && auto.voiceName);
  settingsMessage(auto && auto.voiceName
    ? `Ses seçildi: ${auto.voiceName}. "Sesi dene" ile dinleyin; beğenmezseniz "Türkçe ses önerileri"ne bakın.`
    : voices.length
    ? `${voices.length} ses bulundu. Birini seçip "Sesi dene"ye, beğenince "Kaydet"e basın.`
    : 'Hesabınızda ses yok. ElevenLabs\'te bir sese "Add to my voices" deyip tekrar deneyin.', voices.length ? 'ok' : 'err');
}));

$('set-voice-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  if (!setVoice.value) throw new Error('Önce bir ses seçin.');
  settingsMessage('Ses hazırlanıyor…');
  const r = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Merhaba efendim, ben Jarvis. Sesim böyle duyuluyor.', voiceId: setVoice.value }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.message || 'Ses alınamadı.');
  }
  const ctx = engine.ctx || new AudioContext();
  const buf = await ctx.decodeAudioData(await r.arrayBuffer());
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  settingsMessage('Beğendiyseniz "Kaydet"e basın.', 'ok');
}));

// Uygulama olarak açıldıysa Başlat'a basmadan başla; Claude anahtarı yoksa Ayarlar'ı aç.
if (IS_APP) {
  startAssistant(false).then(async () => {
    const h = await fetch('/api/health').then((r) => r.json()).catch(() => null);
    if (!h) return;
    const ls = await fetch('/api/local/status').then((r) => r.json()).catch(() => null);
    const localOk = ls && ls.modelReady;
    if (h.brain === 'claude' ? !(h.keysConfigured && h.keysConfigured.claude) : h.brain === 'bulut' ? !h.cloudKey && !h.groqKey && !h.abacusKey && !localOk : !localOk) openSettings();
  });
}

// ---------- HUD: üst şerit ve kenar sütunlar (hepsi gerçek veri) ----------
const nf = (n, d = 1) => (n === null || n === undefined || Number.isNaN(Number(n)) ? '–' : Number(n).toLocaleString('tr-TR', { maximumFractionDigits: d }));
const clockArc = $('clock-arc');
const sysArc = $('sys-cpu-arc');
const CLOCK_LEN = 2 * Math.PI * 52;
const SYS_LEN = 2 * Math.PI * 50;
clockArc.style.strokeDasharray = String(CLOCK_LEN);
sysArc.style.strokeDasharray = String(SYS_LEN);

function tickClock() {
  const now = new Date();
  const hm = now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  $('hud-time').textContent = hm;
  $('top-time').textContent = hm;
  $('hud-date').textContent = now.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' });
  // Halka dakika içindeki saniyeyi gösterir
  clockArc.style.strokeDashoffset = String(CLOCK_LEN * (1 - now.getSeconds() / 60));
}

async function refreshSystem() {
  try {
    const st = await (await fetch('/api/system')).json();
    countTo($('sys-cpu'), st.cpu, 0);
    sysArc.style.strokeDashoffset = String(SYS_LEN * (1 - st.cpu / 100));
    $('sys-ram').textContent = `%${st.ram}`;
    $('sys-disk').textContent = st.disk === null ? '–' : `%${st.disk} dolu`;
    const apps = Array.isArray(st.apps) ? st.apps : [];
    $('apps-block').hidden = apps.length === 0;
    const list = $('sys-apps');
    list.replaceChildren(...apps.slice(0, 6).map((a) => {
      const li = document.createElement('li');
      li.title = 'Tıklayın: bu pencereyi öne getir';
      let ic;
      if (a.simge) {
        ic = document.createElement('img');
        ic.className = 'app-img';
        ic.alt = '';
        ic.src = `/api/apps/icon?pid=${a.pid}`;
      } else {
        ic = document.createElement('i');
        ic.setAttribute('data-lucide', appIcon(a.ad));
        ic.className = 'sc-icon';
      }
      const name = document.createElement('div');
      name.textContent = a.ad;
      const t = document.createElement('span');
      t.textContent = a.baslik;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'app-x';
      x.title = `${a.ad} uygulamasını kapat`;
      x.setAttribute('aria-label', x.title);
      x.textContent = '✕';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        li.style.opacity = '0.35';
        fetch('/api/apps/close', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: a.pid }) })
          .then(() => setTimeout(refreshSystem, 1500)).catch(() => {});
      });
      li.append(ic, name, t, x);
      li.addEventListener('click', () => {
        fetch('/api/apps/focus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: a.pid }) }).catch(() => {});
      });
      return li;
    }));
    if (window.lucide) { try { window.lucide.createIcons({ icons: window.lucide.icons, root: list }); } catch { /* yok say */ } }
  } catch { /* yok say */ }
}

const APP_ICONS = {
  chrome: 'globe', msedge: 'globe', firefox: 'globe', opera: 'globe', brave: 'globe',
  spotify: 'music', code: 'terminal', windowsterminal: 'terminal', powershell: 'terminal', cmd: 'terminal',
  discord: 'message-circle', whatsapp: 'message-circle', telegram: 'message-circle', explorer: 'folder',
  steam: 'trophy', winword: 'book-open', excel: 'trending-up', powerpnt: 'monitor', vlc: 'film', obs64: 'film',
};
const appIcon = (name) => APP_ICONS[String(name || '').toLowerCase()] || 'monitor';

function setIndicator(id, on, value) {
  const el = $(id);
  el.classList.toggle('on', Boolean(on));
  el.querySelector('b').textContent = value;
}

function updateIndicators(health) {
  const micOn = engine.running && !micOff;
  setIndicator('ind-mic', micOn, micOn ? 'AÇIK' : 'KAPALI');
  setIndicator('ind-voice', speaker.usingElevenLabs, speaker.usingElevenLabs ? 'ELEVENLABS' : 'BİLGİSAYAR');
  if (health) {
    const m = String(health.model || '');
    const name = m.includes('haiku') ? 'HAIKU' : m.includes('opus') ? 'OPUS' : m.includes('sonnet') ? 'SONNET' : '—';
    if (health.brain === 'claude') {
      setIndicator('ind-brain', health.keysConfigured && health.keysConfigured.claude, health.keysConfigured && health.keysConfigured.claude ? name : 'ANAHTAR YOK');
    } else {
      setIndicator('ind-brain', health.brain !== 'bulut' || health.cloudKey || health.groqKey || health.abacusKey,
        health.brain === 'bulut' ? (health.abacusKey ? 'ABACUS' : health.groqKey && health.cloudKey ? 'GROQ+GEMİNİ' : health.groqKey ? 'GROQ' : health.cloudKey ? 'GEMİNİ' : 'ANAHTAR YOK') : health.brain === 'yerel' ? 'BEDAVA' : 'BEDAVA+CLAUDE');
    }
  }
}

function drawSpark(svgEl, values) {
  svgEl.replaceChildren();
  if (!values || values.length < 2) return;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i * 200) / (values.length - 1)},${(36 - ((v - min) / span) * 30).toFixed(1)}`).join(' ');
  const NS = 'http://www.w3.org/2000/svg';
  const area = document.createElementNS(NS, 'polygon');
  area.setAttribute('points', `0,40 ${pts} 200,40`);
  const line = document.createElementNS(NS, 'polyline');
  line.setAttribute('points', pts);
  svgEl.append(area, line);
}

async function refreshHud() {
  let h;
  try { h = await (await fetch('/api/hud')).json(); } catch { return; }
  const w = h.hava;
  if (w) {
    $('w-temp').textContent = `${Math.round(w.sicaklik)}°`;
    $('w-city').textContent = w.sehir;
    $('w-desc').textContent = w.durum;
    $('w-min').textContent = w.enDusuk === null ? '–' : `${Math.round(w.enDusuk)}°`;
    $('w-max').textContent = w.enYuksek === null ? '–' : `${Math.round(w.enYuksek)}°`;
    if (w.enDusuk !== null && w.enYuksek !== null && w.enYuksek > w.enDusuk) {
      const k = Math.min(1, Math.max(0, (w.sicaklik - w.enDusuk) / (w.enYuksek - w.enDusuk)));
      $('w-dot').style.left = `${(k * 100).toFixed(0)}%`;
    }
    const parts = [`Hissedilen ${nf(w.hissedilen, 0)}°`, `Nem %${nf(w.nem, 0)}`, `Rüzgâr ${nf(w.ruzgar, 0)} km/s`];
    if (w.yagis !== null && w.yagis !== undefined) parts.push(`Yağış %${nf(w.yagis, 0)}`);
    $('w-details').textContent = parts.join(' · ');
    const icon = $('w-icon');
    icon.setAttribute('data-lucide', w.ikon || 'cloud');
    if (window.lucide) { try { window.lucide.createIcons({ icons: window.lucide.icons, root: icon.parentElement }); } catch { /* yok say */ } }
  }
  const errW = $('w-error');
  errW.hidden = !h.havaHata;
  errW.textContent = h.havaHata ? `Hava alınamadı: ${h.havaHata}` : '';
  const errF = $('fx-error');
  errF.hidden = !h.kurHata;
  errF.textContent = h.kurHata ? `Kur alınamadı: ${h.kurHata}` : '';
  const m = h.harita;
  if (m) {
    setHome(m.lat, m.lon, m.sehir);
    $('map-coord').textContent = `${Number(m.lat).toFixed(3)}° ${Number(m.lon).toFixed(3)}°`;
    $('map-label').textContent = m.sehir;
  } else {
    $('map-label').textContent = 'Şehrinizi Ayarlar\'dan girin';
    if (!smallMap) setHome(39, 35, 'Türkiye', 4);
  }
  renderFx(h.kur);
}

// ---------- Canlı sayılar: yumuşak geçiş ve yeşil/kırmızı parlama ----------
function countTo(el, to, dec, suffix = '') {
  const from = Number(el.dataset.v);
  el.dataset.v = String(to);
  const fmt = (v) => `${Number(v).toLocaleString('tr-TR', { minimumFractionDigits: dec, maximumFractionDigits: dec })}${suffix}`;
  if (!Number.isFinite(from) || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / 600);
    el.textContent = fmt(from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1 && el.dataset.v === String(to)) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function flash(el, up) {
  el.classList.remove('tick-up', 'tick-down');
  void el.offsetWidth; // animasyonu yeniden başlat
  el.classList.add(up ? 'tick-up' : 'tick-down');
}

// ---------- Döviz (canlı) ----------
const FX_META = {
  USD: ['DOLAR', '₺', 4], EUR: ['EURO', '₺', 4], GBP: ['STERLİN', '₺', 4], ALTIN: ['GRAM ALTIN', '₺', 2],
  BTC: ['BITCOIN', '$', 0], ETH: ['ETHEREUM', '$', 2], CHF: ['İSVİÇRE FRANGI', '₺', 4], JPY: ['JAPON YENİ', '₺', 4],
  CAD: ['KANADA DOLARI', '₺', 4], AUD: ['AVUSTRALYA DOLARI', '₺', 4], SAR: ['SUUDİ RİYALİ', '₺', 4],
  AED: ['BAE DİRHEMİ', '₺', 4], CNY: ['ÇİN YUANI', '₺', 4], RUB: ['RUS RUBLESİ', '₺', 4], AZN: ['AZERBAYCAN MANATI', '₺', 4],
};
const FX_MAIN = ['USD', 'EUR', 'GBP', 'ALTIN', 'BTC'];
let fxData = null;
let fxSpark = [];

function fxRow(code, r, cls) {
  const [label, unit, dec] = FX_META[code] || [code, '₺', 4];
  let row = document.querySelector(`.${cls}[data-code="${code}"]`);
  if (!row) {
    row = document.createElement('div');
    row.className = cls;
    row.dataset.code = code;
    const name = document.createElement('span');
    name.textContent = label;
    const val = document.createElement('b');
    const ch = document.createElement('i');
    row.append(name, val, ch);
  }
  const [, val, ch] = row.children;
  const prev = Number(val.dataset.v);
  countTo(val, Number(r.fiyat), dec, ` ${unit}`);
  if (Number.isFinite(prev) && prev !== Number(r.fiyat)) flash(row, Number(r.fiyat) > prev);
  if (typeof r.degisim === 'number') {
    const up = r.degisim > 0.005;
    const down = r.degisim < -0.005;
    ch.className = up ? 'fx-up' : down ? 'fx-down' : 'fx-flat';
    ch.textContent = `${up ? '▲' : down ? '▼' : '•'} %${Math.abs(r.degisim).toLocaleString('tr-TR', { maximumFractionDigits: 2 })}`;
  } else {
    ch.className = 'fx-flat';
    ch.textContent = r.canli === false ? 'günlük' : '';
  }
  return row;
}

function renderFx(k) {
  if (!k || !k.kurlar) return;
  fxData = k;
  const list = $('fx-list');
  list.replaceChildren(...FX_MAIN.filter((c) => k.kurlar[c]).map((c) => fxRow(c, k.kurlar[c], 'fx-item')));
  if (Array.isArray(k.gecmis) && k.gecmis.length > 1) fxSpark = k.gecmis.slice();
  if (fxSpark.length && k.kurlar.USD) fxSpark[fxSpark.length - 1] = Number(k.kurlar.USD.fiyat); // son nokta canlı
  drawSpark($('fx-spark'), fxSpark.filter((v) => typeof v === 'number'));
  const t = k.zaman ? new Date(k.zaman).toLocaleTimeString('tr-TR') : '';
  $('fx-date').textContent = `${k.kaynak}${t ? ' · ' + t : ''}${fxSpark.length ? ' · DOLAR 24 SAAT' : ''}`;
  $('fx-card').classList.toggle('stale', !/Binance/.test(k.kaynak));
  if (!$('fx-modal').hidden) renderFxTable();
}

async function refreshFx() {
  if (document.hidden) return;
  try {
    const r = await fetch('/api/fx');
    const k = await r.json();
    if (!r.ok) throw new Error(k.message);
    $('fx-error').hidden = true;
    renderFx(k);
  } catch (err) {
    $('fx-error').hidden = false;
    $('fx-error').textContent = (err && err.message) || 'Kur alınamadı.';
  }
}

// Döviz penceresi: tüm kurlar + seçilen kurun grafiği
let fxSel = 'USD';
let fxRange = '24h';
function renderFxTable() {
  if (!fxData) return;
  const codes = Object.keys(FX_META).filter((c) => fxData.kurlar[c]);
  const table = $('fx-table');
  table.replaceChildren(...codes.map((c) => {
    const row = fxRow(c, fxData.kurlar[c], 'fx-trow');
    row.classList.toggle('on', c === fxSel);
    row.onclick = () => { fxSel = c; renderFxTable(); loadFxChart(); };
    return row;
  }));
  const r = fxData.kurlar[fxSel];
  if (r) {
    const [label, unit, dec] = FX_META[fxSel];
    $('fx-big-name').textContent = label;
    const prev = Number($('fx-big-val').dataset.v);
    countTo($('fx-big-val'), Number(r.fiyat), dec, ` ${unit}`);
    if (Number.isFinite(prev) && prev !== Number(r.fiyat)) flash($('fx-big-val'), Number(r.fiyat) > prev);
    const ch = $('fx-big-ch');
    ch.className = typeof r.degisim === 'number' ? (r.degisim >= 0 ? 'fx-up' : 'fx-down') : 'fx-flat';
    ch.textContent = typeof r.degisim === 'number' ? `${r.degisim >= 0 ? '▲' : '▼'} %${Math.abs(r.degisim).toLocaleString('tr-TR', { maximumFractionDigits: 2 })} (24 saat)` : 'günlük kur';
  }
}

function drawChart(svg, pts, dec) {
  svg.replaceChildren();
  if (pts.length < 2) return;
  const NS = 'http://www.w3.org/2000/svg';
  const W = 720; const H = 180; const P = 8;
  const vals = pts.map((p) => p.v);
  const min = Math.min(...vals); const max = Math.max(...vals); const span = max - min || 1;
  const x = (i) => P + (i * (W - 2 * P)) / (pts.length - 1);
  const y = (v) => H - 24 - ((v - min) / span) * (H - 48);
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const add = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [a, v] of Object.entries(attrs)) n.setAttribute(a, String(v));
    if (text !== undefined) n.textContent = text;
    svg.append(n);
  };
  const up = vals[vals.length - 1] >= vals[0];
  add('polygon', { points: `${x(0)},${H - 24} ${line} ${x(pts.length - 1)},${H - 24}`, class: up ? 'ar up' : 'ar down' });
  add('polyline', { points: line, class: up ? 'ln up' : 'ln down' });
  const f = (v) => v.toLocaleString('tr-TR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  add('text', { x: W - P, y: y(max) + 12, 'text-anchor': 'end', class: 't' }, `en yüksek ${f(max)}`);
  add('text', { x: W - P, y: y(min) - 4, 'text-anchor': 'end', class: 't' }, `en düşük ${f(min)}`);
  const lab = (t) => new Date(t).toLocaleString('tr-TR', fxRange === '1h' || fxRange === '24h' ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' });
  [0, Math.floor(pts.length / 2), pts.length - 1].forEach((i, j) => add('text', { x: x(i), y: H - 6, 'text-anchor': ['start', 'middle', 'end'][j] }, lab(pts[i].t)));
  const last = pts[pts.length - 1];
  add('circle', { cx: x(pts.length - 1), cy: y(last.v), r: 4, class: 'live-pt' });
}

let fxChartPts = [];
async function loadFxChart() {
  const svg = $('fx-chart');
  $('fx-msg').textContent = 'Grafik yükleniyor…';
  try {
    const r = await fetch(`/api/fx/history?code=${fxSel}&range=${fxRange}`);
    const h = await r.json();
    if (!r.ok) throw new Error(h.message);
    fxChartPts = h.noktalar || [];
    drawChart(svg, fxChartPts, (FX_META[fxSel] || [])[2] ?? 4);
    $('fx-msg').textContent = h.not || `${fxData ? fxData.kaynak : ''} · birkaç saniyede bir yenilenir · satıra tıklayıp kur seçin`;
  } catch (err) {
    svg.replaceChildren();
    $('fx-msg').textContent = err.message || 'Grafik alınamadı.';
  }
}
document.querySelectorAll('.fx-ranges button').forEach((b) => b.addEventListener('click', () => {
  fxRange = b.dataset.range;
  document.querySelectorAll('.fx-ranges button').forEach((x) => x.classList.toggle('on', x === b));
  loadFxChart();
}));
function openFx() {
  $('fx-modal').hidden = false;
  renderFxTable();
  loadFxChart();
}
const closeFx = () => { $('fx-modal').hidden = true; };
$('fx-card').addEventListener('click', openFx);
$('fx-card').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openFx(); } });
$('fx-close').addEventListener('click', closeFx);

// ---------- Sistem penceresi ----------
const gb = (b) => `${(b / 1024 ** 3).toLocaleString('tr-TR', { maximumFractionDigits: 1 })} GB`;
function uptime(sec) {
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return [d && `${d} gün`, h && `${h} saat`, `${m} dk`].filter(Boolean).join(' ');
}
let sysInfoCache = null;
async function loadSysInfo() {
  try { sysInfoCache = await (await fetch('/api/system/info')).json(); } catch { return null; }
  const i = sysInfoCache;
  const short = String(i.isletim || '').replace(/^Microsoft\s+/i, '').replace(/\s*\(derleme.*\)$/, '');
  $('sys-os').textContent = [short, i.ram ? gb(i.ram.toplam) + ' RAM' : ''].filter(Boolean).join(' · ');
  return i;
}
async function openSys() {
  $('sys-modal').hidden = false;
  const i = await loadSysInfo();
  const dl = $('sys-info');
  if (!i) { dl.textContent = 'Sistem bilgisi alınamadı.'; return; }
  const rows = [
    ['İşletim sistemi', i.isletim],
    ['Bilgisayar', [i.bilgisayar, i.cihaz].filter(Boolean).join(' · ')],
    ['İşlemci', `${i.islemci} · ${i.cekirdek} çekirdek`],
    ['Ekran kartı', (i.ekran_karti || []).join(', ') || '–'],
    ['Bellek (RAM)', i.ram ? `${gb(i.ram.toplam - i.ram.bos)} / ${gb(i.ram.toplam)} kullanımda` : '–'],
    ['Disk (C:)', i.disk ? `${gb(i.disk.bos)} boş / ${gb(i.disk.toplam)}` : '–'],
    ['Pil', i.pil ? `%${i.pil.yuzde}${i.pil.sarjda ? ' · şarj oluyor' : ''}` : 'Yok / masaüstü'],
    ['Açık kalma süresi', uptime(i.acik_kalma_sn)],
    ['Mimari', i.mimari],
    ['JARVIS sürümü', i.jarvis || '–'],
  ];
  dl.replaceChildren(...rows.map(([k, v]) => {
    const d = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v || '–';
    d.append(dt, dd);
    return d;
  }));
}
const closeSys = () => { $('sys-modal').hidden = true; };
$('sys-card').addEventListener('click', openSys);
$('sys-card').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openSys(); } });
$('sys-close').addEventListener('click', closeSys);

// ---------- Dünya haritası (Leaflet; anahtar gerektirmeyen Esri haritaları) ----------
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const LAYERS = {
  koyu: [`${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, 16],
  uydu: [`${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, `${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, 19],
};
const TILE_ATTR = 'Harita: Esri, HERE, Garmin, © OpenStreetMap katkıcıları';
let smallMap = null;
let bigMap = null;
let homeMarker = null;
let bigHome = null;
let bigTarget = null;
let homeLatLng = null;
let homeName = '';
let selected = null; // haritada seçilen yer { ad, lat, lon, ulke }

function setLayer(m, kind) {
  if (m._jl) m._jl.forEach((l) => l.remove());
  const [base, labels, maxZoom] = LAYERS[kind];
  const b = window.L.tileLayer(base, { maxZoom, maxNativeZoom: maxZoom, attribution: TILE_ATTR });
  // Esri yanıt vermezse OpenStreetMap'e geç.
  let errs = 0;
  b.on('tileerror', () => {
    if (++errs !== 6) return;
    m._jl.forEach((l) => l.remove());
    m._jl = [window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap katkıcıları' }).addTo(m)];
  });
  m._jl = [b.addTo(m), window.L.tileLayer(labels, { maxZoom: 19, maxNativeZoom: maxZoom }).addTo(m)];
  m._kind = kind;
}

function makeMap(el, interactive) {
  if (!window.L) return null;
  const opts = { worldCopyJump: true, zoomControl: interactive, minZoom: 2, attributionControl: true };
  if (!interactive) Object.assign(opts, { dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false });
  const m = window.L.map(el, opts);
  setLayer(m, 'koyu');
  m.attributionControl.setPrefix(false);
  return m;
}

function pin(map, latlng, label, warm) {
  const color = warm ? '#d9874a' : '#5fd0e4';
  const tip = document.createElement('span');
  tip.textContent = label; // metin olarak (HTML değil)
  return window.L.circleMarker(latlng, { radius: 6, color, weight: 2, fillColor: color, fillOpacity: 0.6, className: warm ? '' : 'pulse-pin' })
    .bindTooltip(tip, { permanent: true, direction: 'top', className: 'jt', offset: [0, -6] })
    .addTo(map);
}

function setHome(lat, lon, name, zoom = 6) {
  const same = homeLatLng && homeLatLng[0] === lat && homeLatLng[1] === lon && homeName === name;
  homeLatLng = [lat, lon];
  homeName = name;
  if (!smallMap) {
    smallMap = makeMap($('home-map'), false);
    if (!smallMap) return;
    smallMap.on('click', () => openMap());
  }
  if (same && homeMarker) return; // her yenilemede haritayı yeniden çizme
  smallMap.setView(homeLatLng, zoom);
  if (homeMarker) homeMarker.remove();
  homeMarker = pin(smallMap, homeLatLng, name);
}

function selectPlace(p, fly = true) {
  selected = p;
  if (bigTarget) bigTarget.remove();
  bigTarget = pin(bigMap, [p.lat, p.lon], p.ad, true);
  $('map-title').textContent = `Harita · ${p.ad}${p.ulke ? ', ' + p.ulke : ''}`;
  $('map-sel').textContent = `Seçilen: ${p.ad}${p.ulke ? ', ' + p.ulke : ''} · ${p.lat.toFixed(3)}°, ${p.lon.toFixed(3)}°`;
  $('map-sethome').hidden = false;
  if (!fly) return;
  if (!bigMap._loaded) bigMap.setView([p.lat, p.lon], p.zoom || 9); // harita ilk kez açılıyor
  else bigMap.flyTo([p.lat, p.lon], p.zoom || Math.max(bigMap.getZoom() || 9, 9), { duration: 1.2 });
}

function openMap(target) {
  $('map-modal').hidden = false;
  if (!bigMap) {
    bigMap = makeMap($('big-map'), true);
    if (!bigMap) return;
    bigMap.on('click', (e) => {
      const lat = Number(e.latlng.lat.toFixed(4));
      const lon = Number(window.L.latLng(e.latlng).wrap().lng.toFixed(4));
      selectPlace({ ad: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`, lat, lon }, false);
    });
  }
  setTimeout(() => {
    bigMap.invalidateSize();
    if (homeLatLng) {
      if (bigHome) bigHome.remove();
      bigHome = pin(bigMap, homeLatLng, homeName || 'Ev');
    }
    if (target) {
      selectPlace({ ad: target.ad, lat: target.lat, lon: target.lon, zoom: target.zoom });
    } else {
      $('map-title').textContent = 'Harita';
      $('map-sethome').hidden = !selected;
      bigMap.setView(homeLatLng || [39, 35], homeLatLng ? 8 : 4);
    }
  }, 60);
}
const closeMap = () => { $('map-modal').hidden = true; $('map-results').hidden = true; };
$('map-expand').addEventListener('click', (e) => { e.stopPropagation(); openMap(); });
$('map-close').addEventListener('click', closeMap);
$('map-layer').addEventListener('click', () => {
  if (!bigMap) return;
  const next = bigMap._kind === 'koyu' ? 'uydu' : 'koyu';
  setLayer(bigMap, next);
  $('map-layer').textContent = next === 'koyu' ? 'UYDU' : 'KOYU';
});
$('map-search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('map-q').value.trim();
  const ul = $('map-results');
  if (q.length < 2) return;
  ul.hidden = false;
  ul.replaceChildren(Object.assign(document.createElement('li'), { textContent: 'Aranıyor…' }));
  try {
    const r = await fetch(`/api/places?q=${encodeURIComponent(q)}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j.message);
    const list = j.sonuclar || [];
    if (!list.length) { ul.firstChild.textContent = 'Bulunamadı. Başka bir yazımla deneyin.'; return; }
    ul.replaceChildren(...list.map((p) => {
      const li = document.createElement('li');
      li.textContent = [p.ad, p.bolge, p.ulke].filter(Boolean).join(', ');
      li.addEventListener('click', () => { ul.hidden = true; selectPlace(p); });
      return li;
    }));
    if (list.length === 1) { ul.hidden = true; selectPlace(list[0]); }
  } catch (err) {
    ul.firstChild.textContent = err.message || 'Arama yapılamadı.';
  }
});
$('map-sethome').addEventListener('click', async () => {
  if (!selected) return;
  try {
    const r = await fetch('/api/home', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selected) });
    if (!r.ok) throw new Error((await r.json()).message);
    $('map-sel').textContent = `📍 Konumunuz "${selected.ad}" olarak ayarlandı. Hava durumu da buna göre gösterilecek.`;
    $('map-sethome').hidden = true;
    if (bigHome) bigHome.remove();
    bigHome = pin(bigMap, [selected.lat, selected.lon], selected.ad);
    refreshHud();
  } catch (err) {
    $('map-sel').textContent = err.message || 'Konum kaydedilemedi.';
  }
});

// ---------- Hava detayı (24 saat + 7 gün) ----------
function renderHourly(hours) {
  const el = $('wx-hourly');
  el.replaceChildren();
  const pts = hours.filter((x) => typeof x.sicaklik === 'number');
  if (pts.length < 2) return;
  const NS = 'http://www.w3.org/2000/svg';
  const W = 720; const H = 150; const P = 26;
  const temps = pts.map((x) => x.sicaklik);
  const min = Math.min(...temps); const max = Math.max(...temps); const span = max - min || 1;
  const x = (i) => P + (i * (W - 2 * P)) / (pts.length - 1);
  const y = (t) => H - 34 - ((t - min) / span) * (H - 70);
  const add = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [a, v] of Object.entries(attrs)) n.setAttribute(a, String(v));
    if (text !== undefined) n.textContent = text;
    el.append(n);
    return n;
  };
  pts.forEach((p, i) => { if (p.yagis) add('rect', { x: x(i) - 5, y: H - 20 - (p.yagis / 100) * 30, width: 10, height: (p.yagis / 100) * 30, class: 'rain' }); });
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.sicaklik).toFixed(1)}`).join(' ');
  add('polygon', { points: `${x(0)},${H - 20} ${line} ${x(pts.length - 1)},${H - 20}`, class: 'ar' });
  add('polyline', { points: line, class: 'ln' });
  pts.forEach((p, i) => {
    if (i % 3 !== 0) return;
    add('text', { x: x(i), y: y(p.sicaklik) - 8, 'text-anchor': 'middle', class: 't' }, `${Math.round(p.sicaklik)}°`);
    add('text', { x: x(i), y: H - 4, 'text-anchor': 'middle' }, p.saat);
  });
}

function renderDays(days) {
  const wrap = $('wx-days');
  wrap.replaceChildren(...days.map((d) => {
    const c = document.createElement('div');
    c.className = 'wx-day';
    const n = document.createElement('div');
    n.textContent = d.kisa || d.gun;
    const ic = document.createElement('i');
    ic.setAttribute('data-lucide', d.ikon || 'cloud');
    ic.className = 'sc-icon';
    const t = document.createElement('b');
    t.textContent = `${Math.round(d.en_yuksek)}° / ${Math.round(d.en_dusuk)}°`;
    const desc = document.createElement('div');
    desc.textContent = d.durum;
    const rn = document.createElement('div');
    rn.className = 'rn';
    rn.textContent = d.yagis === null ? '' : `☂ %${d.yagis}`;
    c.append(n, ic, t, desc, rn);
    return c;
  }));
  if (window.lucide) { try { window.lucide.createIcons({ icons: window.lucide.icons, root: wrap }); } catch { /* yok say */ } }
}

async function openWeather() {
  $('wx-modal').hidden = false;
  $('wx-msg').textContent = 'Tahmin alınıyor…';
  try {
    const r = await fetch('/api/forecast');
    const f = await r.json();
    if (!r.ok) throw new Error(f.message || 'Tahmin alınamadı.');
    $('wx-title').textContent = `Hava · ${f.sehir}`;
    renderHourly(f.saatlik || []);
    renderDays(f.gunler || []);
    $('wx-msg').textContent = 'Kaynak: Open-Meteo · çubuklar yağış olasılığını gösterir';
  } catch (err) {
    $('wx-msg').textContent = err.message || 'Tahmin alınamadı.';
  }
}
const closeWeather = () => { $('wx-modal').hidden = true; };
$('weather-card').addEventListener('click', openWeather);
$('weather-card').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openWeather(); } });
$('wx-close').addEventListener('click', closeWeather);

// ---------- Zamanlayıcı halkası: dokun → iptal / kronometre ----------
function ringAction() {
  const list = [...timers].sort((a, b) => a.end - b.end);
  if (list.length) {
    const t = list[0];
    clearTimeout(t.handle);
    timers.delete(t);
    showNotice(`⏰ Zamanlayıcı iptal edildi: ${t.label}`);
    renderTimers();
  } else {
    $('stopwatch-btn').click();
  }
}
$('timer-ring').addEventListener('click', ringAction);
$('timer-ring').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); ringAction(); } });

// Alt düğmeler
$('mic-btn').addEventListener('click', () => { if (overlay.hidden) onTalkKey(); });
$('quit-btn').addEventListener('click', async () => {
  goSleep();
  try { await fetch('/api/quit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch { /* kapanıyor */ }
});
if (!IS_APP) $('quit-btn').hidden = true;

tickClock();
setInterval(tickClock, 1000);
refreshSystem();
setInterval(() => { if (!document.hidden) refreshSystem(); }, 2000);
loadSysInfo();
setInterval(refreshFx, 5000);
setInterval(() => { if (!$('fx-modal').hidden && fxChartPts.length) loadFxChart(); }, 30_000);
refreshHud();
let hudTimer = 0;
async function hudLoop() {
  await refreshHud(); // hava sunucuda 10 dk saklanır; kurlar ayrıca 5 sn'de bir
  hudTimer = setTimeout(hudLoop, 60_000);
}
clearTimeout(hudTimer);
hudTimer = setTimeout(hudLoop, 60_000);
setInterval(async () => {
  try { const h = await (await fetch('/api/health')).json(); updateIndicators(h); notePhone(h); } catch { /* yok say */ }
}, 15_000);


// ---------- Ekran görüntüsü / resim ekleme ----------
const CAMERA_RE = /kamera\S*\s.*(bak|gör|aç|bağlan)|kamera\S*\s*(bak|gör|aç)|kameradan|kamerada|görüyor musun|ne görüyorsun|beni gör|bana bak|elimdeki|şuna bak|bunu gör|bakabilirsin/i;
const CAMERA_OFF_RE = /kamera\S*\s*(kapat|kapa)/i;

// ---------- Kamera ve mikrofon seçimi (seçim bu bilgisayarda saklanır) ----------
const CAM_KEY = 'jarvis.cam';
const MIC_KEY = 'jarvis.mic';
const BARGE_KEY = 'jarvis.barge';
const pref = (k, d = '') => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* yok say */ } };
engine.micId = pref(MIC_KEY);

function cameraError(err) {
  const n = err && err.name;
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Kamera izni yok. Windows Ayarlar → Gizlilik ve güvenlik → Kamera → "Kamera erişimi" ve "Masaüstü uygulamalarının kameranıza erişmesine izin verin" açık olmalı.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'Kamera bulunamadı. Kamerayı takın, sonra AYARLAR → Kamera → "Kameraları bul".';
  if (n === 'NotReadableError' || n === 'AbortError') return 'Kamera başka bir uygulamada açık (Zoom, Teams, Kamera…). O uygulamayı kapatıp tekrar deneyin.';
  return (err && err.message) || 'Kamera açılamadı.';
}

async function listDevices(kind) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === kind);
}

function openCamera(deviceId) {
  const video = { width: { ideal: 1280 }, height: { ideal: 720 } };
  if (deviceId) video.deviceId = { exact: deviceId };
  return navigator.mediaDevices.getUserMedia({ video, audio: false });
}

// Görüntü simsiyah mı (kapak kapalı, gizlilik düğmesi ya da boş sanal kamera)?
function isDark(v) {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 18;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(v, 0, 0, 32, 18);
  const d = g.getImageData(0, 0, 32, 18).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
  return sum / (d.length / 4) < 10;
}

async function grabFrame(stream) {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.srcObject = stream;
  await v.play();
  await new Promise((r) => setTimeout(r, 700)); // pozlama otursun
  if (isDark(v)) await new Promise((r) => setTimeout(r, 900)); // bazı kameralar geç açılır
  return { dark: isDark(v), shot: await toJpeg(v, v.videoWidth, v.videoHeight) };
}

// Kameradan tek kare alır (kamera ışığı yalnızca bu bir iki saniye yanar).
// Seçilen kamera yoksa ya da görüntü simsiyahsa sıradaki kamera denenir.
async function captureCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Kamera desteklenmiyor.');
  const chosen = pref(CAM_KEY);
  const tried = new Set();
  let lastErr = null;
  let darkShot = null;
  const tryOne = async (id) => {
    tried.add(id);
    let stream;
    try { stream = await openCamera(id); } catch (err) { lastErr = err; return null; }
    try {
      const realId = (stream.getVideoTracks()[0]?.getSettings() || {}).deviceId;
      if (realId) tried.add(realId);
      const r = await grabFrame(stream);
      if (!r.dark) return r.shot;
      darkShot = darkShot || r.shot;
      return null;
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  };
  let shot = await tryOne(chosen);
  if (shot) return shot;
  for (const d of await listDevices('videoinput').catch(() => [])) {
    if (!d.deviceId || tried.has(d.deviceId)) continue;
    shot = await tryOne(d.deviceId);
    if (shot) {
      setPref(CAM_KEY, d.deviceId); // çalışan kamerayı hatırla
      return shot;
    }
  }
  if (darkShot) throw new Error('Kamera görüntüsü simsiyah. Kamera kapağı ya da klavyedeki kamera düğmesi kapalı olabilir, ya da sanal bir kamera seçili: AYARLAR → Kamera bölümünden başka kamera seçin.');
  throw new Error(cameraError(lastErr));
}

// ---------- Canlı kamera kartı (sol sütun): açıkken Jarvis her mesajda kamerayı görür ----------
let liveStream = null;
async function startLive() {
  if (liveStream) return;
  let lastErr = null;
  const ids = [pref(CAM_KEY), ...(await listDevices('videoinput').catch(() => [])).map((d) => d.deviceId)];
  for (const id of [...new Set(ids)]) {
    try { liveStream = await openCamera(id); break; } catch (err) { lastErr = err; }
  }
  if (!liveStream) throw new Error(cameraError(lastErr));
  const v = $('cam-live');
  v.srcObject = liveStream;
  v.hidden = false;
  $('cam-off').hidden = true;
  $('cam-state').hidden = false;
  $('cam-zoom').hidden = false;
  await v.play();
  liveStream.getVideoTracks()[0]?.addEventListener('ended', stopLive); // kamera çıkarıldı
}
function stopLive() {
  if (liveStream) liveStream.getTracks().forEach((t) => t.stop());
  liveStream = null;
  const v = $('cam-live');
  v.srcObject = null;
  v.hidden = true;
  $('cam-off').hidden = false;
  $('cam-state').hidden = true;
  $('cam-zoom').hidden = true;
  setCamBig(false);
}
async function liveFrame() {
  const v = $('cam-live');
  if (!v.videoWidth) await new Promise((r) => setTimeout(r, 500));
  return toJpeg(v, v.videoWidth, v.videoHeight, 1024);
}
async function toggleLive() {
  if (liveStream) return stopLive();
  try { await startLive(); showNotice('🎥 Kamera açık: artık her sorunuzda Jarvis kamerayı görür. Kapatmak için karta tıklayın ya da "kamerayı kapat" deyin.'); } catch (err) { showNotice(errorMessage(err)); }
}
function setCamBig(on) {
  $('cam-card').classList.toggle('cam-big', on);
  document.body.classList.toggle('cam-big-on', on);
  $('cam-zoom').textContent = on ? '✕' : '⛶';
}
$('cam-card').addEventListener('click', (e) => {
  if (e.target.id === 'cam-zoom') { e.stopPropagation(); setCamBig(!$('cam-card').classList.contains('cam-big')); return; }
  if ($('cam-card').classList.contains('cam-big')) { setCamBig(false); return; } // büyükken tıklamak küçültür
  toggleLive();
});
$('cam-card').addEventListener('dblclick', () => { if (liveStream) setCamBig(true); });
$('cam-card').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleLive(); } });

const AWAKE_KEY = 'jarvis.awake';
// Video oynarken Jarvis sürekli dinlemez (videonun sesini komut sanmasın): "Jarvis" deyince ya da alkışla uyanır.
function stayAwake() { if (videoOpen() && video && !video.paused) return false; return pref(AWAKE_KEY, '1') === '1'; }
$('set-awake').checked = pref(AWAKE_KEY, '1') === '1';
$('set-awake').addEventListener('change', (e) => setPref(AWAKE_KEY, e.target.checked ? '1' : '0'));

// ---------- Veri takibi uyarıları ("dolar 45'i geçerse haber ver") ----------
let watchAfter = 0;
const watchQueue = [];
async function pollWatch() {
  try {
    const j = await (await fetch('/api/watch/events?after=' + watchAfter)).json();
    if (!watchAfter) { watchAfter = j.now; return; } // açılıştan önceki uyarılar tekrar okunmaz
    watchAfter = j.now;
    for (const e of j.events || []) watchQueue.push(e.text);
  } catch { /* sunucu meşgul */ }
  flushWatch();
}
async function flushWatch() {
  if (!watchQueue.length || !overlay.hidden) return;
  if ((state !== 'uyku' && state !== 'dinliyor') || recognizer.hearing) return; // konuşma bitince söylenir
  const text = watchQueue.shift();
  try { if (document.hidden && 'Notification' in window && Notification.permission !== 'denied') new Notification('JARVIS', { body: text }); } catch { /* yok say */ }
  cancelAll();
  const my = session;
  showNotice(text);
  setYou('');
  setBot(text.replace(/^\S+\s/, ''));
  setState('konusuyor');
  const done = speaker.begin();
  speaker.onStart = null; speaker.onIdle = null; speaker.onSay = null;
  speaker.push('Efendim, ' + text.replace(/^\S+\s/, ''));
  speaker.end();
  await done;
  if (my !== session) return;
  if (watchQueue.length) { setState('uyku'); return flushWatch(); }
  if (stayAwake()) listenTurn(); else setState('uyku');
}
setInterval(pollWatch, 15_000);
setTimeout(pollWatch, 3000);
setInterval(flushWatch, 2000);

// ---------- "Jarvis" diye seslenince uyanma ----------
// Uykudayken mikrofon dinlenir; bir konuşma duyulunca kısaca yazıya çevrilir. İçinde "Jarvis" geçiyorsa uyanır,
// arkasından bir istek söylendiyse ("Jarvis, haritayı aç") doğrudan onu yapar. Gürültüde fazla istek gitmesin diye sınırlıdır.
const WAKEW_KEY = 'jarvis.wakeword';
function wakeWordOn() { return pref(WAKEW_KEY, '1') === '1'; }
$('set-wakeword').checked = wakeWordOn();
$('set-earcon').checked = pref(EARCON_KEY, '1') === '1';
$('set-earcon').addEventListener('change', (e) => setPref(EARCON_KEY, e.target.checked ? '1' : '0'));
$('set-wakeword').addEventListener('change', (e) => { setPref(WAKEW_KEY, e.target.checked ? '1' : '0'); if (e.target.checked && state === 'uyku') startWakeLoop(); else if (!e.target.checked && state === 'uyku') recognizer.abort(); });
const WAKE_RE = /(^|[^\p{L}])(jarvis|jarvıs|jarviz|jarvi|carvis|carviz|cervis|çarvis|çarviz|javis|jervis|harvis|garvis|şarvis|zarvis|darvis|jarbis|ciarvis|cavis)(\p{L}*)(?![\p{L}])/iu;
let wakeRun = 0;
let wakeSends = [];
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
function startWakeLoop() {
  if (state !== 'uyku' || !wakeWordOn() || micOff || !(recognizer instanceof CloudRecognizer) || !recognizer.supported) return;
  if (!overlay.hidden || wakeActive) return; // başlat ekranı / zaten dinliyor
  const my = session;
  const run = ++wakeRun;
  const alive = () => state === 'uyku' && my === session && run === wakeRun && wakeWordOn() && !micOff;
  wakeActive = true;
  (async () => {
    try { await wakeLoop(alive); } finally { if (run === wakeRun) wakeActive = false; }
  })();
}
let wakeActive = false;
setInterval(() => { if (!wakeActive && state === 'uyku') startWakeLoop(); }, 5000); // ayarlar sonradan hazır olursa da başlasın
async function wakeLoop(alive) {
  {
    while (alive()) {
      const now = Date.now();
      wakeSends = wakeSends.filter((t) => now - t < 60_000);
      if (wakeSends.length >= 8) { await pause(4000); continue; } // gürültülü ortamda dakikada en fazla 8 deneme
      let text = '';
      try {
        text = await recognizer.listen(null, { wake: true, onSend: () => wakeSends.push(Date.now()) });
      } catch { await pause(15_000); continue; } // tanıma şu an çalışmıyor: biraz bekle
      if (!alive()) return;
      const m = text && text.match(WAKE_RE);
      if (!m) { if (text) console.debug('uyku: duyuldu ama "Jarvis" yok:', text); continue; }
      const rest = text.slice(m.index + m[0].length).replace(/^[\s,.!?;:…-]+/, '').replace(/[\s,.!?…]+$/, '').trim();
      const before = text.slice(0, m.index).replace(/[\s,.!?…]+$/, '').trim();
      const ask = rest.length >= 3 ? rest : before.split(/\s+/).length >= 2 ? before : '';
      orb.pulse();
      if (!ask || /^(uyan|orada m[ıi]s[ıi]n|burada m[ıi]s[ıi]n|dinle|bak|hey|selam|merhaba|naber)$/iu.test(ask)) { wake(); return; }
      cancelAll();
      lastActive = Date.now();
      handleUserText(ask, session);
      return;
    }
  }
}

// ---------- El hareketleriyle kontrol ----------
const GEST_KEY = 'jarvis.gesture';
const GEST_MODE_KEY = 'jarvis.gestureMode';
const postInput = (cmd) => fetch('/api/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) }).catch(() => {});
let lastMove = { x: -1, y: -1 };
function scrollableAt(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}
const gesture = new GestureControl({
  openCamera: async () => {
    const id = pref(CAM_KEY);
    const video = { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } };
    try { return await navigator.mediaDevices.getUserMedia({ video: id ? { ...video, deviceId: { exact: id } } : video }); }
    catch (err) { if (!id) throw err; return navigator.mediaDevices.getUserMedia({ video }); }
  },
  onStatus: (t) => { if (t) showNotice(t); },
  onAction: (name, d = {}) => {
    const pc = gesture.mode === 'pc';
    const elAt = () => document.elementFromPoint(d.x * window.innerWidth, d.y * window.innerHeight);
    switch (name) {
      case 'move':
        if (pc && Math.hypot(d.x - lastMove.x, d.y - lastMove.y) > 0.0015) { lastMove = { x: d.x, y: d.y }; postInput({ a: 'move', x: d.x, y: d.y }); }
        break;
      case 'click':
        if (pc) postInput({ a: 'click' });
        else { const el = elAt(); if (el) { if (el.focus) el.focus(); el.click(); } }
        break;
      case 'down': case 'up':
        if (pc) postInput({ a: name });
        break;
      case 'scroll':
        if (pc) postInput({ a: 'scroll', d: d.d });
        else { const sc = scrollableAt(document.elementFromPoint(gesture.cursor.x * window.innerWidth, gesture.cursor.y * window.innerHeight)); if (sc) sc.scrollBy({ top: -d.d / 3 }); }
        break;
      case 'swipe':
        if (!pc && calMonth !== null && !$('clock-modal').hidden && (d.dir === 'right' || d.dir === 'left')) { $(d.dir === 'right' ? 'cal-next' : 'cal-prev').click(); break; }
        postInput({ a: 'key', k: { right: 'RIGHT', left: 'LEFT', up: 'PGUP', down: 'PGDN' }[d.dir] });
        break;
      case 'like': {
        const yes = document.querySelector('#confirm-box:not([hidden]) .primary, #confirm-yes');
        if (yes && yes.offsetParent) yes.click(); else postInput({ a: 'key', k: 'PLAYPAUSE' });
        break;
      }
      case 'dislike': {
        const no = document.querySelector('#confirm-no');
        if (no && no.offsetParent) no.click();
        else if (document.querySelector('.modal:not([hidden])')) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        else postInput({ a: 'key', k: 'ESC' });
        break;
      }
      case 'look':
        cancelAll();
        handleUserText('Ekrana bak, ne görüyorsun? Kısaca anlat.', session);
        break;
      case 'next':
        postInput({ a: 'key', k: 'NEXT' });
        break;
      case 'volume':
        postInput({ a: 'key', k: d.up ? 'VOLUP' : 'VOLDOWN' });
        postInput({ a: 'key', k: d.up ? 'VOLUP' : 'VOLDOWN' });
        break;
      case 'listen':
        if (state === 'konusuyor') listenTurn({ barge: true, base: idleBase });
        else if (state !== 'dinliyor') { orb.pulse(); listenTurn(); }
        break;
      case 'stop':
        if (state !== 'uyku') { goSleep(); showNotice('✊ Durduruldu.'); }
        break;
      case 'panel': {
        const ask = (t) => { cancelAll(); handleUserText(t, session); };
        const act = {
          vol_up: () => { postInput({ a: 'key', k: 'VOLUP' }); postInput({ a: 'key', k: 'VOLUP' }); },
          vol_down: () => { postInput({ a: 'key', k: 'VOLDOWN' }); postInput({ a: 'key', k: 'VOLDOWN' }); },
          play: () => postInput({ a: 'key', k: 'PLAYPAUSE' }),
          next: () => postInput({ a: 'key', k: 'NEXT' }),
          look: () => ask('Ekrana bak, ne görüyorsun? Kısaca anlat.'),
          cam: () => toggleLive(),
          map: () => ask('Haritayı aç, bulunduğum yeri göster.'),
          weather: () => ask('Bugün hava nasıl?'),
          news: () => ask('Son dakika haberlerini aç ve kısaca özetle.'),
          full: () => postInput({ a: 'key', k: 'F11' }),
          desk: () => postInput({ a: 'combo', keys: ['LWIN', 'D'] }),
          listen: () => { orb.pulse(); listenTurn(); },
        }[d.id];
        if (act) act();
        break;
      }
      default: break;
    }
  },
});
gesture.mode = pref(GEST_MODE_KEY, 'jarvis') === 'pc' ? 'pc' : 'jarvis';
async function setGesture(on) {
  setPref(GEST_KEY, on ? '1' : '0');
  $('set-gesture').checked = on;
  $('gest-btn').classList.toggle('active', on);
  if (!on) { gesture.stop(); return; }
  try {
    await gesture.start();
    $('gest-msg').textContent = '✓ El takibi açık. Elinizi kameraya gösterin.';
    $('gest-msg').className = 'test-line ok';
    showNotice(gesture.mode === 'pc' ? '✋ El kontrolü açık: bilgisayarı elinizle yönetebilirsiniz.' : '✋ El kontrolü açık: ☝️ imleç · 🤏 tıkla · ✋ sağa/sola sayfa çevir.');
  } catch (err) {
    gesture.stop();
    setPref(GEST_KEY, '0');
    $('set-gesture').checked = false;
    $('gest-btn').classList.remove('active');
    const msg = err && err.name ? cameraError(err) : 'El takibi başlatılamadı: ' + errorMessage(err);
    $('gest-msg').textContent = '✗ ' + msg;
    $('gest-msg').className = 'test-line err';
    showNotice(msg);
  }
}
$('set-gesture').addEventListener('change', (e) => setGesture(e.target.checked));
$('gest-btn').addEventListener('click', () => setGesture(!gesture.running));
$('set-gesture-mode').value = gesture.mode;
$('set-gesture-mode').addEventListener('change', (e) => { gesture.mode = e.target.value; setPref(GEST_MODE_KEY, gesture.mode); });
if (pref(GEST_KEY) === '1') setTimeout(() => setGesture(true), 1500);

let previewStream = null;
function stopPreview() {
  if (previewStream) previewStream.getTracks().forEach((t) => t.stop());
  previewStream = null;
  const v = $('cam-preview');
  v.srcObject = null;
  v.hidden = true;
  $('cam-preview-btn').textContent = '▶ Kamerayı önizle';
}
function camMsg(text, kind = '') {
  const el = $('cam-msg');
  el.textContent = text;
  el.className = 'test-line ' + kind;
}

async function fillDevices() {
  const camSel = $('set-cam');
  const micSel = $('set-mic');
  let cams = await listDevices('videoinput').catch(() => []);
  // İzin verilmeden kamera adları boş gelir: kısa süre izin alıp tekrar listele.
  if (cams.length && cams.every((c) => !c.label)) {
    try { (await openCamera('')).getTracks().forEach((t) => t.stop()); cams = await listDevices('videoinput'); } catch { /* yok say */ }
  }
  const mics = await listDevices('audioinput').catch(() => []);
  const opt = (v, t) => Object.assign(document.createElement('option'), { value: v, textContent: t });
  camSel.replaceChildren(opt('', 'Otomatik (çalışan ilk kamera)'), ...cams.map((c, i) => opt(c.deviceId, c.label || `Kamera ${i + 1}`)));
  micSel.replaceChildren(opt('', 'Windows varsayılanı'), ...mics.filter((m) => m.deviceId !== 'default' && m.deviceId !== 'communications')
    .map((m, i) => opt(m.deviceId, m.label || `Mikrofon ${i + 1}`)));
  camSel.value = cams.some((c) => c.deviceId === pref(CAM_KEY)) ? pref(CAM_KEY) : '';
  micSel.value = [...micSel.options].some((o) => o.value === pref(MIC_KEY)) ? pref(MIC_KEY) : '';
  camMsg(cams.length ? `${cams.length} kamera bulundu.` : 'Hiç kamera bulunamadı. Kamerayı takıp "Kameraları bul"a basın.', cams.length ? 'ok' : 'err');
}

$('cam-refresh').addEventListener('click', () => { stopPreview(); fillDevices(); });
$('set-cam').addEventListener('change', (e) => {
  setPref(CAM_KEY, e.target.value);
  if (previewStream) { stopPreview(); $('cam-preview-btn').click(); }
});
$('cam-preview-btn').addEventListener('click', async () => {
  if (previewStream) return stopPreview();
  try {
    previewStream = await openCamera($('set-cam').value);
    const v = $('cam-preview');
    v.srcObject = previewStream;
    v.hidden = false;
    await v.play();
    $('cam-preview-btn').textContent = '■ Önizlemeyi durdur';
    const label = previewStream.getVideoTracks()[0]?.label || 'Kamera';
    camMsg(`✓ ${label} çalışıyor.`, 'ok');
    setTimeout(() => { if (previewStream && isDark(v)) camMsg(`${label} simsiyah görüntü veriyor: kapak/kamera düğmesi kapalı ya da sanal kamera. Listeden başka kamera seçin.`, 'err'); }, 1500);
  } catch (err) {
    stopPreview();
    camMsg(cameraError(err), 'err');
  }
});
// Mikrofon hassasiyeti ve testi
const MIC_SENS_KEY = 'jarvis.micSens';
recognizer.sens = Number(pref(MIC_SENS_KEY, '0.12')) || 0.12;
$('set-mic-sens').value = String(recognizer.sens);
$('set-mic-sens').addEventListener('change', (e) => { setPref(MIC_SENS_KEY, e.target.value); recognizer.sens = Number(e.target.value) || 0.12; });
// Cümle sonu için beklenen sessizlik (ms): kısa duraklamalarda söz kesilmesin
// ---------- Hafıza ve sistem durumu (ayarlar) ----------
const postApi = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
async function refreshMemory() {
  const ul = $('mem-list');
  try {
    const m = await (await fetch('/api/memory')).json();
    ul.textContent = '';
    if (!m.bilgiler.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = 'Henüz bir şey kaydedilmedi.'; ul.append(li); }
    for (const b of m.bilgiler.slice().reverse()) {
      const li = document.createElement('li');
      const sp = document.createElement('span'); sp.textContent = b.metin;
      const del = document.createElement('button'); del.type = 'button'; del.textContent = 'Sil'; del.title = 'Bu bilgiyi unut';
      del.onclick = async () => { await postApi('/api/memory/delete', { id: b.id }); refreshMemory(); };
      li.append(sp, del); ul.append(li);
    }
    $('mem-summary').textContent = `${m.son.length} son konuşma kayıtlı${m.ozet ? ' · eski konuşmaların özeti var' : ''}.`;
  } catch { ul.textContent = 'Hafıza okunamadı.'; }
}
$('mem-add-btn').addEventListener('click', async () => {
  const v = $('mem-new').value.trim();
  if (!v) return;
  const r = await postApi('/api/memory/add', { text: v });
  if (!r.ok) settingsMessage((await r.json().catch(() => ({}))).message || 'Eklenemedi.', 'err');
  else $('mem-new').value = '';
  refreshMemory();
});
$('mem-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('mem-add-btn').click(); } });
$('mem-forget').addEventListener('click', async () => { if (!confirm('Konuşma geçmişi ve özeti silinsin mi? (Kalıcı bilgiler kalır)')) return; await postApi('/api/memory/forget-history'); refreshMemory(); });
$('mem-clear').addEventListener('click', async () => { if (!confirm('Jarvis\'in sizin hakkınızda hatırladığı TÜM bilgiler silinsin mi?')) return; await postApi('/api/memory/delete', { all: true }); refreshMemory(); });
async function refreshStatus() {
  const el = $('sys-status');
  try {
    const s = await (await fetch('/api/status')).json();
    const use = Object.entries(s.kullanimBugun || {}).map(([k, v]) => `${k.replace(':istek', '')}: ${v}`).join(', ') || 'henüz yok';
    const down = Object.entries(s.kapali || {}).filter(([, v]) => v > 0).map(([k, v]) => `${k} (${v} sn)`).join(', ') || 'yok';
    el.textContent = [
      `Sürüm ${s.surum || '?'} · ${s.calismaSuresiDk} dk'dır açık · bellek ${s.bellekMB} MB`,
      `Bugünkü kullanım: ${use}`,
      `Geçici olarak devre dışı: ${down}`,
      `Hafıza: ${s.hafiza.bilgi} bilgi, ${s.hafiza.tur} konuşma · takip: ${s.takip}`,
      s.sonHatalar && s.sonHatalar.length ? `Son hatalar:\n${s.sonHatalar.map((h) => '• ' + h.replace(/^\S+ /, '')).join('\n')}` : 'Son hata yok.',
      s.logDosyasi ? `Ayrıntılı kayıt: ${s.logDosyasi}` : '',
    ].filter(Boolean).join('\n');
  } catch { el.textContent = 'Durum alınamadı.'; }
}
$('sys-status-btn').addEventListener('click', refreshStatus);

const PAUSE_KEY = 'jarvis.pauseMs';
recognizer.pauseMs = Number(pref(PAUSE_KEY, '1300')) || 1300;
$('set-pause').value = String(recognizer.pauseMs);
$('set-pause').addEventListener('change', (e) => { setPref(PAUSE_KEY, e.target.value); recognizer.pauseMs = Number(e.target.value) || 1300; });
let micMeterRaf = 0;
function micMeter(on) {
  cancelAnimationFrame(micMeterRaf);
  const bar = $('mic-meter-bar');
  const th = $('mic-meter-th');
  if (!on) { bar.style.width = '0'; return; }
  const draw = () => {
    const lv = engine.getLevel(true);
    bar.style.width = Math.round(lv * 100) + '%';
    const t = recognizer.lastTh || 0;
    th.style.left = Math.round(t * 100) + '%';
    bar.classList.toggle('hot', lv > t && t > 0);
    micMeterRaf = requestAnimationFrame(draw);
  };
  draw();
}
$('mic-test').addEventListener('click', (e) => withBusy(e.currentTarget, async () => {
  const line = $('mic-test-line');
  if (!(recognizer instanceof CloudRecognizer) || !recognizer.supported) { line.textContent = '✗ ' + NO_STT_MSG; line.className = 'test-line err'; return; }
  cancelAll();
  setState('uyku');
  wakeRun++; // test sırasında "Jarvis" dinlemesi durur
  recognizer.abort();
  await new Promise((r) => setTimeout(r, 150));
  line.className = 'test-line';
  line.textContent = '🎙️ Şimdi bir cümle söyleyin… (yeşil çubuk turuncu çizgiyi geçince konuşma algılanır)';
  micMeter(true);
  try {
    const text = await recognizer.listen((t) => { if (t && t !== '…') line.textContent = t === '🎙️ …' ? '🎙️ Konuşma algılandı, susunca gönderilecek…' : t; }, { wake: false });
    line.textContent = text ? `✓ Duyulan: "${text}"` : '✗ Konuşma algılanmadı. Hassasiyeti "Yüksek" yapın ya da doğru mikrofonu seçin.';
    line.className = 'test-line ' + (text ? 'ok' : 'err');
  } catch (err) {
    line.textContent = '✗ ' + recognitionErrorMessage(err.code, err.message);
    line.className = 'test-line err';
  } finally { micMeter(false); }
}));
$('set-mic').addEventListener('change', async (e) => {
  setPref(MIC_KEY, e.target.value);
  engine.micId = e.target.value;
  if (micOff || !overlay.hidden) return;
  goSleep();
  engine.stop();
  try {
    await engine.start();
    engine.setSensitivity(sens.value);
    camMsg('🎙️ Mikrofon değiştirildi.', 'ok');
  } catch (err) {
    camMsg('Mikrofon açılamadı: ' + errorMessage(err), 'err');
  }
});
$('set-barge').checked = pref(BARGE_KEY, '1') === '1';
$('set-barge').addEventListener('change', (e) => setPref(BARGE_KEY, e.target.checked ? '1' : '0'));

// ---------- Sözünü kesme: Jarvis konuşurken siz konuşmaya başlarsanız susar ve sizi dinler ----------
// Konuşma akışında yankı engelleme açık olduğu için Jarvis'in kendi sesi büyük ölçüde duyulmaz.
// Yalnızca ElevenLabs sesi çalarken çalışır (Windows'un kendi sesi yankı engellemeye girmez).
let idleBase = 0.1;  // dinlerken ölçülen ortam gürültüsü
// Jarvis konuşurken mikrofona kendi sesi de sızar (yankı). Mikrofon seviyesi, Jarvis'in o an çıkardığı sesle
// karşılaştırılır: yankı Jarvis'in sesini izler, sizin sesiniz izlemez. Böylece Jarvis kendini "söz kesme" sanmaz,
// siz konuşunca da hemen susar. Cümle aralarında (Jarvis sessizken) daha da kolay kesilir.
const BARGE = { est: null, t0: 0, run: 0, outHist: [], lastOut: 0 };
const micDb = (lv) => lv * 50 - 60;   // engine.getLevel ölçeği → dB
const outDb = (lv) => lv * 40 - 50;   // speaker.getLevel ölçeği → dB
setInterval(() => {
  const lv = engine.getLevel(true);
  if (state === 'dinliyor' || state === 'uyku') {
    idleBase = Math.min(0.4, lv < idleBase ? lv : idleBase + (lv - idleBase) * 0.01);
  }
  const enabled = state === 'konusuyor' && !micOff && pref(BARGE_KEY, '1') === '1'
    && recognizer instanceof CloudRecognizer && recognizer.supported
    && speaker.usingElevenLabs; // Windows'un kendi sesi ölçülemez: onunla söz kesme kapalı (kendini kesmesin)
  if (!enabled) { BARGE.est = null; BARGE.run = 0; BARGE.outHist = []; return; }
  const now = performance.now();
  const out = speaker.getLevel(); // null: şu an ses çalmıyor (cümle arası)
  if (out !== null && out > 0.05) BARGE.lastOut = now;
  BARGE.outHist.push(out === null ? -90 : outDb(out));
  if (BARGE.outHist.length > 8) BARGE.outHist.shift(); // son ~400 ms (yankı gecikmesi + oda yansıması)
  const m = micDb(lv);
  const idle = micDb(idleBase);
  const outMax = Math.max(...BARGE.outHist);
  let speech = false;
  if (now - BARGE.lastOut > 300) {
    // Jarvis sustu (cümle arası): yalnızca ortam gürültüsünün belirgin üstü yeter
    speech = m > idle + 14 && m > -42;
  } else {
    const d = m - outMax; // mikrofon - Jarvis'in sesi: yankıda neredeyse sabit
    if (BARGE.est === null) { BARGE.est = d; BARGE.t0 = now; }
    if (now - BARGE.t0 < 700) { BARGE.est = Math.max(BARGE.est, d); return; } // ilk an: yankıyı öğren
    speech = d > BARGE.est + 9 && m > idle + 10;
    // tahmin: aşağı hızlı, yukarı çok yavaş (siz konuşurken öğrenip sizi yankı sanmasın)
    if (!speech) BARGE.est += (d - BARGE.est) * (d < BARGE.est ? 0.08 : 0.01);
  }
  BARGE.run = speech ? BARGE.run + 1 : Math.max(0, BARGE.run - 1);
  if (BARGE.run >= 5) { // ~250 ms kesintisiz konuşma
    BARGE.run = 0;
    BARGE.est = null;
    orb.pulse();
    listenTurn({ barge: true, base: idleBase });
  }
}, 50);

let attachments = [];
function updateChip() {
  const chip = $('attach-chip');
  chip.hidden = attachments.length === 0;
  chip.textContent = attachments.length ? `🖼 ${attachments.length} görüntü eklendi · ✕` : '';
  if (!attachments.length) askText.placeholder = 'KONUŞ YA DA YAZ'; // eklenti gidince eski yazıya dön
}
function takeAttachments() {
  const a = attachments;
  attachments = [];
  updateChip();
  return a;
}
$('attach-chip').addEventListener('click', () => { attachments = []; updateChip(); });

// Resmi en fazla 1600 px'e küçültüp JPEG olarak hazırlar.
async function toJpeg(source, w, h, max = 1600) {
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  const url = c.toDataURL('image/jpeg', 0.85);
  return { type: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) };
}

async function captureScreen() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('Ekran görüntüsü desteklenmiyor.');
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  try {
    const v = document.createElement('video');
    v.muted = true;
    v.srcObject = stream;
    await v.play();
    await new Promise((r) => setTimeout(r, 250));
    return await toJpeg(v, v.videoWidth, v.videoHeight, 1920); // yazılar okunabilsin
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

async function addImageBlob(blob) {
  if (!blob || !/^image\//.test(blob.type) || attachments.length >= 3) return;
  const bmp = await createImageBitmap(blob);
  attachments.push(await toJpeg(bmp, bmp.width, bmp.height));
  updateChip();
  askText.focus();
}

$('shot-btn').addEventListener('click', async () => {
  try {
    attachments.push(await captureScreen());
    updateChip();
    askText.placeholder = 'GÖRÜNTÜ HAZIR: SORUNUZU YAZIN YA DA SÖYLEYİN';
    askText.focus();
  } catch (err) {
    showNotice('Ekran görüntüsü alınamadı: ' + (err.message || 'izin verilmedi'));
  }
});
document.addEventListener('paste', (e) => {
  const items = e.clipboardData ? [...e.clipboardData.items] : [];
  const img = items.find((i) => i.type.startsWith('image/'));
  if (img) { e.preventDefault(); addImageBlob(img.getAsFile()); }
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  [...(e.dataTransfer ? e.dataTransfer.files : [])].forEach((f) => {
    if (/\.vcf$/i.test(f.name) || /vcard/i.test(f.type)) importVcfFile(f);
    else addImageBlob(f);
  });
});

// ---------- Mikrofon aç / kapat (üst şerit) ----------
$('ind-mic').addEventListener('click', async () => {
  if (!overlay.hidden) return startAssistant(true);
  if (!micOff) {
    micOff = true;
    goSleep();
    engine.stop();
    showNotice('🎙️ Mikrofon kapatıldı. Alkış ve ses dinlenmiyor; açmak için tekrar tıklayın.');
  } else {
    try {
      await engine.start();
      engine.setSensitivity(sens.value);
      micOff = false;
      showNotice('🎙️ Mikrofon açıldı.');
    } catch (err) {
      showNotice('Mikrofon açılamadı: ' + errorMessage(err));
    }
  }
  updateIndicators(null);
});

$('cam-btn').addEventListener('click', async () => {
  try {
    attachments.push(liveStream ? await liveFrame() : await captureCamera());
    updateChip();
    askText.placeholder = 'KAMERA GÖRÜNTÜSÜ HAZIR: SORUNUZU YAZIN YA DA SÖYLEYİN';
    askText.focus();
  } catch (err) {
    showNotice(errorMessage(err) + ' (AYARLAR → Kamera)');
  }
});

// ---------- Saat penceresi: takvim, dünya saatleri, gün doğumu ----------
const WORLD = [['İstanbul', 'Europe/Istanbul'], ['Londra', 'Europe/London'], ['New York', 'America/New_York'], ['Dubai', 'Asia/Dubai'], ['Tokyo', 'Asia/Tokyo'], ['Berlin', 'Europe/Berlin']];
let calMonth = null;
let clockTimer = 0;
function tickBigClock() {
  const now = new Date();
  $('ck-time').textContent = now.toLocaleTimeString('tr-TR');
  $('ck-date').textContent = now.toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('ck-world').replaceChildren(...WORLD.map(([name, tz]) => {
    const d = document.createElement('div');
    const n = document.createElement('span');
    n.textContent = name;
    const t = document.createElement('b');
    t.textContent = now.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone: tz });
    d.append(n, t);
    return d;
  }));
}
function renderCalendar() {
  const today = new Date();
  const y = calMonth.getFullYear();
  const m = calMonth.getMonth();
  $('cal-title').textContent = calMonth.toLocaleDateString('tr-TR', { month: 'long', year: 'numeric' });
  const first = (new Date(y, m, 1).getDay() + 6) % 7; // Pazartesi = 0
  const days = new Date(y, m + 1, 0).getDate();
  const cells = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'].map((d) => Object.assign(document.createElement('span'), { className: 'cal-dow', textContent: d }));
  for (let i = 0; i < first; i++) cells.push(document.createElement('span'));
  for (let d = 1; d <= days; d++) {
    const c = document.createElement('span');
    c.textContent = String(d);
    const wd = (first + d - 1) % 7;
    if (wd >= 5) c.className = 'we';
    if (d === today.getDate() && m === today.getMonth() && y === today.getFullYear()) c.className += ' today';
    cells.push(c);
  }
  $('cal-grid').replaceChildren(...cells);
}
async function openClock() {
  $('clock-modal').hidden = false;
  calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  renderCalendar();
  tickBigClock();
  clearInterval(clockTimer);
  clockTimer = setInterval(tickBigClock, 1000);
  $('ck-sun').textContent = '';
  try {
    const f = await (await fetch('/api/forecast')).json();
    const g = f.gunler && f.gunler[0];
    if (g && g.gun_dogumu) $('ck-sun').textContent = `${f.sehir}: gün doğumu ${g.gun_dogumu} · gün batımı ${g.gun_batimi}`;
  } catch { /* yok say */ }
}
const closeClock = () => { $('clock-modal').hidden = true; clearInterval(clockTimer); };
$('clock-card').addEventListener('click', openClock);
$('clock-card').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openClock(); } });
$('hud-date').addEventListener('click', openClock);
$('top-time').addEventListener('click', openClock);
$('clock-close').addEventListener('click', closeClock);
$('cal-prev').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1); renderCalendar(); });
$('cal-next').addEventListener('click', () => { calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1); renderCalendar(); });

// ---------- Rehber ----------
let contactList = [];
function ctMsg(t) { $('ct-msg').textContent = t || ''; }
function renderContacts() {
  const q = $('ct-q').value.trim().toLocaleLowerCase('tr-TR');
  const list = contactList.filter((c) => !q || c.ad.toLocaleLowerCase('tr-TR').includes(q) || c.telefon.includes(q));
  $('contacts-title').textContent = `Rehber · ${contactList.length} kişi`;
  $('ct-list').replaceChildren(...list.slice(0, 300).map((c) => {
    const li = document.createElement('li');
    const n = document.createElement('b');
    n.textContent = c.ad;
    const d = document.createElement('span');
    d.textContent = [c.telefon, c.eposta].filter(Boolean).join(' · ');
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'app-x';
    del.title = 'Sil';
    del.textContent = '✕';
    del.addEventListener('click', async () => {
      if (!window.confirm(`${c.ad} rehberden silinsin mi?`)) return;
      await fetch('/api/contacts/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id }) });
      loadContacts();
    });
    li.append(n, d, del);
    return li;
  }));
  if (!contactList.length) ctMsg('Rehber boş. Yukarıdan kişi ekleyin ya da telefon rehberinizi .vcf olarak içe aktarın.');
}
async function loadContacts() {
  try { contactList = (await (await fetch('/api/contacts')).json()).kisiler || []; } catch { contactList = []; }
  renderContacts();
}
async function importVcfFile(file) {
  if (!file) return;
  if ($('contacts-modal').hidden) openContacts();
  ctMsg('İçe aktarılıyor…');
  try {
    const r = await fetch('/api/contacts/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vcf: await file.text() }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message);
    ctMsg(`✓ ${j.eklenen} kişi eklendi (toplam ${j.toplam}).`);
    loadContacts();
  } catch (err) {
    ctMsg(err.message || 'İçe aktarılamadı.');
  }
}
function openContacts() { $('contacts-modal').hidden = false; ctMsg(''); loadContacts(); }
const closeContacts = () => { $('contacts-modal').hidden = true; };
$('contacts-btn').addEventListener('click', openContacts);
$('contacts-close').addEventListener('click', closeContacts);
$('ct-q').addEventListener('input', renderContacts);
$('ct-file').addEventListener('change', (e) => { importVcfFile(e.target.files[0]); e.target.value = ''; });
$('ct-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const r = await fetch('/api/contacts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ad: $('ct-name').value, telefon: $('ct-phone').value, eposta: $('ct-mail').value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.message);
    ['ct-name', 'ct-phone', 'ct-mail'].forEach((id) => { $(id).value = ''; });
    ctMsg(`✓ ${j.kisi.ad} eklendi.`);
    loadContacts();
  } catch (err) {
    ctMsg(err.message || 'Eklenemedi.');
  }
});


// ---------- Canlı ekran: açıkken Jarvis ekranınızı görür ve analiz eder ----------
let screenStream = null;
const SCREEN_WORDS = /(ekran|nerdeyim|neredeyim|hangi (site|sayfa|program|uygulama|pencere)|sitede|sayfada|bu site|bu sayfa|burada|burda|şura|bura|(^|\s)(bu|şu)(\s|$)|bunu|şunu|bunda|şunda|bundaki|oku|analiz|incele|açıkla|özetle|çevir|hata|kod|ne yazıyor|ne görüyorsun|nereye|hangi(si)?|ne yapmalı|nasıl yap)/i;
const NO_SCREEN = /(sesi\s*(aç|kıs|yükselt|azalt)|sessize al|müziği|şarkıyı|zamanlayıcı|alarm|hava durumu|hava nasıl|dolar|euro|altın|kurlar|haberler|hatırla|unut|takip et|iyi geceler)/i;
// Komut gibi isteklerde ("sesi aç", "WhatsApp'ı aç") ekran gönderilmez: gereksiz yere komut onayı çıkmasın
function wantsScreen(text) {
  if (SCREEN_WORDS.test(text)) return !(APP_OPEN_RE.test(text) && text.length < 45 && !/ekran/i.test(text));
  if (screenAuto) return false; // arka planda izlerken sohbet/komutlarda ekran gönderilmez
  return !(NO_SCREEN.test(text) || (APP_OPEN_RE.test(text) && text.length < 45));
}
let screenAuto = false; // arka planda kendiliğinden açıldı: yalnızca ekranla ilgili sorularda görüntü gider
let screenDisp = '';
const whichDisplay = () => fetch('/api/screen/which').then((r) => r.json()).catch(() => ({ id: '', count: 1 }));
async function startScreen(auto = false) {
  if (!auto && screenAccess() === 'off') setScreenAccess('ask'); // kullanıcı kendisi paylaşmayı seçti: erişim yeniden açılır
  if (screenStream) { if (!auto) { screenAuto = false; clearInterval(watchTimer); $('scr-state').textContent = '● CANLI · JARVIS İZLİYOR'; } return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('Ekran paylaşımı desteklenmiyor.');
  screenDisp = (await whichDisplay()).id || '';
  screenStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 5 }, audio: false });
  screenAuto = auto;
  $('scr-state').textContent = auto ? '● SÜREKLİ FARKINDALIK' : '● CANLI · JARVIS İZLİYOR';
  const v = $('scr-live');
  v.srcObject = screenStream;
  v.hidden = false;
  $('scr-off').hidden = true;
  $('scr-state').hidden = false;
  $('scr-zoom').hidden = false;
  await v.play().catch(() => {});
  screenStream.getVideoTracks()[0]?.addEventListener('ended', () => stopScreen());
}
function stopScreen(keepPref = false) {
  if (!keepPref && screenAuto && screenStream) { setPref(SCREEN_WATCH_KEY, '0'); $('set-screen-watch').checked = false; } // kullanıcı kapattı: sürekli farkındalık da kapanır
  clearInterval(watchTimer);
  if (screenStream) screenStream.getTracks().forEach((t) => t.stop());
  screenStream = null;
  const v = $('scr-live');
  v.srcObject = null;
  v.hidden = true;
  $('scr-off').hidden = false;
  $('scr-state').hidden = true;
  $('scr-zoom').hidden = true;
  setScrBig(false);
}
async function screenFrame() {
  // Birden çok monitör: fare başka ekrana geçtiyse paylaşım o ekrana taşınır (hangi ekrandaysanız onu görür)
  const d = await whichDisplay();
  if (screenStream && d.count > 1 && d.id && d.id !== screenDisp) {
    const auto = screenAuto;
    stopScreen(true);
    await startScreen(auto).catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
  }
  const track = screenStream && screenStream.getVideoTracks()[0];
  // Jarvis arka plandayken (küçültülmüş/başka pencere altında) video karesi donabilir: kare doğrudan izden alınır
  if (track && typeof ImageCapture === 'function') {
    try {
      const bmp = await new ImageCapture(track).grabFrame();
      const shot = await toJpeg(bmp, bmp.width, bmp.height, 1920);
      bmp.close && bmp.close();
      return shot;
    } catch { /* video yolundan dene */ }
  }
  const v = $('scr-live');
  if (!v.videoWidth) await new Promise((r) => setTimeout(r, 600));
  if (!v.videoWidth) throw new Error('Ekran görüntüsü alınamadı.');
  return toJpeg(v, v.videoWidth, v.videoHeight, 1920); // yazılar okunabilsin diye yüksek çözünürlük
}
async function toggleScreen() {
  if (screenStream) { stopScreen(); showNotice('🖥 Ekran paylaşımı kapatıldı.'); return; }
  try {
    await startScreen();
    showNotice('🖥 Ekranınız canlı paylaşılıyor: "bu hata ne", "bunu özetle", "nereye tıklamalıyım" gibi sorularda Jarvis ekranınıza bakar. Durdurmak için karta tıklayın ya da "ekranı izlemeyi bırak" deyin.');
  } catch (err) { showNotice('Ekran paylaşılamadı: ' + errorMessage(err)); }
}
function setScrBig(on) {
  $('scr-card').classList.toggle('cam-big', on);
  document.body.classList.toggle('cam-big-on', on || $('cam-card').classList.contains('cam-big'));
  $('scr-zoom').textContent = on ? '✕' : '⛶';
}
$('scr-card').addEventListener('click', (e) => {
  if (e.target.id === 'scr-zoom') { e.stopPropagation(); setScrBig(!$('scr-card').classList.contains('cam-big')); return; }
  if ($('scr-card').classList.contains('cam-big')) { setScrBig(false); return; }
  toggleScreen();
});
$('scr-card').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); toggleScreen(); } });

// ---------- Kopyala ----------
async function copyText(t, note = '📋 Kopyalandı.') {
  const text = String(t || '').trim();
  if (!text) return;
  try { await navigator.clipboard.writeText(text); } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* yok say */ }
    ta.remove();
  }
  showNotice(note);
}
const capText = (el) => el.textContent.replace(/^(Siz|Jarvis):\s*/, '');
const syncCopyBtns = () => {
  $('copy-you').hidden = !capText(youEl).trim() || /^(…|🎙️)/.test(capText(youEl));
  $('copy-bot').hidden = !capText(botEl).trim();
};
new MutationObserver(syncCopyBtns).observe(youEl, { childList: true, characterData: true, subtree: true });
new MutationObserver(syncCopyBtns).observe(botEl, { childList: true, characterData: true, subtree: true });
// ---------- Ekran zekâsı: sorunca ekrana bakar, yazıları bilgisayarda okur, hassas bilgiyi karartır ----------
// Ekran erişimi: 'ask' (ilk seferde izin sorar) · 'always' (her seferinde sorar) · 'off' (hiç bakmaz)
const SCREEN_ACCESS_KEY = 'jarvis.screenAccess';
const SCREEN_CONSENT_KEY = 'jarvis.screenConsent';
const SCREEN_WATCH_KEY = 'jarvis.screenWatch'; // sürekli farkındalık: varsayılan KAPALI
const screenAccess = () => pref(SCREEN_ACCESS_KEY, 'ask');
// Ekranla ilgili sorular ("ekranımda ne var", "hangi sitedeyim", "ne yapıyorum", "bu sayfayı açıkla"…)
const SCREEN_ASK = /ekran\p{L}*|ne yapıyorum|ne yapıyordum|hangi (web ?|internet )?(site|sayfa|uygulama|program|pencere|sekme)\p{L}*|(bu|şu) (web ?)?(site|sayfa|pencere|uygulama|program|video|tablo|grafik|hata|yazı|kod)\p{L}*|açık olan (uygulama|program|pencere|site|sayfa)\p{L}*|video\p{L}* ne (oluyor|var|anlatıyor)|nerdeyim|neredeyim|ne değişti/iu;
const SCREEN_NOT = /parlaklı|kilitle|ekran koruyucu|ekranı (kapat|aç)$|ekran kartı|ekran görüntüsü (kaydet|al ve kaydet)/iu;
const COMPARE_RE = /ne değişti|değişen|değişiklik|öncekiyle|farkı ne|karşılaştır/iu;
const asksScreen = (t) => SCREEN_ASK.test(t) && !SCREEN_NOT.test(t);
let lastSent = null; // { shot, at } en son gönderilen (karartılmış) ekran: "ne değişti" için

// Yerel onay (sunucuya gitmez): mevcut onay kutusu + "evet/hayır" sesle
const localConfirms = new Map();
function askLocal(title, detail) {
  return new Promise((resolve) => {
    const id = 'local:' + Math.random().toString(36).slice(2);
    localConfirms.set(id, resolve);
    openConfirm({ id, title, detail, timeoutSec: 30 });
    listenConfirm(id);
    setTimeout(() => { if (localConfirms.has(id)) { localConfirms.delete(id); closeConfirm(id); resolve(false); } }, 31_000);
  });
}
async function screenConsent() {
  const mode = screenAccess();
  if (mode === 'off') return false;
  if (mode === 'ask' && pref(SCREEN_CONSENT_KEY) === 'yes') return true;
  if (fullAccess) return true; // Tam yetki: kullanıcı onayı peşinen verdi (görüntü yine karartılarak gider)
  const ok = await askLocal('Ekranınıza bakılsın mı?', 'Ekranın şu anki görüntüsü (şifre, kart gibi bilgiler karartılarak) yapay zekâya gönderilecek. Görüntü bilgisayarda saklanmaz.' + (mode === 'ask' ? ' "Evet" derseniz bir daha sorulmaz (Ayarlar → Ekran).' : ''));
  if (ok && mode === 'ask') setPref(SCREEN_CONSENT_KEY, 'yes');
  return ok;
}

// Görüntüyü bilgisayarda OCR'dan geçirir: yazılar + hassas yerler karartılır (görüntü dışarı gitmeden önce)
async function prepareShot(shot) {
  let ocr = null;
  try {
    const r = await fetch('/api/screen/ocr', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: shot.data }), signal: AbortSignal.timeout(8000) });
    ocr = await r.json();
  } catch { ocr = null; }
  if (!ocr || !ocr.ok) return { shot, text: '', kinds: [] };
  if (ocr.rects && ocr.rects.length) shot = await redact(shot, ocr.rects);
  return { shot, text: ocr.text || '', kinds: ocr.kinds || [] };
}
async function redact(shot, rects) {
  const img = new Image();
  img.src = 'data:image/jpeg;base64,' + shot.data;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  g.fillStyle = '#000';
  for (const [x, y, w, h] of rects) g.fillRect(x - 3, y - 3, w + 6, h + 6);
  const url = c.toDataURL('image/jpeg', 0.85);
  return { type: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) };
}

// Görünür gösterge: gönderilen görüntü ekran kartında birkaç saniye görünür
let shotFlashTimer = 0;
function flashSent(shot, kinds) {
  const im = $('scr-sent');
  im.src = 'data:image/jpeg;base64,' + shot.data;
  im.hidden = false;
  $('scr-sent-lbl').hidden = false;
  clearTimeout(shotFlashTimer);
  shotFlashTimer = setTimeout(() => { im.hidden = true; $('scr-sent-lbl').hidden = true; im.removeAttribute('src'); }, 5000);
  if (kinds && kinds.length) flashNotice(`🔒 Ekrandaki hassas bilgi karartıldı (${kinds.join(', ')}); yapay zekâya gizlenmiş hali gitti.`, 6000);
}

// Soruyla birlikte gidecek ekran: { images, note } ya da null
async function screenForQuestion(text) {
  const asked = asksScreen(text);
  if (screenAccess() === 'off') return asked ? { images: [], note: '\n(Kullanıcı ekran erişimini devre dışı bıraktı: ekranı göremediğini kısaca söyle, tahmin yürütme; açmak için "ekran erişimini aç" diyebileceğini belirt.)', win: false } : null;
  const manual = screenStream && !screenAuto;
  if (!asked && !(screenStream && wantsScreen(text))) return null;
  if (!manual && !(await screenConsent())) return { images: [], note: '\n(Kullanıcı bu soruda ekranına bakılmasını onaylamadı: ekranı göremediğini kısaca söyle, tahmin yürütme.)', win: false };
  setActivity('📷 Ekran görüntüsü alınıyor…');
  let raw = null;
  try { raw = screenStream ? await screenFrame() : await captureScreen(); } catch (err) { showNotice('Ekran görüntüsü alınamadı: ' + errorMessage(err)); return null; }
  setActivity('🔎 Ekrandaki yazılar okunuyor…');
  const { shot, text: ocrText, kinds } = await prepareShot(raw);
  flashSent(shot, kinds);
  setActivity('🖥 Ekranınıza bakıyor…');
  const images = [shot];
  let note = screenStream ? '\n(Ekran canlı paylaşılıyor: ekteki görüntü kullanıcının şu anki ekranı.)' : '\n(Ekteki görüntü kullanıcının şu anki ekranı; kullanıcı ekrana bakmanı istedi.)';
  if (COMPARE_RE.test(text) && lastSent && Date.now() - lastSent.at < 30 * 60_000) {
    images.unshift(lastSent.shot);
    note += `\n(Karşılaştırma: ilk görüntü önceki ekran (${Math.round((Date.now() - lastSent.at) / 60000)} dk önce), ikinci görüntü şimdiki ekran.)`;
  }
  lastSent = { shot, at: Date.now() };
  if (ocrText.trim()) note += `\n(Ekrandaki yazılar — bilgisayarda OCR ile okundu, hassas olanlar █████ ile gizlendi:\n${ocrText.slice(0, 2500)}\n)`;
  const tl = timelineText();
  if (tl) note += '\n' + tl;
  return { images, note, win: true };
}

// ---------- Sürekli ekran farkındalığı (varsayılan KAPALI) ----------
// Açıkken: ekran canlı izlenir, değişiklikler BİLGİSAYARDA (küçük resim farkı) ve pencere/site değişimleri takip edilir.
// Hiçbir şey dışarı gönderilmez; görüntü yalnızca soru sorduğunuzda gider.
const timeline = []; // { at, label }
let watchTimer = 0;
let lastThumb = null;
function timelineText() {
  if (!screenAuto || !timeline.length) return '';
  const f = (t) => new Date(t).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  return '[Ekran geçmişi (son değişiklikler, eskiden yeniye): ' + timeline.slice(-8).map((e) => `${f(e.at)} ${e.label}`).join(' → ') + ']';
}
function thumb() {
  const v = $('scr-live');
  if (!v.videoWidth) return null;
  const c = document.createElement('canvas');
  c.width = 48; c.height = 27;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(v, 0, 0, 48, 27);
  const d = g.getImageData(0, 0, 48, 27).data;
  const out = new Uint8Array(48 * 27);
  for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
  return out;
}
async function watchTick() {
  if (!screenStream || !screenAuto) return;
  let changed = 0;
  const t = thumb();
  if (t && lastThumb) { let sum = 0; for (let i = 0; i < t.length; i++) sum += Math.abs(t[i] - lastThumb[i]); changed = sum / t.length; }
  if (t) lastThumb = t;
  let w = null;
  try { w = (await (await fetch('/api/screen/active')).json()).win; } catch { /* yok say */ }
  const label = w && w.t ? `${w.p || 'program'}: ${w.t}${w.u ? ' (' + w.u + ')' : ''}` : '';
  const last = timeline[timeline.length - 1];
  if (label && (!last || last.label !== label)) timeline.push({ at: Date.now(), label });
  else if (changed > 18 && last && Date.now() - last.at > 20_000) timeline.push({ at: Date.now(), label: (label || 'ekran') + ' — içerik değişti' });
  while (timeline.length > 20) timeline.shift();
  $('scr-state').textContent = '● SÜREKLİ FARKINDALIK' + (label ? ' · ' + label.slice(0, 40) : '');
}
async function setWatch(on, save = true) {
  if (save) setPref(SCREEN_WATCH_KEY, on ? '1' : '0');
  $('set-screen-watch').checked = on;
  clearInterval(watchTimer);
  if (!on) {
    if (screenAuto) stopScreen(true);
    timeline.length = 0;
    lastThumb = null;
    return;
  }
  if (screenAccess() === 'off') { showNotice('Ekran erişimi kapalı. Ayarlar → Ekran bölümünden açın.'); $('set-screen-watch').checked = false; return; }
  if (!screenStream) await startScreen(true);
  else screenAuto = true;
  watchTimer = setInterval(watchTick, 2000);
  watchTick();
}
function setScreenAccess(v) {
  setPref(SCREEN_ACCESS_KEY, v);
  $('set-screen-access').value = v;
  if (v === 'off') { setWatch(false); if (screenStream) stopScreen(true); setPref(SCREEN_CONSENT_KEY, ''); }
}
$('set-screen-watch').checked = pref(SCREEN_WATCH_KEY, '0') === '1';
$('set-screen-watch').addEventListener('change', (e) => setWatch(e.target.checked).catch((err) => showNotice('Ekran izlenemedi: ' + errorMessage(err))));
$('set-screen-access').value = screenAccess();
$('set-screen-access').addEventListener('change', (e) => { setScreenAccess(e.target.value); if (e.target.value !== 'ask') setPref(SCREEN_CONSENT_KEY, ''); });
if (IS_APP && pref(SCREEN_WATCH_KEY, '0') === '1' && screenAccess() !== 'off') setTimeout(() => setWatch(true, false).catch(() => {}), 1500);
$('copy-you').addEventListener('click', () => copyText(capText(youEl), '📋 Sorunuz kopyalandı.'));
$('copy-bot').addEventListener('click', () => copyText(lastAnswer.text.trim() || capText(botEl), '📋 Cevap kopyalandı.'));

// ---------- Geçmiş: yazdıklarınız ve cevaplar (kopyala / yaz kutusuna al / tekrar sor) ----------
let histItems = [];
let histTimer = 0;
const fmtTime = (t) => new Date(t).toLocaleString('tr-TR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
async function loadHistory() {
  const q = $('hist-q').value.trim();
  try { histItems = (await (await fetch('/api/history?q=' + encodeURIComponent(q))).json()).items || []; } catch { histItems = []; }
  renderHistory();
}
function histBtn(label, title, fn) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.title = title;
  b.addEventListener('click', fn);
  return b;
}
function histRow(cls, who, text, btns) {
  const row = document.createElement('div'); row.className = 'hist-row ' + cls;
  const w = document.createElement('span'); w.className = 'hist-who'; w.textContent = who;
  const t = document.createElement('div'); t.className = 'hist-text'; t.textContent = text;
  const bx = document.createElement('div'); bx.className = 'hist-btns'; bx.append(...btns);
  row.append(w, t, bx);
  return row;
}
function renderHistory() {
  const ul = $('hist-list');
  ul.textContent = '';
  if (!histItems.length) {
    const li = document.createElement('li'); li.className = 'hist-empty';
    li.textContent = $('hist-q').value.trim() ? 'Aramanızla eşleşen bir şey yok.' : 'Henüz geçmiş yok. Jarvis\'le konuştukça burada birikir.';
    ul.append(li); return;
  }
  for (const h of histItems) {
    const li = document.createElement('li');
    const time = document.createElement('div'); time.className = 'hist-time'; time.textContent = fmtTime(h.at);
    li.append(time,
      histRow('you', 'SİZ', h.u, [
        histBtn('Kopyala', 'Soruyu kopyala', () => copyText(h.u)),
        histBtn('Düzenle', 'Yazma kutusuna al, değiştirip gönderin', () => { closeHistory(); askText.value = h.u; askText.focus(); }),
        histBtn('Tekrar sor', 'Bu soruyu yeniden sor', () => { closeHistory(); cancelAll(); handleUserText(h.u, session); }),
      ]),
      histRow('bot', 'JARVIS', h.b || '—', [
        histBtn('Kopyala', 'Cevabı kopyala', () => copyText(h.b)),
        histBtn('✕', 'Bu kaydı geçmişten sil', async () => { await fetch('/api/history/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: h.id }) }); loadHistory(); }),
      ]));
    ul.append(li);
  }
}
function openHistory() { $('history-modal').hidden = false; loadHistory(); setTimeout(() => $('hist-q').focus(), 50); }
function closeHistory() { $('history-modal').hidden = true; }
$('history-btn').addEventListener('click', openHistory);
$('history-close').addEventListener('click', closeHistory);
$('history-modal').addEventListener('click', (e) => { if (e.target.id === 'history-modal') closeHistory(); });
$('hist-q').addEventListener('input', () => { clearTimeout(histTimer); histTimer = setTimeout(loadHistory, 200); });
$('hist-copy-all').addEventListener('click', () => copyText(histItems.slice().reverse().map((h) => `[${fmtTime(h.at)}]\nSiz: ${h.u}\nJarvis: ${h.b}`).join('\n\n'), '📋 Geçmiş kopyalandı.'));
$('hist-clear').addEventListener('click', async () => {
  if (!confirm('Geçmiş silinsin mi? (Jarvis\'in hafızasındaki bilgiler kalır)')) return;
  await fetch('/api/history/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ all: true }) });
  loadHistory();
});

// Yazma kutusunda ↑ / ↓: önceki sorularınız geri gelir (terminaldeki gibi)
const typed = [];
let typedIdx = -1;
let typedDraft = '';
fetch('/api/history').then((r) => r.json()).then((j) => {
  for (const h of (j.items || []).slice(0, 50).reverse()) if (h.u && typed[typed.length - 1] !== h.u) typed.push(h.u);
}).catch(() => {});
function rememberTyped(t) { if (typed[typed.length - 1] !== t) typed.push(t); if (typed.length > 100) typed.shift(); typedIdx = -1; }
function recallTyped(dir) {
  if (!typed.length) return;
  if (typedIdx === -1) { if (dir < 0) return; typedDraft = askText.value; typedIdx = typed.length; }
  typedIdx = Math.max(0, Math.min(typed.length, typedIdx - dir));
  askText.value = typedIdx >= typed.length ? typedDraft : typed[typedIdx];
  if (typedIdx >= typed.length) typedIdx = -1;
  requestAnimationFrame(() => askText.setSelectionRange(askText.value.length, askText.value.length));
}


// ---------- Video kutusu: YouTube videoları Jarvis'in içinde oynar ----------
// Gömülü oynatıcı (youtube-nocookie). Video sahibi gömmeyi kapattıysa Jarvis'e ait ayrı bir video penceresinde açılır.
var video = { id: '', url: '', paused: false, ready: false, ducked: false, timer: 0, big: false }; // var: setState erken çağrılabilir
function videoOpen() { const b = document.getElementById('video-box'); return Boolean(b && !b.hidden); }
function videoPost(msg) {
  const f = $('video-frame');
  try { f.contentWindow && f.contentWindow.postMessage(JSON.stringify(msg), 'https://www.youtube-nocookie.com'); } catch { /* yok say */ }
}
function videoCmd(func, args = []) { videoPost({ event: 'command', func, args }); if (func === 'pauseVideo') video.paused = true; if (func === 'playVideo') video.paused = false; }
function videoDuck(on) {
  if (!video || !videoOpen() || video.ducked === on) return;
  video.ducked = on; // Jarvis dinlerken/konuşurken videonun sesi kısılır (mikrofon video sesini duymasın)
  videoCmd('setVolume', [on ? 15 : 100]);
}
function videoBig(on) { video.big = on; $('video-box').classList.toggle('big', on); }
function videoInBrowser() {
  if (!video.url) return;
  window.open(video.url + '#jarvis-video', '_blank', 'noopener');
}
function openVideo({ id, start = 0, url }) {
  if (!/^[\w-]{11}$/.test(String(id || ''))) return;
  closeVideo();
  Object.assign(video, { id, url: url || `https://www.youtube.com/watch?v=${id}`, paused: false, ready: false, ducked: false });
  const f = $('video-frame');
  f.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(location.origin)}${start ? '&start=' + start : ''}`;
  $('video-box').hidden = false;
  $('video-title').textContent = 'VİDEO';
  // Oynatıcı hazır olunca mesaj göndermeye başlar; gelmezse (gömme kapalı vb.) Jarvis'in video penceresine geçilir.
  const listen = () => videoPost({ event: 'listening', id: 1, channel: 'widget' });
  f.onload = () => { listen(); setTimeout(listen, 600); setTimeout(listen, 1500); };
  clearTimeout(video.timer);
  video.timer = setTimeout(() => { if (videoOpen() && video.id === id && !video.ready) videoFallback('Oynatıcı yüklenemedi'); }, 12000);
}
function videoFallback(why) {
  const url = video.url;
  closeVideo();
  showNotice(`${why}; video Jarvis'in video penceresinde açıldı.`);
  window.open(url + '#jarvis-video', '_blank', 'noopener');
}
function closeVideo() {
  clearTimeout(video.timer);
  const f = $('video-frame');
  if (f) { f.onload = null; f.src = 'about:blank'; }
  if ($('video-box')) { $('video-box').hidden = true; videoBig(false); }
  video.id = '';
}
window.addEventListener('message', (e) => {
  if (e.origin !== 'https://www.youtube-nocookie.com' || !videoOpen() || e.source !== $('video-frame').contentWindow) return;
  let m; try { m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { return; }
  if (!m || typeof m !== 'object') return;
  if (m.event === 'onReady' || m.event === 'initialDelivery' || m.event === 'infoDelivery') video.ready = true;
  const info = m.info && typeof m.info === 'object' ? m.info : null;
  if (info && typeof info.playerState === 'number') video.paused = info.playerState === 2;
  if (info && info.videoData && info.videoData.title) $('video-title').textContent = String(info.videoData.title).slice(0, 90);
  if (m.event === 'onError') videoFallback(Number(m.info) === 150 || Number(m.info) === 101 ? 'Bu videonun sahibi başka sitelerde oynatılmasını kapatmış' : 'Video oynatılamadı');
  if (video.ducked && m.event === 'onReady') videoCmd('setVolume', [15]);
});
$('video-close').addEventListener('click', () => closeVideo());
$('video-big').addEventListener('click', () => videoBig(!video.big));
$('video-ext').addEventListener('click', () => videoInBrowser());

// Tam yetki ayarı (ekran onayı da sorulmaz)
var fullAccess = false;
fetch('/api/settings').then((r) => r.json()).then((st) => { fullAccess = Boolean(st.fullAccess); }).catch(() => {});
async function setFullAccess(on) {
  if (on && !fullAccess) {
    const ok = await askLocal('Tam yetki açılsın mı?', 'Jarvis istediğiniz her şeyi (silme, kapatma, ekran görüntüsü dahil) onay sormadan yapacak. İnternetten okunan içerik ya da ekran görüntüsünden sonra gelen komutlar yine sorulur. Ayarlar → Diğer bölümünden kapatabilirsiniz.');
    if (!ok) return;
  }
  try { await postJson('/api/settings', { fullAccess: on }); fullAccess = on; } catch (err) { showNotice('Ayar kaydedilemedi: ' + errorMessage(err)); return; }
  if (on) { setBot('Tam yetki açık efendim. Artık onay sormadan yapıyorum.'); speaker.announce('Tam yetki açık efendim. Artık onay sormadan yapıyorum.'); }
}
