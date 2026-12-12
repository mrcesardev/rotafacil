/* Painel do operador: cada entregador tem sua rota, saindo de onde ele está. */
const $ = (id) => document.getElementById(id);
const state = {
  me: null, drivers: [], deliveries: [], routes: [], picking: null, selected: new Set(), openLink: null,
  filter: 'all', focus: null,
};
let map;
let layers;
const markers = new Map(); // id da entrega → marcador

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
const isMobile = () => window.matchMedia('(max-width: 800px)').matches;

// ---------- inicialização ----------
async function start() {
  state.me = await Shell.boot('operacao');
  const q = new URLSearchParams(location.search);
  if (FILTERS.some((f) => f[0] === q.get('filtro'))) state.filter = q.get('filtro');
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.get('data') || '')) $('date').value = q.get('data');
  if (!map) {
    ({ map } = await makeMap('map'));
    layers = L.layerGroup().addTo(map);
    map.on('click', onMapClick);
  }
  $('date').value = $('date').value || state.me.today;
  await refresh(true);
  if (state.filter !== 'all') $('dlvSec').scrollIntoView({ block: 'start' });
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
  if (p.type === 'driver') {
    await setDriverStart(p.id, lat, lng, 'Marcado no mapa', 'mapa');
  }
}

// ---------- local salvo do cliente ----------
function placeText(c) {
  if (c.lat == null) return 'Sem local salvo';
  const who = c.verified_by === 'cliente' ? ' · ✅ marcado pelo cliente' : c.verified_by === 'operador' ? ' · ✅ corrigido pelo operador' : '';
  return `📍 ${esc(c.address && c.address !== 'Marcado pelo cliente' ? c.address : `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`)}${c.reference ? ` · 📝 ${esc(c.reference)}` : ''}${who}`;
}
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

// ---------- busca do cliente (nome ou telefone) e fila ----------
// Escolher um cliente na busca coloca ele na fila; "Adicionar todos" cria as entregas de uma vez.
const cust = { list: [], active: -1, timer: null, seq: 0, queue: [] };
const inQueue = (id) => cust.queue.some((c) => c.id === id);
const MAX_QTY = 99;
const hasDeliveryToday = (id) => state.deliveries.some((d) => d.customer_id === id && d.status === 'pendente');

function clearSearch() {
  clearTimeout(cust.timer);
  cust.seq++;
  cust.list = [];
  cust.active = -1;
  renderSuggest();
  $('linkName').value = '';
  $('linkPhone').value = '';
}

function queueCustomer(c) {
  const q = cust.queue.find((x) => x.id === c.id);
  if (q) {
    // escolher de novo o mesmo cliente soma mais uma entrega para ele
    q.qty = Math.min((q.qty || 1) + 1, MAX_QTY);
    toast(`${c.name || 'Esse cliente'}: ${q.qty} entregas.`);
  } else cust.queue.push({ ...c, qty: 1 });
  clearSearch();
  renderQueue();
  $('linkName').focus();
}

function renderQueue() {
  const n = cust.queue.length;
  const total = cust.queue.reduce((t, c) => t + (c.qty || 1), 0);
  $('custQueue').classList.toggle('hidden', !n);
  $('queueAdd').classList.toggle('hidden', !n);
  $('queueAdd').innerHTML = `${icon('check')} ${total > n ? `Adicionar ${total} entregas` : `Adicionar ${n === 1 ? 'o cliente' : `os ${n}`} à rota`}`;
  $('linkSubmit').classList.toggle('primary', !n);
  $('queueTitle').textContent = `Fila (${n})`;
  $('queueList').innerHTML = cust.queue.map((c) => `
    <li><div class="grow"><div class="title">${esc(c.name || 'Sem nome')}${c.phone ? ` <span class="muted">${esc(fmtPhone(c.phone))}</span>` : ''}`
      + `${c.lat == null ? ' <span class="chip wait" title="Sem local salvo: depois de adicionar, envie o link para o cliente marcar no mapa">sem local: vai receber link</span>' : ''}`
      + `${hasDeliveryToday(c.id) ? ' <span class="chip info" title="Esse cliente já está nas entregas do dia">já tem entrega no dia</span>' : ''}</div>
      <div class="muted">${placeText(c)}</div></div>
      <span class="qty-step" role="group" aria-label="Entregas para ${esc(c.name || 'o cliente')}">
        <button type="button" class="small" data-qty="${c.id}" data-d="-1" ${(c.qty || 1) <= 1 ? 'disabled' : ''} aria-label="Uma entrega a menos">−</button>
        <output title="Entregas para este cliente">${c.qty || 1}</output>
        <button type="button" class="small" data-qty="${c.id}" data-d="1" ${(c.qty || 1) >= MAX_QTY ? 'disabled' : ''} aria-label="Uma entrega a mais">+</button>
      </span>
      <button type="button" class="small shrink" data-unqueue="${c.id}" title="Tirar da fila" aria-label="Tirar ${esc(c.name || 'cliente')} da fila">${icon('x')}</button></li>`).join('');
}

function renderSuggest() {
  const box = $('custSuggest');
  box.classList.toggle('hidden', !cust.list.length);
  box.innerHTML = cust.list.map((c, i) => `
    <li role="option" data-i="${i}" class="${i === cust.active ? 'active' : ''}" aria-selected="${i === cust.active}">
      <div class="title">${esc(c.name || 'Sem nome')}${c.phone ? ` <span class="muted">${esc(fmtPhone(c.phone))}</span>` : ''}${inQueue(c.id) ? ' <span class="chip ok">✓ na fila</span>' : ''}</div>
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
  $(id).addEventListener('input', () => lookup($(id).value));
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
      queueCustomer(cust.list[cust.active]);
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
  queueCustomer(cust.list[Number(li.dataset.i)]);
});
$('queueList').addEventListener('click', (e) => {
  const step = e.target.closest('[data-qty]');
  if (step) {
    const c = cust.queue.find((x) => String(x.id) === step.dataset.qty);
    if (c) c.qty = Math.min(Math.max((c.qty || 1) + Number(step.dataset.d), 1), MAX_QTY);
    return renderQueue();
  }
  const id = e.target.closest('[data-unqueue]')?.dataset.unqueue;
  if (!id) return;
  cust.queue = cust.queue.filter((c) => String(c.id) !== id);
  renderQueue();
  renderSuggest();
});
$('queueClear').addEventListener('click', () => {
  cust.queue = [];
  renderQueue();
  renderSuggest();
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#linkForm')) $('custSuggest').classList.add('hidden');
});

async function addQueue() {
  const queue = cust.queue.slice();
  if (!queue.length) return;
  const done = busy($('queueAdd'), 'Adicionando…');
  try {
    const { results } = await api('/api/deliveries/customers', {
      method: 'POST',
      body: { date: $('date').value, items: queue.map((c) => ({ customer_id: c.id, quantity: c.qty || 1 })), driver_id: $('linkDriver').value || null },
    });
    const byId = new Map(queue.map((c) => [c.id, c]));
    const ok = results.filter((r) => r.ok);
    const saved = ok.filter((r) => r.recurring).length;
    const needLink = ok.filter((r) => !r.recurring);
    const failed = results.filter((r) => !r.ok);
    const items = ok.reduce((t, r) => t + (r.quantity || 1), 0);
    let html = `<p class="note ok" style="margin:.6rem 0 0">${icon('check')} ${plural(ok.length, 'cliente adicionado', 'clientes adicionados')}${items > ok.length ? ` (${items} entregas)` : ''}${saved ? `, ${saved} no local salvo` : ''}.</p>`;
    if (failed.length) {
      html += `<p class="note" style="margin:.4rem 0 0">Não encontrados (talvez apagados): ${failed.map((r) => esc(byId.get(r.customer_id)?.name || `#${r.customer_id}`)).join(', ')}.</p>`;
    }
    for (const r of needLink) {
      const c = byId.get(r.customer_id) || {};
      const token = await getLink(r.id).catch(() => null);
      html += `<p class="muted" style="margin:.7rem 0 0"><b>${esc(c.name || 'Cliente')}</b> não tem local salvo. Envie o link para marcar o local:</p>`
        + (token ? shareBox({ customer_name: c.name, phone: c.phone }, token) : '<p class="note">Não deu para criar o link. Use o link da entrega na lista.</p>');
    }
    $('linkResult').innerHTML = html;
    cust.queue = [];
    renderQueue();
    await refresh(true);
  } catch (err) {
    toast(err.message, 'error'); // a fila continua como estava para tentar de novo
  } finally {
    done();
  }
}
$('queueAdd').addEventListener('click', addQueue);

// cliente novo (não está na busca): cria a entrega e o link para ele marcar o local
async function createForCustomer() {
  const name = $('linkName').value.trim();
  if (!name) {
    $('linkName').focus();
    return toast(cust.queue.length ? 'Para a fila, escolha o cliente na lista da busca.' : 'Informe o nome do cliente ou o número do pedido.', 'error');
  }
  const done = busy($('linkSubmit'), 'Criando…');
  try {
    const { delivery, recurring, matched_by: matchedBy } = await api('/api/deliveries', {
      method: 'POST',
      body: { date: $('date').value, customer_name: name, phone: $('linkPhone').value, driver_id: $('linkDriver').value || null },
    });
    const how = matchedBy === 'nome' ? ' (achado pelo nome)' : matchedBy === 'telefone' ? ' (achado pelo telefone)' : '';
    const token = await getLink(delivery.id);
    $('linkResult').innerHTML = `<p class="muted" style="margin:.7rem 0 0">Link criado para <b>${esc(delivery.customer_name || name)}</b>. Envie para o cliente marcar o local:</p>`
      + (recurring ? `<p class="note ok" style="margin:.3rem 0">Cliente recorrente${how}: já usamos o último local dele. O link serve para confirmar ou mudar.</p>` : '')
      + shareBox(delivery, token);
    clearSearch();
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
  createForCustomer();
});

document.addEventListener('click', async (e) => {
  const link = e.target.closest('[data-copy]')?.dataset.copy;
  if (!link) return;
  await navigator.clipboard.writeText(link).catch(() => {});
  toast('Link copiado.', 'success');
});

// confirmações dos clientes aparecem sem recarregar a página
function autoRefresh() {
  if (!state.me || document.visibilityState !== 'visible' || state.picking) return;
  if (document.querySelector('dialog[open]')) return;
  // pausa só enquanto a pessoa digita ou escolhe num campo da lista; botão ou
  // caixa de seleção com foco não atrapalham (a seleção é mantida no refresh)
  const el = document.activeElement;
  if (el?.closest('#deliveries, #drivers') && el.matches('select, textarea, input:not([type=checkbox])')) return;
  refresh().catch(() => {});
}
setInterval(autoRefresh, 30000);
// ao voltar para a página (ex.: depois de mandar o link no WhatsApp), atualiza na hora
document.addEventListener('visibilitychange', autoRefresh);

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
    const items = results.reduce((n, r) => n + (r.quantity || 1), 0);
    $('bulkResult').innerHTML = `<p class="note ${bad.length ? '' : 'ok'}" style="margin:0">${icon('check')} ${okN} de ${results.length} localizadas${rec ? ` (${rec} no local salvo do cliente)` : ''}${items > results.length ? `, ${items} entregas no total` : ''}.</p>`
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
      <span class="badge" style="background:${color}">${stopLabel(d)}</span>
      <div class="grow">
        <div class="who"><span class="title" data-focus="${d.id}" role="button" tabindex="0">${esc(d.customer_name || 'Sem nome')}</span>
          ${qtyChip(d.quantity)}${d.eta && pend ? `<span class="eta">≈ ${esc(d.eta)}</span>` : ''}${statusChip(d)}${customerChip(d)}</div>
        <div class="meta">${where}</div>
        ${d.reference ? `<div class="meta">📝 ${esc(d.reference)}</div>` : ''}
        ${d.notes ? `<div class="meta"><i>${esc(d.notes)}</i></div>` : ''}
        ${pend ? `<select class="inline" data-assign="${d.id}" aria-label="Entregador de ${esc(d.customer_name || 'entrega')}">${options}</select>` : ''}
      </div>
      <div class="tools">
        <button class="icon ghost" data-link="${d.id}" title="Link para o cliente marcar o local e acompanhar" aria-label="Link do cliente">${icon('link')}</button>
        <button class="icon ghost" data-locate="${d.id}" title="${d.lat == null ? 'Marcar no mapa' : 'Ver no mapa'}" aria-label="Ver no mapa">${icon('pin')}</button>
        <button class="icon ghost" data-edit="${d.id}" title="Editar" aria-label="Editar">${icon('edit')}</button>
        <button class="icon ghost danger" data-del="${d.id}" title="Excluir" aria-label="Excluir">${icon('trash')}</button>
      </div>
      ${state.openLink?.id === d.id ? shareBox(d, state.openLink.token) : ''}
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
        { name: 'quantity', label: 'Quantidade de entregas para este cliente', type: 'number', value: String(d.quantity || 1) },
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
  renderQueue();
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
      icon: numberedIcon(stopLabel(d), color), draggable: d.status === 'pendente', title: d.customer_name || 'Sem nome',
    })
      .bindPopup(`<b>${esc(d.customer_name || 'Sem nome')}</b>${d.quantity > 1 ? ` · 📦 ${d.quantity} entregas` : ''}<br>${esc(drName ? `Entregador: ${drName}` : 'Sem entregador')}${d.reference ? `<br>📝 ${esc(d.reference)}` : ''}${d.notes ? `<br><i>${esc(d.notes)}</i>` : ''}${d.eta ? `<br>Chegada ≈ ${esc(d.eta)}` : ''}${d.status === 'pendente' ? '<br><span class="muted">Arraste o pino para ajustar</span>' : ''}`)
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
      ? (first.engine === 'google'
        ? 'Google Maps · distâncias reais pelas ruas'
        : `${first.engine === 'vroom' ? 'VROOM' : 'otimizador embutido'} · ${first.matrixSource === 'osrm' ? 'distâncias reais pelas ruas' : 'distâncias estimadas (configure o OSRM para precisão)'}`)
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
