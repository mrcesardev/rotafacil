/* Entregas: histórico de todos os dias, com busca, filtros, paginação e CSV.
   O estado fica na URL (?de=&ate=&q=&situacao=&entregador=&p=) para dar para
   voltar, recarregar e mandar o link para alguém da equipe. */
const $ = (id) => document.getElementById(id);
const PAGE = 50;
const STATUS = [
  ['', 'Todas', 'total'],
  ['pendente', 'Pendentes', 'pendente'],
  ['entregue', 'Entregues', 'entregue'],
  ['falhou', 'Não entregues', 'falhou'],
];
const CHIP = { pendente: ['wait', 'Pendente'], entregue: ['ok', 'Entregue'], falhou: ['bad', 'Não entregue'] };

const st = { from: '', to: '', q: '', status: '', driver: '', page: 0 };
let drivers = [];
let colorOf = {};
let seq = 0;
let timer;
let last = null;

const today = () => Shell.me.today;
const weekday = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('pt-BR', { weekday: 'long', timeZone: 'UTC' });
const hhmm = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: Shell.me.timezone });

function query(extra = {}) {
  const p = new URLSearchParams({ from: st.from, to: st.to, limit: PAGE, offset: st.page * PAGE, ...extra });
  if (st.q) p.set('q', st.q);
  if (st.status) p.set('status', st.status);
  if (st.driver) p.set('driver_id', st.driver);
  return p.toString();
}

function syncUrl() {
  const p = new URLSearchParams();
  p.set('de', st.from);
  p.set('ate', st.to);
  if (st.q) p.set('q', st.q);
  if (st.status) p.set('situacao', st.status);
  if (st.driver) p.set('entregador', st.driver);
  if (st.page) p.set('p', st.page + 1);
  history.replaceState(null, '', `${location.pathname}?${p}`);
}

function readUrl() {
  const p = new URLSearchParams(location.search);
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
  st.to = isDate(p.get('ate')) ? p.get('ate') : today();
  st.from = isDate(p.get('de')) ? p.get('de') : shiftDate(st.to, -6);
  st.q = p.get('q') || '';
  st.status = STATUS.some((s) => s[0] && s[0] === p.get('situacao')) ? p.get('situacao') : '';
  st.driver = p.get('entregador') || '';
  st.page = Math.max(0, (parseInt(p.get('p'), 10) || 1) - 1);
}

function renderControls() {
  $('from').value = st.from;
  $('to').value = st.to;
  $('from').max = st.to;
  $('to').min = st.from;
  $('q').value = st.q;
  $('driver').value = st.driver;
  const days = (Date.parse(st.to) - Date.parse(st.from)) / 86400000 + 1;
  document.querySelectorAll('#preset button').forEach((b) => {
    const n = Number(b.dataset.p);
    const on = st.to === today() && (n === 0 ? days === 1 : days === n);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on);
  });
}

function renderChips(counts) {
  $('status').innerHTML = STATUS.map(([k, label, c]) =>
    `<button type="button" data-s="${k}" class="${st.status === k ? 'active' : ''}" aria-pressed="${st.status === k}">${label}<span class="n">${counts ? counts[c] : ''}</span></button>`).join('');
}

function when(d) {
  if (d.status !== 'pendente' && d.completed_at) return `<span title="Concluída">${hhmm(d.completed_at)}</span>`;
  if (d.eta) return `<span class="muted" title="Previsão de chegada">prev. ${esc(d.eta)}</span>`;
  return '<span class="muted">—</span>';
}

function place(d) {
  const where = d.address && !['Marcado pelo cliente', 'Ajustado no mapa'].includes(d.address) ? esc(d.address)
    : d.lat != null ? 'Local no mapa' : '<span class="muted">Sem local</span>';
  return `<div class="hist-place">${where}${d.reference ? `<div class="muted">📝 ${esc(d.reference)}</div>` : ''}</div>`;
}

function row(d) {
  const [cls, label] = CHIP[d.status] || ['', d.status];
  const who = d.driver_id
    ? `<span class="dot" style="background:${colorOf[d.driver_id] || 'var(--border-strong)'}"></span>${esc(d.driver_name || 'Entregador removido')}`
    : '<span class="muted">Sem entregador</span>';
  return `<tr>
    <td class="cell-main">${esc(d.customer_name || 'Cliente apagado (LGPD)')}${d.stop_order ? ` <span class="muted hist-seq">#${d.stop_order}</span>` : ''} ${qtyChip(d.quantity)}
      ${d.phone ? `<div class="muted hist-sub">${esc(fmtPhone(d.phone))}</div>` : ''}
      ${d.notes ? `<div class="muted hist-sub">${esc(d.notes)}</div>` : ''}</td>
    <td data-label="Entregador"><span class="hist-driver">${who}</span></td>
    <td data-label="Situação"><span class="chip ${cls}">${label}</span></td>
    <td data-label="Horário">${when(d)}</td>
    <td data-label="Local">${place(d)}</td>
  </tr>`;
}

function render(r) {
  renderChips(r.counts);
  const filtered = st.q || st.status || st.driver;
  if (!r.deliveries.length) {
    $('rows').innerHTML = `<tr><td colspan="5"><div class="empty-state">${icon('inbox')}<div>${filtered
      ? 'Nenhuma entrega com esses filtros.<br><button type="button" class="small" id="clear" style="margin-top:.6rem">Limpar filtros</button>'
      : `Nenhuma entrega entre ${brDate(st.from)} e ${brDate(st.to)}.<br><a href="/operacao" class="btn small primary" style="margin-top:.6rem">Lançar entregas</a>`}</div></div></td></tr>`;
  } else {
    let day = null;
    $('rows').innerHTML = r.deliveries.map((d) => {
      let head = '';
      if (d.date !== day) {
        day = d.date;
        head = `<tr class="day-row"><td colspan="5"><div><b>${brDate(d.date)}</b> <span class="muted">${weekday(d.date)}${d.date === today() ? ' · hoje' : ''}</span>
          <a href="/operacao?data=${d.date}">Abrir na operação →</a></div></td></tr>`;
      }
      return head + row(d);
    }).join('');
  }
  const pages = Math.max(1, Math.ceil(r.total / PAGE));
  const a = r.total ? st.page * PAGE + 1 : 0;
  const b = Math.min(r.total, (st.page + 1) * PAGE);
  $('pager').innerHTML = r.total ? `<span class="muted">${a}–${b} de ${plural(r.total, 'entrega', 'entregas')}</span>
    <span class="grow"></span>
    <button type="button" class="small" data-go="-1" ${st.page === 0 ? 'disabled' : ''}>${icon('left')} Anterior</button>
    <span class="muted">Página ${st.page + 1} de ${pages}</span>
    <button type="button" class="small" data-go="1" ${st.page >= pages - 1 ? 'disabled' : ''}>Próxima ${icon('right')}</button>` : '';
}

async function load() {
  syncUrl();
  renderControls();
  const my = ++seq;
  $('rows').setAttribute('aria-busy', 'true');
  try {
    const r = await api(`/api/deliveries/history?${query()}`);
    if (my !== seq) return;
    // página além do fim (ex.: filtro mudou): volta para a última que existe
    if (!r.deliveries.length && r.total && st.page > 0) { st.page = Math.ceil(r.total / PAGE) - 1; return load(); }
    last = r;
    render(r);
  } catch (e) {
    if (my === seq) toast(e.message, 'error');
  } finally {
    if (my === seq) $('rows').removeAttribute('aria-busy');
  }
}

const reload = () => { st.page = 0; load(); };
const tracked = new Set();
const trackOnce = (n) => { if (!tracked.has(n)) { tracked.add(n); track(n); } };

$('preset').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const n = Number(b.dataset.p);
  st.to = today();
  st.from = n === 0 ? st.to : shiftDate(st.to, -(n - 1));
  reload();
});
$('from').addEventListener('change', () => {
  if (!$('from').value) return;
  st.from = $('from').value;
  if (st.from > st.to) st.to = st.from;
  reload();
});
$('to').addEventListener('change', () => {
  if (!$('to').value) return;
  st.to = $('to').value;
  if (st.from > st.to) st.from = st.to;
  reload();
});
$('q').addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(() => { st.q = $('q').value.trim(); if (st.q) trackOnce('entregas.busca'); reload(); }, 300);
});
$('driver').addEventListener('change', () => { st.driver = $('driver').value; trackOnce('entregas.filtro_entregador'); reload(); });
$('status').addEventListener('click', (e) => {
  const b = e.target.closest('[data-s]');
  if (!b) return;
  st.status = b.dataset.s;
  reload();
});
$('pager').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b || b.disabled) return;
  st.page += Number(b.dataset.go);
  load().then(() => $('rows').closest('.panel').scrollIntoView({ block: 'start', behavior: 'smooth' }));
});
$('rows').addEventListener('click', (e) => {
  if (!e.target.closest('#clear')) return;
  Object.assign(st, { q: '', status: '', driver: '' });
  reload();
});

$('csv').addEventListener('click', async () => {
  if (!last || !last.total) return toast('Não há entregas para exportar com esses filtros.');
  track('entregas.csv');
  const MAX = 5000;
  const done = busy($('csv'), 'Gerando…');
  try {
    const all = [];
    for (let off = 0; off < Math.min(last.total, MAX); off += 500) {
      const r = await api(`/api/deliveries/history?${query({ limit: 500, offset: off })}`);
      all.push(...r.deliveries);
      if (r.deliveries.length < 500) break;
    }
    const cell = (v) => {
      const s = v == null ? '' : String(v);
      return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Data', 'Cliente', 'Telefone', 'Entregador', 'Ordem', 'Quantidade', 'Situação', 'Previsão', 'Concluída', 'Endereço', 'Referência', 'Latitude', 'Longitude', 'Observações'];
    const lines = all.map((d) => [
      brDate(d.date), d.customer_name, d.phone, d.driver_name || (d.driver_id ? '' : 'Sem entregador'), d.stop_order, d.quantity,
      (CHIP[d.status] || [, d.status])[1], d.eta, d.completed_at ? hhmm(d.completed_at) : '',
      d.address, d.reference, d.lat, d.lng, d.notes,
    ]);
    const csv = '﻿' + [head, ...lines].map((l) => l.map(cell).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `rotafacil-entregas-${st.from}-a-${st.to}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(last.total > MAX ? `Exportadas as ${MAX} primeiras de ${last.total}. Diminua o período para pegar o resto.` : `${plural(all.length, 'entrega exportada', 'entregas exportadas')}.`, 'success');
  } catch (e) {
    toast(e.message, 'error');
  } finally { done(); }
});

(async () => {
  await Shell.boot('entregas');
  readUrl();
  drivers = await api('/api/drivers').catch(() => []);
  drivers.forEach((d, i) => { colorOf[d.id] = COLORS[i % COLORS.length]; });
  $('driver').insertAdjacentHTML('beforeend', drivers.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join(''));
  if (st.driver && !$('driver').querySelector(`option[value="${CSS.escape(st.driver)}"]`)) st.driver = '';
  renderChips(null);
  await load();
})();
