// Endereço do servidor: variável de ambiente, configuração salva ou o config.json do instalador
const fs = require('fs');
const path = require('path');

function builtInServer() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'));
    return cfg.server || '';
  } catch { return ''; }
}

module.exports.serverAddress = (data) => (process.env.ESYSTEM_SERVER || (data && data.server) || builtInServer() || '').trim();
