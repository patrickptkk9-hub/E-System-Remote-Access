const { contextBridge, ipcRenderer } = require('electron');

function on(channel) {
  return (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  };
}

contextBridge.exposeInMainWorld('esys', {
  // tela inicial
  getState: () => ipcRenderer.invoke('state'),
  onState: on('state'),
  refreshPassword: () => ipcRenderer.send('refresh-password'),
  setPermPassword: (p) => ipcRenderer.invoke('set-perm-password', p),
  setTheme: (t) => ipcRenderer.send('set-theme', t),
  setViewStyle: (v) => ipcRenderer.send('set-view-style', v),
  connect: (id) => ipcRenderer.send('connect', id),
  renameHistory: (id, name) => ipcRenderer.send('history-rename', id, name),
  setHistoryKind: (id, kind) => ipcRenderer.send('history-kind', id, kind),
  removeHistory: (id) => ipcRenderer.send('history-remove', id),
  login: (u, p, create) => ipcRenderer.invoke('login', u, p, create),
  logout: () => ipcRenderer.send('logout'),
  openSource: () => ipcRenderer.send('open-source'),
  hostDisconnect: (sid) => ipcRenderer.send('host-disconnect', sid),

  // computador acessado
  onHostStart: on('host-start'),
  onHostSignal: on('host-signal'),
  onHostStop: on('host-stop'),
  onFrame: on('frame'),
  onTiles: on('tiles'),
  onDesktop: on('desktop'),
  captureStart: (fps, q) => ipcRenderer.send('capture-start', fps, q),
  screenSource: () => ipcRenderer.invoke('screen-source'),
  hostInfo: () => ipcRenderer.invoke('host-info'),
  hostSend: (viewerId, data) => ipcRenderer.send('host-send', viewerId, data),
  hostEnded: (sid) => ipcRenderer.send('host-ended', sid),
  input: (sid, evt) => ipcRenderer.send('input', sid, evt),
  fileOp: (sid, op) => ipcRenderer.invoke('file-op', sid, op),

  // janela da sessão
  sessionInfo: () => ipcRenderer.invoke('session-info'),
  sessionSend: (data) => ipcRenderer.send('session-send', data),
  onSignal: on('signal'),
  onViewStyle: on('view-style'),
  sessionConnected: (info) => ipcRenderer.send('session-connected', info),
  forgetPassword: () => ipcRenderer.send('session-forget-password'),
  dlStart: (rid, name) => ipcRenderer.invoke('dl-start', rid, name),
  dlChunk: (rid, data) => ipcRenderer.invoke('dl-chunk', rid, data),
  dlEnd: (rid, abort) => ipcRenderer.invoke('dl-end', rid, abort),
  showFile: (p) => ipcRenderer.send('show-file', p),
  clipLocal: () => ipcRenderer.invoke('clip-local'),
  clipSeq: () => ipcRenderer.invoke('clip-seq'),
  clipRead: (abs, offset, length) => ipcRenderer.invoke('clip-read', abs, offset, length),
  clipBatch: () => ipcRenderer.invoke('clip-batch'),
  clipDlStart: (rid, batch, rel) => ipcRenderer.invoke('clip-dl-start', rid, batch, rel),
  clipSetFiles: (batch, roots, dirs) => ipcRenderer.invoke('clip-set-files', batch, roots, dirs),
  clipSetText: (text) => ipcRenderer.invoke('clip-set-text', text),
});
