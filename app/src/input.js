// Aplica no computador acessado o mouse e o teclado recebidos de quem controla.
// No Windows usa um PowerShell sempre aberto que chama SendInput (sem módulos nativos).
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const keymap = require('./keymap');

let proc = null;
const pressedKeys = new Set();
const pressedButtons = new Set();

const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ESysInput {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  public static void Init() { SetProcessDPIAware(); }
  static void Send(INPUT i) { SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT Mouse(int dx, int dy, uint data, uint flags) { INPUT i = new INPUT(); i.type = 0; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; i.u.mi.dwFlags = flags; return i; }
  public static void Move(double nx, double ny) {
    int w = GetSystemMetrics(0), h = GetSystemMetrics(1);
    int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
    double px = Math.Max(0, Math.Min(1, nx)) * (w - 1), py = Math.Max(0, Math.Min(1, ny)) * (h - 1);
    int ax = (int)Math.Round((px - vx) * 65535.0 / Math.Max(1, vw - 1));
    int ay = (int)Math.Round((py - vy) * 65535.0 / Math.Max(1, vh - 1));
    Send(Mouse(ax, ay, 0, 0x0001 | 0x8000 | 0x4000));
  }
  public static void Button(int b, bool down) {
    uint f = b == 2 ? (down ? 0x0008u : 0x0010u) : b == 1 ? (down ? 0x0020u : 0x0040u) : (down ? 0x0002u : 0x0004u);
    Send(Mouse(0, 0, 0, f));
  }
  public static void Wheel(int dy, int dx) {
    if (dy != 0) Send(Mouse(0, 0, unchecked((uint)dy), 0x0800));
    if (dx != 0) Send(Mouse(0, 0, unchecked((uint)dx), 0x1000));
  }
  public static void Key(int scan, bool ext, bool down) {
    INPUT i = new INPUT(); i.type = 1; i.u.ki.wScan = (ushort)scan;
    i.u.ki.dwFlags = 0x0008u | (ext ? 0x0001u : 0u) | (down ? 0u : 0x0002u);
    Send(i);
  }
  public static void Text(string s) {
    foreach (char c in s) {
      INPUT a = new INPUT(); a.type = 1; a.u.ki.wScan = c; a.u.ki.dwFlags = 0x0004u; Send(a);
      INPUT b = new INPUT(); b.type = 1; b.u.ki.wScan = c; b.u.ki.dwFlags = 0x0004u | 0x0002u; Send(b);
    }
  }
}
"@
[ESysInput]::Init()
$inv = [System.Globalization.CultureInfo]::InvariantCulture
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $p = $line.Split(' ')
    switch ($p[0]) {
      'm' { [ESysInput]::Move([double]::Parse($p[1], $inv), [double]::Parse($p[2], $inv)) }
      'd' { [ESysInput]::Button([int]$p[1], $true) }
      'u' { [ESysInput]::Button([int]$p[1], $false) }
      'w' { [ESysInput]::Wheel([int]$p[1], [int]$p[2]) }
      'k' { [ESysInput]::Key([int]$p[1], $p[2] -eq '1', $p[3] -eq '1') }
      't' { [ESysInput]::Text([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))) }
    }
  } catch { }
}
`;

let xdotool = false;

function start() {
  if (process.platform === 'win32') {
    const file = path.join(os.tmpdir(), 'esystem-input.ps1');
    fs.writeFileSync(file, PS_SCRIPT, 'utf8');
    const launch = () => {
      proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      proc.on('exit', () => { proc = null; setTimeout(launch, 2000); });
      proc.stdin.on('error', () => {});
    };
    launch();
  } else if (process.platform === 'linux') {
    try { execFileSync('which', ['xdotool'], { stdio: 'ignore' }); xdotool = true; } catch { xdotool = false; }
  }
}

function write(line) {
  if (proc && proc.stdin.writable) proc.stdin.write(line + '\n');
}

function num(v, def = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function linux(evt) {
  if (!xdotool) return;
  const { screen } = require('electron');
  const d = screen.getPrimaryDisplay();
  const btn = { 0: 1, 1: 2, 2: 3 };
  const args = [];
  switch (evt.e) {
    case 'mm': args.push('mousemove', String(Math.round(num(evt.x) * d.size.width)), String(Math.round(num(evt.y) * d.size.height))); break;
    case 'md': args.push('mousedown', String(btn[evt.b] || 1)); break;
    case 'mu': args.push('mouseup', String(btn[evt.b] || 1)); break;
    case 'wh': args.push('click', num(evt.dy) > 0 ? '4' : '5'); break;
    default: return;
  }
  spawn('xdotool', args, { stdio: 'ignore' }).on('error', () => {});
}

function handle(evt) {
  if (!evt || typeof evt.e !== 'string') return;
  if (process.platform !== 'win32') { linux(evt); return; }
  switch (evt.e) {
    case 'mm':
      write(`m ${num(evt.x).toFixed(5)} ${num(evt.y).toFixed(5)}`);
      break;
    case 'md': {
      const b = num(evt.b) | 0;
      pressedButtons.add(b);
      write(`d ${b}`);
      break;
    }
    case 'mu': {
      const b = num(evt.b) | 0;
      pressedButtons.delete(b);
      write(`u ${b}`);
      break;
    }
    case 'wh':
      write(`w ${Math.round(num(evt.dy))} ${Math.round(num(evt.dx))}`);
      break;
    case 'kd':
    case 'ku': {
      const k = keymap[evt.code];
      if (!k) {
        if (evt.e === 'kd' && typeof evt.key === 'string' && [...evt.key].length === 1) {
          write(`t ${Buffer.from(evt.key, 'utf8').toString('base64')}`);
        }
        return;
      }
      const down = evt.e === 'kd';
      if (down) pressedKeys.add(evt.code); else pressedKeys.delete(evt.code);
      write(`k ${k[0]} ${k[1] ? 1 : 0} ${down ? 1 : 0}`);
      break;
    }
    case 'release':
      releaseAll();
      break;
  }
}

function releaseAll() {
  for (const code of pressedKeys) {
    const k = keymap[code];
    if (k) write(`k ${k[0]} ${k[1] ? 1 : 0} 0`);
  }
  pressedKeys.clear();
  for (const b of pressedButtons) write(`u ${b}`);
  pressedButtons.clear();
}

module.exports = { start, handle, releaseAll };
