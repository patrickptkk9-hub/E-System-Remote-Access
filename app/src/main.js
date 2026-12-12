// E-System Remote Access
//   sem argumentos:   janela do app (tela inicial)
//   --system-host:    host aberto pelo serviço do Windows, como SYSTEM
const { app } = require('electron');
const path = require('path');

const SYSTEM_HOST = process.argv.includes('--system-host');

app.setName('E-System Remote Access');
if (process.platform === 'win32') app.setAppUserModelId('com.esystem.remoteaccess');

if (SYSTEM_HOST) {
  app.setPath('userData', path.join(process.env.ProgramData || 'C:\\ProgramData', 'E-System', 'host', 'chromium'));
  require('./system-host')();
} else {
  if (process.env.ESYSTEM_PROFILE) app.setPath('userData', process.env.ESYSTEM_PROFILE);
  require('./ui')();
}
