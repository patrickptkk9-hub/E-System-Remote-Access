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
    dc.onopen = () => { checkLocal(); if (!$('#files').hidden) load(currentPath); };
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
      if (d.onBytes) d.onBytes(chunk.length);
      else progress(d.el, d.got / Math.max(1, d.size));
      return;
    }
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (m.op === 'file-start' && activeDownload && activeDownload.rid === m.rid) {
      activeDownload.size = m.size;
      const d = activeDownload;
      writeChain = writeChain.then(async () => { d.file = await (d.start ? d.start(m) : api.dlStart(m.rid, m.name)); });
      return;
    }
    if (m.op === 'file-end' && activeDownload && activeDownload.rid === m.rid) {
      const d = activeDownload;
      writeChain = writeChain.then(async () => {
        const file = await api.dlEnd(d.rid, false);
        if (d.resolve) { activeDownload = null; d.resolve(file); nextDownload(); return; }
        finish(d.el, true, 'Salvo', file);
        activeDownload = null;
        nextDownload();
      });
      return;
    }
    if (m.op === 'error' && activeDownload && activeDownload.rid === m.rid && activeDownload.reject) {
      const d = activeDownload;
      activeDownload = null;
      writeChain = writeChain.then(() => api.dlEnd(d.rid, true));
      d.reject(new Error(m.msg));
      nextDownload();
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

  // ---------- copiar e colar entre os computadores ----------
  // Ctrl+V na janela: o que foi copiado aqui vai para a área de transferência do
  // outro computador, e o Ctrl+V é feito lá. Ao sair da janela: o que foi copiado
  // lá vem para a área de transferência daqui.
  const MAX_PULL = 2 * 1024 * 1024 * 1024;
  const CLIP_CHUNK = 64 * 1024;
  const status = document.createElement('div');
  status.className = 'clip-status';
  status.hidden = true;
  status.innerHTML = '<span class="ct"></span><div class="pb"><div></div></div>';
  document.body.appendChild(status);
  let statusTimer = null;
  function showStatus(text, frac, hideAfter) {
    clearTimeout(statusTimer);
    status.hidden = false;
    status.querySelector('.ct').textContent = text;
    const bar = status.querySelector('.pb');
    bar.hidden = frac == null;
    if (frac != null) bar.firstChild.style.width = Math.min(100, Math.round(frac * 100)) + '%';
    if (hideAfter) statusTimer = setTimeout(() => { status.hidden = true; }, hideAfter);
  }
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

  let pushed = null;          // { key, batch, roots, dirs } último lote enviado
  let handledLocalSeq = -1;   // última cópia daqui já levada (ou que veio de lá)
  let pulledRemoteSeq = -1;
  let pendingPush = false;    // copiou algo aqui enquanto estava fora da janela
  let clipBusy = false;

  async function checkLocal() {
    try {
      const seq = await api.clipSeq();
      if (seq && seq !== handledLocalSeq) pendingPush = true;
    } catch {}
  }

  async function waitIdle(check) {
    while (check()) await new Promise((r) => setTimeout(r, 150));
  }

  async function pasteToRemote(textOnly) {
    if (!dc || dc.readyState !== 'open') return;
    await checkLocal();
    if (!pendingPush) return;
    const r = await api.clipLocal();
    if (textOnly && r.kind !== 'text') return;
    if (r.kind === 'none' || r.seq === handledLocalSeq) { pendingPush = false; return; }
    if (r.kind === 'text') {
      await request({ op: 'clip-text', rid: newRid(), text: r.text });
      handledLocalSeq = r.seq;
      pendingPush = false;
      return;
    }
    const files = r.items.filter((i) => !i.dir);
    const dirs = r.items.filter((i) => i.dir).map((i) => i.rel);
    const key = `${r.seq}:${r.items.length}:${r.total}`;
    if (!pushed || pushed.key !== key) {
      await waitIdle(() => uploading);
      uploading = true;
      try {
        const { batch } = await request({ op: 'clip-begin', rid: newRid() });
        let sent = 0;
        const label = `Colando ${plural(files.length, 'arquivo', 'arquivos')} no outro computador…`;
        showStatus(label, 0);
        for (const it of files) {
          const rid = newRid();
          await request({ op: 'put-start', rid, batch, rel: it.rel, name: it.rel });
          for (let off = 0; off < it.size; off += CLIP_CHUNK) {
            const buf = await api.clipRead(it.abs, off, CLIP_CHUNK);
            if (!buf || !buf.byteLength) throw new Error('Não deu para ler ' + it.rel);
            await waitBuffer();
            dc.send(buf);
            sent += buf.byteLength;
            showStatus(label, sent / Math.max(1, r.total));
          }
          await request({ op: 'put-end', rid });
        }
        pushed = { key, batch, roots: r.roots, dirs };
      } finally {
        uploading = false;
        nextUpload();
      }
    }
    await request({ op: 'clip-files', rid: newRid(), batch: pushed.batch, roots: pushed.roots, dirs: pushed.dirs });
    handledLocalSeq = r.seq;
    pendingPush = false;
    showStatus(`${plural(files.length, 'arquivo colado', 'arquivos colados')} no outro computador.`, 1, 3000);
  }

  function downloadClip(item, batch, onBytes) {
    return new Promise((resolve, reject) => {
      const rid = newRid();
      activeDownload = {
        rid, name: item.rel, size: item.size, got: 0, el: null,
        start: () => api.clipDlStart(rid, batch, item.rel),
        onBytes, resolve, reject,
      };
      try { sendJson({ op: 'get', rid, path: item.abs }); } catch (e) { activeDownload = null; reject(e); }
    });
  }

  async function pullFromRemote() {
    if (clipBusy || !dc || dc.readyState !== 'open') return;
    clipBusy = true;
    try {
      const r = await request({ op: 'clip-get', rid: newRid() });
      if (r.kind === 'none' || r.seq === pulledRemoteSeq) return;
      if (r.kind === 'text') {
        const s = await api.clipSetText(r.text);
        if (s.error) throw new Error(s.error);
        handledLocalSeq = s.seq;
        pendingPush = false;
        pulledRemoteSeq = r.seq;
        return;
      }
      const files = r.items.filter((i) => !i.dir);
      if (r.total > MAX_PULL) {
        pulledRemoteSeq = r.seq;
        showStatus(`Os arquivos copiados lá têm ${size(r.total)}: grande demais para copiar e colar. Use o botão Arquivos.`, null, 7000);
        return;
      }
      await waitIdle(() => activeDownload);
      const batch = await api.clipBatch();
      const label = `Copiando ${plural(files.length, 'arquivo', 'arquivos')} do outro computador…`;
      let got = 0;
      showStatus(label, 0);
      for (const it of files) {
        await waitIdle(() => activeDownload);
        await downloadClip(it, batch, (n) => { got += n; showStatus(label, got / Math.max(1, r.total)); });
      }
      const s = await api.clipSetFiles(batch, r.roots, r.items.filter((i) => i.dir).map((i) => i.rel));
      if (s.error) throw new Error(s.error);
      handledLocalSeq = s.seq;
      pendingPush = false;
      pulledRemoteSeq = r.seq;
      showStatus(`${plural(files.length, 'arquivo copiado', 'arquivos copiados')}. Cole aqui com Ctrl+V.`, 1, 4000);
    } catch (e) {
      showStatus('Copiar e colar: ' + e.message, null, 6000);
    } finally {
      clipBusy = false;
    }
  }

  window.esysClip = {
    paste: () => pasteToRemote().catch((e) => showStatus('Copiar e colar: ' + e.message, null, 6000)),
    copiedThere: () => { pendingPush = false; },
    _request: (o) => request(o), // usado pelo teste automático
  };
  window.addEventListener('blur', () => { pullFromRemote(); });
  // ao voltar para a janela, o texto copiado aqui já vai para lá (assim colar pelo
  // menu do botão direito também funciona); arquivos vão no Ctrl+V
  window.addEventListener('focus', () => {
    pasteToRemote(true).catch(() => {});
  });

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
