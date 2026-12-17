// Arquivos do lado do computador acessado: listar pastas, ler (baixar) e gravar (enviar)
const fs = require('fs');
const path = require('path');
const os = require('os');

const CHUNK = 64 * 1024;
const reads = new Map();  // rid -> { fd, left }
const writes = new Map(); // rid -> { fd, file }

function defaultUploadDir(systemMode) {
  if (process.platform === 'win32') {
    if (systemMode) return path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
    return require('electron').app.getPath('desktop');
  }
  return os.homedir();
}

function roots(systemMode) {
  const list = [];
  if (process.platform === 'win32') {
    list.push({ name: 'Área de trabalho', path: defaultUploadDir(systemMode), dir: true, special: true });
    if (!systemMode) {
      const { app } = require('electron');
      list.push({ name: 'Documentos', path: app.getPath('documents'), dir: true, special: true });
      list.push({ name: 'Downloads', path: app.getPath('downloads'), dir: true, special: true });
    } else {
      list.push({ name: 'Usuários', path: 'C:\\Users', dir: true, special: true });
    }
    for (let c = 65; c <= 90; c++) {
      const d = String.fromCharCode(c) + ':\\';
      try { fs.accessSync(d); list.push({ name: `Disco ${String.fromCharCode(c)}:`, path: d, dir: true }); } catch {}
    }
  } else {
    list.push({ name: 'Pasta pessoal', path: os.homedir(), dir: true, special: true });
    list.push({ name: '/', path: '/', dir: true });
  }
  return list;
}

function list(dir, systemMode) {
  if (!dir) return { path: '', parent: null, entries: roots(systemMode) };
  const entries = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, d.name);
    try {
      const st = fs.statSync(full);
      entries.push({ name: d.name, path: full, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs });
    } catch {}
  }
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' }) : a.dir ? -1 : 1));
  const parent = path.dirname(dir);
  return { path: dir, parent: parent === dir ? '' : parent, entries };
}

function openRead(rid, file) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('Não é um arquivo');
  const fd = fs.openSync(file, 'r');
  reads.set(rid, { fd, left: st.size });
  return { name: path.basename(file), size: st.size };
}

function readChunk(rid) {
  const r = reads.get(rid);
  if (!r) return null;
  if (r.left <= 0) { closeRead(rid); return null; }
  const buf = Buffer.alloc(Math.min(CHUNK, r.left));
  const n = fs.readSync(r.fd, buf, 0, buf.length, null);
  if (n <= 0) { closeRead(rid); return null; }
  r.left -= n;
  return n === buf.length ? buf : buf.subarray(0, n);
}

function closeRead(rid) {
  const r = reads.get(rid);
  if (r) { try { fs.closeSync(r.fd); } catch {} reads.delete(rid); }
}

function uniqueName(dir, name) {
  const safe = path.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'arquivo';
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  let candidate = path.join(dir, safe);
  for (let i = 1; fs.existsSync(candidate); i++) candidate = path.join(dir, `${stem} (${i})${ext}`);
  return candidate;
}

function openWrite(rid, dir, name, systemMode) {
  const target = dir || defaultUploadDir(systemMode);
  fs.mkdirSync(target, { recursive: true });
  const file = uniqueName(target, name);
  const fd = fs.openSync(file, 'w');
  writes.set(rid, { fd, file });
  return file;
}

// grava num caminho exato (copiar e colar), criando as pastas
function openWriteAt(rid, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  writes.set(rid, { fd, file });
  return file;
}

function writeChunk(rid, data) {
  const w = writes.get(rid);
  if (!w) return false;
  fs.writeSync(w.fd, Buffer.from(data));
  return true;
}

function closeWrite(rid, abort) {
  const w = writes.get(rid);
  if (!w) return null;
  try { fs.closeSync(w.fd); } catch {}
  writes.delete(rid);
  if (abort) { try { fs.unlinkSync(w.file); } catch {} return null; }
  return w.file;
}

function closeAll() {
  for (const rid of [...reads.keys()]) closeRead(rid);
  for (const rid of [...writes.keys()]) closeWrite(rid, true);
}

module.exports = { list, openRead, readChunk, closeRead, openWrite, openWriteAt, writeChunk, closeWrite, closeAll, defaultUploadDir };
