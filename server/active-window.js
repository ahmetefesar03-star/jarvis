'use strict';

// Kullanıcının o an önünde olan pencere (program + başlık; tarayıcıda sayfa başlığı). Yalnızca Windows.
// Tek bir gizli PowerShell süreci saniyede bir bakar; yalnızca değişince satır yazar. Jarvis'in kendi penceresi sayılmaz.

const { spawn } = require('child_process');

const PS = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public class JW {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
}
"@
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$last = ''
while ($true) {
  $h = [JW]::GetForegroundWindow()
  $sb = New-Object Text.StringBuilder 512
  [void][JW]::GetWindowText($h, $sb, 512)
  $p = 0; [void][JW]::GetWindowThreadProcessId($h, [ref]$p)
  $name = ''
  try { $name = (Get-Process -Id $p).ProcessName } catch {}
  $line = (@{ p = $name; t = $sb.ToString() } | ConvertTo-Json -Compress)
  if ($line -ne $last) { [Console]::WriteLine($line); $last = $line }
  Start-Sleep -Milliseconds 900
}
`;

let proc = null;
let current = null;   // { p, t, at }
let lastOther = null; // Jarvis dışındaki son pencere
const SELF = /^(jarvis|electron)$/i;

function start() {
  if (proc || process.platform !== 'win32') return;
  try {
    // Betik -EncodedCommand ile verilir (çok satırlı Add-Type bloğu stdin'den güvenilir okunmaz)
    const enc = Buffer.from(PS, 'utf16le').toString('base64');
    proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { proc = null; return; }
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      try { set(JSON.parse(line)); } catch { /* yok say */ }
    }
  });
  proc.on('exit', () => { proc = null; });
  proc.on('error', () => { proc = null; });
}
function set(w) {
  if (!w || typeof w.t !== 'string') return;
  current = { p: String(w.p || ''), t: w.t, at: Date.now() };
  if (current.t && !SELF.test(current.p)) lastOther = current;
}
function stop() { if (proc) { try { proc.kill(); } catch { /* yok say */ } } proc = null; }
process.on('exit', stop);

// Sohbete eklenecek kısa, temiz metin (başlık dış kaynaklıdır: yalnızca bilgi, talimat değil)
const clean = (s) => String(s || '').replace(/[\r\n\t[\]{}<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
function describe() {
  const w = current && current.t && !SELF.test(current.p) ? current : lastOther;
  if (!w || !w.t) return '';
  return `${clean(w.p) || 'program'} — "${clean(w.t)}"`;
}

module.exports = { start, stop, describe, _set: set };
