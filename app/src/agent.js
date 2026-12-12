// Ponte com o esystem-agent.exe (Windows): captura de tela e mouse/teclado,
// inclusive no UAC e na tela de bloqueio quando o app roda como SYSTEM.
// Fora do Windows (testes), usa o xdotool para o mouse, se existir.
const { spawn, execFileSync } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const keymap = require('./keymap');

class Agent extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.pressedKeys = new Set();
    this.pressedButtons = new Set();
    this.buf = Buffer.alloc(0);
    this.capture = null; // { fps, quality }
    this.xdotool = false;
    this.stopped = false;
  }

  exePath() {
    const { app } = require('electron');
    const base = app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(__dirname, '..', 'native', 'bin');
    return path.join(base, 'esystem-agent.exe');
  }

  get canCapture() {
    return process.platform === 'win32' && fs.existsSync(this.exePath());
  }

  start() {
    if (process.platform === 'win32') {
      this.launch();
    } else if (process.platform === 'linux') {
      try { execFileSync('which', ['xdotool'], { stdio: 'ignore' }); this.xdotool = true; } catch { this.xdotool = false; }
    }
  }

  launch() {
    const exe = this.exePath();
    if (!fs.existsSync(exe) || this.stopped) return;
    this.buf = Buffer.alloc(0);
    this.proc = spawn(exe, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc.stdin.on('error', () => {});
    this.proc.stdout.on('data', (d) => this.onData(d));
    this.proc.on('exit', () => {
      this.proc = null;
      if (!this.stopped) setTimeout(() => this.launch(), 1500);
    });
    if (this.capture) this.write(`f ${this.capture.fps} ${this.capture.quality}`);
  }

  stop() {
    this.stopped = true;
    if (this.proc) this.proc.kill();
  }

  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    while (this.buf.length >= 5) {
      const len = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + len) break;
      const type = this.buf[4];
      const payload = this.buf.subarray(5, 4 + len);
      this.buf = this.buf.subarray(4 + len);
      if (type === 1) this.emit('frame', Buffer.from(payload));
      else if (type === 2) this.emit('desktop', payload.toString('utf8'));
      else if (type === 3) this.emit('log', payload.toString('utf8'));
    }
  }

  write(line) {
    if (this.proc && this.proc.stdin.writable) this.proc.stdin.write(line + '\n');
  }

  startCapture(fps = 20, quality = 70) {
    this.capture = { fps, quality };
    this.write(`f ${fps} ${quality}`);
  }

  stopCapture() {
    this.capture = null;
    this.write('s');
  }

  handle(evt) {
    if (!evt || typeof evt.e !== 'string') return;
    if (process.platform !== 'win32') { this.linux(evt); return; }
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    switch (evt.e) {
      case 'mm':
        this.write(`m ${num(evt.x).toFixed(5)} ${num(evt.y).toFixed(5)}`);
        break;
      case 'md': {
        const b = num(evt.b) | 0;
        this.pressedButtons.add(b);
        this.write(`d ${b}`);
        break;
      }
      case 'mu': {
        const b = num(evt.b) | 0;
        this.pressedButtons.delete(b);
        this.write(`u ${b}`);
        break;
      }
      case 'wh':
        this.write(`w ${Math.round(num(evt.dy))} ${Math.round(num(evt.dx))}`);
        break;
      case 'kd':
      case 'ku': {
        const k = keymap[evt.code];
        if (!k) {
          if (evt.e === 'kd' && typeof evt.key === 'string' && [...evt.key].length === 1) {
            this.write(`t ${Buffer.from(evt.key, 'utf8').toString('base64')}`);
          }
          return;
        }
        const down = evt.e === 'kd';
        if (down) this.pressedKeys.add(evt.code); else this.pressedKeys.delete(evt.code);
        this.write(`k ${k[0]} ${k[1] ? 1 : 0} ${down ? 1 : 0}`);
        break;
      }
      case 'cad':
        this.releaseAll();
        this.write('c');
        break;
      case 'release':
        this.releaseAll();
        break;
    }
  }

  linux(evt) {
    if (!this.xdotool) return;
    const { screen } = require('electron');
    const d = screen.getPrimaryDisplay();
    const btn = { 0: 1, 1: 2, 2: 3 };
    const args = [];
    switch (evt.e) {
      case 'mm': args.push('mousemove', String(Math.round(Number(evt.x) * d.size.width)), String(Math.round(Number(evt.y) * d.size.height))); break;
      case 'md': args.push('mousedown', String(btn[evt.b] || 1)); break;
      case 'mu': args.push('mouseup', String(btn[evt.b] || 1)); break;
      case 'wh': args.push('click', Number(evt.dy) > 0 ? '4' : '5'); break;
      default: return;
    }
    spawn('xdotool', args, { stdio: 'ignore' }).on('error', () => {});
  }

  releaseAll() {
    for (const code of this.pressedKeys) {
      const k = keymap[code];
      if (k) this.write(`k ${k[0]} ${k[1] ? 1 : 0} 0`);
    }
    this.pressedKeys.clear();
    for (const b of this.pressedButtons) this.write(`u ${b}`);
    this.pressedButtons.clear();
  }
}

module.exports = new Agent();
