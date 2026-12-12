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
      // mantém a conexão viva (a Cloudflare responde sozinha) e percebe quedas
      this.lastPong = Date.now();
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastPong > 75000) { ws.terminate(); return; }
        if (ws.readyState === WebSocket.OPEN) ws.send('{"t":"ping"}');
      }, 25000);
    });
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      this.lastPong = Date.now();
      if (m.t === 'pong') return;
      if (m.t === 'welcome') this.setStatus('ready');
      this.emit('message', m);
    });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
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

// "1.2.3.4" -> ws://1.2.3.4:21200 (servidor próprio); "algo.workers.dev" -> wss://algo.workers.dev
module.exports.normalizeUrl = function normalizeUrl(s) {
  s = String(s || '').trim().replace(/^https:\/\//, 'wss://').replace(/^http:\/\//, 'ws://');
  if (!s) return '';
  if (/^wss?:\/\//.test(s)) return s;
  const host = s.split('/')[0];
  const isIp = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(host) || /^localhost(:\d+)?$/.test(host);
  if (isIp) return 'ws://' + (/:\d+$/.test(host) ? s : s.replace(host, host + ':21200'));
  return 'wss://' + s;
};
