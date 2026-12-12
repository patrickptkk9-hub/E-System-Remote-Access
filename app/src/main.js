const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, shell, desktopCapturer, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const WebSocket = require('ws');
const input = require('./input');

const APP_NAME = 'E-System Remote Access';
const SOURCE_URL = 'https://github.com/patrickptkk9-hub/E-System-Remote-Access';
const ICON = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

app.setName(APP_NAME);
if (process.env.ESYSTEM_PROFILE) app.setPath('userData', process.env.ESYSTEM_PROFILE);
if (process.platform === 'win32') app.setAppUserModelId('com.esystem.remoteaccess');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// ---------- configuração guardada no computador ----------
const userDir = app.getPath('userData');
const storeFile = path.join(userDir, 'esystem.json');
let store = {};
try { store = JSON.parse(fs.readFileSync(storeFile, 'utf8')); } catch { store = {}; }
function saveStore() {
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(storeFile, JSON.stringify(store, null, 1));
}
if (!store.key) store.key = crypto.randomBytes(24).toString('hex');
if (!store.history) store.history = [];
if (!store.theme) store.theme = 'dark';
if (!store.viewStyle) store.viewStyle = 'original';
if (!store.saved) store.saved = {};

function builtInServer() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
    return cfg.server || '';
  } catch { return ''; }
}
function serverUrl() {
  let s = (process.env.ESYSTEM_SERVER || store.server || builtInServer() || '').trim();
  if (!s) return '';
  if (!/^wss?:\/\//.test(s)) s = 'ws://' + s;
  if (!/:\d+(\/|$)/.test(s.replace(/^wss?:\/\//, ''))) s += ':21200';
  return s;
}

const PASS_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
function newTempPassword() {
  let p = '';
  for (let i = 0; i < 6; i++) p += PASS_CHARS[crypto.randomInt(PASS_CHARS.length)];
  return p;
}
let tempPassword = newTempPassword();

function hashPass(pass, salt) {
  return crypto.scryptSync(String(pass), salt, 32).toString('hex');
}
function checkPassword(pass) {
  if (!pass) return false;
  const a = Buffer.from(String(pass));
  const b = Buffer.from(tempPassword);
  if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  if (store.perm && hashPass(pass, store.perm.salt) === store.perm.hash) return true;
  return false;
}

// ---------- janelas ----------
let mainWin = null;
let tray = null;
let quitting = false;
const startHidden = process.argv.includes('--hidden');

const themeColors = {
  dark: { color: '#0a1a33', symbolColor: '#cfe0f7' },
  light: { color: '#e8f0fb', symbolColor: '#1b2b44' },
};
function effectiveTheme() {
  if (store.theme === 'system') {
    return require('electron').nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  }
  return store.theme;
}
function overlayFor(theme) {
  return { ...themeColors[theme], height: 32 };
}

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
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
    },
  });
  mainWin.setMenuBarVisibility(false);
  mainWin.loadFile(path.join(__dirname, 'index.html'));
  mainWin.once('ready-to-show', () => { if (!startHidden) mainWin.show(); });
  mainWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWin.hide();
    }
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

// ---------- estado enviado para a tela ----------
let status = 'offline';
let myId = store.id || '';
let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
let onlineMap = {};
let account = store.account || null;
const hostSessions = new Map();   // sid -> { viewerId }
const viewerSessions = new Map(); // sid -> { win, hostId }

function publicState() {
  return {
    id: myId,
    password: tempPassword,
    hasPerm: !!store.perm,
    theme: store.theme,
    effectiveTheme: effectiveTheme(),
    viewStyle: store.viewStyle,
    history: store.history.map((h) => ({ ...h, online: !!onlineMap[h.id] })),
    account: account ? { user: account.user } : null,
    status,
    serverConfigured: !!serverUrl(),
    hostSessions: [...hostSessions.entries()].map(([sid, s]) => ({ sid, viewerId: s.viewerId })),
  };
}
function pushState() {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('state', publicState());
}

// ---------- conexão com o servidor ----------
let ws = null;
let retryDelay = 1000;
let queryTimer = null;

function sendServer(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
    return true;
  }
  return false;
}

function connectServer() {
  const url = serverUrl();
  if (!url) { status = 'noserver'; pushState(); return; }
  status = 'connecting';
  pushState();
  try {
    ws = new WebSocket(url, { handshakeTimeout: 8000 });
  } catch {
    scheduleReconnect();
    return;
  }
  ws.on('open', () => {
    retryDelay = 1000;
    ws.send(JSON.stringify({ t: 'hello', id: store.id, key: store.key, name: os.hostname() }));
  });
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    onServerMessage(m);
  });
  ws.on('close', () => {
    status = 'offline';
    pushState();
    scheduleReconnect();
  });
  ws.on('error', () => {});
}
function scheduleReconnect() {
  ws = null;
  setTimeout(connectServer, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 15000);
}

function queryOnline() {
  const ids = store.history.map((h) => h.id);
  if (ids.length) sendServer({ t: 'query', ids });
}

function onServerMessage(m) {
  switch (m.t) {
    case 'welcome':
      myId = m.id;
      if (store.id !== m.id) { store.id = m.id; saveStore(); }
      if (Array.isArray(m.ice)) iceServers = m.ice;
      status = 'ready';
      if (account && account.token) sendServer({ t: 'resume', token: account.token });
      queryOnline();
      clearInterval(queryTimer);
      queryTimer = setInterval(queryOnline, 20000);
      pushState();
      break;
    case 'online':
      onlineMap = { ...onlineMap, ...m.map };
      pushState();
      break;
    case 'signal':
      onSignal(m.from, m.data || {});
      break;
    case 'signal-fail': {
      const v = viewerSessions.get(m.sid);
      if (v && !v.win.isDestroyed()) v.win.webContents.send('signal', { k: 'offline' });
      break;
    }
    case 'login-ok':
      account = { user: m.user, token: m.token };
      store.account = account;
      mergeHistory(m.history || []);
      saveStore();
      if (pendingLogin) { pendingLogin({ ok: true }); pendingLogin = null; }
      pushState();
      break;
    case 'login-fail':
      if (pendingLogin) { pendingLogin({ ok: false, msg: m.msg }); pendingLogin = null; }
      break;
    case 'logged-out':
      account = null;
      delete store.account;
      saveStore();
      pushState();
      break;
  }
}

// ---------- histórico ----------
function mergeHistory(remote) {
  const byId = new Map();
  for (const h of [...remote, ...store.history]) {
    const cur = byId.get(h.id);
    if (!cur || (h.last || 0) > (cur.last || 0)) byId.set(h.id, { ...cur, ...h });
  }
  store.history = [...byId.values()].sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 200);
  syncHistory();
}
function syncHistory() {
  if (account && account.token) sendServer({ t: 'history-save', token: account.token, history: store.history });
}
function touchHistory(id, data) {
  let h = store.history.find((x) => x.id === id);
  if (!h) {
    h = { id, name: '', kind: 'desktop' };
    store.history.unshift(h);
  }
  if (data.name && !h.renamed) h.name = data.name;
  if (data.kind) h.kind = data.kind;
  h.last = Date.now();
  store.history.sort((a, b) => (b.last || 0) - (a.last || 0));
  saveStore();
  syncHistory();
  onlineMap[id] = true;
  pushState();
}

// ---------- sinalização (WebRTC) ----------
let failures = [];

function onSignal(from, data) {
  const sid = String(data.sid || '');
  if (!sid) return;

  const v = viewerSessions.get(sid);
  if (v && v.hostId === from) {
    if (!v.win.isDestroyed()) v.win.webContents.send('signal', data);
    return;
  }

  if (data.k === 'req') {
    const now = Date.now();
    failures = failures.filter((t) => now - t < 60000);
    if (failures.length >= 5) {
      sendServer({ t: 'signal', to: from, data: { sid, k: 'deny', reason: 'locked' } });
      return;
    }
    if (!checkPassword(data.password)) {
      failures.push(now);
      sendServer({ t: 'signal', to: from, data: { sid, k: 'deny', reason: 'password' } });
      return;
    }
    hostSessions.set(sid, { viewerId: from });
    mainWin.webContents.send('host-start', { sid, viewerId: from, iceServers });
    pushState();
    return;
  }

  const h = hostSessions.get(sid);
  if (h && h.viewerId === from) {
    if (data.k === 'bye') endHostSession(sid);
    else mainWin.webContents.send('host-signal', data);
  }
}

function endHostSession(sid) {
  if (!hostSessions.has(sid)) return;
  hostSessions.delete(sid);
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('host-stop', { sid });
  if (hostSessions.size === 0) input.releaseAll();
  pushState();
}

// ---------- janela da sessão (quem controla) ----------
function openSession(hostId) {
  for (const v of viewerSessions.values()) {
    if (v.hostId === hostId && !v.win.isDestroyed()) { v.win.focus(); return; }
  }
  const sid = crypto.randomBytes(8).toString('hex');
  const h = store.history.find((x) => x.id === hostId);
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
  win.loadFile(path.join(__dirname, 'session.html'), { query: { sid } });
  win.on('closed', () => {
    sendServer({ t: 'signal', to: hostId, data: { sid, k: 'bye' } });
    viewerSessions.delete(sid);
  });
}

function formatId(id) {
  return String(id).replace(/(\d{3})(?=\d)/g, '$1 ');
}

// ---------- IPC ----------
let pendingLogin = null;

ipcMain.handle('state', () => publicState());

ipcMain.on('refresh-password', () => { tempPassword = newTempPassword(); pushState(); });
ipcMain.handle('set-perm-password', (_e, pass) => {
  if (pass) {
    const salt = crypto.randomBytes(16).toString('hex');
    store.perm = { salt, hash: hashPass(pass, salt) };
  } else {
    delete store.perm;
  }
  saveStore();
  pushState();
  return true;
});
ipcMain.on('set-theme', (_e, theme) => {
  if (!['dark', 'light', 'system'].includes(theme)) return;
  store.theme = theme;
  saveStore();
  applyTheme();
});
function applyTheme() {
  const t = effectiveTheme();
  if (mainWin && process.platform !== 'darwin') {
    try { mainWin.setTitleBarOverlay(overlayFor(t)); } catch {}
  }
  pushState();
}
require('electron').nativeTheme.on('updated', () => { if (store.theme === 'system') applyTheme(); });

ipcMain.on('set-view-style', (_e, v) => {
  if (!['original', 'fit'].includes(v)) return;
  store.viewStyle = v;
  saveStore();
  pushState();
  for (const s of viewerSessions.values()) if (!s.win.isDestroyed()) s.win.webContents.send('view-style', v);
});
ipcMain.on('connect', (_e, id) => {
  id = String(id || '').replace(/\D/g, '');
  if (id.length === 9) openSession(id);
});
ipcMain.on('history-rename', (_e, id, name) => {
  const h = store.history.find((x) => x.id === id);
  if (!h) return;
  h.name = String(name || '').slice(0, 80);
  h.renamed = !!h.name;
  saveStore(); syncHistory(); pushState();
});
ipcMain.on('history-kind', (_e, id, kind) => {
  const h = store.history.find((x) => x.id === id);
  if (!h) return;
  h.kind = kind === 'laptop' ? 'laptop' : 'desktop';
  saveStore(); syncHistory(); pushState();
});
ipcMain.on('history-remove', (_e, id) => {
  store.history = store.history.filter((x) => x.id !== id);
  delete store.saved[id];
  saveStore(); syncHistory(); pushState();
});
ipcMain.handle('login', (_e, user, pass, create) => new Promise((resolve) => {
  if (!sendServer({ t: 'login', user, pass, create: !!create })) {
    resolve({ ok: false, msg: 'Sem conexão com o servidor.' });
    return;
  }
  pendingLogin = resolve;
  setTimeout(() => { if (pendingLogin === resolve) { pendingLogin = null; resolve({ ok: false, msg: 'O servidor não respondeu.' }); } }, 10000);
}));
ipcMain.on('logout', () => {
  if (account) sendServer({ t: 'logout', token: account.token });
  account = null;
  delete store.account;
  saveStore();
  pushState();
});
ipcMain.on('open-source', () => shell.openExternal(SOURCE_URL));

// lado de quem é acessado
ipcMain.handle('screen-source', async () => {
  const display = screen.getPrimaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
  if (!src) return null;
  return {
    id: src.id,
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  };
});
ipcMain.handle('host-info', async () => ({ name: os.hostname() }));
ipcMain.on('host-send', (_e, viewerId, data) => {
  if (data && hostSessions.has(data.sid)) sendServer({ t: 'signal', to: viewerId, data });
});
ipcMain.on('host-ended', (_e, sid) => endHostSession(sid));
ipcMain.on('host-disconnect', (_e, sid) => {
  const h = hostSessions.get(sid);
  if (h) sendServer({ t: 'signal', to: h.viewerId, data: { sid, k: 'bye' } });
  endHostSession(sid);
});
ipcMain.on('input', (_e, sid, evt) => {
  if (hostSessions.has(sid)) input.handle(evt);
});

// lado de quem controla
function sessionFor(e) {
  for (const [sid, v] of viewerSessions) if (v.win.webContents === e.sender) return { sid, ...v };
  return null;
}
ipcMain.handle('session-info', (e) => {
  const s = sessionFor(e);
  if (!s) return null;
  const h = store.history.find((x) => x.id === s.hostId);
  return {
    sid: s.sid,
    hostId: s.hostId,
    name: h && h.name ? h.name : '',
    savedPassword: store.saved[s.hostId] || '',
    viewStyle: store.viewStyle,
    iceServers,
    online: status === 'ready',
  };
});
ipcMain.on('session-send', (e, data) => {
  const s = sessionFor(e);
  if (!s) return;
  if (!sendServer({ t: 'signal', to: s.hostId, data: { ...data, sid: s.sid } })) {
    e.sender.send('signal', { k: 'noserver' });
  }
});
ipcMain.on('session-connected', (e, info) => {
  const s = sessionFor(e);
  if (!s) return;
  if (info.remember && info.password) store.saved[s.hostId] = info.password;
  else if (info.remember === false) delete store.saved[s.hostId];
  touchHistory(s.hostId, { name: info.name, kind: info.kind });
  const h = store.history.find((x) => x.id === s.hostId);
  s.win.setTitle(`${h && h.name ? h.name : formatId(s.hostId)} - ${APP_NAME}`);
});
ipcMain.on('session-forget-password', (e) => {
  const s = sessionFor(e);
  if (s && store.saved[s.hostId]) { delete store.saved[s.hostId]; saveStore(); }
});

// ---------- início ----------
app.on('second-instance', showMain);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => {});

app.whenReady().then(() => {
  if (app.isPackaged && process.platform === 'win32' && !store.autostartSet) {
    app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
    store.autostartSet = true;
    saveStore();
  }
  input.start();
  createMainWindow();
  createTray();
  connectServer();
});
