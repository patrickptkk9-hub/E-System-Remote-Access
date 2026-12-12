// Conversa local entre a janela do app (usuário) e o host do serviço (SYSTEM).
// O host escuta em 127.0.0.1 e grava a porta e um código de acesso num arquivo
// em ProgramData, que a janela do app lê.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const WebSocket = require('ws');

const PORT = 21301;

function dataDir() {
  return path.join(process.env.ProgramData || 'C:\\ProgramData', 'E-System');
}
function infoFile() {
  return path.join(dataDir(), 'host', 'local-api.json');
}

// ---------- lado do serviço ----------
function serve({ getState, handlers }) {
  const token = crypto.randomBytes(24).toString('hex');
  const clients = new Set();
  const wss = new WebSocket.Server({ host: '127.0.0.1', port: PORT });
  wss.on('listening', () => {
    fs.mkdirSync(path.dirname(infoFile()), { recursive: true });
    fs.writeFileSync(infoFile(), JSON.stringify({ port: PORT, token, pid: process.pid }));
  });
  wss.on('connection', (ws) => {
    let authed = false;
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!authed) {
        if (m.op === 'auth' && m.token === token) {
          authed = true;
          clients.add(ws);
          ws.send(JSON.stringify({ op: 'state', state: getState() }));
        } else ws.close();
        return;
      }
      const h = handlers[m.op];
      if (h) h(m);
    });
    ws.on('close', () => clients.delete(ws));
  });
  wss.on('error', () => {});
  return {
    push() {
      const msg = JSON.stringify({ op: 'state', state: getState() });
      for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
    },
  };
}

// ---------- lado da janela ----------
class LocalClient extends EventEmitter {
  constructor() {
    super();
    this.ws = null;
    this.state = null;
    this.connected = false;
  }

  static serviceInstalled() {
    return process.platform === 'win32' && fs.existsSync(infoFile());
  }

  start() {
    let info;
    try { info = JSON.parse(fs.readFileSync(infoFile(), 'utf8')); } catch { info = null; }
    if (!info) { setTimeout(() => this.start(), 3000); return; }
    const ws = new WebSocket(`ws://127.0.0.1:${info.port}`);
    this.ws = ws;
    ws.on('open', () => ws.send(JSON.stringify({ op: 'auth', token: info.token })));
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.op === 'state') {
        this.state = m.state;
        this.connected = true;
        this.emit('state', m.state);
      }
    });
    ws.on('close', () => {
      this.connected = false;
      this.emit('state', this.state);
      setTimeout(() => this.start(), 2000);
    });
    ws.on('error', () => {});
  }

  send(op, extra) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ op, ...extra }));
  }
}

module.exports = { serve, LocalClient, dataDir };
