'use strict';
// Bilgisayardaki uygulamaları adıyla bulup açar.
// Bakılan yerler: Başlat menüsü (Mağaza uygulamaları dahil), masaüstü ve Başlat menüsü kısayolları,
// kayıtlı programlar (App Paths), Steam oyunları ve masaüstündeki klasör/belgeler.
// Eşleştirme JS tarafında yapılır: Türkçe harfler, ek ("Chrome'u"), yazım/duyma hatası (Levenshtein) tolere edilir.
const { execFile, spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const INDEX_TTL = 10 * 60_000;

const ALIASES = {
  vscode: 'visual studio code', vskod: 'visual studio code', vs: 'visual studio code', kod: 'visual studio code',
  wp: 'whatsapp', vatsap: 'whatsapp', whatsap: 'whatsapp', vatsapp: 'whatsapp', watsap: 'whatsapp',
  vord: 'word', eksel: 'excel', ekselsi: 'excel', sunu: 'powerpoint', powerpoynt: 'powerpoint',
  krom: 'chrome', googlechrome: 'chrome', gugilkrom: 'chrome', edc: 'edge', microsoftedge: 'edge', ec: 'edge',
  firefox: 'firefox', operagx: 'opera gx', spotifay: 'spotify', diskord: 'discord', telegram: 'telegram',
  hesapmakinesi: 'calculator', hesapmakinasi: 'calculator', takvim: 'calendar', kamera: 'camera',
  fotograflar: 'photos', magaza: 'microsoft store', ayarlar: 'settings', saat: 'clock', notdefteri: 'notepad',
  ekranalintisi: 'snipping tool', ekranalintiaraci: 'snipping tool', gorevyoneticisi: 'task manager', denetimmasasi: 'control panel',
  epic: 'epic games launcher', epicgames: 'epic games launcher', obs: 'obs studio', lol: 'league of legends',
  valo: 'valorant', riot: 'riot client', mc: 'minecraft', maynkraft: 'minecraft', cs: 'counter-strike 2', csgo: 'counter-strike 2', cs2: 'counter-strike 2',
  gta: 'grand theft auto v', gta5: 'grand theft auto v', pubg: 'pubg', yutup: 'youtube', netfliks: 'netflix', zoom: 'zoom',
  teams: 'microsoft teams', ofis: 'office', boya: 'paint', paint: 'paint', dosyagezgini: 'file explorer', dosyalar: 'file explorer',
  komutistemi: 'command prompt', terminal: 'terminal', kayitdefteri: 'registry editor',
};

// Başlat menüsünde olmayan / dil farkıyla bulunamayabilen yerleşik Windows araçları
const BUILTIN = {
  notepad: 'notepad.exe', notdefteri: 'notepad.exe', calculator: 'calc.exe', hesapmakinesi: 'calc.exe', calc: 'calc.exe',
  paint: 'mspaint.exe', mspaint: 'mspaint.exe', commandprompt: 'cmd.exe', cmd: 'cmd.exe', komutistemi: 'cmd.exe',
  powershell: 'powershell.exe', taskmanager: 'taskmgr.exe', gorevyoneticisi: 'taskmgr.exe', controlpanel: 'control.exe',
  denetimmasasi: 'control.exe', fileexplorer: 'explorer.exe', dosyagezgini: 'explorer.exe', settings: 'ms-settings:', ayarlar: 'ms-settings:',
  snippingtool: 'ms-screenclip:', terminal: 'wt.exe',
};

const NOISE = /(uninstall|kaldır|kaldir|readme|benioku|help|yardım|yardim|website|web sitesi|setup|kurulum|updater|update|güncelle|guncelle|release notes|license|lisans|documentation|manual|crash ?report|safe mode|repair|onar)/i;
const TYPE_RANK = { S: 5, L: 4, P: 3, G: 3, B: 2, D: 1 };

function fold(s) {
  return String(s || '').toLocaleLowerCase('tr-TR')
    .replace(/[ıİ]/g, 'i').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ğ/g, 'g').replace(/ö/g, 'o').replace(/ü/g, 'u').replace(/[âàáä]/g, 'a').replace(/[îíì]/g, 'i').replace(/[ûúù]/g, 'u').replace(/[éèê]/g, 'e')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}
const squash = (s) => fold(s).replace(/ /g, '');

// "Chrome'u aç", "WhatsApp uygulamasını", "steam programını" → "chrome", "whatsapp", "steam"
function cleanQuery(name) {
  let q = String(name || '').trim().replace(/\.(exe|lnk)$/i, '');
  q = q.replace(/['’`´][\p{L}]*/gu, ''); // Chrome'u → Chrome
  const FILLER = /^(bilgisayar\p{L}*|masa[üu]st[üu]\p{L}*|pc\p{L}*|benim|şu|şunu|su|sunu|jarvis|uygulama\p{L}*|program\p{L}*|oyun\p{L}*|klas[öo]r\p{L}*|dosya\p{L}*|app|l[üu]tfen|bana|hemen|[şs]imdi|bir|ac|aç|açar|acar|açabilir|acabilir|açsana|acsana|açın|m[ıi]s[ıi]n|ba[şs]lat\p{L}*|[çc]al[ıi][şs]t[ıi]r\p{L}*)$/iu;
  const toks = q.split(/\s+/).filter(Boolean);
  const kept = toks.filter((t) => !FILLER.test(t));
  return (kept.length ? kept : toks).join(' ').trim();
}

function lev(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

function score(entryName, q) {
  const n = fold(entryName);
  const nq = q.replace(/ /g, '');
  const nn = n.replace(/ /g, '');
  if (!nq || !nn) return 0;
  let s = 0;
  if (nn === nq) s = 100;
  else if (n.split(' ').includes(q) || n.split(' ').join('') === nq) s = 88;
  else if (nn.startsWith(nq) && nq.length >= 2) s = 86 - Math.min(10, (nn.length - nq.length) / 3);
  else if (nq.length >= 3 && nn.includes(nq)) s = 76 - Math.min(10, (nn.length - nq.length) / 4);
  else {
    const qt = q.split(' ').filter((t) => t.length >= 2);
    if (qt.length > 1 && qt.every((t) => n.includes(t))) s = 72;
    else if (nq.length >= 4) {
      const tol = nq.length >= 8 ? 2 : 1;
      const d = Math.min(lev(nq, nn), lev(nq, nn.slice(0, nq.length)) + (nn.length > nq.length ? 1 : 0), ...n.split(' ').filter((w) => w.length >= 3).map((w) => lev(nq, w)));
      if (d <= tol) s = 66 - d * 4;
    }
    if (!s && qt.length >= 2) { // "visual studyo kod": kelimelerin çoğu (duyma hatasıyla) tutuyorsa
      const words = n.split(' ');
      const hit = qt.filter((t) => words.some((w) => w === t || (t.length >= 3 && w.startsWith(t)) || (t.length >= 4 && lev(t, w) <= (t.length >= 7 ? 2 : 1)))).length;
      if (hit >= 2 && hit / qt.length >= 0.6) s = 60 + hit;
    }
  }
  if (s && NOISE.test(entryName)) s -= 40;
  return s;
}

// [{t, n, v}] içinden en iyi adayı ve benzerlerini döndürür
function match(entries, rawName) {
  const cleaned = cleanQuery(rawName);
  const queries = [fold(cleaned)];
  const al = ALIASES[squash(cleaned)];
  if (al) queries.push(fold(al));
  let best = null;
  const near = new Map();
  for (const e of entries) {
    let sc = 0;
    for (const q of queries) sc = Math.max(sc, score(e.n, q) - (q === queries[0] ? 0 : 2));
    if (sc <= 0) continue;
    const key = e.n.toLowerCase();
    if (!near.has(key) || near.get(key) < sc) near.set(key, sc);
    const better = !best || sc > best.sc || (sc === best.sc && ((TYPE_RANK[e.t] || 0) > (TYPE_RANK[best.e.t] || 0) || ((TYPE_RANK[e.t] || 0) === (TYPE_RANK[best.e.t] || 0) && e.n.length < best.e.n.length)));
    if (better) best = { e, sc };
  }
  const builtin = BUILTIN[squash(cleaned)] || (al && BUILTIN[squash(al)]);
  if ((!best || best.sc < 86) && builtin) return { hit: { t: 'B', n: cleaned, v: builtin }, sc: 90, near: [] };
  const nearList = [...near.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => entries.find((e) => e.n.toLowerCase() === k).n);
  if (best && best.sc >= 60) return { hit: best.e, sc: best.sc, near: nearList };
  return { hit: null, near: nearList, query: cleaned };
}

// ---------- Windows dizini (PowerShell) ----------
const INDEX_PS = String.raw`$ErrorActionPreference = 'SilentlyContinue'
$out = New-Object System.Collections.Generic.List[string]
function Add($t, $n, $v) { if ($n -and $v) { $out.Add($t + '|' + ($n -replace '[|\r\n]', ' ') + '|' + ($v -replace '[\r\n]', '')) } }
try { Get-StartApps | ForEach-Object { Add 'S' $_.Name $_.AppID } } catch {}
$desk = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'), (Join-Path $env:USERPROFILE 'Desktop'), (Join-Path $env:USERPROFILE 'OneDrive\Desktop'), (Join-Path $env:USERPROFILE 'OneDrive\Masaüstü')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
$menus = @([Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('CommonStartMenu')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
foreach ($d in ($desk + $menus)) { Get-ChildItem -LiteralPath $d -Recurse -Depth 4 -File -Include *.lnk, *.url, *.appref-ms | ForEach-Object { Add 'L' $_.BaseName $_.FullName } }
foreach ($d in $desk) {
  Get-ChildItem -LiteralPath $d -Directory | ForEach-Object { Add 'D' $_.Name $_.FullName }
  Get-ChildItem -LiteralPath $d -File | Where-Object { $_.Extension -notmatch '^\.(lnk|url|appref-ms|exe|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|com|pif|jar|hta|reg|cpl|dll|sys|ini|tmp)$' } | ForEach-Object { Add 'D' $_.BaseName $_.FullName }
}
foreach ($root in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths') {
  Get-ChildItem $root | ForEach-Object { $p = (Get-ItemProperty $_.PSPath).'(default)'; if ($p) { $p = $p.Trim('"'); if (Test-Path -LiteralPath $p) { Add 'P' ($_.PSChildName -replace '\.exe$', '') $p } } }
}
$steam = (Get-ItemProperty 'HKCU:\Software\Valve\Steam').SteamPath
if ($steam -and (Test-Path $steam)) {
  $libs = @($steam)
  $vdf = Join-Path $steam 'steamapps\libraryfolders.vdf'
  if (Test-Path $vdf) { Select-String -Path $vdf -Pattern '"path"\s+"([^"]+)"' | ForEach-Object { $libs += ($_.Matches[0].Groups[1].Value -replace '\\\\', '\') } }
  foreach ($l in ($libs | Select-Object -Unique)) {
    Get-ChildItem -LiteralPath (Join-Path $l 'steamapps') -Filter 'appmanifest_*.acf' | ForEach-Object {
      $txt = Get-Content -LiteralPath $_.FullName -Raw
      $id = [regex]::Match($txt, '"appid"\s+"(\d+)"').Groups[1].Value
      $nm = [regex]::Match($txt, '"name"\s+"([^"]+)"').Groups[1].Value
      if ($id -and $nm -and $nm -notmatch 'Steamworks|Redistributable|Proton|Runtime') { Add 'G' $nm $id }
    }
  }
}
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$out -join [char]10`;

function parseIndex(text) {
  const seen = new Set();
  const entries = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([SLDPG])\|([^|]+)\|(.+)$/.exec(line.trim());
    if (!m) continue;
    const k = m[1] + m[2].toLowerCase() + m[3].toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    entries.push({ t: m[1], n: m[2].trim(), v: m[3].trim() });
  }
  return entries;
}

let cache = { at: 0, entries: [], pending: null };
function buildIndex(force = false) {
  if (!IS_WIN) return Promise.resolve([]);
  if (!force && cache.entries.length && Date.now() - cache.at < INDEX_TTL) return Promise.resolve(cache.entries);
  if (cache.pending) return cache.pending;
  cache.pending = new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', INDEX_PS],
      { windowsHide: true, timeout: 45_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, out) => {
        const entries = parseIndex(out);
        if (entries.length) cache = { at: Date.now(), entries, pending: null };
        else cache.pending = null;
        resolve(entries.length ? entries : cache.entries);
      });
  });
  return cache.pending;
}

function launch(e) {
  const opts = { detached: true, stdio: 'ignore', windowsHide: false };
  let child;
  if (e.t === 'S') child = spawn('explorer.exe', [`shell:AppsFolder\\${e.v}`], opts);
  else if (e.t === 'G') child = spawn('explorer.exe', [`steam://rungameid/${e.v.replace(/\D/g, '')}`], opts);
  else if (e.t === 'B' && /:$/.test(e.v)) child = spawn('explorer.exe', [e.v], opts);
  else if (e.t === 'B') child = spawn('cmd.exe', ['/d', '/c', 'start', '""', e.v], { ...opts, windowsHide: true });
  else if (e.t === 'P') child = spawn(e.v, [], { ...opts, cwd: require('path').dirname(e.v) });
  else child = spawn('explorer.exe', [e.v], opts); // kısayol, klasör, belge: Windows'un varsayılan açıcısıyla
  child.on('error', () => {});
  child.unref();
}

const LABEL = { S: 'uygulama', L: 'kısayol', D: 'masaüstü', P: 'program', G: 'Steam oyunu', B: 'Windows aracı' };

// { ok, name, kind } ya da { ok:false, near }
async function openByName(name, { minScore = 0 } = {}) {
  let entries = await buildIndex();
  let r = match(entries, name);
  if (!r.hit || r.sc < minScore) { // yeni kurulmuş olabilir: dizini tazeleyip bir kez daha bak
    entries = await buildIndex(true);
    r = match(entries, name);
  }
  if (!r.hit || r.sc < minScore) return { ok: false, near: r.near, query: r.query };
  launch(r.hit);
  return { ok: true, name: r.hit.n, kind: LABEL[r.hit.t] || '' };
}

module.exports = { openByName, buildIndex, match, cleanQuery, fold, parseIndex, INDEX_PS };
