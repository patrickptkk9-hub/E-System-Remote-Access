// Teste do mouse no Windows (roda no GitHub Actions): move o cursor e confere a posição.
const { execFileSync } = require('child_process');
const input = require('../src/input');

input.start();
setTimeout(() => {
  input.handle({ e: 'mm', x: 0.25, y: 0.5 });
  setTimeout(() => {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; $s=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; "$($p.X) $($p.Y) $($s.Width) $($s.Height)"',
    ]).toString().trim();
    const [x, y, w, h] = out.split(' ').map(Number);
    console.log('cursor', x, y, 'tela', w, h);
    const ok = Math.abs(x / w - 0.25) < 0.02 && Math.abs(y / h - 0.5) < 0.02;
    console.log(ok ? 'OK: o mouse foi para o lugar certo' : 'FALHOU');
    process.exit(ok ? 0 : 1);
  }, 1500);
}, 6000);
