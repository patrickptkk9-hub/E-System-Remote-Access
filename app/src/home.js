/* Tela inicial */
const $ = (sel) => document.querySelector(sel);
const api = window.esys;
let state = null;

function formatId(id) {
  return String(id || '').replace(/\D/g, '').replace(/(\d{3})(?=\d)/g, '$1 ');
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 1600);
}
function copy(text, label) {
  if (!text) return;
  navigator.clipboard.writeText(text).then(() => toast(`${label} copiado`));
}

// ícones fixos
document.querySelectorAll('[data-theme-btn]').forEach((b) => { b.innerHTML = ICONS[{ dark: 'moon', light: 'sun', system: 'system' }[b.dataset.themeBtn]]; });
document.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = ICONS[el.dataset.icon]; });
$('#copyId').innerHTML = ICONS.copy;
$('#copyPass').innerHTML = ICONS.copy;
$('#newPass').innerHTML = ICONS.refresh;

// ---------- ações ----------
document.querySelectorAll('[data-theme-btn]').forEach((b) => b.addEventListener('click', () => api.setTheme(b.dataset.themeBtn)));
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => api.setViewStyle(b.dataset.view)));
$('#copyId').addEventListener('click', () => copy(state && state.id.replace(/\s/g, ''), 'ID'));
$('#copyPass').addEventListener('click', () => copy(state && state.password, 'Senha'));
$('#newPass').addEventListener('click', () => api.refreshPassword());
$('#sourceLink').addEventListener('click', () => api.openSource());
$('#permLink').addEventListener('click', permDialog);

const peerInput = $('#peerId');
peerInput.addEventListener('input', () => {
  const digits = peerInput.value.replace(/\D/g, '').slice(0, 9);
  const formatted = formatId(digits);
  if (peerInput.value !== formatted) peerInput.value = formatted;
});
peerInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doConnect(); });
$('#connectBtn').addEventListener('click', doConnect);
function doConnect() {
  const id = peerInput.value.replace(/\D/g, '');
  if (id.length !== 9) {
    toast('Digite os 9 números do ID');
    peerInput.focus();
    return;
  }
  if (state && id === state.id) {
    toast('Esse é o ID deste computador');
    return;
  }
  api.connect(id);
}

$('#hostDisconnect').addEventListener('click', () => {
  if (state) for (const s of state.hostSessions) api.hostDisconnect(s.sid);
});

// ---------- desenho ----------
function render(s) {
  state = s;
  document.documentElement.dataset.theme = s.effectiveTheme;
  document.querySelectorAll('[data-theme-btn]').forEach((b) => b.classList.toggle('active', b.dataset.themeBtn === s.theme));
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === s.viewStyle));

  $('#myId').textContent = s.id ? formatId(s.id) : '— — —';
  $('#myPass').textContent = s.password;
  $('#permLink').textContent = s.hasPerm ? 'Senha permanente ativa' : 'Criar senha permanente';

  renderAccount(s);
  renderHistory(s.history);
  renderStatus(s);
}

function renderAccount(s) {
  const area = $('#accountArea');
  if (s.account) {
    area.innerHTML = `<div class="account"><b>${esc(s.account.user)}</b><button class="icon-btn" id="logoutBtn" title="Sair da conta">${ICONS.logout}</button></div>`;
    $('#logoutBtn').addEventListener('click', () => api.logout());
  } else {
    area.innerHTML = `<button class="btn" id="loginBtn">${ICONS.login}Entrar</button>`;
    $('#loginBtn').addEventListener('click', loginDialog);
  }
}

function renderHistory(list) {
  const box = $('#history');
  if (!list.length) {
    box.innerHTML = '<div class="history-empty">Os computadores que você acessar aparecem aqui.</div>';
    return;
  }
  box.innerHTML = list.map((h) => `
    <div class="history-item" data-id="${esc(h.id)}" title="Clique para conectar">
      <span class="dot ${h.online ? 'on' : ''}"></span>
      <span class="kind">${h.kind === 'laptop' ? ICONS.laptop : ICONS.desktop}</span>
      <span class="name">${esc(h.name || formatId(h.id))}</span>
      <span class="hid">${formatId(h.id)}</span>
    </div>`).join('');
  box.querySelectorAll('.history-item').forEach((el) => {
    el.addEventListener('click', () => api.connect(el.dataset.id));
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); historyMenu(e, el.dataset.id); });
  });
}

function renderStatus(s) {
  const dot = $('#statusDot');
  const text = $('#statusText');
  const disc = $('#hostDisconnect');
  dot.className = 'dot';
  disc.hidden = true;
  if (s.hostSessions.length) {
    dot.classList.add('on');
    text.textContent = `Em uso remoto por ${s.hostSessions.map((x) => formatId(x.label || x.viewerId)).join(', ')}`;
    disc.hidden = false;
    return;
  }
  switch (s.status) {
    case 'ready': dot.classList.add('on'); text.textContent = 'Pronto'; break;
    case 'connecting': dot.classList.add('wait'); text.textContent = 'Conectando ao servidor…'; break;
    case 'service-wait': dot.classList.add('wait'); text.textContent = 'Aguardando o serviço do E-System…'; break;
    case 'noserver': dot.classList.add('err'); text.textContent = 'Servidor não configurado (veja o README do projeto)'; break;
    default: dot.classList.add('err'); text.textContent = 'Sem conexão com o servidor. Tentando de novo…';
  }
}

// ---------- menu do histórico ----------
let openMenu = null;
function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
document.addEventListener('click', closeMenu);
window.addEventListener('blur', closeMenu);

function historyMenu(e, id) {
  closeMenu();
  const h = state.history.find((x) => x.id === id);
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = `
    <div data-a="connect">Conectar</div>
    <div data-a="rename">Renomear</div>
    <div data-a="kind">${h && h.kind === 'laptop' ? 'Mostrar como computador' : 'Mostrar como notebook'}</div>
    <div data-a="copy">Copiar ID</div>
    <hr>
    <div data-a="remove" class="danger">Remover do histórico</div>`;
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(e.clientX, innerWidth - r.width - 6) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - r.height - 6) + 'px';
  m.addEventListener('click', (ev) => {
    const a = ev.target.dataset.a;
    if (a === 'connect') api.connect(id);
    if (a === 'rename') renameDialog(id);
    if (a === 'kind') api.setHistoryKind(id, h && h.kind === 'laptop' ? 'desktop' : 'laptop');
    if (a === 'copy') copy(id, 'ID');
    if (a === 'remove') api.removeHistory(id);
  });
  openMenu = m;
}

// ---------- diálogos ----------
function modal(html, onReady) {
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal">${html}</div>`;
  document.body.appendChild(bg);
  const close = () => bg.remove();
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  bg.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  onReady(bg.querySelector('.modal'), close);
  const first = bg.querySelector('input');
  if (first) first.focus();
}

function permDialog() {
  const has = state && state.hasPerm;
  modal(`
    <h3>${has ? 'Senha permanente' : 'Criar senha permanente'}</h3>
    <p>Com ela você acessa este computador sempre com a mesma senha. A senha temporária continua funcionando.</p>
    <label>Nova senha</label><input type="password" id="p1">
    <label>Repita a senha</label><input type="password" id="p2">
    <div class="error" id="err"></div>
    <div class="actions">
      ${has ? '<button class="btn danger left" id="del">Remover</button>' : ''}
      <button class="btn ghost" id="cancel">Cancelar</button>
      <button class="btn" id="ok">Salvar</button>
    </div>`, (m, close) => {
    const save = async () => {
      const p1 = m.querySelector('#p1').value;
      const p2 = m.querySelector('#p2').value;
      if (p1.length < 4) { m.querySelector('#err').textContent = 'Use pelo menos 4 caracteres.'; return; }
      if (p1 !== p2) { m.querySelector('#err').textContent = 'As senhas não são iguais.'; return; }
      await api.setPermPassword(p1);
      close();
      toast('Senha permanente salva');
    };
    m.querySelector('#ok').addEventListener('click', save);
    m.querySelector('#p2').addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    m.querySelector('#cancel').addEventListener('click', close);
    const del = m.querySelector('#del');
    if (del) del.addEventListener('click', async () => { await api.setPermPassword(null); close(); toast('Senha permanente removida'); });
  });
}

function renameDialog(id) {
  const h = state.history.find((x) => x.id === id);
  modal(`
    <h3>Renomear</h3>
    <p>ID ${formatId(id)}</p>
    <label>Nome</label><input type="text" id="n" maxlength="80" value="${esc((h && h.name) || '')}">
    <div class="actions">
      <button class="btn ghost" id="cancel">Cancelar</button>
      <button class="btn" id="ok">Salvar</button>
    </div>`, (m, close) => {
    const input = m.querySelector('#n');
    input.select();
    const save = () => { api.renameHistory(id, input.value.trim()); close(); };
    m.querySelector('#ok').addEventListener('click', save);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    m.querySelector('#cancel').addEventListener('click', close);
  });
}

function loginDialog() {
  let create = false;
  modal(`
    <h3 id="title">Entrar</h3>
    <p id="sub">Entre na sua conta para ter o mesmo histórico em todos os seus computadores.</p>
    <label>Usuário</label><input type="text" id="u" maxlength="60" autocomplete="username">
    <label>Senha</label><input type="password" id="p" autocomplete="current-password">
    <div class="error" id="err"></div>
    <div class="actions">
      <span class="switch left" id="switch">Criar uma conta</span>
      <button class="btn ghost" id="cancel">Cancelar</button>
      <button class="btn" id="ok">Entrar</button>
    </div>`, (m, close) => {
    const err = m.querySelector('#err');
    const ok = m.querySelector('#ok');
    const go = async () => {
      err.textContent = '';
      ok.disabled = true;
      const r = await api.login(m.querySelector('#u').value, m.querySelector('#p').value, create);
      ok.disabled = false;
      if (r.ok) close(); else err.textContent = r.msg || 'Não foi possível entrar.';
    };
    ok.addEventListener('click', go);
    m.querySelector('#p').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    m.querySelector('#cancel').addEventListener('click', close);
    m.querySelector('#switch').addEventListener('click', () => {
      create = !create;
      m.querySelector('#title').textContent = create ? 'Criar conta' : 'Entrar';
      ok.textContent = create ? 'Criar conta' : 'Entrar';
      m.querySelector('#switch').textContent = create ? 'Já tenho conta' : 'Criar uma conta';
      err.textContent = '';
    });
  });
}

// ---------- início ----------
api.onState(render);
api.getState().then(render);
