// Lado do computador acessado: senha, pedidos de conexão, captura, mouse/teclado e arquivos.
// Usado pelo host do serviço (SYSTEM) e, sem serviço, pela própria janela do app.
const { ipcMain, desktopCapturer, screen } = require('electron');
const crypto = require('crypto');
const os = require('os');
const fs = require('fs');
const agent = require('./agent');
const files = require('./files');
const clip = require('./clipboard');

const PASS_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
function newTempPassword() {
  let p = '';
  for (let i = 0; i < 6; i++) p += PASS_CHARS[crypto.randomInt(PASS_CHARS.length)];
  return p;
}
function hashPass(pass, salt) {
  return crypto.scryptSync(String(pass), salt, 32).toString('hex');
}

module.exports = function createHostCore({ store, conn, hostContents, systemMode, onChange }) {
  const data = store.data;
  if (!data.key) { data.key = crypto.randomBytes(24).toString('hex'); store.save(); }
  let tempPassword = newTempPassword();
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  const sessions = new Map(); // sid -> { viewerId, label }
  let failures = [];
  let desktopName = 'Default';

  const send = (ch, payload) => {
    const wc = hostContents();
    if (wc && !wc.isDestroyed()) wc.send(ch, payload);
  };

  agent.on('frame', (buf) => send('frame', buf));
  agent.on('tiles', (buf) => send('tiles', buf));
  agent.on('desktop', (name) => { desktopName = name; send('desktop', name); });

  function checkPassword(pass) {
    if (!pass) return false;
    const a = Buffer.from(String(pass));
    const b = Buffer.from(tempPassword);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    if (data.perm && hashPass(pass, data.perm.salt) === data.perm.hash) return true;
    return false;
  }

  function onWelcome(m) {
    if (m.id && data.id !== m.id) { data.id = m.id; store.save(); }
    if (Array.isArray(m.ice)) iceServers = m.ice;
    onChange();
  }

  // devolve true se a mensagem era para o lado acessado
  function onSignal(from, msg) {
    const sid = String(msg.sid || '');
    if (!sid) return false;
    if (msg.k === 'req') {
      const now = Date.now();
      failures = failures.filter((t) => now - t < 60000);
      if (failures.length >= 5) {
        conn.send({ t: 'signal', to: from, data: { sid, k: 'deny', reason: 'locked' } });
        return true;
      }
      if (!checkPassword(msg.password)) {
        failures.push(now);
        conn.send({ t: 'signal', to: from, data: { sid, k: 'deny', reason: 'password' } });
        return true;
      }
      sessions.set(sid, { viewerId: from, label: String(msg.label || from).slice(0, 20) });
      send('host-start', { sid, viewerId: from, iceServers, useAgent: agent.canCapture });
      onChange();
      return true;
    }
    const s = sessions.get(sid);
    if (s && s.viewerId === from) {
      if (msg.k === 'bye') end(sid);
      else send('host-signal', msg);
      return true;
    }
    return false;
  }

  function end(sid) {
    if (!sessions.has(sid)) return;
    sessions.delete(sid);
    send('host-stop', { sid });
    if (sessions.size === 0) {
      agent.releaseAll();
      agent.stopCapture();
      files.closeAll();
    }
    onChange();
  }

  function disconnect(sid) {
    const s = sessions.get(sid);
    if (s) conn.send({ t: 'signal', to: s.viewerId, data: { sid, k: 'bye' } });
    end(sid);
  }

  function setPerm(pass) {
    if (pass) {
      const salt = crypto.randomBytes(16).toString('hex');
      data.perm = { salt, hash: hashPass(pass, salt) };
    } else {
      delete data.perm;
    }
    store.save();
    onChange();
  }

  function refreshPassword() {
    tempPassword = newTempPassword();
    onChange();
  }

  function state() {
    return {
      id: data.id || '',
      password: tempPassword,
      hasPerm: !!data.perm,
      hostSessions: [...sessions.entries()].map(([sid, s]) => ({ sid, viewerId: s.viewerId, label: s.label })),
    };
  }

  // ---------- IPC com a página que faz o WebRTC do lado acessado ----------
  ipcMain.handle('screen-source', async () => {
    const display = screen.getPrimaryDisplay();
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const src = sources.find((x) => String(x.display_id) === String(display.id)) || sources[0];
    if (!src) return null;
    return { id: src.id, width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
  });
  ipcMain.handle('host-info', async () => ({ name: os.hostname() }));
  ipcMain.on('host-send', (_e, viewerId, msg) => {
    if (msg && sessions.has(msg.sid)) conn.send({ t: 'signal', to: viewerId, data: msg });
  });
  ipcMain.on('host-ended', (_e, sid) => end(sid));
  let inputCount = 0;
  ipcMain.on('input', (_e, sid, evt) => {
    if (!sessions.has(sid)) return;
    if (inputCount++ < 3) agent.emit('log', `entrada recebida: ${JSON.stringify(evt)}`);
    agent.handle(evt);
  });
  ipcMain.on('capture-start', (_e, fps, quality) => { agent.startCapture(fps, quality); agent.refresh(); });

  // copiar e colar: o que este lado colocou na área de transferência por último,
  // para não devolver ao outro computador o que veio dele
  let ownSeq = -1;
  let ownText = null;
  async function clipOp(op) {
    switch (op.op) {
      case 'clip-begin':
        return { batch: clip.newBatch(systemMode) };
      case 'clip-files': {
        const paths = (op.roots || []).map((r) => clip.batchPath(systemMode, op.batch, r));
        for (const it of op.dirs || []) fs.mkdirSync(clip.batchPath(systemMode, op.batch, it), { recursive: true });
        ownSeq = await clip.writeFiles(paths);
        ownText = null;
        return { ok: true };
      }
      case 'clip-text':
        ownSeq = await clip.writeText(op.text || '');
        ownText = String(op.text || '');
        return { ok: true };
      case 'clip-get': {
        const r = await clip.read();
        if (r.seq === ownSeq) return { kind: 'none', seq: r.seq };
        if (r.files) return { kind: 'files', seq: r.seq, ...clip.walk(r.files) };
        if (r.text && r.text !== ownText) return { kind: 'text', seq: r.seq, text: r.text };
        return { kind: 'none', seq: r.seq, raw: r.raw };
      }
    }
    return { error: 'operação desconhecida' };
  }

  ipcMain.handle('file-op', async (_e, sid, op) => {
    if (!sessions.has(sid)) return { error: 'Sessão encerrada' };
    try {
      switch (op.op) {
        case 'list': return files.list(op.path, systemMode);
        case 'get': return files.openRead(op.rid, op.path);
        case 'read': return files.readChunk(op.rid);
        case 'get-cancel': files.closeRead(op.rid); return true;
        case 'put-start':
          if (op.batch) return { path: files.openWriteAt(op.rid, clip.batchPath(systemMode, op.batch, op.rel)) };
          return { path: files.openWrite(op.rid, op.dir, op.name, systemMode) };
        case 'clip-begin': case 'clip-files': case 'clip-text': case 'clip-get':
          return await clipOp(op);
        case 'put-chunk': return files.writeChunk(op.rid, op.data);
        case 'put-end': return { path: files.closeWrite(op.rid, !!op.abort) };
        default: return { error: 'operação desconhecida' };
      }
    } catch (err) {
      return { error: err.code === 'EACCES' || err.code === 'EPERM' ? 'Sem permissão para essa pasta' : err.code === 'ENOENT' ? 'Não encontrado' : String(err.message || err) };
    }
  });

  return {
    onWelcome, onSignal, end, disconnect, setPerm, refreshPassword, state,
    helloMsg: () => ({ t: 'hello', id: data.id, key: data.key, name: os.hostname() }),
    get desktop() { return desktopName; },
  };
};
