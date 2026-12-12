// E-System Remote Access - servidor de conexão na Cloudflare (Workers + Durable Objects).
// Mesmo protocolo do server/server.js: registro de ID, repasse da conexão (WebRTC),
// status online e contas do botão "Entrar". Um único Durable Object guarda todas as
// conexões e usa a hibernação de WebSocket: parado, não gasta nada.
import { DurableObject } from 'cloudflare:workers';

const enc = new TextEncoder();

function randomDigits(n) {
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  let s = String(1 + (a[0] % 9));
  for (let i = 1; i < n; i++) s += String(a[i] % 10);
  return s;
}
function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function hashPass(pass, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(pass)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class Hub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    // o app manda {"t":"ping"} de tempos em tempos; a Cloudflare responde sem acordar o objeto
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  peerOf(ws) {
    const a = ws.deserializeAttachment();
    return a && a.peerId;
  }

  findPeer(id) {
    for (const ws of this.ctx.getWebSockets()) {
      if (this.peerOf(ws) === id) return ws;
    }
    return null;
  }

  onlineSet() {
    const set = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const id = this.peerOf(ws);
      if (id) set.add(id);
    }
    return set;
  }

  send(ws, msg) {
    try { ws.send(JSON.stringify(msg)); } catch {}
  }

  async iceServers() {
    const list = [{ urls: 'stun:stun.cloudflare.com:3478' }];
    if (!this.env.TURN_KEY_ID || !this.env.TURN_KEY_TOKEN) return list;
    const now = Date.now();
    if (this.turnCache && this.turnCache.until > now) return list.concat(this.turnCache.servers);
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${this.env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.env.TURN_KEY_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 }),
      });
      if (!r.ok) return list;
      const data = await r.json();
      const servers = (data.iceServers || []).filter((s) => s.username);
      this.turnCache = { servers, until: now + 12 * 3600 * 1000 };
      return list.concat(servers);
    } catch {
      return list;
    }
  }

  async userByToken(token) {
    if (!token) return null;
    const user = await this.ctx.storage.get('token:' + token);
    return user || null;
  }

  async webSocketMessage(ws, raw) {
    let m;
    try { m = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw)); } catch { return; }
    if (!m || typeof m.t !== 'string') return;
    const storage = this.ctx.storage;
    const signup = this.env.ALLOW_SIGNUP !== 'false';

    switch (m.t) {
      case 'hello': {
        const key = String(m.key || '').slice(0, 100);
        if (key.length < 16) return;
        if (m.viewer) {
          const online = this.onlineSet();
          let vid;
          do { vid = 'v' + randomHex(6); } while (online.has(vid));
          ws.serializeAttachment({ peerId: vid });
          this.send(ws, { t: 'welcome', id: vid, ice: await this.iceServers(), signup });
          break;
        }
        let id = /^\d{9}$/.test(m.id || '') ? m.id : null;
        if (id) {
          const owner = await storage.get('id:' + id);
          if (owner && owner !== key) id = null;
        }
        if (!id) {
          for (;;) {
            id = randomDigits(9);
            if (!(await storage.get('id:' + id))) break;
          }
        }
        await storage.put('id:' + id, key);
        const old = this.findPeer(id);
        if (old && old !== ws) {
          old.serializeAttachment({});
          try { old.close(4000, 'replaced'); } catch {}
        }
        ws.serializeAttachment({ peerId: id });
        this.send(ws, { t: 'welcome', id, ice: await this.iceServers(), signup });
        break;
      }

      case 'query': {
        const online = this.onlineSet();
        const map = {};
        for (const id of (Array.isArray(m.ids) ? m.ids : []).slice(0, 500)) map[id] = online.has(String(id));
        this.send(ws, { t: 'online', map });
        break;
      }

      case 'signal': {
        const from = this.peerOf(ws);
        if (!from) return;
        const target = this.findPeer(String(m.to));
        if (!target) {
          this.send(ws, { t: 'signal-fail', to: m.to, sid: m.data && m.data.sid, reason: 'offline' });
          return;
        }
        this.send(target, { t: 'signal', from, data: m.data });
        break;
      }

      case 'login': {
        const user = String(m.user || '').trim().toLowerCase().slice(0, 60);
        const pass = String(m.pass || '');
        if (!user || pass.length < 4) {
          this.send(ws, { t: 'login-fail', msg: 'Usuário ou senha inválidos (senha com 4 ou mais caracteres).' });
          return;
        }
        let u = await storage.get('user:' + user);
        if (m.create) {
          if (!signup) { this.send(ws, { t: 'login-fail', msg: 'Criação de contas desativada no servidor.' }); return; }
          if (u) { this.send(ws, { t: 'login-fail', msg: 'Esse usuário já existe.' }); return; }
          const salt = randomHex(16);
          u = { salt, hash: await hashPass(pass, salt), history: [], tokens: [] };
        } else if (!u || (await hashPass(pass, u.salt)) !== u.hash) {
          this.send(ws, { t: 'login-fail', msg: 'Usuário ou senha incorretos.' });
          return;
        }
        const token = randomHex(24);
        const tokens = [...(u.tokens || []), token];
        while (tokens.length > 20) await storage.delete('token:' + tokens.shift());
        u.tokens = tokens;
        await storage.put('user:' + user, u);
        await storage.put('token:' + token, user);
        this.send(ws, { t: 'login-ok', user, token, history: u.history || [] });
        break;
      }

      case 'resume': {
        const user = await this.userByToken(m.token);
        const u = user && (await storage.get('user:' + user));
        if (!u) { this.send(ws, { t: 'logged-out' }); return; }
        this.send(ws, { t: 'login-ok', user, token: m.token, history: u.history || [] });
        break;
      }

      case 'history-save': {
        const user = await this.userByToken(m.token);
        if (!user || !Array.isArray(m.history)) return;
        const u = await storage.get('user:' + user);
        if (!u) return;
        u.history = m.history.slice(0, 200).map((h) => ({
          id: String(h.id || '').slice(0, 9),
          name: String(h.name || '').slice(0, 80),
          kind: h.kind === 'laptop' ? 'laptop' : 'desktop',
          renamed: !!h.renamed,
          last: Number(h.last) || 0,
        }));
        await storage.put('user:' + user, u);
        break;
      }

      case 'logout': {
        const user = await this.userByToken(m.token);
        if (!user) return;
        const u = await storage.get('user:' + user);
        if (u) {
          u.tokens = (u.tokens || []).filter((t) => t !== m.token);
          await storage.put('user:' + user, u);
        }
        await storage.delete('token:' + m.token);
        break;
      }
    }
  }

  async webSocketClose(ws, code) {
    ws.serializeAttachment({});
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch {}
  }

  async webSocketError(ws) {
    ws.serializeAttachment({});
  }

  async count() {
    return this.onlineSet().size;
  }
}

export default {
  async fetch(request, env) {
    const hub = env.HUB.get(env.HUB.idFromName('main'));
    if (request.headers.get('Upgrade') === 'websocket') return hub.fetch(request);
    const n = await hub.count();
    return new Response(`E-System Remote Access - servidor ok (${n} online)\n`, {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  },
};
