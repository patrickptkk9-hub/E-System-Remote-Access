/* Janela de acesso: mostra a tela remota e envia mouse/teclado */
const api = window.esys;
const $ = (s) => document.querySelector(s);
const video = $('#video');
const stage = $('#stage');

let info = null;
let pc = null;
let dc = null;
let pendingIce = [];
let lastPassword = '';
let remember = true;
let connected = false;
let timeout = null;

function formatId(id) { return String(id).replace(/(\d{3})(?=\d)/g, '$1 '); }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

document.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = ICONS[el.dataset.icon]; });

// ---------- telas de espera / senha ----------
function showBox(html) {
  $('#overlay').hidden = false;
  $('#box').innerHTML = html;
}
function hideBox() { $('#overlay').hidden = true; }

function askPassword(error) {
  clearTimeout(timeout);
  showBox(`
    <h3>Conectar a ${esc(info.name || formatId(info.hostId))}</h3>
    <p>Digite a senha que aparece no outro computador.</p>
    <label>Senha</label><input type="password" id="pw" autocomplete="off">
    <div class="row"><input type="checkbox" id="rem" ${remember ? 'checked' : ''}><label for="rem" style="margin:0">Lembrar a senha neste computador</label></div>
    <div class="error">${esc(error || '')}</div>
    <div class="actions">
      <button class="btn ghost" id="cancel">Cancelar</button>
      <button class="btn" id="go">Conectar</button>
    </div>`);
  const pw = $('#pw');
  pw.focus();
  const go = () => {
    if (!pw.value) return;
    remember = $('#rem').checked;
    request(pw.value);
  };
  $('#go').addEventListener('click', go);
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  $('#cancel').addEventListener('click', () => window.close());
}

function waiting(text) {
  showBox(`<div class="center"><div class="spinner"></div><h3>${esc(text)}</h3><p>${formatId(info.hostId)}</p>
    <div class="actions" style="justify-content:center"><button class="btn ghost" id="cancel">Cancelar</button></div></div>`);
  $('#cancel').addEventListener('click', () => window.close());
}

function fail(text, retry) {
  clearTimeout(timeout);
  showBox(`<h3>Não foi possível conectar</h3><p>${esc(text)}</p>
    <div class="actions">
      <button class="btn ghost" id="close">Fechar</button>
      ${retry ? '<button class="btn" id="retry">Tentar de novo</button>' : ''}
    </div>`);
  $('#close').addEventListener('click', () => window.close());
  const r = $('#retry');
  if (r) r.addEventListener('click', () => (lastPassword ? request(lastPassword) : askPassword()));
}

// ---------- conexão ----------
function resetPc() {
  if (pc) { try { pc.close(); } catch {} }
  pc = null; dc = null; pendingIce = []; connected = false;
}

function request(password) {
  resetPc();
  lastPassword = password;
  waiting('Conectando…');
  api.sessionSend({ k: 'req', password });
  clearTimeout(timeout);
  timeout = setTimeout(() => {
    if (!connected) fail('O outro computador não respondeu. Veja se o E-System está aberto nele e se os dois têm internet.', true);
  }, 25000);
}

async function onOffer(data) {
  waiting('Abrindo a tela…');
  pc = new RTCPeerConnection({ iceServers: info.iceServers });
  pc.onicecandidate = (ev) => { if (ev.candidate) api.sessionSend({ k: 'ice', cand: ev.candidate.toJSON() }); };
  pc.ontrack = (ev) => { video.srcObject = ev.streams[0] || new MediaStream([ev.track]); };
  pc.ondatachannel = (ev) => {
    if (ev.channel.label === 'files') { if (window.onFilesChannel) window.onFilesChannel(ev.channel); return; }
    dc = ev.channel;
    dc.onmessage = (m) => {
      let msg;
      try { msg = JSON.parse(m.data); } catch { return; }
      if (msg.t === 'desktop') showDesktop(msg.name);
    };
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected' && !connected) {
      connected = true;
      clearTimeout(timeout);
      hideBox();
      video.focus();
      api.sessionConnected({ name: data.name, kind: data.kind, password: lastPassword, remember });
      $('#title').textContent = info.name || data.name || formatId(info.hostId);
      flashBar();
    }
    if (pc.connectionState === 'failed') {
      fail('A conexão caiu ou não conseguiu passar pela rede. Se acontecer sempre, confira o TURN no servidor.', true);
    }
  };
  await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);
  api.sessionSend({ k: 'answer', sdp: pc.localDescription.sdp });
  for (const c of pendingIce) await pc.addIceCandidate(c).catch(() => {});
  pendingIce = [];
}

api.onSignal(async (data) => {
  switch (data.k) {
    case 'offer':
      onOffer(data).catch(() => fail('Erro ao abrir a conexão.', true));
      break;
    case 'ice':
      if (pc && pc.remoteDescription) pc.addIceCandidate(data.cand).catch(() => {});
      else pendingIce.push(data.cand);
      break;
    case 'deny':
      if (data.reason === 'password') {
        api.forgetPassword();
        askPassword('Senha incorreta.');
      } else if (data.reason === 'locked') {
        fail('Muitas tentativas com senha errada. Espere 1 minuto e tente de novo.', true);
      } else {
        fail('O outro computador não conseguiu capturar a tela.', true);
      }
      break;
    case 'offline':
      fail('Esse computador está desligado, sem internet ou com o E-System fechado.', true);
      break;
    case 'noserver':
      fail('Sem conexão com o servidor do E-System.', true);
      break;
    case 'bye':
      resetPc();
      video.srcObject = null;
      fail('A conexão foi encerrada pelo outro computador.', true);
      break;
  }
});

// ---------- tamanho da tela ----------
function setView(v) {
  stage.className = v;
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  sizeVideo();
}

// "Original (100%)": um pixel da tela remota = um pixel do monitor daqui. Com o
// Windows em 125% ou 150%, sem isso a imagem seria ampliada e ficaria borrada.
function sizeVideo() {
  if (stage.classList.contains('original') && video.videoWidth) {
    const dpr = window.devicePixelRatio || 1;
    video.style.width = video.videoWidth / dpr + 'px';
    video.style.height = video.videoHeight / dpr + 'px';
  } else {
    video.style.width = '';
    video.style.height = '';
  }
}
video.addEventListener('resize', sizeVideo);
video.addEventListener('loadedmetadata', sizeVideo);
window.addEventListener('resize', sizeVideo);
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
  window.esys.setViewStyle(b.dataset.view);
  video.focus();
}));
api.onViewStyle(setView);

// barra que aparece no topo
let barTimer = null;
function flashBar() {
  $('#bar').classList.add('show');
  clearTimeout(barTimer);
  barTimer = setTimeout(() => $('#bar').classList.remove('show'), 2500);
}
$('#barHandle').addEventListener('mouseenter', flashBar);
$('#disconnect').addEventListener('click', () => window.close());

// ---------- mouse e teclado ----------
function send(evt) {
  if (dc && dc.readyState === 'open') dc.send(JSON.stringify(evt));
}

function videoPoint(e) {
  const r = video.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  let x0 = r.left, y0 = r.top, w = r.width, h = r.height;
  if (stage.classList.contains('fit')) {
    const scale = Math.min(r.width / vw, r.height / vh);
    w = vw * scale; h = vh * scale;
    x0 = r.left + (r.width - w) / 2;
    y0 = r.top + (r.height - h) / 2;
  }
  const x = (e.clientX - x0) / w;
  const y = (e.clientY - y0) / h;
  if (x < 0 || y < 0 || x > 1 || y > 1) return null;
  return { x, y };
}

let pendingMove = null;
let moveScheduled = false;
video.addEventListener('mousemove', (e) => {
  const p = videoPoint(e);
  if (!p) return;
  pendingMove = p;
  if (!moveScheduled) {
    moveScheduled = true;
    requestAnimationFrame(() => {
      moveScheduled = false;
      if (pendingMove) send({ e: 'mm', x: pendingMove.x, y: pendingMove.y });
      pendingMove = null;
    });
  }
});
video.addEventListener('mousedown', (e) => {
  video.focus();
  const p = videoPoint(e);
  if (!p) return;
  e.preventDefault();
  send({ e: 'mm', x: p.x, y: p.y });
  send({ e: 'md', b: e.button });
});
window.addEventListener('mouseup', (e) => { if (connected && !inFiles(e)) send({ e: 'mu', b: e.button }); });
video.addEventListener('contextmenu', (e) => e.preventDefault());
video.addEventListener('auxclick', (e) => e.preventDefault());
video.addEventListener('wheel', (e) => {
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
  const dy = Math.round((-e.deltaY * unit * 120) / 100);
  const dx = Math.round((e.deltaX * unit * 120) / 100);
  if (dy || dx) send({ e: 'wh', dy, dx });
}, { passive: false });

function showDesktop(name) {
  const badge = $('#deskBadge');
  const secure = name && name.toLowerCase() !== 'default';
  badge.hidden = !secure;
  if (secure) badge.textContent = 'Tela segura do Windows (UAC, bloqueio ou login)';
}
$('#cadBtn').addEventListener('click', () => { send({ e: 'cad' }); video.focus(); });

const inFiles = (e) => e.target && e.target.closest && e.target.closest('#files');
// Ctrl+V: antes de colar lá, leva o que foi copiado aqui (arquivos ou texto)
let pasting = false;
let swallowVUp = false;
let ctrlHeld = false;
window.addEventListener('keydown', (e) => {
  if (!connected || !$('#overlay').hidden || inFiles(e)) return;
  e.preventDefault();
  if (e.code === 'ControlLeft' || e.code === 'ControlRight') ctrlHeld = true;
  if ((e.code === 'KeyC' || e.code === 'KeyX') && e.ctrlKey && window.esysClip) window.esysClip.copiedThere();
  if (e.code === 'KeyV' && e.ctrlKey && !e.altKey && !e.metaKey && window.esysClip) {
    swallowVUp = true;
    if (e.repeat || pasting) return;
    pasting = true;
    window.esysClip.paste().finally(() => {
      pasting = false;
      const wrap = !ctrlHeld;
      if (wrap) send({ e: 'kd', code: 'ControlLeft', key: 'Control' });
      send({ e: 'kd', code: 'KeyV', key: e.key });
      send({ e: 'ku', code: 'KeyV', key: e.key });
      if (wrap) send({ e: 'ku', code: 'ControlLeft', key: 'Control' });
    });
    return;
  }
  send({ e: 'kd', code: e.code, key: e.key });
});
window.addEventListener('keyup', (e) => {
  if (!connected || !$('#overlay').hidden || inFiles(e)) return;
  e.preventDefault();
  if (e.code === 'ControlLeft' || e.code === 'ControlRight') ctrlHeld = false;
  if (e.code === 'KeyV' && swallowVUp) { swallowVUp = false; return; }
  send({ e: 'ku', code: e.code, key: e.key });
});
window.addEventListener('blur', () => send({ e: 'release' }));

// ---------- início ----------
(async () => {
  info = await api.sessionInfo();
  if (!info) { window.close(); return; }
  document.title = `${info.name || formatId(info.hostId)} - E-System Remote Access`;
  $('#title').textContent = info.name || formatId(info.hostId);
  setView(info.viewStyle);
  if (info.savedPassword) request(info.savedPassword);
  else askPassword();
})();
