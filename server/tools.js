'use strict';

// Jarvis'in bilgisayarda kullanabildiği araçlar.
// Geri alınamayan işlemler (komut çalıştırma) yalnızca kullanıcı ekranda onaylarsa yapılır.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const data = require('./data-tools');
const contacts = require('./contacts');

const IS_WIN = process.platform === 'win32';
let APPS_FILE = null; // setAppsFile ile ayarlanır (kullanıcının ayar klasörü)
const MAX_OUTPUT = 6000;
const COMMAND_TIMEOUT_MS = 60_000;

const DEFAULT_APPS = {
  'hesap makinesi': 'calc.exe',
  'not defteri': 'notepad.exe',
  'paint': 'mspaint.exe',
  'dosya gezgini': 'explorer.exe',
  'görev yöneticisi': 'taskmgr.exe',
  'ayarlar': 'ms-settings:',
  'chrome': 'chrome',
  'edge': 'msedge',
  'spotify': 'spotify:',
};

// Uygulama listesi dosyasını ayarlar; yoksa varsayılan listeyle oluşturur.
function setAppsFile(file) {
  APPS_FILE = file;
  try {
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(DEFAULT_APPS, null, 2) + '\n');
    }
  } catch { /* yok say */ }
}

function normalize(name) {
  return String(name || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
}

// uygulamalar.json her çağrıda okunur; sunucuyu yeniden başlatmadan düzenlenebilir.
function loadApps() {
  try {
    if (!APPS_FILE) throw new Error('liste yok');
    const raw = JSON.parse(fs.readFileSync(APPS_FILE, 'utf8'));
    const apps = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' && v.trim()) apps[normalize(k)] = v.trim();
    }
    return apps;
  } catch {
    return { ...DEFAULT_APPS };
  }
}

function launchTrusted(target) {
  // Yalnızca kullanıcının kendi uygulamalar.json listesinden gelen hedefler için.
  const opts = { detached: true, stdio: 'ignore', windowsHide: true };
  let child;
  if (IS_WIN) {
    child = spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${target.replace(/"/g, '')}"`], { ...opts, windowsVerbatimArguments: true });
  } else if (process.platform === 'darwin') {
    child = spawn('open', [target], opts);
  } else {
    child = spawn('xdg-open', [target], opts);
  }
  child.on('error', () => {});
  child.unref();
}

function openUrl(href) {
  // Kabuk kullanmadan varsayılan tarayıcıda açar.
  const opts = { detached: true, stdio: 'ignore', windowsHide: true };
  const cmd = IS_WIN ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [href], opts);
  child.on('error', () => {});
  child.unref();
}

function truncate(s) {
  s = String(s || '');
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n…(${s.length - MAX_OUTPUT} karakter kısaltıldı)` : s;
}

function runShell(command, signal) {
  return new Promise((resolve) => {
    const file = IS_WIN ? 'powershell.exe' : '/bin/sh';
    const args = IS_WIN
      ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`]
      : ['-c', command];
    execFile(file, args, {
      cwd: os.homedir(),
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      encoding: 'utf8',
      signal,
    }, (err, stdout, stderr) => {
      const code = err ? (err.killed ? 'zaman aşımı (60 sn)' : err.code ?? 'hata') : 0;
      resolve(`çıkış kodu: ${code}\n--- çıktı ---\n${truncate(stdout) || '(boş)'}${stderr ? `\n--- hata çıktısı ---\n${truncate(stderr)}` : ''}`);
    });
  });
}

// ---------- Araç tanımları (Claude'a gönderilir) ----------
function toolDefinitions() {
  const appNames = Object.keys(loadApps()).join(', ');
  return [
    {
      name: 'get_weather',
      description: 'Bir şehrin anlık hava durumunu ve 3 günlük tahminini getirir (Open-Meteo). Hava sorularında kendi bilgini değil bunu kullan.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: { city: { type: 'string', description: 'Şehir adı, ör. İstanbul. Belirtilmezse kullanıcının şehri.' } },
        additionalProperties: false,
      },
    },
    {
      name: 'get_markets',
      description: 'Anlık piyasa fiyatlarını (dolar, euro, sterlin, gram altın, bitcoin, ethereum canlı; İsviçre frangı, yen, Kanada/Avustralya doları, riyal, dirhem, yuan, ruble, manat yaklaşık) ve varsa Merkez Bankası kurunu getirir. Kur, altın ve kripto sorularında kullan.',
      eager_input_streaming: true,
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
      name: 'wiki_lookup',
      description: 'Türkçe Wikipedia\'dan bir kişi, yer, kurum ya da kavramın özetini, fotoğrafını ve koordinatını getirir. "Kimdir, nedir, nerededir" ve nüfus/yükseklik gibi sayısal sorularda kullan.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: { query: { type: 'string', description: 'Aranacak ad, ör. "Mustafa Kemal Atatürk" veya "Ağrı Dağı"' } },
        required: ['query'],
        additionalProperties: false,
      },
    },
    {
      name: 'show_map',
      description: 'Ekrandaki dünya haritasında bir yeri gösterir: ülke, şehir, ilçe, mahalle, sokak, cadde ya da bina/mekân adı (OpenStreetMap). Konum, adres ve "X nerede", "haritada göster" sorularında HER ZAMAN bunu kullan; sahne haritası değil. Mahalle/sokak için ilçe ve şehri de ekle.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: { place: { type: 'string', description: 'Yer adı; ayrıntılı adreste virgülle ilçe ve şehir ekle, ör. "Yenişehir Mahallesi, İzmit, Kocaeli" veya "Galata Kulesi, İstanbul"' } },
        required: ['place'],
        additionalProperties: false,
      },
    },
    {
      name: 'find_contact',
      description: 'Kullanıcının JARVIS rehberinde isimle kişi arar; telefon ve e-posta döner. "X\'in numarası ne", "X\'i bul" gibi isteklerde kullan.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Kişinin adı ya da adının bir kısmı' } },
        required: ['name'],
        additionalProperties: false,
      },
    },
    {
      name: 'contact_action',
      description: 'Rehberdeki bir kişiye WhatsApp mesajı penceresi açar, arama başlatır (Telefon Bağlantısı) ya da e-posta taslağı açar. Mesajı göndermez; kullanıcı gönder tuşuna kendisi basar. Önce find_contact ile kişiyi netleştir; birden çok eşleşme varsa kullanıcıya sor.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Kişinin rehberdeki tam adı' },
          action: { type: 'string', enum: ['whatsapp', 'ara', 'eposta'] },
          message: { type: 'string', description: 'WhatsApp veya e-posta için hazır metin (isteğe bağlı)' },
        },
        required: ['name', 'action'],
        additionalProperties: false,
      },
    },
    {
      name: 'get_news',
      description: 'Türkçe haber kaynaklarından (BBC Türkçe, DW, Euronews, TRT Haber, NTV) son 24 saatin haberlerini getirir; aynı olayı anlatanları birleştirir. Gündem ve haber sorularında kullan.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          categories: { type: 'array', items: { type: 'string', enum: ['gundem', 'dunya', 'ekonomi', 'teknoloji', 'spor'] }, description: 'Boşsa hepsi' },
          exclude_categories: { type: 'array', items: { type: 'string' } },
          limit: { type: 'integer', description: 'En fazla kaç haber (varsayılan 25)' },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'open_url',
      description: 'Kullanıcının varsayılan tarayıcısında bir web sayfası açar. Kullanıcı bir siteyi açmanı istediğinde kullan (ör. YouTube, Gmail, bir arama sonucu).',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'http:// veya https:// ile başlayan tam adres' } },
        required: ['url'],
        additionalProperties: false,
      },
    },
    {
      name: 'open_app',
      description: `Kullanıcının bilgisayarında kayıtlı bir uygulamayı açar. Kayıtlı uygulamalar: ${appNames}. Listede olmayan bir uygulama için run_command kullanabilirsin (onay gerekir).`,
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'Listedeki uygulama adı' } },
        required: ['name'],
        additionalProperties: false,
      },
    },
    {
      name: 'set_timer',
      description: 'Belirtilen süre sonra kullanıcıyı sesli olarak uyaran bir zamanlayıcı/hatırlatıcı kurar. Yalnızca Jarvis sayfası açık kaldığı sürece çalışır.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          seconds: { type: 'integer', minimum: 1, maximum: 86400, description: 'Kaç saniye sonra' },
          label: { type: 'string', description: 'Hatırlatılacak şey, kısa' },
        },
        required: ['seconds', 'label'],
        additionalProperties: false,
      },
    },
    {
      name: 'media_control',
      description: 'Bilgisayarın sesini ve çalan müziği/videoyu anında yönetir: sesi aç/kıs/kapat, oynat/duraklat, sonraki/önceki parça. Spotify, YouTube vb. hepsinde çalışır.',
      input_schema: {
        type: 'object',
        properties: {
          islem: { type: 'string', enum: ['ses_ac', 'ses_kis', 'sessiz', 'oynat_duraklat', 'sonraki', 'onceki'] },
          adim: { type: 'integer', minimum: 1, maximum: 25, description: 'Ses aç/kıs için kaç adım (her adım yaklaşık yüzde 2). Varsayılan 5.' },
        },
        required: ['islem'],
        additionalProperties: false,
      },
    },
    {
      name: 'window_control',
      description: 'Ekrandaki pencereyi ve videoyu yönetir: tam ekran yap/çık, pencereyi büyüt/küçült, videoyu tam ekran yap (YouTube vb.), sayfayı yakınlaştır/uzaklaştır, pencereyi kapat, masaüstünü göster. Bir site ya da video açtıktan sonra "büyüt, tam ekran yap" denirse bunu kullan.',
      input_schema: {
        type: 'object',
        properties: {
          islem: { type: 'string', enum: ['tam_ekran', 'pencereyi_buyut', 'pencereyi_kucult', 'video_tam_ekran', 'yakinlastir', 'uzaklastir', 'normal_boyut', 'pencereyi_kapat', 'masaustu', 'pencere_degistir'] },
        },
        required: ['islem'],
        additionalProperties: false,
      },
    },
    {
      name: 'run_command',
      description: (IS_WIN ? 'Windows PowerShell' : 'Kabuk') + ' komutu çalıştırır ve çıktısını döndürür: dosya listeleme/okuma/oluşturma/silme, sistem bilgisi, ses düzeyi, program başlatma vb. ' +
        'Her çalıştırmadan önce kullanıcıya ekranda onay sorulur; reddederse komut çalışmaz. Çalışma klasörü kullanıcının ana klasörüdür. ' +
        'Daha uygun bir araç varsa onu tercih et. Tek komutla yapılabilecek işleri tek komutta yap.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Çalıştırılacak komut' },
          explanation: { type: 'string', description: 'Komutun ne yapacağının kullanıcıya gösterilecek kısa Türkçe açıklaması' },
        },
        required: ['command', 'explanation'],
        additionalProperties: false,
      },
    },
  ];
}

// ---------- Araç çalıştırma ----------
// ctx: { emit(event), confirm({title, detail}) -> Promise<boolean>, signal }
async function runData(fn, ctx, label) {
  ctx.emit({ t: 'status', v: label });
  try {
    const res = await fn();
    const json = JSON.stringify(res);
    if (ctx.evidence) ctx.evidence.text += '\n' + json;
    return res && res.hata ? { error: res.hata } : { result: json };
  } catch (err) {
    return { error: `Veri kaynağına ulaşılamadı (${err.message || 'hata'}). Kullanıcıya bunu dürüstçe söyle, rakam uydurma.` };
  }
}

async function runTool(name, input, ctx) {
  const inp = input && typeof input === 'object' ? input : {};
  switch (name) {
    case 'get_weather':
      return runData(() => data.getWeather(String(inp.city || '').trim() || ctx.home || ctx.homeCity || 'İstanbul'), ctx, '🌦️ Hava durumuna bakılıyor…');
    case 'get_markets':
      return runData(() => data.getMarkets(), ctx, '💱 Kurlara bakılıyor…');
    case 'wiki_lookup':
      return runData(async () => {
        const w = await data.wikiLookup(inp.query);
        if (w && !w.hata && ctx.evidence) ctx.evidence.wiki.set(w.baslik.toLocaleLowerCase('tr-TR'), w);
        return w;
      }, ctx, '📚 Wikipedia\'ya bakılıyor…');
    case 'show_map':
      return runData(async () => {
        const p = await data.resolvePlace(inp.place);
        if (!p) return { hata: `"${inp.place}" haritada bulunamadı.` };
        ctx.emit({ t: 'map', lat: p.lat, lon: p.lon, zoom: p.zoom || null, ad: [p.ad, p.bolge, p.ulke].filter(Boolean).join(', ') });
        return { gosterildi: p.ad, ulke: p.ulke || null, bolge: p.bolge || null, lat: p.lat, lon: p.lon };
      }, ctx, '🗺️ Haritada aranıyor…');
    case 'find_contact': {
      ctx.emit({ t: 'status', v: '📇 Rehberde aranıyor…' });
      const all = contacts.load();
      if (!all.length) return { hata: 'Rehber boş. Kullanıcı üstteki REHBER bölümünden kişi ekleyebilir ya da telefonundaki rehberi .vcf dosyası olarak içe aktarabilir.' };
      const found = contacts.search(inp.name, 5).map(({ ad, telefon, eposta, not }) => ({ ad, telefon, eposta, not }));
      return found.length ? { kisiler: found } : { hata: `Rehberde "${inp.name}" bulunamadı.` };
    }
    case 'contact_action': {
      const found = contacts.search(inp.name, 3);
      if (!found.length) return { hata: `Rehberde "${inp.name}" bulunamadı.` };
      const exact = found.filter((c) => c.ad.toLocaleLowerCase('tr-TR') === String(inp.name).toLocaleLowerCase('tr-TR').trim());
      if (found.length > 1 && exact.length !== 1) return { hata: 'Birden çok kişi eşleşti, hangisi olduğunu kullanıcıya sor.', adaylar: found.map((c) => c.ad) };
      const c = exact[0] || found[0];
      const msg = String(inp.message || '').slice(0, 1000);
      let url;
      if (inp.action === 'whatsapp') {
        if (!c.telefon) return { hata: `${c.ad} için telefon numarası yok.` };
        url = `whatsapp://send?phone=${contacts.intlPhone(c.telefon)}${msg ? '&text=' + encodeURIComponent(msg) : ''}`;
      } else if (inp.action === 'ara') {
        if (!c.telefon) return { hata: `${c.ad} için telefon numarası yok.` };
        url = `tel:+${contacts.intlPhone(c.telefon)}`;
      } else if (inp.action === 'eposta') {
        if (!c.eposta) return { hata: `${c.ad} için e-posta adresi yok.` };
        url = `mailto:${encodeURIComponent(c.eposta)}${msg ? '?body=' + encodeURIComponent(msg) : ''}`;
      } else return { hata: 'Geçersiz işlem.' };
      ctx.emit({ t: 'status', v: `📇 ${c.ad}: ${inp.action === 'whatsapp' ? 'WhatsApp açılıyor' : inp.action === 'ara' ? 'arama başlatılıyor' : 'e-posta açılıyor'}…` });
      openUrl(url);
      return { result: `${c.ad} için ${inp.action} açıldı. Gönderme işini kullanıcı yapar.` };
    }
    case 'get_news':
      return runData(() => data.getNews({ categories: inp.categories, exclude: inp.exclude_categories, limit: inp.limit }), ctx, '📰 Haber kaynakları taranıyor…');
    case 'open_url': {
      let u;
      try { u = new URL(String(inp.url || '')); } catch { return { error: 'Geçersiz adres.' }; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: 'Yalnızca http/https adresleri açılabilir.' };
      ctx.emit({ t: 'status', v: `🌐 Açılıyor: ${u.hostname}` });
      openUrl(u.href);
      return { result: `${u.href} tarayıcıda açıldı.` };
    }
    case 'open_app': {
      const apps = loadApps();
      const key = normalize(inp.name);
      const target = apps[key];
      if (!target) return { error: `Kayıtlı değil: "${inp.name}". Kayıtlı uygulamalar: ${Object.keys(apps).join(', ')}.` };
      ctx.emit({ t: 'status', v: `💻 Açılıyor: ${key}` });
      launchTrusted(target);
      return { result: `${key} açıldı.` };
    }
    case 'set_timer': {
      const seconds = Number(inp.seconds);
      const label = String(inp.label || '').trim().slice(0, 200) || 'Zamanlayıcı';
      if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) return { error: 'Süre 1 saniye ile 24 saat arasında olmalı.' };
      ctx.emit({ t: 'timer', seconds, label });
      return { result: `Zamanlayıcı kuruldu: ${seconds} saniye sonra "${label}".` };
    }
    case 'media_control': {
      const input = require('./input-helper');
      const map = { ses_ac: 'VOLUP', ses_kis: 'VOLDOWN', sessiz: 'MUTE', oynat_duraklat: 'PLAYPAUSE', sonraki: 'NEXT', onceki: 'PREV' };
      const k = map[inp.islem];
      if (!k) return { error: 'Bilinmeyen işlem.' };
      const n = /^ses_/.test(inp.islem) ? Math.max(1, Math.min(25, Number(inp.adim) || 5)) : 1;
      let ok = true;
      for (let i = 0; i < n; i++) ok = input.send({ a: 'key', k }) && ok;
      if (!ok) return { error: 'Bu işlem yalnızca Windows\'ta çalışır.' };
      return { result: `Yapıldı: ${inp.islem}${n > 1 ? ` (${n} adım)` : ''}.` };
    }
    case 'window_control': {
      const input = require('./input-helper');
      const map = {
        tam_ekran: { a: 'key', k: 'F11' }, pencereyi_buyut: { a: 'combo', keys: ['LWIN', 'UP'] }, pencereyi_kucult: { a: 'combo', keys: ['LWIN', 'DOWN'] },
        video_tam_ekran: { a: 'key', k: 'F' }, yakinlastir: { a: 'combo', keys: ['CTRL', 'PLUS'] }, uzaklastir: { a: 'combo', keys: ['CTRL', 'MINUS'] },
        normal_boyut: { a: 'combo', keys: ['CTRL', 'ZERO'] }, pencereyi_kapat: { a: 'combo', keys: ['ALT', 'F4'] }, masaustu: { a: 'combo', keys: ['LWIN', 'D'] },
        pencere_degistir: { a: 'combo', keys: ['ALT', 'TAB'] },
      };
      const cmd = map[inp.islem];
      if (!cmd) return { error: 'Bilinmeyen işlem.' };
      // Az önce açılan pencere öne gelsin diye kısa bekleme
      await new Promise((r) => setTimeout(r, 400));
      if (!input.send(cmd)) return { error: 'Bu işlem yalnızca Windows\'ta çalışır.' };
      return { result: `Yapıldı: ${inp.islem}. (Öndeki pencereye uygulandı.)` };
    }
    case 'run_command': {
      const command = String(inp.command || '').trim();
      const explanation = String(inp.explanation || '').trim().slice(0, 300) || 'Komut çalıştırılacak';
      if (!command || command.length > 4000) return { error: 'Komut boş veya çok uzun.' };
      const ok = await ctx.confirm({ title: explanation, detail: command });
      if (!ok) return { result: 'Kullanıcı bu komutu ONAYLAMADI; komut çalıştırılmadı. Kullanıcıya sor veya başka yol öner.' };
      ctx.emit({ t: 'status', v: '⚙️ Komut çalışıyor…' });
      return { result: await runShell(command, ctx.signal) };
    }
    default:
      return { error: `Bilinmeyen araç: ${name}` };
  }
}

module.exports = { toolDefinitions, runTool, setAppsFile, DEFAULT_APPS, openUrl };
