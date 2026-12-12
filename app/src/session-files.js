/* Transferência de arquivos na janela de acesso */
(function () {
  const api = window.esys;
  const $ = (s) => document.querySelector(s);
  let dc = null;
  let currentPath = '';
  let parentPath = null;
  let seq = 0;
  const waiters = new Map();     // rid -> { resolve, reject }
  let activeDownload = null;     // { rid, name, size, got, el, writing }
  const downloadQueue = [];
  const uploadQueue = [];
  let uploading = false;

  document.querySelectorAll('#files [data-icon]').forEach((el) => { el.outerHTML = ICONS[el.dataset.icon]; });
  $('#filesClose').innerHTML = ICONS.close;
  $('#filesUp').innerHTML = ICONS.up;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function size(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  const newRid = () => 'r' + (++seq) + '_' + Date.now().toString(36);

  // ---------- canal ----------
  window.onFilesChannel = (channel) => {
    dc = channel;
    dc.binaryType = 'arraybuffer';
    dc.onmessage = onMessage;
    dc.onopen = () => { if (!$('#files').hidden) load(currentPath); };
    dc.onclose = () => {
      for (const w of waiters.values()) w.reject(new Error('Conexão encerrada'));
      waiters.clear();
    };
  };

  function sendJson(obj) {
    if (!dc || dc.readyState !== 'open') throw new Error('Sem conexão');
    dc.send(JSON.stringify(obj));
  }
  function request(obj) {
    return new Promise((resolve, reject) => {
      waiters.set(obj.rid, { resolve, reject });
      try { sendJson(obj); } catch (e) { waiters.delete(obj.rid); reject(e); }
    });
  }

  let writeChain = Promise.resolve();
  function onMessage(ev) {
    if (typeof ev.data !== 'string') {
      const d = activeDownload;
      if (!d) return;
      const chunk = new Uint8Array(ev.data);
      d.got += chunk.length;
      writeChain = writeChain.then(() => api.dlChunk(d.rid, chunk));
      progress(d.el, d.got / Math.max(1, d.size));
      return;
    }
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.op === 'file-start' && activeDownload && activeDownload.rid === m.rid) {
      activeDownload.size = m.size;
      writeChain = writeChain.then(async () => { activeDownload.file = await api.dlStart(m.rid, m.name); });
      return;
    }
    if (m.op === 'file-end' && activeDownload && activeDownload.rid === m.rid) {
      const d = activeDownload;
      writeChain = writeChain.then(async () => {
        const file = await api.dlEnd(d.rid, false);
        finish(d.el, true, 'Salvo', file);
        activeDownload = null;
        nextDownload();
      });
      return;
    }
    if (m.op === 'error' && activeDownload && activeDownload.rid === m.rid) {
      finish(activeDownload.el, false, m.msg);
      api.dlEnd(m.rid, true);
      activeDownload = null;
      nextDownload();
      return;
    }
    const w = waiters.get(m.rid);
    if (w) {
      waiters.delete(m.rid);
      if (m.op === 'error') w.reject(new Error(m.msg)); else w.resolve(m);
    }
  }

  // ---------- painel ----------
  $('#filesBtn').addEventListener('click', () => {
    const panel = $('#files');
    panel.hidden = !panel.hidden;
    $('#filesBtn').classList.toggle('active', !panel.hidden);
    if (!panel.hidden) load(currentPath);
  });
  $('#filesClose').addEventListener('click', () => { $('#files').hidden = true; $('#filesBtn').classList.remove('active'); });
  $('#filesUp').addEventListener('click', () => { if (parentPath !== null) load(parentPath); });

  async function load(p) {
    const list = $('#filesList');
    if (!dc || dc.readyState !== 'open') { list.innerHTML = '<div class="files-msg">Conecte primeiro.</div>'; return; }
    list.innerHTML = '<div class="files-msg">Carregando…</div>';
    try {
      const r = await request({ op: 'list', rid: newRid(), path: p });
      currentPath = r.path;
      parentPath = r.path ? r.parent : null;
      $('#filesPath').textContent = r.path || 'Este computador';
      $('#filesUp').disabled = parentPath === null;
      $('#uploadHint').textContent = r.path
        ? 'Ou arraste arquivos para a janela. Os arquivos baixados vão para a pasta Downloads\\E-System.'
        : 'Aqui, os arquivos enviados vão para a Área de trabalho do outro computador. Os baixados vão para Downloads\\E-System.';
      if (!r.entries.length) { list.innerHTML = '<div class="files-msg">Pasta vazia.</div>'; return; }
      list.innerHTML = r.entries.map((e, i) => `
        <div class="frow ${e.dir ? 'dir' : ''}" data-i="${i}" title="${esc(e.path)}">
          <span class="ic">${e.dir ? (/^[A-Z]:\\$/.test(e.path) ? ICONS.drive : ICONS.folder) : ICONS.file}</span>
          <span class="nm">${esc(e.name)}</span>
          ${e.dir ? '' : `<span class="sz">${size(e.size)}</span><button class="mini" data-dl="${i}" title="Baixar">${ICONS.download}</button>`}
        </div>`).join('');
      list.querySelectorAll('.frow').forEach((row) => {
        const e = r.entries[Number(row.dataset.i)];
        if (e.dir) row.addEventListener('click', () => load(e.path));
        else row.addEventListener('dblclick', () => queueDownload(e));
      });
      list.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        queueDownload(r.entries[Number(b.dataset.dl)]);
      }));
    } catch (err) {
      list.innerHTML = `<div class="files-msg">${esc(err.message)}</div>`;
    }
  }

  // ---------- lista de transferências ----------
  function addTransfer(label) {
    const el = document.createElement('div');
    el.className = 'tr';
    el.innerHTML = `<div class="tn"><b>${esc(label)}</b><span class="st">Aguardando…</span></div><div class="pb"><div></div></div>`;
    $('#transfers').prepend(el);
    return el;
  }
  function progress(el, frac) {
    el.querySelector('.pb div').style.width = Math.min(100, Math.round(frac * 100)) + '%';
    el.querySelector('.st').textContent = Math.min(100, Math.round(frac * 100)) + '%';
  }
  function finish(el, ok, text, file) {
    el.classList.add(ok ? 'done' : 'err');
    el.querySelector('.pb div').style.width = '100%';
    const st = el.querySelector('.st');
    st.textContent = text || (ok ? 'Pronto' : 'Erro');
    if (ok && file) {
      const a = document.createElement('a');
      a.textContent = 'Mostrar';
      a.addEventListener('click', () => api.showFile(file));
      st.after(a);
    }
  }

  // ---------- baixar ----------
  function queueDownload(entry) {
    const el = addTransfer('↓ ' + entry.name);
    downloadQueue.push({ entry, el });
    nextDownload();
  }
  function nextDownload() {
    if (activeDownload || !downloadQueue.length) return;
    const { entry, el } = downloadQueue.shift();
    const rid = newRid();
    activeDownload = { rid, name: entry.name, size: entry.size, got: 0, el };
    progress(el, 0);
    try { sendJson({ op: 'get', rid, path: entry.path }); } catch (e) {
      finish(el, false, e.message);
      activeDownload = null;
      nextDownload();
    }
  }

  // ---------- enviar ----------
  function queueUploads(fileList, dir) {
    for (const f of fileList) {
      const el = addTransfer('↑ ' + f.name);
      uploadQueue.push({ file: f, dir, el });
    }
    if ($('#files').hidden) $('#filesBtn').click();
    nextUpload();
  }

  const waitBuffer = () => new Promise((resolve) => {
    if (dc.bufferedAmount < 1024 * 1024) return resolve();
    dc.bufferedAmountLowThreshold = 256 * 1024;
    dc.onbufferedamountlow = () => { dc.onbufferedamountlow = null; resolve(); };
  });

  async function nextUpload() {
    if (uploading || !uploadQueue.length) return;
    uploading = true;
    const { file, dir, el } = uploadQueue.shift();
    const rid = newRid();
    try {
      await request({ op: 'put-start', rid, dir, name: file.name, size: file.size });
      const CH = 64 * 1024;
      for (let off = 0; off < file.size; off += CH) {
        const buf = await file.slice(off, off + CH).arrayBuffer();
        await waitBuffer();
        dc.send(buf);
        progress(el, (off + buf.byteLength) / file.size);
      }
      const done = await request({ op: 'put-end', rid });
      finish(el, true, 'Enviado');
      el.title = done.path || '';
      if (!$('#files').hidden && (dir || '') === currentPath) load(currentPath);
    } catch (e) {
      finish(el, false, e.message);
      try { sendJson({ op: 'put-abort', rid }); } catch {}
    }
    uploading = false;
    nextUpload();
  }

  $('#uploadBtn').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => {
    if (e.target.files.length) queueUploads([...e.target.files], currentPath);
    e.target.value = '';
  });

  // arrastar e soltar
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    dragDepth++;
    $('#drop').hidden = false;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('#drop').hidden = true;
    const list = [...(e.dataTransfer.files || [])];
    if (list.length && dc && dc.readyState === 'open') queueUploads(list, currentPath);
  });
})();
