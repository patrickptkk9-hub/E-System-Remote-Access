/* Lado do computador acessado: envia a tela, recebe mouse/teclado e atende os arquivos */
(function () {
  const api = window.esys;
  const sessions = new Map(); // sid -> { pc, stream, viewerId, pendingIce }

  // ---------- captura pelo agente (Windows: inclui UAC e tela de bloqueio) ----------
  let agentTrack = null;
  let canvas = null;
  let ctx = null;
  let drawing = false;
  let nextFrame = null;

  // A imagem é montada num OffscreenCanvas e entregue ao WebRTC como quadros de vídeo
  // em ritmo fixo (25 por segundo), mesmo com a tela parada: assim o codificador vai
  // refinando até ficar nítida, e nada depende da janela (oculta) ser desenhada.
  const FPS = 25;
  let writer = null;
  let ticker = null;
  let writing = false;

  function tick() {
    if (!sessions.size || !writer || writing) return;
    if (writer.desiredSize !== null && writer.desiredSize <= 0) return;
    writing = true;
    let frame;
    try {
      frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
    } catch { writing = false; return; }
    writer.write(frame).catch(() => {}).finally(() => { writing = false; });
  }

  function getAgentTrack() {
    if (agentTrack && agentTrack.readyState === 'live') return agentTrack;
    canvas = new OffscreenCanvas(1280, 720);
    ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    agentTrack = new MediaStreamTrackGenerator({ kind: 'video' });
    writer = agentTrack.writable.getWriter();
    try { agentTrack.contentHint = 'detail'; } catch {}
    clearInterval(ticker);
    ticker = setInterval(tick, Math.round(1000 / FPS));
    return agentTrack;
  }

  async function drawFrame(buf) {
    if (!ctx) return;
    if (drawing) { nextFrame = buf; return; }
    drawing = true;
    try {
      const bmp = await createImageBitmap(new Blob([buf], { type: 'image/jpeg' }));
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
    } catch {}
    drawing = false;
    if (nextFrame) { const b = nextFrame; nextFrame = null; drawFrame(b); }
  }
  if (api.onFrame) api.onFrame(drawFrame);

  // partes da tela que mudaram, em RGBA sem perda (agente do Windows)
  function drawTiles(buf) {
    if (!ctx) return;
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const W = dv.getUint16(0, true), H = dv.getUint16(2, true), n = dv.getUint16(4, true);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    let pos = 6;
    for (let i = 0; i < n; i++) {
      const x = dv.getUint16(pos, true), y = dv.getUint16(pos + 2, true);
      const w = dv.getUint16(pos + 4, true), h = dv.getUint16(pos + 6, true);
      pos += 8;
      const len = w * h * 4;
      const px = new Uint8ClampedArray(u8.buffer, u8.byteOffset + pos, len);
      ctx.putImageData(new ImageData(px, w, h), x, y);
      pos += len;
    }
  }
  if (api.onTiles) api.onTiles(drawTiles);

  // VP9 trata melhor texto e telas; depois H.264 e VP8
  function preferCodecs(pc, sender) {
    try {
      const tr = pc.getTransceivers().find((t) => t.sender === sender);
      const caps = RTCRtpSender.getCapabilities('video');
      if (!tr || !caps || !tr.setCodecPreferences) return;
      const rank = (c) => {
        const m = c.mimeType.toLowerCase();
        if (m === 'video/vp9') return (c.sdpFmtpLine || '').includes('profile-id=2') ? 1 : 0;
        if (m === 'video/h264') return 2;
        if (m === 'video/vp8') return 3;
        if (m === 'video/av1') return 4;
        return 5;
      };
      tr.setCodecPreferences([...caps.codecs].sort((a, b) => rank(a) - rank(b)));
    } catch {}
  }

  let lastDesktop = '';
  if (api.onDesktop) api.onDesktop((name) => {
    lastDesktop = name;
    for (const s of sessions.values()) {
      if (s.input && s.input.readyState === 'open') s.input.send(JSON.stringify({ t: 'desktop', name }));
    }
  });

  // ---------- captura do Chromium (fora do Windows) ----------
  async function captureScreen() {
    const src = await api.screenSource();
    if (!src) throw new Error('sem tela');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: src.id,
          maxWidth: src.width,
          maxHeight: src.height,
          minWidth: Math.min(src.width, 640),
          minHeight: Math.min(src.height, 360),
          maxFrameRate: 30,
        },
      },
    });
    const track = stream.getVideoTracks()[0];
    try { track.contentHint = 'detail'; } catch {}
    return { track, stream };
  }

  async function detectKind() {
    try {
      if (navigator.getBattery) {
        const b = await navigator.getBattery();
        if (!(b.charging && b.level === 1 && b.chargingTime === 0)) return 'laptop';
      }
    } catch {}
    return 'desktop';
  }

  function stop(sid, notify) {
    const s = sessions.get(sid);
    if (!s) return;
    sessions.delete(sid);
    s.closed = true;
    try { s.pc.close(); } catch {}
    if (s.ownStream) s.ownStream.getTracks().forEach((t) => t.stop());
    if (notify) api.hostEnded(sid);
  }

  // ---------- arquivos ----------
  function setupFiles(sid, dc) {
    dc.binaryType = 'arraybuffer';
    let queue = Promise.resolve();
    let currentPut = null;
    const cancelled = new Set();
    const reply = (obj) => { if (dc.readyState === 'open') dc.send(JSON.stringify(obj)); };
    const op = (o) => api.fileOp(sid, o);
    const waitBuffer = () => new Promise((resolve) => {
      if (dc.bufferedAmount < 1024 * 1024) return resolve();
      dc.bufferedAmountLowThreshold = 256 * 1024;
      dc.onbufferedamountlow = () => { dc.onbufferedamountlow = null; resolve(); };
    });

    async function download(m) {
      const r = await op({ op: 'get', rid: m.rid, path: m.path });
      if (r.error) { reply({ op: 'error', rid: m.rid, msg: r.error }); return; }
      reply({ op: 'file-start', rid: m.rid, name: r.name, size: r.size });
      for (;;) {
        if (cancelled.has(m.rid) || dc.readyState !== 'open') { op({ op: 'get-cancel', rid: m.rid }); return; }
        const chunk = await op({ op: 'read', rid: m.rid });
        if (!chunk || chunk.error) break;
        await waitBuffer();
        dc.send(chunk);
      }
      reply({ op: 'file-end', rid: m.rid });
    }

    async function handle(m) {
      if (typeof m !== 'string') {
        if (currentPut) await op({ op: 'put-chunk', rid: currentPut, data: new Uint8Array(m) });
        return;
      }
      let msg;
      try { msg = JSON.parse(m); } catch { return; }
      switch (msg.op) {
        case 'list': {
          const r = await op({ op: 'list', path: msg.path || '' });
          reply(r.error ? { op: 'error', rid: msg.rid, msg: r.error } : { op: 'list', rid: msg.rid, ...r });
          break;
        }
        case 'get':
          download(msg);
          break;
        case 'get-cancel':
          cancelled.add(msg.rid);
          break;
        case 'put-start': {
          const r = await op({ op: 'put-start', rid: msg.rid, dir: msg.dir, name: msg.name, batch: msg.batch, rel: msg.rel });
          if (r.error) { reply({ op: 'error', rid: msg.rid, msg: r.error }); break; }
          currentPut = msg.rid;
          reply({ op: 'put-ready', rid: msg.rid, path: r.path });
          break;
        }
        case 'clip-begin':
        case 'clip-files':
        case 'clip-text':
        case 'clip-get': {
          const r = await op(msg);
          reply(r.error ? { op: 'error', rid: msg.rid, msg: r.error } : { ...r, op: 'clip-ok', rid: msg.rid });
          break;
        }
        case 'put-end':
        case 'put-abort': {
          const r = await op({ op: 'put-end', rid: msg.rid, abort: msg.op === 'put-abort' });
          if (currentPut === msg.rid) currentPut = null;
          if (msg.op === 'put-end') reply(r.error ? { op: 'error', rid: msg.rid, msg: r.error } : { op: 'put-done', rid: msg.rid, path: r.path });
          break;
        }
      }
    }

    dc.onmessage = (ev) => { queue = queue.then(() => handle(ev.data)).catch(() => {}); };
  }

  // ---------- sessões ----------
  api.onHostStart(async ({ sid, viewerId, iceServers, useAgent }) => {
    const send = (data) => api.hostSend(viewerId, { ...data, sid });
    let track, ownStream = null;
    try {
      if (useAgent) {
        track = getAgentTrack();
        api.captureStart(30, 90);
      } else {
        const c = await captureScreen();
        track = c.track;
        ownStream = c.stream;
      }
    } catch (e) {
      send({ k: 'deny', reason: 'capture' });
      api.hostEnded(sid);
      return;
    }

    const pc = new RTCPeerConnection({ iceServers });
    const s = { pc, ownStream, viewerId, pendingIce: [] };
    sessions.set(sid, s);

    const sender = pc.addTrack(track, new MediaStream([track]));
    preferCodecs(pc, sender);
    const input = pc.createDataChannel('input', { ordered: true });
    s.input = input;
    input.onopen = () => { if (lastDesktop) input.send(JSON.stringify({ t: 'desktop', name: lastDesktop })); };
    input.onmessage = (ev) => {
      let evt;
      try { evt = JSON.parse(ev.data); } catch { return; }
      api.input(sid, evt);
    };
    setupFiles(sid, pc.createDataChannel('files', { ordered: true }));

    pc.onicecandidate = (ev) => { if (ev.candidate) send({ k: 'ice', cand: ev.candidate.toJSON() }); };
    pc.onconnectionstatechange = async () => {
      if (pc.connectionState === 'connected') {
        try {
          const p = sender.getParameters();
          p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
          p.encodings[0].maxBitrate = 15_000_000;
          p.encodings[0].scaleResolutionDownBy = 1;
          p.encodings[0].maxFramerate = 30;
          p.degradationPreference = 'maintain-resolution';
          await sender.setParameters(p);
        } catch {}
        if (useAgent) api.captureStart(30, 90);
      }
      if (['failed', 'closed'].includes(pc.connectionState)) stop(sid, true);
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'disconnected') {
        setTimeout(() => { if (!s.closed && pc.iceConnectionState === 'disconnected') stop(sid, true); }, 15000);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const info = await api.hostInfo();
    send({ k: 'offer', sdp: pc.localDescription.sdp, name: info.name, kind: await detectKind() });
  });

  api.onHostSignal(async (data) => {
    const s = sessions.get(data.sid);
    if (!s) return;
    try {
      if (data.k === 'answer') {
        await s.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        for (const c of s.pendingIce) await s.pc.addIceCandidate(c).catch(() => {});
        s.pendingIce = [];
      } else if (data.k === 'ice' && data.cand) {
        if (s.pc.remoteDescription) await s.pc.addIceCandidate(data.cand).catch(() => {});
        else s.pendingIce.push(data.cand);
      }
    } catch {}
  });

  api.onHostStop(({ sid }) => stop(sid, false));
})();
