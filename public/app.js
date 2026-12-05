import { Orb } from './orb.js';
import { AudioEngine } from './audio.js';
import { Recognizer, CloudRecognizer, Speaker, recognitionErrorMessage } from './speech.js';
import { askClaude, sendConfirm, resetChat, ChatError } from './chat.js';
import { SceneView } from './scene.js';

const LABELS = {
  uyku: 'Uykuda',
  dinliyor: 'Dinliyor…',
  dusunuyor: 'Düşünüyor…',
  konusuyor: 'Konuşuyor…',
};
const SENS_KEY = 'asistan.sensitivity';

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
const NO_STT_MSG = 'Konuşarak kullanmak için sağ alttaki ANAHTAR düğmesinden ElevenLabs anahtarı girin. Şimdilik alttaki kutuya yazabilirsiniz.';
const speaker = new Speaker();
let state = 'uyku';
let session = 0;        // her iptalde artar; eski işlerin sonuçları yok sayılır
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
let lastActive = 0; // son etkileşim zamanı (uzun aradan sonra uyanınca karşılama yapılır)
orb.start();

function setState(next) {
  if (!LABELS[next] || next === state) return;
  state = next;
  orb.setState(next);
  statusEl.textContent = LABELS[next];
  document.body.dataset.state = next;
}
window.asistan = { get state() { return state; } }; // konsoldan inceleme için

// ---------- Altyazı ----------
function setYou(text) { youEl.textContent = text ? `Siz: ${text}` : ''; }
function setBot(text) { botEl.textContent = text ? `Jarvis: ${text}` : ''; }
function setActivity(text) { activityEl.textContent = text || ''; }
function showNotice(text) {
  noticeEl.textContent = text || '';
  noticeEl.hidden = !text;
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
  speaker.announce('Bu işlem için onayınız gerekiyor.');
}
function closeConfirm(id) {
  if (id && id !== confirmId) return;
  clearTimeout(confirmTimer);
  confirmId = null;
  confirmBox.hidden = true;
}
function answerConfirm(ok) {
  if (!confirmId) return;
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
  speaker.mark(() => { if (my === session) scene.show({ tip: 'ikon', ikon: g.ikon, baslik: g.baslik }); });
  speaker.push(g.metin);
  speaker.end();
  await done;
  if (my === session) listenTurn();
}

// Dinle → (konuşma varsa) Claude'a sor → seslendir → tekrar dinle. Sessizlikte uyku.
async function listenTurn() {
  cancelAll();
  const my = session;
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
    text = await recognizer.listen((t) => { if (my === session) setYou(t || '…'); });
  } catch (err) {
    if (my !== session) return;
    setYou('');
    showNotice(recognitionErrorMessage(err.code, err.message));
    setState('uyku');
    return;
  }
  if (my !== session) return;
  if (!text) {
    setYou('');
    setState('uyku'); // kimse konuşmadı
    return;
  }
  await handleUserText(text, my);
}

async function handleUserText(text, my) {
  if (my !== session) return;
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

  let shown = '';
  const onEvent = (ev) => {
    if (my !== session) return;
    switch (ev.t) {
      case 'text':
        shown += ev.v;
        setBot(shown.trim());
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
      case 'map':
        openMap({ lat: ev.lat, lon: ev.lon, ad: ev.ad });
        break;
      case 'visual': {
        const v = ev.v;
        speaker.mark(() => { if (my === session) scene.show(v); }); // ilgili cümle okunurken göster
        break;
      }
      case 'error':
        shown += (shown ? ' ' : '') + ev.v;
        setBot(shown.trim());
        speaker.push(' ' + ev.v + ' ');
        break;
      default:
        break;
    }
  };

  try {
    await askClaude(text, onEvent, chatAbort.signal);
  } catch (err) {
    if (my !== session || err.name === 'AbortError') return;
    const msg = err instanceof ChatError ? err.message : 'Bağlantı kesildi.';
    console.error(err);
    setBot(msg);
    speaker.push(msg);
  }
  if (my !== session) return;
  turnDone = true;
  chatAbort = null;
  closeConfirm();
  setActivity('');
  speaker.end();
  await spoken;
  if (my !== session) return;
  listenTurn(); // takip sorusu için dinle
}

// ---------- Kontroller ----------
function onTalkKey() {
  if (state === 'dinliyor') recognizer.stop(); // duyulanı hemen gönder
  else listenTurn();                           // uyandır ya da sözü kes
}

engine.onDoubleClap = () => {
  if (state === 'uyku') wake();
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
  if (!$('map-modal').hidden || !$('wx-modal').hidden) {
    if (e.key === 'Escape') { closeMap(); closeWeather(); }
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
  cancelAll();
  handleUserText(text, session);
});

// ---------- Hassasiyet ----------
function loadSensitivity() {
  try {
    const v = Number(localStorage.getItem(SENS_KEY));
    if (v >= 1 && v <= 10) return v;
  } catch { /* depolama kapalı olabilir */ }
  return 5;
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
engine.onEnded = () => {
  goSleep();
  startErr.textContent = 'Mikrofon bağlantısı kesildi. Sayfayı yenileyip tekrar başlatın.';
  startErr.hidden = false;
  overlay.hidden = false;
  startBtn.disabled = true;
};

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
    if (!health.keysConfigured || !health.keysConfigured.claude) {
      notes.push('Claude API anahtarı girilmemiş: sağ alttaki ANAHTAR düğmesinden ekleyin.');
    }
    if (recognizer instanceof CloudRecognizer) {
      recognizer.enabled = Boolean(health.stt);
      if (!health.stt) notes.push(NO_STT_MSG);
    }
    if (health.tts && engine.ctx) {
      speaker.useElevenLabs(engine.ctx);
      speaker.onError = (msg) => showNotice(`ElevenLabs: ${msg} Şimdilik bilgisayarın kendi sesi kullanılıyor.`);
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

async function openSettings() {
  settingsMessage('');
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
    setXiModel.value = st.xiModel;
    setWeb.checked = Boolean(st.web);
    setCity.value = st.homeCity || '';
    setConfirm.checked = Boolean(st.confirmAlways);
    setVoiceOptions([], st.xiVoiceId, st.xiVoiceName);
  } catch {
    settingsMessage('Ayarlar okunamadı.', 'err');
  }
  settingsBox.hidden = false;
}

function closeSettings() {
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
    xiModel: setXiModel.value,
    web: setWeb.checked,
    confirmAlways: setConfirm.checked,
    homeCity: setCity.value.trim() || undefined,
    xiVoiceId: setVoice.value,
    xiVoiceName: sel && setVoice.value ? sel.textContent.replace(/ \(hazır ses\)$/, '') : '',
  };
  if (setClaudeKey.value.trim()) body.claudeKey = setClaudeKey.value.trim();
  if (setXiKey.value.trim()) body.xiKey = setXiKey.value.trim();
  await postJson('/api/settings', body);
  if (body.claudeKey) setClaudeKey.placeholder = `Kayıtlı (…${body.claudeKey.slice(-4)})`;
  if (body.xiKey) setXiKey.placeholder = `Kayıtlı (…${body.xiKey.slice(-4)})`;
  setClaudeKey.value = '';
  setXiKey.value = '';
  await checkSetup();
  refreshHud();
}

async function withBusy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (err) { settingsMessage(err.message, 'err'); } finally { btn.disabled = false; }
}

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
    if (h && (!h.keysConfigured || !h.keysConfigured.claude)) openSettings();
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
    $('sys-cpu').textContent = String(st.cpu);
    sysArc.style.strokeDashoffset = String(SYS_LEN * (1 - st.cpu / 100));
    $('sys-ram').textContent = `%${st.ram}`;
    $('sys-disk').textContent = st.disk === null ? '–' : `%${st.disk} dolu`;
    const apps = Array.isArray(st.apps) ? st.apps : [];
    $('apps-block').hidden = apps.length === 0;
    const list = $('sys-apps');
    list.replaceChildren(...apps.slice(0, 6).map((a) => {
      const li = document.createElement('li');
      li.title = 'Tıklayın: bu pencereyi öne getir';
      const ic = document.createElement('i');
      ic.setAttribute('data-lucide', appIcon(a.ad));
      ic.className = 'sc-icon';
      const name = document.createElement('div');
      name.textContent = a.ad;
      const t = document.createElement('span');
      t.textContent = a.baslik;
      li.append(ic, name, t);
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
  setIndicator('ind-mic', engine.running, engine.running ? 'AÇIK' : 'KAPALI');
  setIndicator('ind-voice', speaker.usingElevenLabs, speaker.usingElevenLabs ? 'ELEVENLABS' : 'BİLGİSAYAR');
  if (health) {
    const m = String(health.model || '');
    const name = m.includes('haiku') ? 'HAIKU' : m.includes('opus') ? 'OPUS' : m.includes('sonnet') ? 'SONNET' : '—';
    setIndicator('ind-brain', health.keysConfigured && health.keysConfigured.claude, health.keysConfigured && health.keysConfigured.claude ? name : 'ANAHTAR YOK');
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

// ---------- Döviz (anlık) ----------
const FX_ROWS = [['USD', 'DOLAR', '₺', 4], ['EUR', 'EURO', '₺', 4], ['GBP', 'STERLİN', '₺', 4], ['ALTIN', 'GRAM ALTIN', '₺', 0], ['BTC', 'BITCOIN', '$', 0]];
function renderFx(k) {
  if (!k) return;
  $('fx-list').replaceChildren(...FX_ROWS.filter(([code]) => k.kurlar[code]).map(([code, label, unit, dec]) => {
    const r = k.kurlar[code];
    const row = document.createElement('div');
    row.className = 'fx-item';
    const name = document.createElement('span');
    name.textContent = label;
    const val = document.createElement('b');
    val.textContent = `${Number(r.fiyat).toLocaleString('tr-TR', { minimumFractionDigits: dec, maximumFractionDigits: dec })} ${unit}`;
    const ch = document.createElement('i');
    if (typeof r.degisim === 'number') {
      const up = r.degisim > 0.005;
      const down = r.degisim < -0.005;
      ch.className = up ? 'fx-up' : down ? 'fx-down' : 'fx-flat';
      ch.textContent = `${up ? '▲' : down ? '▼' : '•'} %${Math.abs(r.degisim).toLocaleString('tr-TR', { maximumFractionDigits: 2 })}`;
    }
    row.append(name, val, ch);
    return row;
  }));
  drawSpark($('fx-spark'), (k.gecmis || []).filter((v) => typeof v === 'number'));
  const t = k.zaman ? new Date(k.zaman).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '';
  $('fx-date').textContent = `${k.kaynak}${t ? ' · ' + t : ''}${k.gecmis && k.gecmis.length ? ' · 24 SAAT' : ''}`;
}

// ---------- Dünya haritası (Leaflet + koyu harita) ----------
const TILE_URL = 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png';
const TILE_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> katkıcıları &copy; <a href="https://carto.com/attributions">CARTO</a>';
let smallMap = null;
let bigMap = null;
let homeMarker = null;
let bigHome = null;
let bigTarget = null;
let homeLatLng = null;
let homeName = '';

function makeMap(el, interactive) {
  if (!window.L) return null;
  const opts = { worldCopyJump: true, zoomControl: interactive, minZoom: 2, attributionControl: true };
  if (!interactive) Object.assign(opts, { dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false });
  const m = window.L.map(el, opts);
  window.L.tileLayer(TILE_URL, { subdomains: 'abcd', maxZoom: 19, attribution: TILE_ATTR }).addTo(m);
  m.attributionControl.setPrefix(false);
  return m;
}

function pin(map, latlng, label, warm) {
  const color = warm ? '#d9874a' : '#5fd0e4';
  const tip = document.createElement('span');
  tip.textContent = label; // metin olarak (HTML değil)
  return window.L.circleMarker(latlng, { radius: 6, color, weight: 2, fillColor: color, fillOpacity: 0.6 })
    .bindTooltip(tip, { permanent: true, direction: 'top', className: 'jt', offset: [0, -6] })
    .addTo(map);
}

function setHome(lat, lon, name, zoom = 6) {
  homeLatLng = [lat, lon];
  homeName = name;
  if (!smallMap) {
    smallMap = makeMap($('home-map'), false);
    if (!smallMap) return;
    smallMap.on('click', () => openMap());
  }
  smallMap.setView(homeLatLng, zoom);
  if (homeMarker) homeMarker.remove();
  homeMarker = pin(smallMap, homeLatLng, name);
}

function openMap(target) {
  $('map-modal').hidden = false;
  if (!bigMap) bigMap = makeMap($('big-map'), true);
  if (!bigMap) return;
  setTimeout(() => {
    bigMap.invalidateSize();
    if (homeLatLng) {
      if (bigHome) bigHome.remove();
      bigHome = pin(bigMap, homeLatLng, homeName || 'Ev');
    }
    if (target) {
      if (bigTarget) bigTarget.remove();
      bigTarget = pin(bigMap, [target.lat, target.lon], target.ad, true);
      $('map-title').textContent = `Harita · ${target.ad}`;
      bigMap.flyTo([target.lat, target.lon], 9, { duration: 1.2 });
    } else {
      $('map-title').textContent = 'Harita';
      bigMap.setView(homeLatLng || [39, 35], homeLatLng ? 8 : 4);
    }
  }, 60);
}
const closeMap = () => { $('map-modal').hidden = true; };
$('map-expand').addEventListener('click', (e) => { e.stopPropagation(); openMap(); });
$('map-close').addEventListener('click', closeMap);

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
$('key-btn').addEventListener('click', openSettings);
$('mic-btn').addEventListener('click', () => { if (overlay.hidden) onTalkKey(); });
$('quit-btn').addEventListener('click', async () => {
  goSleep();
  try { await fetch('/api/quit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch { /* kapanıyor */ }
});
if (!IS_APP) $('quit-btn').hidden = true;

tickClock();
setInterval(tickClock, 1000);
refreshSystem();
setInterval(refreshSystem, 4000);
refreshHud();
let hudTimer = 0;
async function hudLoop() {
  await refreshHud(); // kur dakikada bir yenilenir; hava sunucuda 10 dk saklanır
  hudTimer = setTimeout(hudLoop, 60_000);
}
clearTimeout(hudTimer);
hudTimer = setTimeout(hudLoop, 60_000);
setInterval(async () => {
  try { updateIndicators(await (await fetch('/api/health')).json()); } catch { /* yok say */ }
}, 15_000);
