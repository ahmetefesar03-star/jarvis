// Bu dosya jarvis-platform (apps/desktop/src/main/win) kaynağından üretildi: PowerShell çalışanı + fare/UI Automation betikleri.
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// ../../../tmp/claude-0/-home-user/f8430541-55d1-5e55-accc-c151b1ad4261/scratchpad/port/win-entry.ts
var win_entry_exports = {};
__export(win_entry_exports, {
  ELEMENT_AT: () => ELEMENT_AT,
  FOCUS: () => FOCUS,
  MOUSE_CLICK: () => MOUSE_CLICK,
  MOUSE_WHEEL: () => MOUSE_WHEEL,
  PRELUDE: () => PRELUDE,
  PsWorker: () => PsWorker,
  UI_ELEMENTS: () => UI_ELEMENTS
});
module.exports = __toCommonJS(win_entry_exports);

// apps/desktop/src/main/win/ps-worker.ts
var import_node_child_process = require("node:child_process");
var LOOP = String.raw`
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
[Console]::InputEncoding = [Text.Encoding]::UTF8
function J($s) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }
function B($s) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$s)) }
__PRELUDE__
[Console]::Out.WriteLine('READY'); [Console]::Out.Flush()
while (($l = [Console]::In.ReadLine()) -ne $null) {
  $p = $l.Split(' ')
  if ($p.Length -lt 3) { continue }
  $id = $p[0]
  try {
    $ErrorActionPreference = 'Stop'
    $A = (J $p[2]) | ConvertFrom-Json
    $r = & ([ScriptBlock]::Create((J $p[1])))
    $j = if ($null -eq $r) { 'null' } else { ConvertTo-Json -InputObject $r -Compress -Depth 6 }
    [Console]::Out.WriteLine("$id ok " + (B $j))
  } catch {
    [Console]::Out.WriteLine("$id err " + (B $_.Exception.Message))
  }
  [Console]::Out.Flush()
}
`;
var PsWorker = class {
  constructor(prelude, exe = process.env.JARVIS_TEST_PWSH || "powershell.exe") {
    this.prelude = prelude;
    this.exe = exe;
  }
  proc = null;
  ready = null;
  buf = "";
  seq = 0;
  pending = /* @__PURE__ */ new Map();
  /** Uygulama açılınca çağrılır: C# türleri önceden derlenir, ilk komut beklemez. */
  warm() {
    void this.start().catch(() => {
    });
  }
  start() {
    if (this.ready) return this.ready;
    const script = LOOP.replace("__PRELUDE__", this.prelude);
    const enc = Buffer.from(script, "utf16le").toString("base64");
    const p = (0, import_node_child_process.spawn)(this.exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", enc], { windowsHide: true });
    this.proc = p;
    this.buf = "";
    this.ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        reject(new Error("PowerShell ba\u015Flat\u0131lamad\u0131 (zaman a\u015F\u0131m\u0131)."));
        this.reset();
      }, 3e4);
      const onLine = (line) => {
        if (line === "READY") {
          clearTimeout(t);
          resolve();
          return;
        }
        const [id, kind, data] = line.split(" ");
        const pend = id ? this.pending.get(id) : void 0;
        if (!pend) return;
        this.pending.delete(id);
        clearTimeout(pend.timer);
        const text = Buffer.from(data ?? "", "base64").toString("utf8");
        if (kind === "ok") {
          try {
            pend.resolve(JSON.parse(text));
          } catch {
            pend.resolve(text);
          }
        } else pend.reject(new Error(text || "PowerShell hatas\u0131"));
      };
      p.stdout.setEncoding("utf8");
      p.stdout.on("data", (d) => {
        this.buf += d;
        let i;
        while ((i = this.buf.indexOf("\n")) >= 0) {
          const line = this.buf.slice(0, i).trim();
          this.buf = this.buf.slice(i + 1);
          if (line) onLine(line);
        }
      });
      p.stderr.on("data", () => {
      });
      p.on("error", (e) => {
        clearTimeout(t);
        reject(e);
        if (this.proc === p) this.reset(e);
      });
      p.on("exit", () => {
        clearTimeout(t);
        reject(new Error("PowerShell kapand\u0131."));
        if (this.proc === p) this.reset();
      });
    });
    return this.ready;
  }
  reset(err = new Error("PowerShell yeniden ba\u015Flat\u0131ld\u0131.")) {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    const proc = this.proc;
    this.proc = null;
    this.ready = null;
    if (proc && proc.exitCode === null) {
      try {
        proc.kill();
      } catch {
      }
    }
  }
  /** Betiği çalıştırır; betik $A ile argümanlara erişir ve tek bir değer döndürür. */
  async run(script, args = {}, opts = {}) {
    if (opts.signal?.aborted) throw abortError();
    await this.start();
    const id = String(++this.seq);
    const line = `${id} ${Buffer.from(script, "utf8").toString("base64")} ${Buffer.from(JSON.stringify(args ?? {}), "utf8").toString("base64")}
`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("\u0130\u015Flem zaman a\u015F\u0131m\u0131na u\u011Frad\u0131."));
        this.reset();
      }, opts.timeoutMs ?? 15e3);
      timer.unref?.();
      const onAbort = () => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          clearTimeout(timer);
          reject(abortError());
          this.reset();
        }
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (v) => {
          opts.signal?.removeEventListener("abort", onAbort);
          resolve(v);
        },
        reject: (e) => {
          opts.signal?.removeEventListener("abort", onAbort);
          reject(e);
        },
        timer
      });
      this.proc.stdin.write(line);
    });
  }
  dispose() {
    this.reset();
  }
};
function abortError() {
  const e = new Error("Durduruldu");
  e.name = "AbortError";
  return e;
}

// apps/desktop/src/main/win/scripts.ts
var PRELUDE = String.raw`
Add-Type -TypeDefinition @"
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;

public static class JW {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static long Fg() { return GetForegroundWindow().ToInt64(); }
  public static string Title(long h) { var p = new IntPtr(h); int n = GetWindowTextLength(p); var sb = new StringBuilder(n + 1); GetWindowText(p, sb, sb.Capacity); return sb.ToString(); }
  public static int Pid(long h) { uint pid; GetWindowThreadProcessId(new IntPtr(h), out pid); return (int)pid; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int hh, uint f);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte sc, uint f, UIntPtr e);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT Monitor; public RECT Work; public uint Flags; }

  public static List<object[]> List() {
    var res = new List<object[]>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      int len = GetWindowTextLength(h); if (len == 0) return true;
      if (GetWindow(h, 4) != IntPtr.Zero) return true;            // sahipli (iletişim kutusu vb.)
      if ((GetWindowLong(h, -20) & 0x80) != 0) return true;       // araç penceresi
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true; // gizli UWP
      var sb = new StringBuilder(len + 1); GetWindowText(h, sb, sb.Capacity);
      var t = sb.ToString(); if (t == "Program Manager") return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      res.Add(new object[] { h.ToInt64().ToString(), t, (int)pid, IsIconic(h) ? "kucuk" : (IsZoomed(h) ? "buyuk" : "normal") });
      return true;
    }, IntPtr.Zero);
    return res;
  }
  public static void Key(byte vk) { keybd_event(vk, 0, 0, UIntPtr.Zero); keybd_event(vk, 0, 2, UIntPtr.Zero); }
  public static void Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero); // Alt: Windows'un öne getirme kısıtını aşar
    BringWindowToTop(h); SetForegroundWindow(h);
  }
  public static void Act(long id, string op) {
    var h = new IntPtr(id);
    switch (op) {
      case "one_getir": Focus(h); break;
      case "buyut": ShowWindow(h, 3); Focus(h); break;
      case "kucult": ShowWindow(h, 6); break;
      case "eski_haline": ShowWindow(h, 9); Focus(h); break;
      case "kapat": PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero); break;
      case "tam_ekran": Focus(h); System.Threading.Thread.Sleep(150); Key(0x7A); break;
      case "sola_yasla": case "saga_yasla": {
        ShowWindow(h, 9);
        var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
        GetMonitorInfo(MonitorFromWindow(h, 2), ref mi);
        int w = (mi.Work.R - mi.Work.L) / 2, hh = mi.Work.B - mi.Work.T;
        int x = op == "sola_yasla" ? mi.Work.L : mi.Work.L + w;
        SetWindowPos(h, IntPtr.Zero, x, mi.Work.T, w, hh, 0x0040 | 0x0004);
        Focus(h); break;
      }
      default: throw new ArgumentException("Bilinmeyen işlem: " + op);
    }
  }
  public static bool HasWindow(int pid) {
    foreach (var w in List()) if ((int)w[2] == pid) return true;
    return false;
  }
}

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid ctx);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid ctx);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref Guid id, int clsCtx, int p, out IAudioEndpointVolume aev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int f(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }

public static class JM {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, int data, UIntPtr e);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  // Fiziksel piksel: UI Automation, ekran görüntüsü ve fare aynı koordinatları kullansın
  public static void Dpi() { try { SetProcessDPIAware(); } catch {} }
  public static int PidAt(int x, int y) {
    var p = new POINT(); p.X = x; p.Y = y;
    var h = GetAncestor(WindowFromPoint(p), 2); uint pid; GetWindowThreadProcessId(h, out pid); return (int)pid;
  }
  public static void Click(int x, int y, bool right, bool dbl) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
    uint d = right ? 0x0008u : 0x0002u, u = right ? 0x0010u : 0x0004u;
    for (int i = 0; i < (dbl ? 2 : 1); i++) { mouse_event(d, 0, 0, 0, UIntPtr.Zero); mouse_event(u, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(70); }
  }
  public static void Wheel(int x, int y, int notches) { SetCursorPos(x, y); System.Threading.Thread.Sleep(40); mouse_event(0x0800, 0, 0, -notches * 120, UIntPtr.Zero); }
}

public static class JA {
  static IAudioEndpointVolume Vol() {
    var en = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume v; var id = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref id, 23, 0, out v));
    return v;
  }
  public static float Get() { float f; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out f)); return f; }
  public static void Set(float f) { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar(f, Guid.Empty)); }
  public static bool Muted() { bool b; Marshal.ThrowExceptionForHR(Vol().GetMute(out b)); return b; }
  public static void Mute(bool b) { Marshal.ThrowExceptionForHR(Vol().SetMute(b, Guid.Empty)); }
}
"@
try { Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes } catch {}
try { Add-Type -AssemblyName System.Windows.Forms } catch {}
try { Add-Type -AssemblyName WindowsBase } catch {}
[JM]::Dpi()
`;
var WINDOWS_LIST = String.raw`
$names = @{}
Get-Process | ForEach-Object { $names[[int]$_.Id] = $_.ProcessName }
,@([JW]::List() | ForEach-Object { @{ id = $_[0]; title = $_[1]; pid = $_[2]; state = $_[3]; process = $names[[int]$_[2]] } })
`;
var WINDOW_ACT = String.raw`[JW]::Act([long]$A.id, [string]$A.op); $true`;
var SHOW_DESKTOP = String.raw`(New-Object -ComObject Shell.Application).ToggleDesktop(); $true`;
var VOLUME_GET = String.raw`@{ level = [math]::Round([JA]::Get() * 100); muted = [JA]::Muted() }`;
var VOLUME_SET = String.raw`
if ($null -ne $A.level) { [JA]::Set([float]([math]::Max(0, [math]::Min(100, [double]$A.level)) / 100)) }
if ($null -ne $A.muted) { [JA]::Mute([bool]$A.muted) }
@{ level = [math]::Round([JA]::Get() * 100); muted = [JA]::Muted() }
`;
var MEDIA_KEY = String.raw`[JW]::Key([byte][int]$A.vk); $true`;
var RUNNING = String.raw`
,@(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Id -ne $A.self } | ForEach-Object {
  $d = $null; try { $d = $_.Description } catch {}
  @{ pid = $_.Id; process = $_.ProcessName; title = $_.MainWindowTitle; product = $d }
})
`;
var CLOSE = String.raw`
$pids = @($A.pids | ForEach-Object { [int]$_ })
foreach ($w in [JW]::List()) { if ($pids -contains [int]$w[2]) { [JW]::Act([long]$w[0], 'kapat') } }
$deadline = (Get-Date).AddSeconds(3)
do { Start-Sleep -Milliseconds 250; $still = @($pids | Where-Object { [JW]::HasWindow($_) }) } while ($still.Count -gt 0 -and (Get-Date) -lt $deadline)
,$still
`;
var KILL = String.raw`
foreach ($p in $A.pids) { & taskkill.exe /PID ([int]$p) /T /F 2>$null | Out-Null }
$true
`;
var APP_INDEX = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$out = New-Object System.Collections.Generic.List[string]
function Add($t, $n, $v) { if ($n -and $v) { $out.Add($t + '|' + ($n -replace '[|\r\n]', ' ') + '|' + ($v -replace '[\r\n]', '')) } }
try { Get-StartApps | ForEach-Object { Add 'S' $_.Name $_.AppID } } catch {}
$desk = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
$menus = @([Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('CommonStartMenu')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique
foreach ($d in ($desk + $menus)) { Get-ChildItem -LiteralPath $d -Recurse -Depth 4 -File -Include *.lnk, *.url, *.appref-ms | ForEach-Object { Add 'L' $_.BaseName $_.FullName } }
foreach ($d in $desk) { Get-ChildItem -LiteralPath $d -Directory | ForEach-Object { Add 'D' $_.Name $_.FullName } }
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
$out -join [char]10
`;
var FOCUS = String.raw`
$h = [JW]::Fg()
$wpid = [JW]::Pid($h)
$name = ''; try { $name = (Get-Process -Id $wpid).ProcessName } catch {}
$url = ''
if (@('chrome','msedge','brave','opera','vivaldi','firefox','yandex') -contains $name.ToLower()) {
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$h)
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
    $e = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $cond)
    if ($e) { $url = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value }
  } catch {}
}
$pw = $false
try { $pw = [bool][System.Windows.Automation.AutomationElement]::FocusedElement.Current.IsPassword } catch {}
@{ app = $name; title = [JW]::Title($h); url = $url; password = $pw; self = ($wpid -eq [int]$A.self) }
`;
var TYPE_TEXT = String.raw`
$h = [JW]::Fg()
if ([JW]::Pid($h) -eq [int]$A.self) { throw 'Öndeki pencere JARVIS; yazılacak pencereyi önce öne getirin.' }
$pw = $false
try { $pw = [bool][System.Windows.Automation.AutomationElement]::FocusedElement.Current.IsPassword } catch {}
if ($pw) { throw 'Odaktaki alan şifre kutusu; yazılmadı.' }
[System.Windows.Forms.SendKeys]::SendWait([string]$A.t)
if ($A.enter) { Start-Sleep -Milliseconds 120; [System.Windows.Forms.SendKeys]::SendWait('{ENTER}') }
$true
`;
var UI_ELEMENTS = String.raw`
$h = [JW]::Fg()
$wpid = [JW]::Pid($h)
if ($wpid -eq [int]$A.self) { throw 'Öndeki pencere JARVIS.' }
$name = ''; try { $name = (Get-Process -Id $wpid).ProcessName } catch {}
$AE = [System.Windows.Automation.AutomationElement]
$CT = [System.Windows.Automation.ControlType]
$types = @($CT::Button, $CT::Hyperlink, $CT::Edit, $CT::ComboBox, $CT::CheckBox, $CT::RadioButton, $CT::MenuItem, $CT::TabItem, $CT::ListItem, $CT::SplitButton, $CT::TreeItem)
$conds = $types | ForEach-Object { New-Object System.Windows.Automation.PropertyCondition($AE::ControlTypeProperty, $_) }
$or = [System.Windows.Automation.OrCondition]::new([System.Windows.Automation.Condition[]]$conds)
$vis = New-Object System.Windows.Automation.PropertyCondition($AE::IsOffscreenProperty, $false)
$cond = [System.Windows.Automation.AndCondition]::new([System.Windows.Automation.Condition[]]@($or, $vis))
$root = $AE::FromHandle([IntPtr]$h)
$sw = [Diagnostics.Stopwatch]::StartNew()
$out = New-Object System.Collections.ArrayList
foreach ($e in $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)) {
  if ($out.Count -ge 200 -or $sw.ElapsedMilliseconds -gt 6000) { break }
  try {
    $c = $e.Current; $r = $c.BoundingRectangle
    if ($r.IsEmpty -or $r.Width -lt 4 -or $r.Height -lt 4) { continue }
    $n = $c.Name; if (-not $n) { $n = $c.HelpText }
    [void]$out.Add(@{ name = [string]$n; type = $c.ControlType.ProgrammaticName.Replace('ControlType.', ''); x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height })
  } catch {}
}
@{ app = $name; title = [JW]::Title($h); elements = $out }
`;
var ELEMENT_AT = String.raw`
$e = [System.Windows.Automation.AutomationElement]::FromPoint((New-Object System.Windows.Point([double]$A.x, [double]$A.y)))
if (-not $e) { return $null }
$c = $e.Current
$n = $c.Name
# Metin parçasına denk geldiyse adı olan üst öğeye çık (ör. düğmenin içindeki yazı)
$w = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$p = $e; $i = 0
while ((-not $n) -and $p -and $i -lt 4) { $p = $w.GetParent($p); if ($p) { $n = $p.Current.Name }; $i++ }
@{ name = [string]$n; type = $c.ControlType.ProgrammaticName.Replace('ControlType.', ''); self = ([JM]::PidAt([int]$A.x, [int]$A.y) -eq [int]$A.self) }
`;
var MOUSE_CLICK = String.raw`
if ([JM]::PidAt([int]$A.x, [int]$A.y) -eq [int]$A.self) { throw 'O noktada JARVIS penceresi var; tıklanmadı.' }
[JM]::Click([int]$A.x, [int]$A.y, [bool]$A.right, [bool]$A.dbl); $true
`;
var MOUSE_WHEEL = String.raw`[JM]::Wheel([int]$A.x, [int]$A.y, [int]$A.n); $true`;
var KEY_COMBO = String.raw`
if ([JW]::Pid([JW]::Fg()) -eq [int]$A.self) { throw 'Öndeki pencere JARVIS; tuşa basılmadı.' }
[System.Windows.Forms.SendKeys]::SendWait([string]$A.k); $true
`;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ELEMENT_AT,
  FOCUS,
  MOUSE_CLICK,
  MOUSE_WHEEL,
  PRELUDE,
  PsWorker,
  UI_ELEMENTS
});
