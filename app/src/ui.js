// Janela do app (usuário): tela inicial, histórico, conta e janelas de acesso.
// Com o serviço do Windows instalado, o ID/senha vêm do host do serviço (SYSTEM).
// Sem o serviço, este mesmo processo também faz o papel de computador acessado.
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const createStore = require('./store');
const ServerConn = require('./server-conn');
const createHostCore = require('./host-core');
const agent = require('./agent');
const { LocalClient } = require('./local-api');
const { serverAddress } = require('./config');
const clip = require('./clipboard');

const APP_NAME = 'E-System Remote Access';
const SOURCE_URL = 'https://github.com/patrickptkk9-hub/E-System-Remote-Access';
const ICON = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

module.exports = function startUi() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  const store = createStore(path.join(app.getPath('userData'), 'esystem.json'));
  const data = store.data;
  if (!data.key) data.key = crypto.randomBytes(24).toString('hex');
  if (!data.history) data.history = [];
  if (!data.theme) data.theme = 'dark';
  if (!data.viewStyle) data.viewStyle = 'original';
  if (!data.saved) data.saved = {};
  store.save();

  const serviceMode = LocalClient.serviceInstalled();
  const local = serviceMode ? new LocalClient() : null;

  let mainWin = null;
  let tray = null;
  let quitting = false;
  const startHidden = process.argv.includes('--hidden');
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  let onlineMap = {};
  let account = data.account || null;
  let myViewerId = '';
  const viewerSessions = new Map(); // sid -> { win, hostId }

  // ---------- conexão com o servidor ----------
  const conn = new ServerConn({
    url: () => ServerConn.normalizeUrl(serverAddress(data)),
    hello: () => (serviceMode ? { t: 'hello', viewer: true, key: data.key } : core.helloMsg()),
  });

  const core = serviceMode ? null : createHostCore({
    store,
    conn,
    systemMode: false,
    hostContents: () => (mainWin ? mainWin.webContents : null),
    onChange: () => pushState(),
  });

  // ---------- tema ----------
  const themeColors = {
    dark: { color: '#0a1a33', symbolColor: '#cfe0f7' },
    light: { color: '#e8f0fb', symbolColor: '#1b2b44' },
  };
  const effectiveTheme = () => (data.theme === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : data.theme);
  const overlayFor = (t) => ({ ...themeColors[t], height: 32 });

  // ---------- estado mostrado na tela ----------
  function hostState() {
    if (core) return core.state();
    const s = local.state || {};
    return { id: s.id || '', password: s.password || '', hasPerm: !!s.hasPerm, hostSessions: s.hostSessions || [] };
  }

  function overallStatus() {
    if (!serverAddress(data)) return 'noserver';
    if (serviceMode) {
      if (!local.connected) return 'service-wait';
      return local.state && local.state.status === 'ready' ? 'ready' : (local.state && local.state.status) || 'connecting';
    }
    return conn.status;
  }

  function publicState() {
    return {
      ...hostState(),
      theme: data.theme,
      effectiveTheme: effectiveTheme(),
      viewStyle: data.viewStyle,
      history: data.history.map((h) => ({ ...h, online: !!onlineMap[h.id] })),
      account: account ? { user: account.user } : null,
      status: overallStatus(),
      serviceMode,
    };
  }
  function pushState() {
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('state', publicState());
  }

  // ---------- janelas ----------
  function createMainWindow() {
    mainWin = new BrowserWindow({
      width: 700,
      height: 490,
      minWidth: 620,
      minHeight: 440,
      show: false,
      title: APP_NAME,
      icon: ICON,
      backgroundColor: effectiveTheme() === 'dark' ? '#050f1f' : '#f3f7fd',
      titleBarStyle: 'hidden',
      titleBarOverlay: overlayFor(effectiveTheme()),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
    });
    mainWin.setMenuBarVisibility(false);
    mainWin.loadFile(path.join(__dirname, 'index.html'), { query: { host: core ? '1' : '0' } });
    mainWin.once('ready-to-show', () => { if (!startHidden) mainWin.show(); });
    mainWin.on('close', (e) => {
      if (!quitting) { e.preventDefault(); mainWin.hide(); }
    });
  }

  function showMain() {
    if (!mainWin) return;
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
  }

  function createTray() {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
    tray.setToolTip(APP_NAME);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Abrir', click: showMain },
      { type: 'separator' },
      { label: 'Sair', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', showMain);
  }

  // ---------- mensagens do servidor ----------
  let queryTimer = null;
  function queryOnline() {
    const ids = data.history.map((h) => h.id);
    if (ids.length) conn.send({ t: 'query', ids });
  }

  conn.on('status', pushState);
  conn.on('message', (m) => {
    switch (m.t) {
      case 'welcome':
        myViewerId = m.id;
        if (Array.isArray(m.ice)) iceServers = m.ice;
        if (core) core.onWelcome(m);
        if (account && account.token) conn.send({ t: 'resume', token: account.token });
        queryOnline();
        clearInterval(queryTimer);
        queryTimer = setInterval(queryOnline, 20000);
        pushState();
        break;
      case 'online':
        onlineMap = { ...onlineMap, ...m.map };
        pushState();
        break;
      case 'signal': {
        const msg = m.data || {};
        const v = viewerSessions.get(String(msg.sid || ''));
        if (v && v.hostId === m.from) {
          if (!v.win.isDestroyed()) v.win.webContents.send('signal', msg);
        } else if (core) {
          core.onSignal(m.from, msg);
        }
        break;
      }
      case 'signal-fail': {
        const v = viewerSessions.get(m.sid);
        if (v && !v.win.isDestroyed()) v.win.webContents.send('signal', { k: 'offline' });
        break;
      }
      case 'login-ok':
        account = { user: m.user, token: m.token };
        data.account = account;
        mergeHistory(m.history || []);
        store.save();
        if (pendingLogin) { pendingLogin({ ok: true }); pendingLogin = null; }
        pushState();
        break;
      case 'login-fail':
        if (pendingLogin) { pendingLogin({ ok: false, msg: m.msg }); pendingLogin = null; }
        break;
      case 'logged-out':
        account = null;
        delete data.account;
        store.save();
        pushState();
        break;
    }
  });

  // ---------- histórico ----------
  function syncHistory() {
    if (account && account.token) conn.send({ t: 'history-save', token: account.token, history: data.history });
  }
  function mergeHistory(remote) {
    const byId = new Map();
    for (const h of [...remote, ...data.history]) {
      const cur = byId.get(h.id);
      if (!cur || (h.last || 0) > (cur.last || 0)) byId.set(h.id, { ...cur, ...h });
    }
    data.history = [...byId.values()].sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 200);
    syncHistory();
  }
  function touchHistory(id, info) {
    let h = data.history.find((x) => x.id === id);
    if (!h) {
      h = { id, name: '', kind: 'desktop' };
      data.history.unshift(h);
    }
    if (info.name && !h.renamed) h.name = info.name;
    if (info.kind) h.kind = info.kind;
    h.last = Date.now();
    data.history.sort((a, b) => (b.last || 0) - (a.last || 0));
    store.save();
    syncHistory();
    onlineMap[id] = true;
    pushState();
  }

  // ---------- janela de acesso ----------
  const formatId = (id) => String(id).replace(/(\d{3})(?=\d)/g, '$1 ');

  function openSession(hostId) {
    for (const v of viewerSessions.values()) {
      if (v.hostId === hostId && !v.win.isDestroyed()) { v.win.focus(); return; }
    }
    const sid = crypto.randomBytes(8).toString('hex');
    const h = data.history.find((x) => x.id === hostId);
    const win = new BrowserWindow({
      width: 1280,
      height: 800,
      minWidth: 480,
      minHeight: 320,
      title: `${h && h.name ? h.name : formatId(hostId)} - ${APP_NAME}`,
      icon: ICON,
      backgroundColor: '#050f1f',
      autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
    });
    viewerSessions.set(sid, { win, hostId });
    win.loadFile(path.join(__dirname, 'session.html'));
    win.on('closed', () => {
      conn.send({ t: 'signal', to: hostId, data: { sid, k: 'bye' } });
      viewerSessions.delete(sid);
      for (const [rid, d] of downloads) if (d.sid === sid) closeDownload(rid, true);
    });
  }

  function sessionFor(e) {
    for (const [sid, v] of viewerSessions) if (v.win.webContents === e.sender) return { sid, ...v };
    return null;
  }

  // downloads recebidos do outro computador
  const downloads = new Map(); // rid -> { fd, file, sid }
  function downloadsDir() {
    const dir = path.join(app.getPath('downloads'), 'E-System');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  function uniqueName(dir, name) {
    const safe = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'arquivo';
    const ext = path.extname(safe);
    const stem = safe.slice(0, safe.length - ext.length);
    let candidate = path.join(dir, safe);
    for (let i = 1; fs.existsSync(candidate); i++) candidate = path.join(dir, `${stem} (${i})${ext}`);
    return candidate;
  }
  function closeDownload(rid, abort) {
    const d = downloads.get(rid);
    if (!d) return null;
    try { fs.closeSync(d.fd); } catch {}
    downloads.delete(rid);
    if (abort) { try { fs.unlinkSync(d.file); } catch {} return null; }
    return d.file;
  }

  // ---------- IPC ----------
  let pendingLogin = null;

  ipcMain.handle('state', () => publicState());
  ipcMain.on('refresh-password', () => (core ? core.refreshPassword() : local.send('refresh-password')));
  ipcMain.handle('set-perm-password', (_e, pass) => {
    if (core) core.setPerm(pass || null);
    else local.send('set-perm', { password: pass || null });
    return true;
  });
  ipcMain.on('host-disconnect', (_e, sid) => (core ? core.disconnect(sid) : local.send('disconnect', { sid })));

  ipcMain.on('set-theme', (_e, theme) => {
    if (!['dark', 'light', 'system'].includes(theme)) return;
    data.theme = theme;
    store.save();
    applyTheme();
  });
  function applyTheme() {
    if (mainWin && process.platform !== 'darwin') {
      try { mainWin.setTitleBarOverlay(overlayFor(effectiveTheme())); } catch {}
    }
    pushState();
  }
  nativeTheme.on('updated', () => { if (data.theme === 'system') applyTheme(); });

  ipcMain.on('set-view-style', (_e, v) => {
    if (!['original', 'fit'].includes(v)) return;
    data.viewStyle = v;
    store.save();
    pushState();
    for (const s of viewerSessions.values()) if (!s.win.isDestroyed()) s.win.webContents.send('view-style', v);
  });
  ipcMain.on('connect', (_e, id) => {
    id = String(id || '').replace(/\D/g, '');
    if (id.length === 9) openSession(id);
  });
  ipcMain.on('history-rename', (_e, id, name) => {
    const h = data.history.find((x) => x.id === id);
    if (!h) return;
    h.name = String(name || '').slice(0, 80);
    h.renamed = !!h.name;
    store.save(); syncHistory(); pushState();
  });
  ipcMain.on('history-kind', (_e, id, kind) => {
    const h = data.history.find((x) => x.id === id);
    if (!h) return;
    h.kind = kind === 'laptop' ? 'laptop' : 'desktop';
    store.save(); syncHistory(); pushState();
  });
  ipcMain.on('history-remove', (_e, id) => {
    data.history = data.history.filter((x) => x.id !== id);
    delete data.saved[id];
    store.save(); syncHistory(); pushState();
  });
  ipcMain.handle('login', (_e, user, pass, create) => new Promise((resolve) => {
    if (!conn.send({ t: 'login', user, pass, create: !!create })) {
      resolve({ ok: false, msg: 'Sem conexão com o servidor.' });
      return;
    }
    pendingLogin = resolve;
    setTimeout(() => { if (pendingLogin === resolve) { pendingLogin = null; resolve({ ok: false, msg: 'O servidor não respondeu.' }); } }, 10000);
  }));
  ipcMain.on('logout', () => {
    if (account) conn.send({ t: 'logout', token: account.token });
    account = null;
    delete data.account;
    store.save();
    pushState();
  });
  ipcMain.on('open-source', () => shell.openExternal(SOURCE_URL));

  ipcMain.handle('session-info', (e) => {
    const s = sessionFor(e);
    if (!s) return null;
    const h = data.history.find((x) => x.id === s.hostId);
    return {
      sid: s.sid,
      hostId: s.hostId,
      name: h && h.name ? h.name : '',
      savedPassword: data.saved[s.hostId] || '',
      viewStyle: data.viewStyle,
      iceServers,
    };
  });
  ipcMain.on('session-send', (e, msg) => {
    const s = sessionFor(e);
    if (!s) return;
    const label = hostState().id || myViewerId;
    if (!conn.send({ t: 'signal', to: s.hostId, data: { ...msg, sid: s.sid, label } })) {
      e.sender.send('signal', { k: 'noserver' });
    }
  });
  ipcMain.on('session-connected', (e, info) => {
    const s = sessionFor(e);
    if (!s) return;
    if (info.remember && info.password) data.saved[s.hostId] = info.password;
    else if (info.remember === false) delete data.saved[s.hostId];
    touchHistory(s.hostId, { name: info.name, kind: info.kind });
    const h = data.history.find((x) => x.id === s.hostId);
    s.win.setTitle(`${h && h.name ? h.name : formatId(s.hostId)} - ${APP_NAME}`);
  });
  ipcMain.on('session-forget-password', (e) => {
    const s = sessionFor(e);
    if (s && data.saved[s.hostId]) { delete data.saved[s.hostId]; store.save(); }
  });
  ipcMain.handle('dl-start', (e, rid, name) => {
    const s = sessionFor(e);
    if (!s) return null;
    const file = uniqueName(downloadsDir(), name);
    downloads.set(rid, { fd: fs.openSync(file, 'w'), file, sid: s.sid });
    return file;
  });
  ipcMain.handle('dl-chunk', (_e, rid, chunk) => {
    const d = downloads.get(rid);
    if (!d) return false;
    fs.writeSync(d.fd, Buffer.from(chunk));
    return true;
  });
  ipcMain.handle('dl-end', (_e, rid, abort) => closeDownload(rid, !!abort));
  ipcMain.on('show-file', (_e, p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); });

  // copiar e colar com o outro computador (lado de quem acessa)
  let clipAllowed = new Set();
  ipcMain.handle('clip-local', async (e) => {
    if (!sessionFor(e)) return { kind: 'none' };
    try {
      const r = await clip.read();
      if (r.files) {
        const w = clip.walk(r.files);
        clipAllowed = new Set(w.items.filter((i) => !i.dir).map((i) => i.abs));
        return { kind: 'files', seq: r.seq, ...w };
      }
      if (r.text) return { kind: 'text', seq: r.seq, text: r.text };
      return { kind: 'none', seq: r.seq };
    } catch (err) {
      return { kind: 'none', error: String(err.message || err) };
    }
  });
  ipcMain.handle('clip-seq', async (e) => {
    if (!sessionFor(e)) return 0;
    try { return (await clip.read()).seq; } catch { return 0; }
  });
  ipcMain.handle('clip-read', (e, abs, offset, length) => {
    if (!sessionFor(e) || !clipAllowed.has(abs)) return null;
    const fd = fs.openSync(abs, 'r');
    try {
      const buf = Buffer.alloc(Math.max(0, Math.min(Number(length) || 0, 1024 * 1024)));
      const n = fs.readSync(fd, buf, 0, buf.length, Number(offset) || 0);
      return buf.subarray(0, n);
    } finally { fs.closeSync(fd); }
  });
  ipcMain.handle('clip-batch', (e) => (sessionFor(e) ? clip.newBatch(false) : null));
  ipcMain.handle('clip-dl-start', (e, rid, batch, rel) => {
    const s = sessionFor(e);
    if (!s) return null;
    const file = clip.batchPath(false, batch, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    downloads.set(rid, { fd: fs.openSync(file, 'w'), file, sid: s.sid });
    return file;
  });
  ipcMain.handle('clip-set-files', async (e, batch, roots, dirs) => {
    if (!sessionFor(e)) return { error: 'Sessão encerrada' };
    try {
      for (const d of dirs || []) fs.mkdirSync(clip.batchPath(false, batch, d), { recursive: true });
      return { seq: await clip.writeFiles((roots || []).map((r) => clip.batchPath(false, batch, r))) };
    } catch (err) { return { error: String(err.message || err) }; }
  });
  ipcMain.handle('clip-set-text', async (e, text) => {
    if (!sessionFor(e)) return { error: 'Sessão encerrada' };
    try { return { seq: await clip.writeText(text) }; } catch (err) { return { error: String(err.message || err) }; }
  });

  // ---------- início ----------
  app.on('second-instance', showMain);
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {});

  app.whenReady().then(() => {
    if (app.isPackaged && process.platform === 'win32' && !data.autostartSet) {
      app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
      data.autostartSet = true;
      store.save();
    }
    if (core) agent.start();
    if (local) {
      local.on('state', pushState);
      local.start();
    }
    createMainWindow();
    createTray();
    conn.start();
  });
};
