'use strict';

// El hareketleriyle bilgisayarı yönetmek için fare ve klavye (yalnızca Windows).
// Tek bir PowerShell süreci açık tutulur; komutlar satır satır gönderilir (hızlı).

const { spawn } = require('child_process');

const PS = `
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class JIn {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, int d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte sc, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
}
"@
$w = [JIn]::GetSystemMetrics(0); $h = [JIn]::GetSystemMetrics(1); $z = [UIntPtr]::Zero
while (($l = [Console]::In.ReadLine()) -ne $null) {
  $p = $l.Split(' ')
  try {
    switch ($p[0]) {
      'M' { [void][JIn]::SetCursorPos([int]([double]$p[1] * $w), [int]([double]$p[2] * $h)) }
      'D' { [JIn]::mouse_event(2, 0, 0, 0, $z) }
      'U' { [JIn]::mouse_event(4, 0, 0, 0, $z) }
      'C' { [JIn]::mouse_event(2, 0, 0, 0, $z); [JIn]::mouse_event(4, 0, 0, 0, $z) }
      'R' { [JIn]::mouse_event(8, 0, 0, 0, $z); [JIn]::mouse_event(16, 0, 0, 0, $z) }
      'W' { [JIn]::mouse_event(0x800, 0, 0, [int]$p[1], $z) }
      'K' { $vk = [byte][int]$p[1]; [JIn]::keybd_event($vk, 0, 0, $z); [JIn]::keybd_event($vk, 0, 2, $z) }
      'Q' { $ks = $p[1..($p.Length - 1)] | ForEach-Object { [byte][int]$_ }; foreach ($k in $ks) { [JIn]::keybd_event($k, 0, 0, $z) }; [array]::Reverse($ks); foreach ($k in $ks) { [JIn]::keybd_event($k, 0, 2, $z) } }
    }
  } catch {}
}
`;

const KEYS = { F11: 122, LWIN: 91, CTRL: 17, ALT: 18, SHIFT: 16, F4: 115, F: 70, PLUS: 187, MINUS: 189, ZERO: 48, TAB: 9, D: 68, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, PGUP: 33, PGDN: 34, SPACE: 32, ESC: 27, ENTER: 13, VOLUP: 175, VOLDOWN: 174, MUTE: 173, PLAYPAUSE: 179, NEXT: 176, PREV: 177 };

let proc = null;
function ensure() {
  if (process.platform !== 'win32') return null;
  if (proc && !proc.killed && proc.exitCode === null) return proc;
  const enc = Buffer.from(PS, 'utf16le').toString('base64');
  proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] });
  proc.on('exit', () => { proc = null; });
  proc.stdin.on('error', () => {});
  return proc;
}

const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

// a: move|down|up|click|rclick|scroll|key
function send(cmd) {
  const p = ensure();
  if (!p) return false;
  let line = '';
  switch (cmd.a) {
    case 'move': line = `M ${clamp01(cmd.x).toFixed(4)} ${clamp01(cmd.y).toFixed(4)}`; break;
    case 'down': line = 'D'; break;
    case 'up': line = 'U'; break;
    case 'click': line = 'C'; break;
    case 'rclick': line = 'R'; break;
    case 'scroll': line = `W ${Math.max(-1200, Math.min(1200, Math.round(Number(cmd.d) || 0)))}`; break;
    case 'key': if (!KEYS[cmd.k]) return false; line = `K ${KEYS[cmd.k]}`; break;
    case 'combo': { // ör. ['LWIN','UP']: tuşlar sırayla basılır, ters sırayla bırakılır
      const ks = (Array.isArray(cmd.keys) ? cmd.keys : []).map((k) => KEYS[k]);
      if (!ks.length || ks.length > 4 || ks.some((k) => !k)) return false;
      line = `Q ${ks.join(' ')}`;
      break;
    }
    default: return false;
  }
  p.stdin.write(line + '\n');
  return true;
}

function stop() { if (proc) { try { proc.kill(); } catch { /* yok say */ } proc = null; } }

process.on('exit', stop);

module.exports = { send, stop, KEYS };
