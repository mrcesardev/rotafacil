/* Desempenho de um entregador: hoje, período, gráficos, comparação com a equipe e dia a dia. */
const $ = (id) => document.getElementById(id);
const nf0 = new Intl.NumberFormat('pt-BR');
const nf1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const ddmm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const longDay = (iso) => `${WEEK[new Date(`${iso}T12:00:00Z`).getUTCDay()]}, ${brDate(iso)}`;
const id = Number(new URLSearchParams(location.search).get('id'));
let me;
let driver = null;     // cadastro (null se foi removido)
let color = '#6b7785';
let period = '30';
let cur = null;        // relatório do período (toda a equipe)

function range(p, today) {
  if (p === 'month') return [`${today.slice(0, 8)}01`, today];
  return [shiftDate(today, -(Number(p) - 1)), today];
}
const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
function eachDay(from, to) {
  const out = [];
  for (let d = from; d <= to; d = shiftDate(d, 1)) out.push(d);
  return out;
}

function stat({ label, value, unit = '', sub = '', warn }) {
  return `<div class="stat ${warn ? 'warn-stat' : ''}"><div class="lbl">${esc(label)}</div>
    <div class="val">${value}${unit ? `<small>${unit}</small>` : ''}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
}
function delta(c, p, { higherIsBetter = true, asPoints = false } = {}) {
  if (c == null || p == null || (!asPoints && !p)) return '';
  const diff = asPoints ? Math.round((c - p) * 100) : Math.round(((c - p) / p) * 100);
  if (!diff) return '<span>= período anterior</span>';
  const good = (diff > 0) === higherIsBetter;
  return `<span class="${good ? 'up' : 'down'}">${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)}${asPoints ? ' p.p.' : '%'}</span> vs. anterior`;
}
const sep = (a, b) => [a, b].filter(Boolean).join(' · ');

// ---------- perfil ----------
function renderProfile(name, archived) {
  $('title').textContent = name;
  document.title = `${name} · RotaFácil`;
  $('profile').innerHTML = `
    <span class="avatar" style="background:${color}">${esc(initials(name))}</span>
    <div class="who"><div class="nm">${esc(name)} ${archived ? '<span class="chip">removido</span>' : ''}</div>
      <div class="muted">${driver ? esc(fmtPhone(driver.phone) || 'Sem WhatsApp') : 'Não faz mais parte da equipe; o histórico continua aqui.'}</div>
      ${driver ? `<div class="muted" style="margin-top:.2rem">${icon('pin')} ${driver.start_lat == null ? 'Sem ponto de partida'
        : driver.start_stale ? 'Posição antiga' : `Partida: ${esc(driver.start_address || 'definida')}`}</div>` : ''}</div>
    ${driver ? `<div class="acts">
      ${driver.phone ? `<a class="btn small" href="https://wa.me/${waPhone(driver.phone)}" target="_blank" rel="noopener">${icon('chat')} WhatsApp</a>` : ''}
      <button type="button" class="small" id="editDriver">${icon('edit')} Editar</button></div>` : ''}`;
  $('editDriver')?.addEventListener('click', async () => {
    const r = await ask({
      title: `Editar ${driver.name}`,
      fields: [
        { name: 'name', label: 'Nome', value: driver.name, required: true },
        { name: 'phone', label: 'WhatsApp (opcional)', type: 'tel', value: driver.phone || '' },
      ],
      ok: 'Salvar',
    });
    if (!r) return;
    try {
      driver = await api(`/api/drivers/${id}`, { method: 'PUT', body: r });
      renderProfile(driver.name, false);
      toast('Entregador atualizado.', 'success');
    } catch (e) { toast(e.message, 'error'); }
  });
}

// ---------- hoje ----------
async function renderToday() {
  const today = me.today;
  $('todayLabel').textContent = `· ${longDay(today)}`;
  const [routes, deliveries] = await Promise.all([api(`/api/routes?date=${today}`), api(`/api/deliveries?date=${today}`)]);
  const route = routes.find((r) => r.driver_id === id);
  const mine = deliveries.filter((d) => d.driver_id === id);
  const pend = mine.filter((d) => d.status === 'pendente').length;
  const ok = mine.filter((d) => d.status === 'entregue').length;
  const bad = mine.filter((d) => d.status === 'falhou').length;
  if (!mine.length && !route) {
    $('today').innerHTML = `<div class="empty-state" style="padding:1.2rem">${icon('inbox')}<div>Sem entregas hoje.</div>
      <a href="/operacao" class="btn small" style="margin-top:.6rem">${icon('map')} Ir para a operação do dia</a></div>`;
    return;
  }
  const done = ok + bad;
  const p = mine.length ? Math.round((done / mine.length) * 100) : 0;
  const next = mine.filter((d) => d.status === 'pendente' && d.stop_order).sort((a, b) => a.stop_order - b.stop_order)[0];
  const link = route ? `${location.origin}/e/${route.token}` : null;
  $('today').innerHTML = `
    <div class="today-grid">
      <div><div class="k">Entregas</div><div class="v">${mine.length}</div></div>
      <div><div class="k">Entregues</div><div class="v">${ok}</div></div>
      <div><div class="k">Não entregues</div><div class="v">${bad}</div></div>
      <div><div class="k">Pendentes</div><div class="v">${pend}</div></div>
      <div><div class="k">Rota</div><div class="v" style="font-size:1rem">${route ? sep(fmtKm(route.distance_m), fmtDuration(route.duration_s)) : '<span class="muted">não gerada</span>'}</div></div>
    </div>
    <div class="today-bar" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100" aria-label="Progresso de hoje"><i style="width:${p}%;background:${color}"></i></div>
    <div class="row" style="justify-content:space-between">
      <span class="muted">${p}% concluído${next ? ` · próxima: <b>${esc(next.customer_name || 'cliente')}</b>${next.eta ? ` ≈ ${esc(next.eta)}` : ''}` : ''}</span>
      <span class="shrink row">
        ${link ? `<a class="btn small" href="${link}" target="_blank" rel="noopener">${icon('external')} Ver a rota dele</a>
          <button type="button" class="small" data-copy="${esc(link)}">${icon('copy')} Copiar link</button>` : ''}
        <a class="btn small primary" href="/operacao">${icon('map')} Operação</a>
      </span>
    </div>`;
}
document.addEventListener('click', async (e) => {
  const l = e.target.closest('[data-copy]')?.dataset.copy;
  if (!l) return;
  await navigator.clipboard.writeText(l).catch(() => {});
  toast('Link copiado.', 'success');
});

// ---------- período ----------
async function loadPeriod() {
  const [from, to] = range(period, me.today);
  const n = days(from, to);
  const pTo = shiftDate(from, -1);
  const pFrom = shiftDate(pTo, -(n - 1));
  $('periodLabel').textContent = `${brDate(from)} a ${brDate(to)} · comparado com ${brDate(pFrom)} a ${brDate(pTo)}`;
  let prev;
  [cur, prev] = await Promise.all([
    api(`/api/reports/drivers?from=${from}&to=${to}`),
    api(`/api/reports/drivers?from=${pFrom}&to=${pTo}`),
  ]);
  const d = cur.drivers.find((x) => x.driver_id === id);
  const pd = prev.drivers.find((x) => x.driver_id === id);
  const team = cur.totals;
  if (!driver && d) renderProfile(d.name, true);

  if (!d) {
    $('stats').innerHTML = `<div class="panel empty-state" style="grid-column:1/-1">${icon('route')}<div>Nenhuma rota deste entregador no período.</div></div>`;
    ['chDaily', 'chOnTime', 'chKm', 'rank'].forEach((k) => { $(k).innerHTML = '<div class="viz-empty">Sem dados no período.</div>'; });
    $('daily').querySelector('tbody').innerHTML = '<tr><td colspan="9" class="muted">Sem dados no período.</td></tr>';
    return;
  }
  const kmPer = (x) => (x?.deliveries ? x.km_planned / x.deliveries : null);
  $('stats').innerHTML = [
    stat({ label: 'Entregas', value: nf0.format(d.deliveries), sub: sep(`${d.days} dia${d.days > 1 ? 's' : ''} de rota`, delta(d.deliveries, pd?.deliveries)) }),
    stat({ label: 'Taxa de sucesso', value: pct(d.success_rate), sub: sep(`equipe ${pct(team.success_rate)}`, delta(d.success_rate, pd?.success_rate, { asPoints: true })) }),
    stat({ label: 'No horário', value: pct(d.on_time_rate), sub: sep(`equipe ${pct(team.on_time_rate)}`, delta(d.on_time_rate, pd?.on_time_rate, { asPoints: true })) }),
    stat({ label: 'Atraso médio', value: d.late ? `+${d.avg_delay_min}` : '—', unit: d.late ? ' min' : '', sub: d.late ? `${d.late} entrega${d.late > 1 ? 's' : ''} atrasada${d.late > 1 ? 's' : ''}` : 'Sem atrasos' }),
    stat({ label: 'Km planejados', value: nf1.format(d.km_planned), unit: ' km', sub: kmPer(d) != null ? `${nf1.format(kmPer(d))} km/entrega · equipe ${nf1.format(kmPer(team) || 0)}` : '' }),
    stat({ label: 'Km pelo GPS', value: nf1.format(d.km_gps), unit: ' km', sub: `estimado · GPS em ${pct(d.gps_coverage)} das paradas` }),
    stat({ label: 'Longe do pino', value: nf0.format(d.far_from_pin), warn: d.far_from_pin > 0, sub: d.far_from_pin ? '<a href="/relatorios#pinCard">revisar nos relatórios</a>' : 'Todas no lugar certo' }),
  ].join('');

  // séries diárias deste entregador
  const cats = eachDay(from, to);
  const mineDaily = new Map(cur.daily.filter((r) => r.driver_id === id).map((r) => [r.date, r]));
  const rows = cats.map((c) => mineDaily.get(c) || null);
  const z = (r, k) => (r ? r[k] : 0);
  Charts.columns($('chDaily'), {
    title: `Entregas por dia de ${d.name}`, categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    rows: rows.map((r) => ({ delivered: z(r, 'delivered'), failed: z(r, 'failed'), pending: z(r, 'pending') })),
    series: [
      { key: 'delivered', label: 'Entregues', color: 'var(--series-1)' },
      { key: 'failed', label: 'Não entregues', color: 'var(--s-bad)' },
      { key: 'pending', label: 'Pendentes', color: 'var(--s-neutral)' },
    ],
  });
  Charts.line($('chOnTime'), {
    title: `Pontualidade de ${d.name}`, label: 'No horário', categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    values: rows.map((r) => (r && r.with_eta ? r.on_time_rate : null)), yMax: 1, yFmt: (v) => `${Math.round(v * 100)}%`,
    ref: team.on_time_rate, refLabel: 'equipe',
    tipExtra: (i) => (rows[i]?.late ? `<div class="r"><span>Atraso médio</span><b>+${rows[i].avg_delay_min} min</b></div>` : ''),
    empty: 'Sem entregas com previsão neste período.',
  });
  Charts.columns($('chKm'), {
    title: `Km planejados por dia de ${d.name}`, categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    rows: rows.map((r) => ({ km: z(r, 'km_planned') })), yFmt: (v) => nf1.format(v).replace(',0', ''),
    series: [{ key: 'km', label: 'Km planejados', color: 'var(--series-1)' }],
    tipExtra: (i) => (rows[i] ? `<div class="r"><span>Km pelo GPS</span><b>${nf1.format(rows[i].km_gps)}</b></div>` : ''),
  });

  renderRank(d);
  renderDaily(cats, mineDaily);
}

/** Posição do entregador em cada indicador, numa faixa com todos da equipe. */
function renderRank(d) {
  const all = cur.drivers;
  const kmPer = (x) => (x.deliveries ? x.km_planned / x.deliveries : null);
  const metrics = [
    { label: 'Entregas', get: (x) => x.deliveries, fmt: nf0.format, better: 'high' },
    { label: 'Taxa de sucesso', get: (x) => x.success_rate, fmt: pct, better: 'high' },
    { label: 'No horário', get: (x) => x.on_time_rate, fmt: pct, better: 'high' },
    { label: 'Km por entrega', get: kmPer, fmt: (v) => `${nf1.format(v)} km`, better: 'low' },
  ];
  if (all.length < 2) {
    $('rank').innerHTML = '<div class="viz-empty">Só ele rodou neste período: não há com quem comparar.</div>';
    return;
  }
  $('rank').innerHTML = `<div class="legend"><span><i style="background:var(--series-1);border-radius:50%"></i>${esc(d.name)}</span>
      <span><i style="background:var(--s-neutral);border-radius:50%"></i>Outros entregadores</span><span><i class="line" style="background:var(--muted)"></i>Média da equipe</span></div>`
    + metrics.map((m) => {
      const vals = all.map((x) => ({ id: x.driver_id, name: x.name, v: m.get(x) })).filter((x) => x.v != null);
      const mine = vals.find((x) => x.id === d.driver_id);
      if (!mine) return '';
      const sorted = [...vals].sort((a, b) => (m.better === 'high' ? b.v - a.v : a.v - b.v));
      const pos = sorted.findIndex((x) => x.id === d.driver_id) + 1;
      const lo = Math.min(...vals.map((x) => x.v));
      const hi = Math.max(...vals.map((x) => x.v));
      const at = (v) => (hi === lo ? 50 : 4 + ((v - lo) / (hi - lo)) * 92);
      const avg = vals.reduce((a, x) => a + x.v, 0) / vals.length;
      return `<div class="rank-row">
        <div>${esc(m.label)} <span class="muted">· ${esc(m.fmt(mine.v))}</span></div>
        <div class="pos">${pos}º <span class="muted" style="font-weight:400">de ${vals.length}</span></div>
        <div class="track" aria-label="${esc(m.label)}: ${pos}º de ${vals.length}">
          <i class="team" style="left:${at(avg)}%" title="Média da equipe: ${esc(m.fmt(avg))}"></i>
          ${vals.filter((x) => x.id !== d.driver_id).map((x) => `<i style="left:${at(x.v)}%;background:var(--s-neutral)" title="${esc(x.name)}: ${esc(m.fmt(x.v))}"></i>`).join('')}
          <i style="left:${at(mine.v)}%;background:var(--series-1);z-index:1" title="${esc(d.name)}: ${esc(m.fmt(mine.v))}"></i>
        </div></div>`;
    }).join('')
    + `<p class="muted" style="margin:.6rem 0 0;font-size:.78rem">${metrics.find((m) => m.better === 'low') ? 'Em “Km por entrega”, menos é melhor.' : ''}</p>`;
}

function renderDaily(cats, mineDaily) {
  const list = cats.filter((c) => mineDaily.has(c)).reverse();
  $('daily').querySelector('tbody').innerHTML = list.length ? list.map((c) => {
    const r = mineDaily.get(c);
    return `<tr><td class="cell-main">${longDay(c)}</td>
      <td data-label="Entregas" class="num">${r.deliveries}</td><td data-label="Entregues" class="num">${r.delivered}</td>
      <td data-label="Não entregues" class="num">${r.failed}</td><td data-label="Km planejados" class="num">${nf1.format(r.km_planned)}</td>
      <td data-label="Km GPS" class="num">${nf1.format(r.km_gps)}</td><td data-label="No horário" class="num">${pct(r.on_time_rate)}</td>
      <td data-label="Atraso médio" class="num">${r.late ? `+${r.avg_delay_min} min` : '—'}</td><td data-label="Longe do pino" class="num">${r.far_from_pin}</td></tr>`;
  }).join('') : '<tr><td colspan="9" class="muted">Sem rotas no período.</td></tr>';
}

$('csv').addEventListener('click', () => {
  track('entregador.csv');
  const rows = (cur?.daily || []).filter((r) => r.driver_id === id);
  if (!rows.length) return toast('Nada para exportar neste período.');
  const num = (x) => String(x).replace('.', ',');
  const share = (x) => (x == null ? '' : num(Math.round(x * 1000) / 10));
  const head = ['Data', 'Entregas', 'Entregues', 'Não entregues', 'Pendentes', 'Km planejados', 'Km GPS (estimado)', 'No horário %', 'Atraso médio (min)', 'Longe do pino'];
  const lines = rows.map((r) => [brDate(r.date), r.deliveries, r.delivered, r.failed, r.pending, num(r.km_planned), num(r.km_gps), share(r.on_time_rate), r.avg_delay_min, r.far_from_pin]);
  const csv = '﻿' + [head, ...lines].map((l) => l.join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `rotafacil-${($('title').textContent || 'entregador').toLowerCase().replace(/\s+/g, '-')}-${cur.from}-a-${cur.to}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$('period').addEventListener('click', (e) => {
  const b = e.target.closest('[data-p]');
  if (!b || b.dataset.p === period) return;
  period = b.dataset.p;
  $('period').querySelectorAll('[data-p]').forEach((x) => x.classList.toggle('active', x === b));
  loadPeriod().catch((err) => toast(err.message, 'error'));
});

(async () => {
  me = await Shell.boot('entregadores');
  if (!id) { location.replace('/entregadores'); return; }
  const list = await api('/api/drivers');
  const i = list.findIndex((x) => x.id === id);
  driver = i >= 0 ? list[i] : null;
  if (driver) {
    color = COLORS[i % COLORS.length];
    renderProfile(driver.name, false);
  } else {
    $('title').textContent = 'Entregador removido';
  }
  await Promise.all([driver ? renderToday() : Promise.resolve(($('today').innerHTML = '<p class="muted">Não faz mais parte da equipe.</p>')), loadPeriod()])
    .catch((err) => toast(err.message, 'error'));
})();
