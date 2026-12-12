// Conexão com o servidor do E-System (WebSocket), com reconexão automática
const { EventEmitter } = require('events');
const WebSocket = require('ws');

class ServerConn extends EventEmitter {
  constructor({ url, hello }) {
    super();
    this.urlFn = url;
    this.helloFn = hello;
    this.ws = null;
    this.status = 'offline';
    this.retryDelay = 1000;
  }

  setStatus(s) {
    this.status = s;
    this.emit('status', s);
  }

  start() {
    const url = this.urlFn();
    if (!url) { this.setStatus('noserver'); return; }
    this.setStatus('connecting');
    let ws;
    try {
      ws = new WebSocket(url, { handshakeTimeout: 8000 });
    } catch {
      this.retry();
      return;
    }
    this.ws = ws;
    ws.on('open', () => {
      this.retryDelay = 1000;
      ws.send(JSON.stringify(this.helloFn()));
    });
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.t === 'welcome') this.setStatus('ready');
      this.emit('message', m);
    });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.setStatus('offline');
      this.retry();
    });
    ws.on('error', () => {});
  }

  retry() {
    this.ws = null;
    setTimeout(() => this.start(), this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, 15000);
  }

  send(msg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }
}

module.exports = ServerConn;

module.exports.normalizeUrl = function normalizeUrl(s) {
  s = String(s || '').trim();
  if (!s) return '';
  if (!/^wss?:\/\//.test(s)) s = 'ws://' + s;
  if (!/:\d+(\/|$)/.test(s.replace(/^wss?:\/\//, ''))) s += ':21200';
  return s;
};
