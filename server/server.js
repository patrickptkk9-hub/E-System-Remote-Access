// E-System Remote Access - servidor de conexão
// Guarda quem está online por ID, repassa as mensagens de conexão (WebRTC)
// entre os computadores e mantém as contas do botão "Entrar".
// A imagem da tela e o controle vão direto entre os computadores (ou pelo TURN).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 21200);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ALLOW_SIGNUP = process.env.ALLOW_SIGNUP !== 'false';

const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
if (process.env.TURN_URL) {
  iceServers.push({
    urls: process.env.TURN_URL.split(',').map((s) => s.trim()),
    username: process.env.TURN_USER || '',
    credential: process.env.TURN_PASS || '',
  });
}

fs.mkdirSync(DATA_DIR, { recursive: true });
function load(name, def) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8')); } catch { return def; }
}
const pendingSaves = {};
function save(name, obj) {
  clearTimeout(pendingSaves[name]);
  pendingSaves[name] = setTimeout(() => {
    const file = path.join(DATA_DIR, name);
    fs.writeFileSync(file + '.tmp', JSON.stringify(obj, null, 1));
    fs.renameSync(file + '.tmp', file);
  }, 300);
}

const ids = load('ids.json', {});        // id -> chave do computador
const users = load('users.json', {});    // usuário -> { salt, hash, history, tokens }
const online = new Map();                // id -> ws

function newId() {
  for (;;) {
    const id = String(crypto.randomInt(100000000, 1000000000));
    if (!ids[id]) return id;
  }
}
function hashPass(pass, salt) {
  return crypto.scryptSync(String(pass), salt, 32).toString('hex');
}
function userByToken(token) {
  if (!token) return null;
  for (const [name, u] of Object.entries(users)) {
    if ((u.tokens || []).includes(token)) return name;
  }
  return null;
}
function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(`E-System Remote Access - servidor ok (${online.size} online)\n`);
});
const wss = new WebSocketServer({ server: httpServer, maxPayload: 256 * 1024 });

wss.on('connection', (ws, req) => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.t !== 'string') return;

    switch (m.t) {
      case 'ping':
        send(ws, { t: 'pong' });
        break;

      case 'hello': {
        const key = String(m.key || '').slice(0, 100);
        if (key.length < 16) return;
        if (m.viewer) {
          // janela do app quando o serviço do Windows é quem atende os acessos:
          // recebe um ID temporário só para conectar em outros computadores
          let vid;
          do { vid = 'v' + crypto.randomBytes(6).toString('hex'); } while (online.has(vid));
          ws.peerId = vid;
          online.set(vid, ws);
          send(ws, { t: 'welcome', id: vid, ice: iceServers, signup: ALLOW_SIGNUP });
          break;
        }
        let id = /^\d{9}$/.test(m.id || '') ? m.id : null;
        if (id && ids[id] && ids[id] !== key) id = null;
        if (!id) id = newId();
        if (ids[id] !== key) { ids[id] = key; save('ids.json', ids); }
        const old = online.get(id);
        if (old && old !== ws) old.close(4000, 'replaced');
        ws.peerId = id;
        online.set(id, ws);
        send(ws, { t: 'welcome', id, ice: iceServers, signup: ALLOW_SIGNUP });
        break;
      }

      case 'query': {
        const map = {};
        for (const id of (Array.isArray(m.ids) ? m.ids : []).slice(0, 500)) {
          map[id] = online.has(String(id));
        }
        send(ws, { t: 'online', map });
        break;
      }

      case 'signal': {
        if (!ws.peerId) return;
        const target = online.get(String(m.to));
        if (!target) {
          send(ws, { t: 'signal-fail', to: m.to, sid: m.data && m.data.sid, reason: 'offline' });
          return;
        }
        send(target, { t: 'signal', from: ws.peerId, data: m.data });
        break;
      }

      case 'login': {
        const user = String(m.user || '').trim().toLowerCase().slice(0, 60);
        const pass = String(m.pass || '');
        if (!user || pass.length < 4) {
          send(ws, { t: 'login-fail', msg: 'Usuário ou senha inválidos (senha com 4 ou mais caracteres).' });
          return;
        }
        let u = users[user];
        if (m.create) {
          if (!ALLOW_SIGNUP) { send(ws, { t: 'login-fail', msg: 'Criação de contas desativada no servidor.' }); return; }
          if (u) { send(ws, { t: 'login-fail', msg: 'Esse usuário já existe.' }); return; }
          const salt = crypto.randomBytes(16).toString('hex');
          u = users[user] = { salt, hash: hashPass(pass, salt), history: [], tokens: [] };
        } else if (!u || hashPass(pass, u.salt) !== u.hash) {
          send(ws, { t: 'login-fail', msg: 'Usuário ou senha incorretos.' });
          return;
        }
        const token = crypto.randomBytes(24).toString('hex');
        u.tokens = [...(u.tokens || []), token].slice(-20);
        save('users.json', users);
        send(ws, { t: 'login-ok', user, token, history: u.history || [] });
        break;
      }

      case 'resume': {
        const user = userByToken(m.token);
        if (!user) { send(ws, { t: 'logged-out' }); return; }
        send(ws, { t: 'login-ok', user, token: m.token, history: users[user].history || [] });
        break;
      }

      case 'history-save': {
        const user = userByToken(m.token);
        if (!user || !Array.isArray(m.history)) return;
        users[user].history = m.history.slice(0, 200).map((h) => ({
          id: String(h.id || '').slice(0, 9),
          name: String(h.name || '').slice(0, 80),
          kind: h.kind === 'laptop' ? 'laptop' : 'desktop',
          renamed: !!h.renamed,
          last: Number(h.last) || 0,
        }));
        save('users.json', users);
        break;
      }

      case 'logout': {
        const user = userByToken(m.token);
        if (user) {
          users[user].tokens = users[user].tokens.filter((t) => t !== m.token);
          save('users.json', users);
        }
        break;
      }
    }
  });

  ws.on('close', () => {
    if (ws.peerId && online.get(ws.peerId) === ws) online.delete(ws.peerId);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 25000);

function flushAndExit() {
  for (const t of Object.values(pendingSaves)) clearTimeout(t);
  fs.writeFileSync(path.join(DATA_DIR, 'ids.json'), JSON.stringify(ids, null, 1));
  fs.writeFileSync(path.join(DATA_DIR, 'users.json'), JSON.stringify(users, null, 1));
  process.exit(0);
}
process.on('SIGTERM', flushAndExit);
process.on('SIGINT', flushAndExit);

httpServer.listen(PORT, () => {
  console.log(`E-System servidor na porta ${PORT}`);
});
