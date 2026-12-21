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
    this.chunks = [];
    this.chunkLen = 0;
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
    this.chunks = [];
    this.chunkLen = 0;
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

  // quadros grandes chegam em vários pedaços: junta só quando a mensagem está completa
  onData(d) {
    this.chunks.push(d);
    this.chunkLen += d.length;
    for (;;) {
      if (this.chunkLen < 5) return;
      if (this.chunks[0].length < 5) this.chunks = [Buffer.concat(this.chunks)];
      const len = this.chunks[0].readUInt32LE(0);
      if (this.chunkLen < 4 + len) return;
      const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.chunkLen);
      const type = all[4];
      const payload = all.subarray(5, 4 + len);
      const rest = all.subarray(4 + len);
      this.chunks = rest.length ? [rest] : [];
      this.chunkLen = rest.length;
      if (type === 4) this.emit('tiles', payload);
      else if (type === 1) this.emit('frame', Buffer.from(payload));
      else if (type === 2) this.emit('desktop', payload.toString('utf8'));
      else if (type === 3) this.emit('log', payload.toString('utf8'));
    }
  }

  refresh() {
    this.write('r');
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
