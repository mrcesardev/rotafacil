/* Início: visão geral do dia e do desempenho no período. */
const $ = (id) => document.getElementById(id);
const nf0 = new Intl.NumberFormat('pt-BR');
const nf1 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const ddmm = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const longDay = (iso) => `${WEEK[new Date(`${iso}T12:00:00Z`).getUTCDay()]}, ${brDate(iso)}`;
let me;
let period = '30';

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

function stat({ label, value, unit = '', sub = '', href, icon: ic, warn }) {
  const tag = href ? 'a' : 'div';
  return `<${tag} class="stat ${warn ? 'warn-stat' : ''}" ${href ? `href="${href}"` : ''}>
    <div class="lbl">${ic ? icon(ic) : ''}${esc(label)}</div>
    <div class="val">${value}${unit ? `<small>${unit}</small>` : ''}</div>
    ${sub ? `<div class="sub">${sub}</div>` : ''}</${tag}>`;
}

/** Variação contra o período anterior, já dizendo se é bom ou ruim. */
function delta(cur, prev, { higherIsBetter = true, asPoints = false } = {}) {
  if (cur == null || prev == null || (!asPoints && !prev)) return '<span>sem comparação</span>';
  const diff = asPoints ? Math.round((cur - prev) * 100) : Math.round(((cur - prev) / prev) * 100);
  if (!diff) return '<span>igual ao período anterior</span>';
  const good = (diff > 0) === higherIsBetter;
  return `<span class="${good ? 'up' : 'down'}">${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)}${asPoints ? ' p.p.' : '%'}</span> vs. período anterior`;
}

// ---------- hoje ----------
async function loadToday() {
  const today = me.today;
  $('todayLabel').textContent = `· ${longDay(today)}`;
  const [drivers, deliveries, routes, pins] = await Promise.all([
    api('/api/drivers'), api(`/api/deliveries?date=${today}`), api(`/api/routes?date=${today}`),
    api(`/api/reports/far-from-pin?from=${shiftDate(today, -29)}&to=${today}`).catch(() => ({ pending: 0 })),
  ]);
  const pending = deliveries.filter((d) => d.status === 'pendente');
  const delivered = deliveries.filter((d) => d.status === 'entregue').length;
  const failed = deliveries.filter((d) => d.status === 'falhou').length;
  const unassigned = pending.filter((d) => !d.driver_id);
  const noLoc = deliveries.filter((d) => d.lat == null);
  const waiting = pending.filter((d) => d.public_token && !d.customer_confirmed_at);
  const active = new Set(pending.filter((d) => d.driver_id).map((d) => d.driver_id));

  $('todayStats').innerHTML = [
    stat({ label: 'Entregas hoje', value: nf0.format(deliveries.length), icon: 'inbox', href: '/operacao',
      sub: deliveries.length ? `${delivered} entregue${delivered === 1 ? '' : 's'} · ${failed} não entregue${failed === 1 ? '' : 's'}` : 'Nenhuma entrega ainda' }),
    stat({ label: 'Pendentes', value: nf0.format(pending.length), icon: 'clock', href: '/operacao?filtro=pending',
      sub: deliveries.length ? `${Math.round(((deliveries.length - pending.length) / deliveries.length) * 100)}% do dia concluído` : '' }),
    stat({ label: 'Sem entregador', value: nf0.format(unassigned.length), icon: 'alert', href: '/operacao?filtro=unassigned',
      warn: unassigned.length > 0, sub: unassigned.length ? 'Atribua antes de gerar as rotas' : 'Tudo atribuído' }),
    stat({ label: 'Entregadores na rua', value: nf0.format(active.size), unit: ` / ${drivers.length}`, icon: 'bike', href: '/entregadores',
      sub: `${plural(routes.length, 'rota gerada', 'rotas geradas')}` }),
  ].join('');

  // rotas de hoje
  const color = (id) => { const i = drivers.findIndex((d) => d.id === id); return i >= 0 ? COLORS[i % COLORS.length] : '#888'; };
  $('todayRoutes').innerHTML = routes.length ? routes.map((r) => {
    const p = r.stops ? Math.round((r.done / r.stops) * 100) : 0;
    return `<div class="route-mini"><span class="dot" style="background:${color(r.driver_id)}"></span>
      <div class="nm">${esc(r.driver_name || 'Entregador removido')}</div>
      <div class="muted">${r.done}/${r.stops} · ${fmtKm(r.distance_m)}</div>
      <div class="bar" role="progressbar" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(r.driver_name || '')}"><i style="width:${p}%;background:${color(r.driver_id)}"></i></div></div>`;
  }).join('')
    : `<div class="empty-state">${icon('route')}<div>Nenhuma rota gerada hoje.</div>
       <a href="/operacao" class="btn small primary" style="margin-top:.7rem">${icon('nav')} Montar as rotas</a></div>`;

  // alertas
  const noStart = drivers.filter((d) => active.has(d.id) && (d.start_lat == null || d.start_stale) && me.depot_lat == null);
  const toPlan = [...active].filter((id) => !routes.some((r) => r.driver_id === id));
  const items = [];
  if (!drivers.length) items.push(['wait', 'bike', 'Comece cadastrando seus <b>entregadores</b>', '/entregadores', 'Cadastrar']);
  if (unassigned.length) items.push(['bad', 'alert', `<b>${unassigned.length}</b> entrega${unassigned.length > 1 ? 's' : ''} sem entregador`, '/operacao?filtro=unassigned', 'Atribuir']);
  if (noLoc.length) items.push(['bad', 'pin', `<b>${noLoc.length}</b> entrega${noLoc.length > 1 ? 's' : ''} sem localização`, '/operacao?filtro=noloc', 'Marcar']);
  if (noStart.length) items.push(['bad', 'bike', `${noStart.map((d) => esc(d.name)).join(', ')} sem ponto de partida`, '/operacao', 'Definir']);
  if (toPlan.length) items.push(['wait', 'route', `<b>${toPlan.length}</b> entregador${toPlan.length > 1 ? 'es' : ''} com entregas e sem rota`, '/operacao', 'Gerar']);
  if (waiting.length) items.push(['wait', 'clock', `<b>${waiting.length}</b> cliente${waiting.length > 1 ? 's' : ''} ainda não marcou o local`, '/operacao', 'Ver']);
  if (pins.pending) items.push(['wait', 'pin', `<b>${pins.pending}</b> entrega${pins.pending > 1 ? 's' : ''} longe do pino para revisar (30 dias)`, '/relatorios#pinCard', 'Revisar']);
  $('alerts').innerHTML = items.length
    ? items.map(([k, ic, txt, href, cta]) => `<li><span class="ic ${k}">${icon(ic)}</span><div class="txt">${txt}</div><a class="btn small" href="${href}">${cta}</a></li>`).join('')
    : `<li><span class="ic ok">${icon('check')}</span><div class="txt">Tudo em ordem por aqui.</div></li>`;
}

// ---------- desempenho ----------
async function loadPeriod() {
  const today = me.today;
  const [from, to] = range(period, today);
  const n = days(from, to);
  const pTo = shiftDate(from, -1);
  const pFrom = shiftDate(pTo, -(n - 1));
  $('periodLabel').textContent = `${brDate(from)} a ${brDate(to)} · comparado com ${brDate(pFrom)} a ${brDate(pTo)}`;
  $('histLink').href = `/entregas?de=${from}&ate=${to}`;
  const [cur, prev] = await Promise.all([
    api(`/api/reports/drivers?from=${from}&to=${to}`),
    api(`/api/reports/drivers?from=${pFrom}&to=${pTo}`),
  ]);
  const t = cur.totals;
  const pt = prev.totals;
  $('perfStats').innerHTML = [
    stat({ label: 'Entregas', value: nf0.format(t.deliveries), sub: delta(t.deliveries, pt.deliveries) }),
    stat({ label: 'Taxa de sucesso', value: pct(t.success_rate), sub: delta(t.success_rate, pt.success_rate, { asPoints: true }) }),
    stat({ label: 'No horário', value: pct(t.on_time_rate), sub: delta(t.on_time_rate, pt.on_time_rate, { asPoints: true }) }),
    stat({ label: 'Km planejados', value: nf1.format(t.km_planned), unit: ' km',
      sub: t.deliveries ? `${nf1.format(t.km_planned / Math.max(1, t.deliveries))} km por entrega` : '' }),
    stat({ label: 'Longe do pino', value: nf0.format(t.far_from_pin), href: '/relatorios#pinCard', warn: t.far_from_pin > 0,
      sub: delta(t.far_from_pin, pt.far_from_pin, { higherIsBetter: false }) }),
  ].join('');

  // série diária (todos os entregadores somados), com os dias sem rota zerados
  const cats = eachDay(from, to);
  const byDay = new Map(cats.map((d) => [d, { delivered: 0, failed: 0, pending: 0, km: 0, with_eta: 0, on_time: 0 }]));
  for (const r of cur.daily) {
    const a = byDay.get(r.date);
    if (!a) continue;
    a.delivered += r.delivered; a.failed += r.failed; a.pending += r.pending;
    a.km += r.km_planned; a.with_eta += r.with_eta; a.on_time += r.on_time;
  }
  const rows = cats.map((d) => byDay.get(d));
  Charts.columns($('chDaily'), {
    title: 'Entregas por dia', categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia', rows,
    series: [
      { key: 'delivered', label: 'Entregues', color: 'var(--series-1)' },
      { key: 'failed', label: 'Não entregues', color: 'var(--s-bad)' },
      { key: 'pending', label: 'Pendentes', color: 'var(--s-neutral)' },
    ],
    empty: 'Nenhuma rota neste período.',
  });
  Charts.line($('chOnTime'), {
    title: 'Pontualidade por dia', label: 'No horário', categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    values: rows.map((r) => (r.with_eta ? r.on_time / r.with_eta : null)), yMax: 1, yFmt: (v) => `${Math.round(v * 100)}%`,
    tipExtra: (i) => (rows[i].with_eta ? `<div class="r"><span>Entregas com previsão</span><b>${rows[i].with_eta}</b></div>` : ''),
    empty: 'Sem entregas com previsão neste período.',
  });
  Charts.barsH($('chDrivers'), {
    title: 'Entregas por entregador', catHead: 'Entregador', valueHead: 'Entregas',
    rows: cur.drivers.map((d) => ({
      label: d.name, value: d.deliveries, href: `/entregador?id=${d.driver_id}`,
      tip: `<div class="r"><span>Entregues</span><b>${d.delivered}</b></div><div class="r"><span>Sucesso</span><b>${pct(d.success_rate)}</b></div>`
        + `<div class="r"><span>No horário</span><b>${pct(d.on_time_rate)}</b></div><div class="r"><span>Km planejados</span><b>${nf1.format(d.km_planned)}</b></div>`,
    })),
    empty: 'Nenhuma rota neste período.',
  });
  Charts.columns($('chKm'), {
    title: 'Km planejados por dia', categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    rows: rows.map((r) => ({ km: Math.round(r.km * 10) / 10 })), yFmt: (v) => nf1.format(v).replace(',0', ''),
    series: [{ key: 'km', label: 'Km planejados', color: 'var(--series-1)' }],
    empty: 'Nenhuma rota neste período.',
  });
}

$('period').addEventListener('click', (e) => {
  const b = e.target.closest('[data-p]');
  if (!b || b.dataset.p === period) return;
  period = b.dataset.p;
  $('period').querySelectorAll('[data-p]').forEach((x) => x.classList.toggle('active', x === b));
  loadPeriod().catch((err) => toast(err.message, 'error'));
});

/* ---------- primeiros passos (contas novas) ---------- */
const STEPS = {
  base: ['Defina a base', 'O endereço de onde os entregadores saem. É o ponto de partida das rotas.', '/configuracoes', 'Definir base', 'settings'],
  drivers: ['Cadastre seus entregadores', 'Nome e WhatsApp de quem faz as entregas.', '/entregadores', 'Cadastrar entregador', 'bike'],
  deliveries: ['Lance as entregas', 'Cole os pedidos com o link do Google Maps, coordenadas ou endereço. Clientes que já compraram são reconhecidos.', '/operacao', 'Lançar entregas', 'plus'],
  route: ['Gere a rota', 'Atribua as entregas a um entregador e gere a rota na melhor ordem.', '/operacao', 'Gerar rota', 'route'],
  driver_used: ['Envie o link ao entregador', 'Ele abre no celular, segue a ordem e marca cada entrega. Você acompanha tudo por aqui.', '/operacao', 'Enviar link', 'link'],
  team: ['Convide sua equipe', 'Dê acesso ao painel para quem ajuda na operação.', '/equipe', 'Convidar', 'shield'],
  whatsapp: ['Receba pedidos pelo WhatsApp', 'Localizações enviadas pelos clientes viram entregas sozinhas.', '/configuracoes', 'Configurar', 'chat'],
};

async function loadOnboarding() {
  const ob = await api('/api/onboarding');
  const box = $('onboard');
  if (ob.dismissed) { box.hidden = true; return; }
  const req = ob.steps.filter((s) => !s.optional);
  const done = req.filter((s) => s.done).length;
  const next = req.find((s) => !s.done);
  const ownerOnly = (s) => s.key === 'base' || s.key === 'whatsapp' || s.key === 'team';
  const item = (s) => {
    const [title, text, href, cta, ic] = STEPS[s.key];
    const cur = s === next;
    const blocked = ownerOnly(s) && !Shell.isOwner && !s.done;
    const expanded = cur || s.optional; // só o próximo passo (e os opcionais) mostram detalhes
    const titleHtml = !s.done && !expanded ? `<a href="${href}">${title}</a>` : title;
    return `<li class="ob-step ${s.done ? 'done' : ''} ${cur ? 'current' : ''}">
      <span class="ob-check" aria-hidden="true">${s.done ? icon('check') : icon(ic)}</span>
      <div class="grow">
        <div class="ob-title">${titleHtml}${s.optional ? ' <span class="chip">opcional</span>' : ''}<span class="sr-only">${s.done ? ' (concluído)' : ''}</span></div>
        ${s.done || !expanded ? '' : `<div class="muted ob-text">${text}${blocked ? ' <b>Só o dono da conta pode fazer isso.</b>' : ''}</div>`}
      </div>
      ${s.done || blocked || !expanded ? '' : `<a href="${href}" class="btn small ${cur ? 'primary' : ''}">${cta}</a>`}
    </li>`;
  };
  box.innerHTML = ob.complete
    ? `<div class="panel-head"><h2 id="onboardTitle">🎉 Tudo pronto!</h2><button type="button" class="small ghost" data-dismiss>Fechar</button></div>
       <p class="panel-sub" style="margin:0">Sua operação já está rodando: entregas lançadas, rota gerada e o entregador usando o link.
       ${ob.steps.some((s) => s.optional && !s.done) ? 'Ainda dá para:' : ''}</p>
       <ul class="ob-list">${ob.steps.filter((s) => s.optional && !s.done).map(item).join('')}</ul>`
    : `<div class="panel-head"><h2 id="onboardTitle">Primeiros passos</h2>
         <button type="button" class="small ghost" data-dismiss title="Você pode reabrir em Configurações">Ocultar guia</button></div>
       <p class="panel-sub">Faltam ${plural(req.length - done, 'passo', 'passos')} para sua primeira entrega com rota.</p>
       <div class="ob-progress" role="progressbar" aria-label="Progresso" aria-valuemin="0" aria-valuemax="${req.length}" aria-valuenow="${done}">
         <span style="width:${(done / req.length) * 100}%"></span></div>
       <div class="muted ob-count">${done} de ${req.length} concluídos</div>
       <ol class="ob-list">${req.map(item).join('')}</ol>
       <details class="ob-more"><summary>Mais opções</summary><ul class="ob-list">${ob.steps.filter((s) => s.optional).map(item).join('')}</ul></details>`;
  box.hidden = false;
}

$('onboard').addEventListener('click', async (e) => {
  if (!e.target.closest('[data-dismiss]')) return;
  $('onboard').hidden = true;
  track('guia.ocultar');
  await api('/api/onboarding', { method: 'PUT', body: { dismissed: true } }).catch(() => {});
  toast('Guia ocultado. Dá para reabrir em Configurações.');
});

(async () => {
  me = await Shell.boot('inicio');
  loadOnboarding().catch(() => {});
  const h = Number(new Intl.DateTimeFormat('pt-BR', { hour: 'numeric', hour12: false, timeZone: me.timezone }).format(new Date()));
  $('hello').textContent = `${h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'}, ${me.user.name.split(' ')[0]}`;
  await Promise.all([loadToday(), loadPeriod()]).catch((err) => toast(err.message, 'error'));
})();
