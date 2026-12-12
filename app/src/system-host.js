// Host aberto pelo serviço do Windows, como SYSTEM, sem janela visível.
// Registra o ID deste computador no servidor e atende os acessos, inclusive no
// UAC e na tela de bloqueio/login. A janela do app (do usuário) só mostra o ID e
// a senha que este processo informa pela conversa local.
const { app, BrowserWindow, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const createStore = require('./store');
const ServerConn = require('./server-conn');
const createHostCore = require('./host-core');
const agent = require('./agent');
const localApi = require('./local-api');
const { serverAddress } = require('./config');

module.exports = function startSystemHost() {
  app.disableHardwareAcceleration();
  const store = createStore(path.join(localApi.dataDir(), 'host', 'esystem.json'));
  let hostWin = null;
  let api = null;

  const conn = new ServerConn({
    url: () => ServerConn.normalizeUrl(serverAddress(store.data)),
    hello: () => core.helloMsg(),
  });

  const core = createHostCore({
    store,
    conn,
    systemMode: true,
    hostContents: () => (hostWin ? hostWin.webContents : null),
    onChange: () => { if (api) api.push(); },
  });

  function state() {
    return { ...core.state(), status: conn.status, serverConfigured: !!serverAddress(store.data), runAs: require('os').userInfo().username };
  }

  conn.on('status', () => { if (api) api.push(); });
  conn.on('message', (m) => {
    if (m.t === 'welcome') core.onWelcome(m);
    else if (m.t === 'signal') core.onSignal(m.from, m.data || {});
  });

  app.on('window-all-closed', () => {});
  app.whenReady().then(() => {
    powerSaveBlocker.start('prevent-app-suspension');
    hostWin = new BrowserWindow({
      show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
    });
    hostWin.loadFile(path.join(__dirname, 'host.html'));
    hostWin.webContents.on('render-process-gone', () => {
      if (!hostWin.isDestroyed()) hostWin.reload();
    });
    const logFile = path.join(localApi.dataDir(), 'host.log');
    const log = (msg) => {
      try {
        if (fs.existsSync(logFile) && fs.statSync(logFile).size > 512 * 1024) fs.unlinkSync(logFile);
        fs.appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`);
      } catch {}
    };
    agent.on('log', (m) => log('agente: ' + m));
    agent.on('desktop', (d) => log('área de trabalho: ' + d));
    agent.start();
    api = localApi.serve({
      getState: state,
      handlers: {
        'refresh-password': () => core.refreshPassword(),
        'set-perm': (m) => core.setPerm(m.password || null),
        'disconnect': (m) => core.disconnect(m.sid),
      },
    });
    conn.start();
  });
};
