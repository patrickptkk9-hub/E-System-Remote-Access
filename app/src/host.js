/* Lado do computador acessado: envia a tela e recebe mouse/teclado */
(function () {
  const api = window.esys;
  const sessions = new Map(); // sid -> { pc, stream, viewerId, pendingIce }

  async function detectKind() {
    try {
      if (navigator.getBattery) {
        const b = await navigator.getBattery();
        if (!(b.charging && b.level === 1 && b.chargingTime === 0)) return 'laptop';
      }
    } catch {}
    return 'desktop';
  }

  async function captureScreen() {
    const src = await api.screenSource();
    if (!src) throw new Error('sem tela');
    return navigator.mediaDevices.getUserMedia({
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
  }

  function stop(sid, notify) {
    const s = sessions.get(sid);
    if (!s) return;
    sessions.delete(sid);
    try { s.pc.close(); } catch {}
    s.stream && s.stream.getTracks().forEach((t) => t.stop());
    if (notify) api.hostEnded(sid);
  }

  api.onHostStart(async ({ sid, viewerId, iceServers }) => {
    const send = (data) => api.hostSend(viewerId, { ...data, sid });
    let stream;
    try {
      stream = await captureScreen();
    } catch (e) {
      send({ k: 'deny', reason: 'capture' });
      api.hostEnded(sid);
      return;
    }
    const track = stream.getVideoTracks()[0];
    try { track.contentHint = 'detail'; } catch {}

    const pc = new RTCPeerConnection({ iceServers });
    const s = { pc, stream, viewerId, pendingIce: [] };
    sessions.set(sid, s);

    const sender = pc.addTrack(track, stream);
    const dc = pc.createDataChannel('input', { ordered: true });
    dc.onmessage = (ev) => {
      let evt;
      try { evt = JSON.parse(ev.data); } catch { return; }
      api.input(sid, evt);
    };

    pc.onicecandidate = (ev) => { if (ev.candidate) send({ k: 'ice', cand: ev.candidate.toJSON() }); };
    pc.onconnectionstatechange = async () => {
      if (pc.connectionState === 'connected') {
        try {
          const p = sender.getParameters();
          p.encodings = p.encodings && p.encodings.length ? p.encodings : [{}];
          p.encodings[0].maxBitrate = 8_000_000;
          p.encodings[0].maxFramerate = 30;
          p.degradationPreference = 'maintain-resolution';
          await sender.setParameters(p);
        } catch {}
      }
      if (['failed', 'closed'].includes(pc.connectionState)) stop(sid, true);
    };
    // caiu de vez se ficar "disconnected" por muito tempo
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'disconnected') {
        setTimeout(() => { if (pc.iceConnectionState === 'disconnected') stop(sid, true); }, 15000);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const info = await api.hostInfo();
    const settings = track.getSettings();
    send({ k: 'offer', sdp: pc.localDescription.sdp, name: info.name, kind: await detectKind(), w: settings.width, h: settings.height });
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
