// Copiar e colar entre os dois computadores: lê e grava arquivos e texto na área de
// transferência do Windows (pelo esystem-clip.exe) e guarda os arquivos recebidos
// numa pasta temporária, de onde o Windows cola.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_ITEMS = 5000;

function exePath() {
  const { app } = require('electron');
  const base = app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(__dirname, '..', 'native', 'bin');
  return path.join(base, 'esystem-clip.exe');
}

const available = () => process.platform === 'win32' && fs.existsSync(exePath());

function run(args) {
  return new Promise((resolve, reject) => {
    execFile(exePath(), args, { windowsHide: true, timeout: 15000, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim() || 'Erro na área de transferência'));
      else resolve(String(stdout));
    });
  });
}

function parseSeq(out) {
  const m = /^seq (\d+)/m.exec(out);
  return m ? Number(m[1]) : 0;
}

// { seq, files: [caminhos] } ou { seq, text } ou { seq }
async function read() {
  if (!available()) return { seq: 0 };
  const out = await run(['get']);
  const res = { seq: parseSeq(out), raw: out.slice(0, 300) };
  const files = [];
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('F ')) files.push(line.slice(2));
    else if (line.startsWith('T ')) res.text = Buffer.from(line.slice(2), 'base64').toString('utf8');
  }
  if (files.length) res.files = files;
  return res;
}

function tmpFile(content) {
  const f = path.join(os.tmpdir(), `esys-clip-${process.pid}-${Date.now()}.txt`);
  fs.writeFileSync(f, content, 'utf8');
  return f;
}

async function writeFiles(paths) {
  if (!available()) throw new Error('Copiar e colar só funciona no Windows');
  const f = tmpFile(paths.join('\r\n'));
  try { return parseSeq(await run(['set', f])); } finally { try { fs.unlinkSync(f); } catch {} }
}

async function writeText(text) {
  if (!available()) throw new Error('Copiar e colar só funciona no Windows');
  const f = tmpFile(String(text));
  try { return parseSeq(await run(['text', f])); } finally { try { fs.unlinkSync(f); } catch {} }
}

// Lista os arquivos (entrando nas pastas) de uma cópia. rel usa "/".
function walk(paths) {
  const items = [];
  const roots = [];
  let total = 0;
  const visit = (abs, rel) => {
    if (items.length > MAX_ITEMS) throw new Error('Arquivos demais para copiar e colar. Use o botão Arquivos.');
    let st;
    try { st = fs.statSync(abs); } catch { return; }
    if (st.isDirectory()) {
      let names = [];
      try { names = fs.readdirSync(abs); } catch { return; }
      items.push({ rel, dir: true, size: 0 });
      for (const n of names) visit(path.join(abs, n), rel + '/' + n);
    } else if (st.isFile()) {
      items.push({ abs, rel, size: st.size, mtime: st.mtimeMs });
      total += st.size;
    }
  };
  for (const p of paths) {
    const name = path.basename(p.replace(/[\\/]+$/, '')) || 'item';
    roots.push(name);
    visit(p, name);
  }
  return { items, roots, total };
}

// Pasta onde ficam os arquivos colados. No serviço (SYSTEM) fica em Público,
// para o usuário conseguir ler; no app, na pasta temporária do usuário.
function baseDir(systemMode) {
  if (process.platform === 'win32' && systemMode) {
    return path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'E-System', 'Copiados');
  }
  return path.join(os.tmpdir(), 'E-System', 'Copiados');
}

function cleanup(base) {
  const limit = Date.now() - 24 * 3600 * 1000;
  let names = [];
  try { names = fs.readdirSync(base); } catch { return; }
  for (const n of names) {
    const full = path.join(base, n);
    try { if (fs.statSync(full).mtimeMs < limit) fs.rmSync(full, { recursive: true, force: true }); } catch {}
  }
}

function newBatch(systemMode) {
  const base = baseDir(systemMode);
  fs.mkdirSync(base, { recursive: true });
  cleanup(base);
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  fs.mkdirSync(path.join(base, id));
  return id;
}

function safeSegment(s) {
  const v = String(s).replace(/[<>:"|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  return v === '' || v === '.' || v === '..' ? '_' : v;
}

// Caminho dentro do lote; nunca sai da pasta do lote.
function batchPath(systemMode, batch, rel) {
  if (!/^[a-z0-9]+$/.test(String(batch))) throw new Error('Lote inválido');
  const parts = String(rel || '').split(/[\\/]+/).filter((x) => x && x !== '.' && x !== '..').map(safeSegment);
  return path.join(baseDir(systemMode), String(batch), ...parts);
}

module.exports = { available, read, writeFiles, writeText, walk, newBatch, batchPath };
