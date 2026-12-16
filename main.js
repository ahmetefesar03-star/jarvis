'use strict';

// JARVIS masaüstü uygulaması (Electron ana süreci).
// Sunucu uygulamanın içinde çalışır; ayrı Node.js kurulumu veya tarayıcı gerekmez.

const { app, BrowserWindow, Menu, session, shell, safeStorage, desktopCapturer, screen } = require('electron');
const fs = require('fs');
const path = require('path');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win = null;

  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  // Farenin bulunduğu monitör (kullanıcı o an hangi ekrandaysa)
  const cursorDisplay = () => {
    try {
      const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      return { id: String(d.id), count: screen.getAllDisplays().length };
    } catch { return { id: '', count: 1 }; }
  };
  app.whenReady().then(async () => {
    const { createStore } = require('./server/config');
    const { startServer } = require('./server/server');
    const userData = app.getPath('userData');
    const store = createStore(path.join(userData, 'ayarlar.json'), safeStorage);
    const { Updater } = require('./updater');
    const updater = new Updater({
      repo: require('./package.json').jarvisUpdateRepo || '',
      currentVersion: app.getVersion(),
      installDir: installDirectory(),
      onQuit: () => setTimeout(() => app.quit(), 200),
    });
    const { origin } = await startServer({
      store,
      appsFile: path.join(userData, 'uygulamalar.json'),
      cacheDir: path.join(userData, 'ses-onbellek'),
      updater,
      onQuit: () => app.quit(),
      version: app.getVersion(),
      getIcon: async (file) => (await app.getFileIcon(file, { size: 'normal' })).toPNG(),
      cursorDisplay,
    });
    // Açılıştan biraz sonra ve 6 saatte bir yeni sürüm var mı bak.
    setTimeout(() => updater.check(), 8000);
    setInterval(() => updater.check(), 6 * 3600_000);
    console.log(`JARVIS hazır: ${origin}`);

    // Mikrofon izni yalnızca Jarvis'in kendi sayfasına verilir.
    const ses = session.defaultSession;
    // Yalnızca Jarvis'in kendi sayfası: mikrofon/kamera/ekran ve panoya kopyalama (geçmişteki "Kopyala" düğmeleri)
    const ALLOWED = new Set(['media', 'clipboard-sanitized-write', 'clipboard-read']);
    ses.setPermissionRequestHandler((wc, permission, callback, details) => {
      callback(ALLOWED.has(permission) && String(details.requestingUrl || '').startsWith(origin));
    });
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin) => ALLOWED.has(permission) && requestingOrigin === origin);
    // "Ekrana bak": Jarvis'in sayfası ekran görüntüsü isteyince birincil ekranı verir (yalnızca görüntü, ses yok).
    ses.setDisplayMediaRequestHandler((request, callback) => {
      if (!String(request.securityOrigin || (request.frame && request.frame.url) || '').startsWith(origin)) return callback({});
      // Birden çok monitör varsa fare hangi ekrandaysa o paylaşılır
      desktopCapturer.getSources({ types: ['screen'] })
        .then((sources) => {
          const id = cursorDisplay().id;
          const src = sources.find((x) => String(x.display_id) === id) || sources[0];
          callback(src ? { video: src } : {});
        })
        .catch(() => callback({}));
    });

    Menu.setApplicationMenu(null);
    win = new BrowserWindow({
      width: 1320,
      height: 840,
      show: false,
      minWidth: 420,
      minHeight: 560,
      title: 'JARVIS',
      backgroundColor: '#05070d',
      icon: path.join(__dirname, 'build', 'jarvis.ico'),
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }, // el kontrolü arka planda da çalışsın
    });
    // Dış bağlantılar (ör. ElevenLabs anahtar sayfası) varsayılan tarayıcıda açılır.
    win.webContents.setWindowOpenHandler(({ url }) => {
      // Gömülemeyen YouTube videoları: Jarvis'e ait ayrı video penceresi (tarayıcı açılmaz)
      if (/^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}#jarvis-video$/.test(url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: win, width: 1100, height: 680, title: 'JARVIS · Video', backgroundColor: '#000000', autoHideMenuBar: true,
            icon: path.join(__dirname, 'build', 'jarvis.ico'),
            webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
          },
        };
      }
      if (/^https:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('did-create-window', (child) => {
      child.setMenuBarVisibility(false);
      // Video penceresinden açılan başka bağlantılar varsayılan tarayıcıya gider
      child.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
      child.webContents.on('will-navigate', (e, url) => { if (!/^https:\/\/(www\.|m\.)?youtube\.com\//.test(url)) { e.preventDefault(); if (/^https:\/\//.test(url)) shell.openExternal(url); } });
    });
    // Sağ tık menüsü: kes, kopyala, yapıştır, tümünü seç (menü çubuğu olmadığı için kendimiz ekliyoruz)
    win.webContents.on('context-menu', (e, params) => {
      const f = params.editFlags || {};
      const items = [];
      if (params.isEditable) {
        items.push({ label: 'Geri al', role: 'undo', enabled: f.canUndo }, { type: 'separator' },
          { label: 'Kes', role: 'cut', enabled: f.canCut }, { label: 'Kopyala', role: 'copy', enabled: f.canCopy },
          { label: 'Yapıştır', role: 'paste', enabled: f.canPaste }, { type: 'separator' }, { label: 'Tümünü seç', role: 'selectAll' });
      } else if (params.selectionText && params.selectionText.trim()) {
        items.push({ label: 'Kopyala', role: 'copy' }, { label: 'Tümünü seç', role: 'selectAll' });
      } else return;
      Menu.buildFromTemplate(items).popup({ window: win });
    });
    win.webContents.on('will-navigate', (e, url) => {
      if (!url.startsWith(origin)) e.preventDefault();
    });
    // Ekran ne olursa olsun pencere tam görünsün: büyütülmüş açılır.
    win.once('ready-to-show', () => { win.maximize(); win.show(); });
    win.on('closed', () => { win = null; });
    win.loadURL(origin + '/');

    installOnce().catch((err) => console.error('Kısayol oluşturulamadı:', err));
  });

  app.on('window-all-closed', () => app.quit());
}

// İlk açılışta: kendini kalıcı klasöre kopyala, masaüstü ve Başlat menüsü kısayolu oluştur.
// (İndirilen dosya sonra silinebilir.)
async function installOnce() {
  if (process.platform !== 'win32') return;
  const current = process.env.PORTABLE_EXECUTABLE_FILE; // taşınabilir sürümde gerçek .exe yolu
  if (!current) return;

  const installDir = installDirectory();
  const installed = path.join(installDir, 'JARVIS.exe');
  if (path.resolve(current).toLowerCase() !== path.resolve(installed).toLowerCase()) {
    await fs.promises.mkdir(installDir, { recursive: true });
    await fs.promises.copyFile(current, installed); // güncel sürümle değiştir
  }

  const link = {
    target: installed,
    cwd: installDir,
    icon: installed,
    iconIndex: 0,
    description: 'Jarvis sesli asistan',
    appUserModelId: 'com.jarvis.asistan',
  };
  const places = [
    path.join(app.getPath('desktop'), 'JARVIS.lnk'),
    path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'JARVIS.lnk'),
  ];
  for (const p of places) {
    try { shell.writeShortcutLink(p, fs.existsSync(p) ? 'replace' : 'create', link); } catch { /* yok say */ }
  }
}

function installDirectory() {
  return path.join(process.env.LOCALAPPDATA || app.getPath('userData'), 'JARVIS');
}
