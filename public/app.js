/* Painel do operador: cada entregador tem sua rota, saindo de onde ele está. */
const $ = (id) => document.getElementById(id);
const state = {
  me: null, drivers: [], deliveries: [], routes: [], picking: null, selected: new Set(), openLink: null,
  filter: 'all', focus: null,
};
let map;
let layers;
const markers = new Map(); // id da entrega → marcador

const isOwner = () => state.me?.user?.role === 'dono';
const driverById = (id) => state.drivers.find((d) => d.id === id);
const driverColor = (id) => {
  const i = state.drivers.findIndex((d) => d.id === id);
  return i >= 0 ? COLORS[i % COLORS.length] : '#6b7785';
};
const routeOf = (driverId) => state.routes.find((r) => r.driver_id === driverId);
const ago = (iso) => {
  if (!iso) return '';
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  return min < 1 ? 'agora' : min < 60 ? `há ${min} min` : `há ${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}`;
};
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const isMobile = () => window.matchMedia('(max-width: 800px)').matches;

// ---------- autenticação ----------
let authMode = 'login';
document.querySelectorAll('#auth .tabs button').forEach((b) => b.addEventListener('click', () => {
  authMode = b.dataset.mode;
  document.querySelectorAll('#auth .tabs button').forEach((x) => {
    x.classList.toggle('active', x === b);
    x.setAttribute('aria-selected', x === b);
  });
  const reg = authMode === 'register';
  $('nameField').classList.toggle('hidden', !reg);
  $('pwHint').classList.toggle('hidden', !reg);
  $('authOrg').required = reg;
  $('authName').required = reg;
  $('authPassword').autocomplete = reg ? 'new-password' : 'current-password';
  $('authSubmit').textContent = reg ? 'Criar conta' : 'Entrar';
  $('authError').classList.add('hidden');
  (reg ? $('authOrg') : $('authEmail')).focus();
}));

$('pwToggle').addEventListener('click', () => {
  const show = $('authPassword').type === 'password';
  $('authPassword').type = show ? 'text' : 'password';
  $('pwToggle').setAttribute('aria-label', show ? 'Esconder senha' : 'Mostrar senha');
});

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('authError').classList.add('hidden');
  const done = busy($('authSubmit'), authMode === 'register' ? 'Criando conta…' : 'Entrando…');
  try {
    await api(`/api/auth/${authMode}`, {
      method: 'POST',
      body: { org_name: $('authOrg').value, user_name: $('authName').value, email: $('authEmail').value, password: $('authPassword').value },
    });
    await start();
  } catch (err) {
    $('authError').textContent = err.message;
    $('authError').classList.remove('hidden');
  } finally {
    done();
  }
});

$('logout').addEventListener('click', async () => {
  if (!await confirmDialog('Sair da conta?', 'Você vai precisar entrar de novo com e-mail e senha.', 'Sair')) return;
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.reload();
});

// ---------- inicialização ----------
async function start() {
  try {
    state.me = await api('/api/me');
  } catch {
    $('auth').classList.remove('hidden');
    $('app').classList.add('hidden');
    $('authEmail').focus();
    return;
  }
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  if (!map) {
    ({ map } = await makeMap('map'));
    layers = L.layerGroup().addTo(map);
    map.on('click', onMapClick);
  }
  $('date').value = $('date').value || state.me.today;
  fillSettings();
  loadUsers();
  await refresh(true);
}

async function refresh(fit = false) {
  const date = $('date').value;
  [state.drivers, state.deliveries, state.routes] = await Promise.all([
    api('/api/drivers'),
    api(`/api/deliveries?date=${date}`),
    api(`/api/routes?date=${date}`),
  ]);
  const ids = new Set(state.deliveries.map((d) => d.id));
  state.selected.forEach((id) => { if (!ids.has(id)) state.selected.delete(id); });
  render(fit);
}

// ---------- data ----------
function shiftDate(iso, days) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function setDate(v) {
  $('date').value = v;
  state.selected.clear();
  state.openLink = null;
  $('planInfo').innerHTML = '';
  refresh(true);
}
function updateDateBar() {
  const today = state.me?.today;
  $('todayBtn').classList.toggle('hidden', $('date').value === today);
}
$('date').addEventListener('change', () => setDate($('date').value || state.me.today));
$('prevDay').addEventListener('click', () => setDate(shiftDate($('date').value, -1)));
$('nextDay').addEventListener('click', () => setDate(shiftDate($('date').value, 1)));
$('todayBtn').addEventListener('click', () => setDate(state.me.today));

// ---------- abas no celular ----------
document.querySelectorAll('.mobile-tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.mobile-tabs button').forEach((x) => x.classList.toggle('active', x === b));
  $('app').classList.toggle('show-map', b.dataset.view === 'map');
  if (map) setTimeout(() => map.invalidateSize(), 50);
}));
function showMapOnMobile() {
  if (isMobile()) document.querySelector('.mobile-tabs [data-view=map]').click();
}
function showListOnMobile() {
  if (isMobile()) document.querySelector('.mobile-tabs [data-view=list]').click();
}

// ---------- abas genéricas (seg) ----------
function wireTabs(tabsId, scope) {
  const tabs = $(tabsId);
  tabs.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tabs.querySelectorAll('[data-tab]').forEach((x) => {
      x.classList.toggle('active', x === b);
      x.setAttribute('aria-selected', x === b);
    });
    scope.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== b.dataset.tab));
  });
}
wireTabs('newTabs', $('newSec'));
wireTabs('setTabs', $('settings'));

// ---------- marcar no mapa ----------
function startPicking(p, text) {
  state.picking = p;
  showMapOnMobile();
  $('map').style.cursor = 'crosshair';
  $('mapHint').innerHTML = `${icon('pin')} <span>${esc(text)}</span> <button type="button" id="pickCancel">Cancelar</button>`;
  $('mapHint').classList.remove('hidden');
}
function stopPicking() {
  state.picking = null;
  $('map').style.cursor = '';
  $('mapHint').classList.add('hidden');
}
$('mapHint').addEventListener('click', (e) => {
  if (e.target.id === 'pickCancel') { stopPicking(); showListOnMobile(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && state.picking) stopPicking(); });

async function onMapClick(e) {
  const p = state.picking;
  if (!p) return;
  stopPicking();
  const { lat, lng } = e.latlng;
  if (p.type === 'depot') {
    await saveSettings({ depot_lat: lat, depot_lng: lng, depot_address: 'Marcado no mapa' });
    toast('Base padrão definida.', 'success');
  } else if (p.type === 'driver') {
    await setDriverStart(p.id, lat, lng, 'Marcado no mapa', 'mapa');
  }
}

// ---------- configurações ----------
function fillSettings() {
  const m = state.me;
  $('startTime').value = m.start_time;
  $('serviceMin').value = m.service_minutes;
  $('returnStart').checked = m.return_to_start;
  $('timezone').value = m.timezone;
  $('retention').value = m.retention_days;
  $('waId').value = m.whatsapp_phone_number_id || '';
  // só o dono altera preferências e equipe
  const owner = isOwner();
  document.querySelectorAll('[data-panel=prefs] input, [data-panel=prefs] select, #saveSettings, #depotFromInput, #depotPick')
    .forEach((el) => { el.disabled = !owner; });
  $('ownerOnly').classList.toggle('hidden', owner);
  document.querySelectorAll('.owner-only').forEach((el) => el.classList.toggle('hidden', !owner));
  $('depotInfo').innerHTML = m.depot_lat != null
    ? `${icon('home')} Base: ${esc(m.depot_address || '')} <span title="${m.depot_lat.toFixed(5)}, ${m.depot_lng.toFixed(5)}">(${m.depot_lat.toFixed(4)}, ${m.depot_lng.toFixed(4)})</span>`
    : 'Sem base padrão.';
}
$('toggleSettings').addEventListener('click', () => openModal('settings'));

async function saveSettings(extra = {}) {
  const org = await api('/api/settings', {
    method: 'PUT',
    body: {
      start_time: $('startTime').value || '08:00',
      service_minutes: $('serviceMin').value,
      return_to_start: $('returnStart').checked,
      timezone: $('timezone').value,
      retention_days: $('retention').value,
      whatsapp_phone_number_id: $('waId').value,
      ...extra,
    },
  });
  state.me = { ...state.me, ...org };
  fillSettings();
  render();
}
$('saveSettings').addEventListener('click', async () => {
  const done = busy($('saveSettings'), 'Salvando…');
  try {
    await saveSettings();
    toast('Preferências salvas.', 'success');
  } catch (e) { toast(e.message, 'error'); } finally { done(); }
});

$('depotFromInput').addEventListener('click', async () => {
  if (!$('depotInput').value.trim()) return $('depotInput').focus();
  const done = busy($('depotFromInput'));
  try {
    const r = await api('/api/parse', { method: 'POST', body: { input: $('depotInput').value } });
    if (r.error) return toast(r.error, 'error');
    await saveSettings({ depot_lat: r.lat, depot_lng: r.lng, depot_address: r.address || $('depotInput').value });
    $('depotInput').value = '';
    map.setView([r.lat, r.lng], 14);
    toast('Base padrão definida.', 'success');
  } catch (e) { toast(e.message, 'error'); } finally { done(); }
});
$('depotPick').addEventListener('click', () => {
  $('settings').close();
  startPicking({ type: 'depot' }, 'Toque no mapa onde fica a base.');
});

// ---------- equipe ----------
async function loadUsers() {
  const users = await api('/api/users');
  $('users').innerHTML = users.map((u) => `
    <li><span class="avatar badge" style="background:var(--muted);width:2rem;height:2rem">${esc(initials(u.name))}</span>
      <div class="grow"><div class="title">${esc(u.name)} <span class="chip ${u.role === 'dono' ? 'info' : ''}">${u.role}</span>${u.id === state.me.user.id ? ' <span class="muted">(você)</span>' : ''}</div><div class="muted">${esc(u.email)}</div></div>
    ${isOwner() && u.id !== state.me.user.id ? `<button class="icon ghost danger" data-user-del="${u.id}" title="Remover acesso" aria-label="Remover acesso de ${esc(u.name)}">${icon('trash')}</button>` : ''}</li>`).join('');
}
$('userForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('userForm').reportValidity()) return;
  try {
    await api('/api/users', { method: 'POST', body: { name: $('userName').value, email: $('userEmail').value, password: $('userPassword').value, role: $('userRole').value } });
    toast('Acesso criado. Passe o e-mail e a senha inicial para a pessoa.', 'success');
    ['userName', 'userEmail', 'userPassword'].forEach((id) => { $(id).value = ''; });
    loadUsers();
  } catch (err) { toast(err.message, 'error'); }
});
$('users').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-user-del]')?.dataset.userDel;
  if (id && await confirmDialog('Remover acesso?', 'A pessoa não vai mais conseguir entrar no painel.', 'Remover', true)) {
    await api(`/api/users/${id}`, { method: 'DELETE' }).catch((err) => toast(err.message, 'error'));
    loadUsers();
  }
});

// ---------- clientes (LGPD) ----------
const brDate = (iso) => String(iso).split('-').reverse().join('/');
function placeText(c) {
  if (c.lat == null) return 'Sem local salvo';
  const who = c.verified_by === 'cliente' ? ' · ✅ marcado pelo cliente' : c.verified_by === 'operador' ? ' · ✅ corrigido pelo operador' : '';
  return `📍 ${esc(c.address && c.address !== 'Marcado pelo cliente' ? c.address : `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`)}${c.reference ? ` · 📝 ${esc(c.reference)}` : ''}${who}`;
}
async function searchCustomers() {
  const list = await api(`/api/customers?q=${encodeURIComponent($('custSearch').value.trim())}`);
  $('customers').innerHTML = list.length ? list.map((c) => `
    <li><div class="grow"><div class="title">${esc(c.name || 'Sem nome')}</div>
      <div class="muted">${esc(fmtPhone(c.phone) || 'sem telefone')} · ${plural(c.deliveries, 'entrega', 'entregas')}${c.last_date ? ` · última ${brDate(c.last_date)}` : ''}</div>
      <div class="muted">${placeText(c)}</div></div>
      ${isOwner() ? `<button class="small danger" data-cust-del="${c.id}">Apagar dados</button>` : ''}</li>`).join('')
    : '<li class="empty">Nenhum cliente encontrado.</li>';
}
$('custSearchBtn').addEventListener('click', () => searchCustomers().catch((e) => toast(e.message, 'error')));
$('custSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('custSearchBtn').click(); } });
$('customers').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-cust-del]')?.dataset.custDel;
  if (!id) return;
  const ok = await confirmDialog('Apagar dados do cliente?',
    'Nome, telefone e localizações serão apagados. <b>Isso não pode ser desfeito.</b> As entregas continuam nos números, sem identificar a pessoa.',
    'Apagar dados', true);
  if (!ok) return;
  try {
    await api(`/api/customers/${id}`, { method: 'DELETE' });
    toast('Dados do cliente apagados.', 'success');
  } catch (err) { toast(err.message, 'error'); }
  searchCustomers();
  refresh();
});

// ---------- entregadores ----------
$('driverForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('driverName').value.trim()) return $('driverName').focus();
  try {
    await api('/api/drivers', { method: 'POST', body: { name: $('driverName').value, phone: $('driverPhone').value } });
    toast(`${$('driverName').value.trim()} cadastrado.`, 'success');
    $('driverName').value = '';
    $('driverPhone').value = '';
    await refresh();
    $('driverName').focus();
  } catch (err) { toast(err.message, 'error'); }
});

async function setDriverStart(id, lat, lng, address, source) {
  try {
    await api(`/api/drivers/${id}`, { method: 'PUT', body: { start_lat: lat, start_lng: lng, start_address: address, start_source: source } });
    const d = driverById(id);
    const hasRoute = routeOf(id);
    toast(hasRoute ? `Partida de ${d?.name} atualizada. Gere a rota de novo para recalcular.` : `Partida de ${d?.name} definida.`, 'success');
    await refresh();
  } catch (err) { toast(err.message, 'error'); }
}

function pendingCounts() {
  const counts = {};
  for (const d of state.deliveries) {
    if (d.driver_id && d.status === 'pendente') counts[d.driver_id] = (counts[d.driver_id] || 0) + 1;
  }
  return counts;
}

function renderDrivers() {
  const counts = pendingCounts();
  const m = state.me;
  $('driverCount').textContent = state.drivers.length;
  $('drivers').innerHTML = state.drivers.length ? state.drivers.map((d) => {
    const fallback = m.depot_lat != null ? `${icon('home')} Sai da base padrão` : null;
    let start;
    if (d.start_lat == null) {
      start = fallback ? `<div class="start">${fallback}</div>` : `<div class="start bad">${icon('pin')} Sem ponto de partida</div>`;
    } else if (d.start_stale) {
      start = `<div class="start bad">${icon('pin')} Posição antiga (${ago(d.start_updated_at)}): atualize</div>`;
    } else {
      start = `<div class="start">${icon('pin')} <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(d.start_address || 'Partida definida')} · ${ago(d.start_updated_at)}</span></div>`;
    }
    const n = counts[d.id] || 0;
    const r = routeOf(d.id);
    return `
    <li class="driver-item">
      <span class="avatar" style="background:${driverColor(d.id)}" title="${plural(n, 'entrega pendente', 'entregas pendentes')}">${esc(initials(d.name))}<small>${n}</small></span>
      <div class="grow">
        <div class="title">${esc(d.name)} <span class="muted" style="font-weight:400">${esc(fmtPhone(d.phone))}</span></div>
        ${start}
        <div class="acts">
          <button type="button" class="small" data-start="${d.id}" title="Colar a localização que ele mandou">${icon('pin')} Partida</button>
          <button type="button" class="small icon" data-start-map="${d.id}" title="Marcar a partida no mapa" aria-label="Marcar a partida de ${esc(d.name)} no mapa">${icon('map')}</button>
          <button type="button" class="small primary" data-plan="${d.id}" ${n ? '' : 'disabled'} title="${n ? 'Calcular a melhor ordem das entregas dele' : 'Sem entregas pendentes'}">${icon('nav')} ${r ? 'Refazer' : 'Gerar'} rota</button>
        </div>
      </div>
      <button class="icon ghost danger" data-driver-del="${d.id}" title="Remover entregador" aria-label="Remover ${esc(d.name)}">${icon('trash')}</button>
    </li>`;
  }).join('') : '<li class="empty">Nenhum entregador ainda. Cadastre abaixo.</li>';

  const options = '<option value="">Sem entregador</option>'
    + state.drivers.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('');
  document.querySelectorAll('select.driver-select').forEach((s) => {
    const v = s.value;
    s.innerHTML = options;
    s.value = v;
  });
}

$('drivers').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.driverDel) {
    const d = driverById(Number(b.dataset.driverDel));
    if (await confirmDialog(`Remover ${d.name}?`, 'As entregas dele ficam sem entregador. Os relatórios continuam com o histórico.', 'Remover', true)) {
      await api(`/api/drivers/${b.dataset.driverDel}`, { method: 'DELETE' }).catch((err) => toast(err.message, 'error'));
      await refresh();
    }
  } else if (b.dataset.start) {
    const d = driverById(Number(b.dataset.start));
    const r = await ask({
      title: `Onde ${d.name} está?`,
      message: 'Cole a localização ou o link que ele mandou no WhatsApp. Também aceita coordenadas ou endereço.',
      fields: [{ name: 'input', label: 'Localização', type: 'textarea', placeholder: 'https://maps.app.goo.gl/…', required: true }],
      ok: 'Definir partida',
    });
    if (!r?.input?.trim()) return;
    try {
      const p = await api('/api/parse', { method: 'POST', body: { input: r.input } });
      if (p.error) return toast(p.error, 'error');
      await setDriverStart(d.id, p.lat, p.lng, p.address || 'Localização do WhatsApp', 'whatsapp');
    } catch (err) { toast(err.message, 'error'); }
  } else if (b.dataset.startMap) {
    const d = driverById(Number(b.dataset.startMap));
    startPicking({ type: 'driver', id: d.id }, `Toque no mapa onde ${d.name} está.`);
  } else if (b.dataset.plan) {
    await planRoutes([Number(b.dataset.plan)], b);
  }
});

// ---------- link para o cliente ----------
const customerLink = (token) => `${location.origin}/r/${token}`;
const firstWord = (s) => String(s || '').trim().split(/\s+/)[0];

function shareBox(d, token) {
  const link = customerLink(token);
  const name = firstWord(d.customer_name);
  const msg = encodeURIComponent(
    `Olá${name ? ` ${name}` : ''}! Aqui é da ${state.me.name}. Para receber sua encomenda, marque no mapa onde você quer receber: ${link}\n`
    + 'Pelo mesmo link você acompanha a entrega. 😉',
  );
  const wa = d.phone ? `https://wa.me/${waPhone(d.phone)}?text=${msg}` : `https://wa.me/?text=${msg}`;
  return `
    <div class="link-box">
      <div class="url">${esc(link)}</div>
      <div class="row" style="margin-top:.5rem">
        <a href="${wa}" target="_blank" rel="noopener" class="btn small primary">${icon('chat')} Enviar no WhatsApp</a>
        <button type="button" class="small shrink" data-copy="${esc(link)}">${icon('copy')} Copiar</button>
      </div>
    </div>`;
}

async function getLink(id) {
  const r = await api(`/api/deliveries/${id}/link`, { method: 'POST' });
  return r.token;
}

// ---------- busca do cliente (nome ou telefone) ----------
const cust = { picked: null, list: [], active: -1, timer: null, seq: 0 };

function pickCustomer(c) {
  cust.picked = c;
  $('custSuggest').classList.add('hidden');
  if (c) {
    $('linkName').value = c.name || '';
    $('linkPhone').value = c.phone || '';
    $('custPicked').innerHTML = `<div class="row" style="flex-wrap:nowrap;align-items:flex-start"><div><b>${esc(c.name || 'Sem nome')}</b>${c.phone ? ` · ${esc(fmtPhone(c.phone))}` : ''}`
      + ` · ${plural(c.deliveries, 'entrega', 'entregas')}<br><span class="muted">${placeText(c)}</span></div>`
      + '<button type="button" class="small shrink" id="custUnpick">Trocar</button></div>';
  }
  $('custPicked').classList.toggle('hidden', !c);
  const saved = !!(c && c.lat != null);
  $('useSaved').classList.toggle('hidden', !saved);
  $('linkSubmit').innerHTML = `${icon('link')} ${saved ? 'Pedir novo local' : 'Criar link'}`;
  $('linkSubmit').classList.toggle('primary', !saved);
}

function renderSuggest() {
  const box = $('custSuggest');
  box.classList.toggle('hidden', !cust.list.length);
  box.innerHTML = cust.list.map((c, i) => `
    <li role="option" data-i="${i}" class="${i === cust.active ? 'active' : ''}" aria-selected="${i === cust.active}">
      <div class="title">${esc(c.name || 'Sem nome')}${c.phone ? ` <span class="muted">${esc(fmtPhone(c.phone))}</span>` : ''}</div>
      <div class="muted">${placeText(c)}${c.last_date ? ` · última ${brDate(c.last_date)}` : ''}</div>
    </li>`).join('');
}

function lookup(text) {
  clearTimeout(cust.timer);
  const t = text.trim();
  if (t.replace(/\D/g, '').length < 4 && t.length < 2) { cust.list = []; renderSuggest(); return; }
  cust.timer = setTimeout(async () => {
    const seq = ++cust.seq;
    const list = await api(`/api/customers?limit=8&q=${encodeURIComponent(t)}`).catch(() => []);
    if (seq !== cust.seq) return; // resposta atrasada de uma busca anterior
    cust.list = list;
    cust.active = -1;
    renderSuggest();
  }, 250);
}

for (const id of ['linkName', 'linkPhone']) {
  $(id).addEventListener('input', () => {
    if (cust.picked) pickCustomer(null); // mexeu no nome/telefone: deixa de ser o cliente escolhido
    lookup($(id).value);
  });
  $(id).addEventListener('keydown', (e) => {
    if ($('custSuggest').classList.contains('hidden')) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = cust.list.length;
      // -1 = nenhum destacado; as setas andam em ciclo por -1, 0, …, n-1
      cust.active = ((cust.active + 1 + (e.key === 'ArrowDown' ? 1 : -1) + n + 1) % (n + 1)) - 1;
      renderSuggest();
    } else if (e.key === 'Enter' && cust.active >= 0) {
      e.preventDefault();
      pickCustomer(cust.list[cust.active]);
    } else if (e.key === 'Escape') {
      cust.list = [];
      renderSuggest();
    }
  });
}
$('custSuggest').addEventListener('mousedown', (e) => {
  const li = e.target.closest('[data-i]');
  if (!li) return;
  e.preventDefault();
  pickCustomer(cust.list[Number(li.dataset.i)]);
});
$('custPicked').addEventListener('click', (e) => {
  if (e.target.id !== 'custUnpick') return;
  pickCustomer(null);
  $('linkName').value = '';
  $('linkPhone').value = '';
  $('linkName').focus();
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#linkForm')) $('custSuggest').classList.add('hidden');
});

function resetCustomerForm() {
  pickCustomer(null);
  cust.list = [];
  renderSuggest();
  $('linkName').value = '';
  $('linkPhone').value = '';
}

async function createForCustomer(withLink) {
  const name = $('linkName').value.trim();
  if (!name && !cust.picked) {
    $('linkName').focus();
    return toast('Informe o nome do cliente ou o número do pedido.', 'error');
  }
  const done = busy(withLink ? $('linkSubmit') : $('useSaved'), 'Criando…');
  try {
    const { delivery, recurring, matched_by: matchedBy } = await api('/api/deliveries', {
      method: 'POST',
      body: {
        date: $('date').value, customer_id: cust.picked?.id ?? null, customer_name: name, phone: $('linkPhone').value,
        driver_id: $('linkDriver').value || null,
      },
    });
    const how = matchedBy === 'nome' ? ' (achado pelo nome)' : matchedBy === 'telefone' ? ' (achado pelo telefone)' : '';
    if (!withLink && recurring) {
      $('linkResult').innerHTML = `<p class="note ok" style="margin:.6rem 0 0">${icon('check')} Entrega de <b>${esc(delivery.customer_name || name)}</b> criada no local salvo${how}.</p>`;
    } else {
      const token = await getLink(delivery.id);
      $('linkResult').innerHTML = `<p class="muted" style="margin:.7rem 0 0">Link criado para <b>${esc(delivery.customer_name || name)}</b>. Envie para o cliente marcar o local:</p>`
        + (recurring ? `<p class="note ok" style="margin:.3rem 0">Cliente recorrente${how}: já usamos o último local dele. O link serve para confirmar ou mudar.</p>` : '')
        + shareBox(delivery, token);
    }
    resetCustomerForm();
    await refresh();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    done();
  }
}

$('linkForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (cust.active >= 0 && !$('custSuggest').classList.contains('hidden')) return;
  createForCustomer(true);
});
$('useSaved').addEventListener('click', () => createForCustomer(false));

document.addEventListener('click', async (e) => {
  const link = e.target.closest('[data-copy]')?.dataset.copy;
  if (!link) return;
  await navigator.clipboard.writeText(link).catch(() => {});
  toast('Link copiado.', 'success');
});

// confirmações dos clientes aparecem sem recarregar a página
setInterval(() => {
  if (!state.me || document.visibilityState !== 'visible' || state.picking) return;
  if (document.querySelector('dialog[open]')) return;
  if (document.activeElement?.closest('#deliveries, #drivers')) return;
  refresh().catch(() => {});
}, 30000);

// ---------- entregas ----------
$('bulkAdd').addEventListener('click', async () => {
  const text = $('bulkText').value.trim();
  if (!text) { $('bulkText').focus(); return toast('Cole pelo menos uma localização.', 'error'); }
  const done = busy($('bulkAdd'), 'Lendo localizações…');
  $('bulkResult').textContent = '';
  try {
    const { results } = await api('/api/deliveries/bulk', {
      method: 'POST',
      body: { date: $('date').value, text, driver_id: $('bulkDriver').value || null },
    });
    const bad = results.filter((r) => !r.ok);
    const rec = results.filter((r) => r.recurring).length;
    const okN = results.length - bad.length;
    $('bulkResult').innerHTML = `<p class="note ${bad.length ? '' : 'ok'}" style="margin:0">${icon('check')} ${okN} de ${results.length} localizadas${rec ? ` (${rec} no local salvo do cliente)` : ''}.</p>`
      + (bad.length ? `<p class="warn" style="margin:.4rem 0 0">Sem localização: ${bad.map((b) => esc(b.name || `#${b.id}`)).join(', ')}. Use o botão de pino na lista para marcar no mapa.</p>` : '');
    $('bulkText').value = '';
    await refresh(true);
  } catch (err) {
    $('bulkResult').innerHTML = `<p class="warn" style="margin:0">${esc(err.message)}</p>`;
  } finally {
    done();
  }
});

function customerChip(d) {
  if (d.customer_confirmed_at) return '<span class="chip ok" title="O cliente marcou o local no mapa">✓ cliente confirmou</span>';
  if (d.public_token && d.status === 'pendente') return '<span class="chip wait" title="Link enviado; o cliente ainda não marcou o local">aguardando cliente</span>';
  return '';
}
const statusChip = (d) => (d.status === 'entregue' ? '<span class="chip ok">entregue</span>'
  : d.status === 'falhou' ? '<span class="chip bad">não entregue</span>' : '');

const FILTERS = [
  ['all', 'Todas', () => true],
  ['pending', 'Pendentes', (d) => d.status === 'pendente'],
  ['unassigned', 'Sem entregador', (d) => d.status === 'pendente' && !d.driver_id],
  ['noloc', 'Sem local', (d) => d.lat == null],
  ['done', 'Concluídas', (d) => d.status !== 'pendente'],
];

function renderSummary() {
  const ds = state.deliveries;
  const pending = ds.filter((d) => d.status === 'pendente');
  const unassigned = pending.filter((d) => !d.driver_id).length;
  const done = ds.length - pending.length;
  const kpi = (f, n, label, cls = '') => `<button type="button" class="kpi ${cls}" data-filter="${f}"><b>${n}</b><span>${label}</span></button>`;
  $('summary').innerHTML = kpi('all', ds.length, 'Entregas')
    + kpi('pending', pending.length, 'Pendentes')
    + kpi('unassigned', unassigned, 'Sem entregador', unassigned ? 'alert' : '')
    + kpi('done', done, 'Concluídas', done && done === ds.length ? 'good' : '');
}
$('summary').addEventListener('click', (e) => {
  const f = e.target.closest('[data-filter]')?.dataset.filter;
  if (!f) return;
  state.filter = f;
  renderDeliveries();
  $('dlvSec').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

function sortDeliveries(list) {
  const rank = (d) => (d.status === 'pendente' ? 0 : 1);
  return [...list].sort((a, b) => rank(a) - rank(b) || (a.stop_order ?? 999) - (b.stop_order ?? 999) || a.id - b.id);
}

function deliveryItem(d) {
  const pend = d.status === 'pendente';
  const color = !pend ? '#9aa4ae' : driverColor(d.driver_id);
  const coords = d.lat != null ? `${d.lat.toFixed(5)}, ${d.lng.toFixed(5)}` : '';
  const looksLikeCoords = !d.address || /^-?\d+\.\d+,\s*-?\d+\.\d+$/.test(d.address);
  const where = d.lat == null
    ? `<span class="status-falhou">${icon('pin')} sem localização</span>`
    : looksLikeCoords ? `<span title="${coords}">${icon('pin')} Local no mapa</span>` : `<span title="${coords}">${icon('pin')} ${esc(d.address)}</span>`;
  const options = '<option value="">Sem entregador</option>'
    + state.drivers.map((dr) => `<option value="${dr.id}" ${dr.id === d.driver_id ? 'selected' : ''}>${esc(dr.name)}</option>`).join('');
  return `
    <li class="dlv ${pend ? '' : 'done'} ${state.focus === d.id ? 'focus' : ''}" data-id="${d.id}">
      ${pend
        ? `<input type="checkbox" class="sel" data-sel="${d.id}" ${state.selected.has(d.id) ? 'checked' : ''} aria-label="Selecionar ${esc(d.customer_name || 'entrega')}">`
        : '<span style="width:1.05rem;flex:0 0 auto"></span>'}
      <span class="badge" style="background:${color}">${d.stop_order || '•'}</span>
      <div class="grow">
        <div class="who"><span class="title" data-focus="${d.id}" role="button" tabindex="0">${esc(d.customer_name || 'Sem nome')}</span>
          ${d.eta && pend ? `<span class="eta">≈ ${esc(d.eta)}</span>` : ''}${statusChip(d)}${customerChip(d)}</div>
        <div class="meta">${where}</div>
        ${d.reference ? `<div class="meta">📝 ${esc(d.reference)}</div>` : ''}
        ${d.notes ? `<div class="meta"><i>${esc(d.notes)}</i></div>` : ''}
        ${state.openLink?.id === d.id ? shareBox(d, state.openLink.token) : ''}
        ${pend ? `<select class="inline" data-assign="${d.id}" aria-label="Entregador de ${esc(d.customer_name || 'entrega')}">${options}</select>` : ''}
      </div>
      <div class="tools">
        <button class="icon ghost" data-link="${d.id}" title="Link para o cliente marcar o local e acompanhar" aria-label="Link do cliente">${icon('link')}</button>
        <button class="icon ghost" data-locate="${d.id}" title="${d.lat == null ? 'Marcar no mapa' : 'Ver no mapa'}" aria-label="Ver no mapa">${icon('pin')}</button>
        <button class="icon ghost" data-edit="${d.id}" title="Editar" aria-label="Editar">${icon('edit')}</button>
        <button class="icon ghost danger" data-del="${d.id}" title="Excluir" aria-label="Excluir">${icon('trash')}</button>
      </div>
    </li>`;
}

function renderDeliveries() {
  const ds = state.deliveries;
  const pending = ds.filter((d) => d.status === 'pendente');
  $('countInfo').textContent = ds.length;

  $('dlvFilter').innerHTML = FILTERS.map(([key, label, fn]) => {
    const n = ds.filter(fn).length;
    if (key !== 'all' && key !== state.filter && !n) return '';
    return `<button type="button" data-f="${key}" class="${state.filter === key ? 'active' : ''}" aria-pressed="${state.filter === key}">${label}<span class="n">${n}</span></button>`;
  }).join('');
  $('dlvFilter').classList.toggle('hidden', !ds.length);

  const fn = (FILTERS.find((f) => f[0] === state.filter) || FILTERS[0])[2];
  const shown = ds.filter(fn);

  // seleção
  const visiblePending = shown.filter((d) => d.status === 'pendente');
  const nSel = state.selected.size;
  $('assignBar').classList.toggle('hidden', !pending.length);
  $('assignBar').classList.toggle('active', nSel > 0);
  $('selectAll').checked = visiblePending.length > 0 && visiblePending.every((d) => state.selected.has(d.id));
  $('selectAll').indeterminate = nSel > 0 && !$('selectAll').checked;
  $('selInfo').textContent = nSel ? `${nSel} selecionada${nSel > 1 ? 's' : ''}` : 'Selecionar';
  $('assignBtn').disabled = !nSel;

  if (!ds.length) {
    $('deliveries').innerHTML = '<li class="empty">Nenhuma entrega nesta data.<br>Adicione em <b>Nova entrega</b> acima.</li>';
    return;
  }
  if (!shown.length) {
    $('deliveries').innerHTML = '<li class="empty">Nenhuma entrega neste filtro.</li>';
    return;
  }

  // agrupa por entregador, na ordem do cadastro; "sem entregador" primeiro (precisa de ação)
  const groups = [{ id: null, name: 'Sem entregador', color: '#6b7785' }, ...state.drivers.map((d) => ({ id: d.id, name: d.name, color: driverColor(d.id) }))];
  const known = new Set(state.drivers.map((d) => d.id));
  $('deliveries').innerHTML = groups.map((g) => {
    const items = sortDeliveries(shown.filter((d) => (g.id === null ? !d.driver_id || !known.has(d.driver_id) : d.driver_id === g.id)));
    if (!items.length) return '';
    const done = items.filter((d) => d.status !== 'pendente').length;
    return `<li class="group-head"><span class="dot" style="background:${g.color}"></span>${esc(g.name)}<span class="meta">${items.length}${done ? ` · ${done} concluída${done > 1 ? 's' : ''}` : ''}</span></li>`
      + items.map(deliveryItem).join('');
  }).join('');
}

$('dlvFilter').addEventListener('click', (e) => {
  const f = e.target.closest('[data-f]')?.dataset.f;
  if (!f) return;
  state.filter = f;
  renderDeliveries();
});

$('selectAll').addEventListener('change', (e) => {
  const fn = (FILTERS.find((f) => f[0] === state.filter) || FILTERS[0])[2];
  for (const d of state.deliveries.filter(fn)) {
    if (d.status !== 'pendente') continue;
    if (e.target.checked) state.selected.add(d.id); else state.selected.delete(d.id);
  }
  renderDeliveries();
});

$('assignBtn').addEventListener('click', async () => {
  if (!state.selected.size) return toast('Marque as entregas que quer atribuir.');
  const driverId = $('assignDriver').value || null;
  const done = busy($('assignBtn'));
  try {
    const r = await api('/api/deliveries/assign', { method: 'POST', body: { ids: [...state.selected], driver_id: driverId } });
    state.selected.clear();
    const name = driverId ? driverById(Number(driverId))?.name : null;
    toast(`${r.changed} entrega(s) ${name ? `atribuída(s) a ${name}` : 'sem entregador'}. Gere a rota para recalcular.`, 'success');
    await refresh();
  } catch (err) { toast(err.message, 'error'); } finally { done(); }
});

$('deliveries').addEventListener('change', async (e) => {
  const t = e.target;
  if (t.dataset.sel) {
    if (t.checked) state.selected.add(Number(t.dataset.sel)); else state.selected.delete(Number(t.dataset.sel));
    renderDeliveries();
  } else if (t.dataset.assign) {
    try {
      await api(`/api/deliveries/${t.dataset.assign}`, { method: 'PUT', body: { driver_id: t.value || null } });
    } catch (err) { toast(err.message, 'error'); }
    await refresh();
  }
});

function focusDelivery(id, { pan = true, scroll = false } = {}) {
  const d = state.deliveries.find((x) => x.id === id);
  if (!d) return;
  state.focus = id;
  document.querySelectorAll('#deliveries .dlv.focus').forEach((el) => el.classList.remove('focus'));
  const li = document.querySelector(`#deliveries .dlv[data-id="${id}"]`);
  li?.classList.add('focus');
  if (scroll && li) li.scrollIntoView({ behavior: 'smooth', block: 'center' });
  if (pan && d.lat != null) {
    showMapOnMobile();
    map.setView([d.lat, d.lng], Math.max(map.getZoom(), 16));
    markers.get(id)?.openPopup();
  }
}

$('deliveries').addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset.focus) { e.preventDefault(); focusDelivery(Number(e.target.dataset.focus)); }
});

$('deliveries').addEventListener('click', async (e) => {
  const f = e.target.closest('[data-focus]');
  if (f) return focusDelivery(Number(f.dataset.focus));
  const t = e.target.closest('button');
  if (!t) return;
  const d = state.deliveries.find((x) => String(x.id) === (t.dataset.locate || t.dataset.edit || t.dataset.del || t.dataset.link));
  if (!d) return;
  if (t.dataset.link) {
    try {
      state.openLink = state.openLink?.id === d.id ? null : { id: d.id, token: await getLink(d.id) };
    } catch (err) { toast(err.message, 'error'); }
    return renderDeliveries();
  }
  if (t.dataset.del) {
    if (!await confirmDialog('Excluir entrega?', `A entrega de <b>${esc(d.customer_name || 'cliente sem nome')}</b> será removida deste dia.`, 'Excluir', true)) return;
    await api(`/api/deliveries/${d.id}`, { method: 'DELETE' }).catch((err) => toast(err.message, 'error'));
    return refresh();
  }
  if (t.dataset.edit) {
    const r = await ask({
      title: 'Editar entrega',
      fields: [
        { name: 'customer_name', label: 'Nome do cliente', value: d.customer_name || '' },
        { name: 'notes', label: 'Observações internas (o cliente não vê)', type: 'textarea', value: d.notes || '', placeholder: 'Ex.: apto 32, ponto de referência, cobrar na entrega' },
      ],
      ok: 'Salvar',
    });
    if (!r) return;
    try {
      await api(`/api/deliveries/${d.id}`, { method: 'PUT', body: r });
      toast('Entrega atualizada.', 'success');
    } catch (err) { toast(err.message, 'error'); }
    return refresh();
  }
  if (t.dataset.locate) {
    if (d.lat == null) {
      showMapOnMobile();
      const c = map.getCenter();
      await api(`/api/deliveries/${d.id}`, { method: 'PUT', body: { lat: c.lat, lng: c.lng } });
      await refresh();
      toast('Arraste o pino até o local correto.');
    } else {
      focusDelivery(d.id);
    }
  }
});

// ---------- mapa ----------
function driverStartIcon(color) {
  return L.divIcon({
    className: '',
    html: `<div class="depot-pin" style="background:${color}">${icon('bike')}</div>`,
    iconSize: [32, 32],
    iconAnchor: [16, 16],
  });
}

function renderLegend() {
  const counts = {};
  for (const d of state.deliveries) if (d.status === 'pendente') counts[d.driver_id || 0] = (counts[d.driver_id || 0] || 0) + 1;
  const rows = state.drivers.filter((d) => counts[d.id]).map((d) => `<div class="lg-row"><span class="dot" style="background:${driverColor(d.id)}"></span>${esc(d.name)} <span class="muted">${counts[d.id]}</span></div>`);
  if (counts[0]) rows.push(`<div class="lg-row"><span class="dot" style="background:#555"></span>Sem entregador <span class="muted">${counts[0]}</span></div>`);
  $('legend').innerHTML = rows.join('');
}

function render(fit = false) {
  updateDateBar();
  renderSummary();
  renderDrivers();
  renderDeliveries();
  renderRoutes();
  renderLegend();
  layers.clearLayers();
  markers.clear();
  const bounds = [];
  const m = state.me;
  if (m.depot_lat != null) {
    L.marker([m.depot_lat, m.depot_lng], { icon: depotIcon(), zIndexOffset: 900, title: 'Base padrão' }).bindPopup('Base padrão').addTo(layers);
    bounds.push([m.depot_lat, m.depot_lng]);
  }
  for (const r of state.routes) {
    if (r.geometry) L.geoJSON(r.geometry, { style: { color: driverColor(r.driver_id), weight: 5, opacity: 0.75 } }).addTo(layers);
  }
  for (const dr of state.drivers) {
    if (dr.start_lat == null || dr.start_stale) continue;
    L.marker([dr.start_lat, dr.start_lng], { icon: driverStartIcon(driverColor(dr.id)), zIndexOffset: 1000, title: dr.name })
      .bindPopup(`<b>${esc(dr.name)}</b><br>Ponto de partida ${esc(ago(dr.start_updated_at))}`).addTo(layers);
    bounds.push([dr.start_lat, dr.start_lng]);
  }
  for (const d of state.deliveries) {
    if (d.lat == null) continue;
    const color = d.status !== 'pendente' ? '#9aa4ae' : d.driver_id ? driverColor(d.driver_id) : '#555';
    const drName = driverById(d.driver_id)?.name;
    const marker = L.marker([d.lat, d.lng], {
      icon: numberedIcon(d.stop_order || '•', color), draggable: d.status === 'pendente', title: d.customer_name || 'Sem nome',
    })
      .bindPopup(`<b>${esc(d.customer_name || 'Sem nome')}</b><br>${esc(drName ? `Entregador: ${drName}` : 'Sem entregador')}${d.reference ? `<br>📝 ${esc(d.reference)}` : ''}${d.notes ? `<br><i>${esc(d.notes)}</i>` : ''}${d.eta ? `<br>Chegada ≈ ${esc(d.eta)}` : ''}${d.status === 'pendente' ? '<br><span class="muted">Arraste o pino para ajustar</span>' : ''}`)
      .addTo(layers);
    marker.on('click', () => { if (!isMobile()) focusDelivery(d.id, { pan: false, scroll: true }); });
    marker.on('dragend', async () => {
      const p = marker.getLatLng();
      await api(`/api/deliveries/${d.id}`, { method: 'PUT', body: { lat: p.lat, lng: p.lng, address: 'Ajustado no mapa' } });
      toast('Local atualizado. Gere a rota de novo para recalcular.', 'success');
      refresh();
    });
    markers.set(d.id, marker);
    bounds.push([d.lat, d.lng]);
  }
  if (fit && bounds.length) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
}

// ---------- rotas ----------
async function planRoutes(driverIds, button) {
  const done = busy(button, 'Calculando…');
  $('planInfo').innerHTML = '<p class="muted" style="margin:.4rem 0 0">Calculando a melhor ordem…</p>';
  try {
    const r = await api('/api/routes/plan', { method: 'POST', body: { date: $('date').value, driver_ids: driverIds } });
    const ok = r.results.filter((x) => x.ok);
    const bad = r.results.filter((x) => !x.ok);
    const first = ok[0];
    const how = first
      ? `${first.engine === 'vroom' ? 'VROOM' : 'otimizador embutido'} · ${first.matrixSource === 'osrm' ? 'distâncias reais pelas ruas' : 'distâncias estimadas (configure o OSRM para precisão)'}`
      : '';
    $('planInfo').innerHTML = (ok.length ? `<p class="muted" style="margin:.4rem 0 0">${icon('check')} Rota gerada: <b>${ok.map((x) => esc(x.name)).join(', ')}</b>. <span title="${esc(how)}">${esc(how)}</span></p>` : '')
      + (bad.length ? `<p class="warn">${bad.map((x) => `${esc(x.name)}: ${esc(x.error)}`).join('<br>')}</p>` : '');
    if (ok.length) toast(ok.length === 1 ? `Rota de ${ok[0].name} pronta.` : `${ok.length} rotas prontas.`, 'success');
    await refresh(true);
    if (ok.length) showMapOnMobile();
  } catch (err) {
    $('planInfo').innerHTML = `<p class="warn">${esc(err.message)}</p>`;
  } finally {
    done();
  }
}

$('planBtn').addEventListener('click', async () => {
  const unassigned = state.deliveries.filter((d) => d.status === 'pendente' && !d.driver_id).length;
  if (!state.deliveries.some((d) => d.status === 'pendente' && d.driver_id)) {
    return toast('Atribua entregas aos entregadores antes de gerar as rotas.', 'error');
  }
  if (unassigned && !await confirmDialog('Há entregas sem entregador',
    `${plural(unassigned, 'entrega ainda está', 'entregas ainda estão')} sem entregador e vai${unassigned > 1 ? 'o' : ''} ficar de fora das rotas.`,
    'Gerar mesmo assim')) return;
  planRoutes(null, $('planBtn'));
});

function renderRoutes() {
  $('routesSec').classList.toggle('hidden', !state.routes.length);
  $('routes').innerHTML = state.routes.map((r) => {
    const link = `${location.origin}/e/${r.token}`;
    const msg = encodeURIComponent(`Olá ${r.driver_name || ''}! Sua rota de hoje (${r.stops} entregas): ${link}`);
    const wa = r.driver_phone ? `https://wa.me/${waPhone(r.driver_phone)}?text=${msg}` : `https://wa.me/?text=${msg}`;
    const color = driverColor(r.driver_id);
    const pct = r.stops ? Math.round((r.done / r.stops) * 100) : 0;
    return `
    <div class="route-card" style="border-left-color:${color}">
      <div class="row" style="flex-wrap:nowrap"><div class="title">${esc(r.driver_name || 'Entregador removido')}</div>
        <span class="muted shrink">${r.done}/${r.stops} feitas</span></div>
      <div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%;background:${color}"></i></div>
      <div class="meta" style="margin-bottom:.5rem">${plural(r.stops, 'parada', 'paradas')} · ${fmtKm(r.distance_m)} · ${fmtDuration(r.duration_s)}</div>
      <div class="acts">
        <a href="${wa}" target="_blank" rel="noopener" class="btn small primary">${icon('chat')} WhatsApp</a>
        <a href="${link}" target="_blank" rel="noopener" class="btn small">${icon('external')} Abrir</a>
        <button type="button" class="small" data-copy="${esc(link)}">${icon('copy')} Copiar</button>
      </div>
    </div>`;
  }).join('');
}

start();
