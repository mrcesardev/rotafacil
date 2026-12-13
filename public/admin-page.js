/* Painel admin do RotaFácil: visão geral, contas, erros e sugestões.
   Só para os e-mails em ADMIN_EMAILS (o servidor recusa os demais). */
const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('pt-BR');
const ddmm = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const longDay = (iso) => `${WEEK[new Date(`${iso}T12:00:00Z`).getUTCDay()]}, ${brDate(iso)}`;
const when = (ts) => (ts ? new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
function ago(ts) {
  if (!ts) return 'nunca';
  const m = Math.round((Date.now() - new Date(ts)) / 60000);
  if (m < 2) return 'agora';
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return `há ${plural(d, 'dia', 'dias')}`;
}

const STATUS = {
  ativa: ['ok', 'Ativa', 'Usou nos últimos 7 dias e completou os primeiros passos'],
  configurando: ['info', 'Configurando', 'Ainda não completou os primeiros passos'],
  parada: ['wait', 'Parada', 'Sem uso há mais de 7 dias'],
  sem_uso: ['bad', 'Sem uso', 'Nunca usou depois do cadastro'],
};
const STEP_LABEL = {
  signup: 'Conta criada', base: 'Base definida', drivers: 'Entregador cadastrado',
  deliveries: 'Entregas lançadas', route: 'Rota gerada', driver_used: 'Entregador usou',
};
const PAGE_LABEL = {
  inicio: 'Início', operacao: 'Operação do dia', entregas: 'Entregas', entregadores: 'Entregadores', entregador: 'Desempenho do entregador',
  clientes: 'Clientes', relatorios: 'Relatórios', equipe: 'Equipe', configuracoes: 'Configurações', admin: 'Painel admin',
};
const FB = { sugestao: ['info', '💡 Sugestão'], problema: ['bad', '🐞 Problema'], elogio: ['ok', '👏 Elogio'] };

let days = 30;
let accounts = [];
let errStatus = 'open';

function stat({ label, value, sub = '', ic, warn }) {
  return `<div class="stat ${warn ? 'warn-stat' : ''}"><div class="lbl">${ic ? icon(ic) : ''}${esc(label)}</div>
    <div class="val">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ''}</div>`;
}

/* ---------- visão geral ---------- */
async function loadOverview() {
  const r = await api(`/api/admin/overview?days=${days}`);
  const t = r.totals;
  $('tzInfo').textContent = `Dias no fuso ${r.tz}.`;
  $('stats').innerHTML = [
    stat({ label: 'Contas', value: nf.format(t.accounts), sub: `+${t.new_accounts} no período`, ic: 'users' }),
    stat({ label: 'Ativas (7 dias)', value: nf.format(t.active_7d), sub: t.accounts ? `${Math.round((t.active_7d / t.accounts) * 100)}% das contas` : '', ic: 'check' }),
    stat({ label: 'Ativas no período', value: nf.format(t.active_period), ic: 'clock' }),
    stat({ label: 'Receita mensal (MRR)', value: new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(t.mrr || 0), sub: `${plural(t.paying || 0, 'assinatura em dia', 'assinaturas em dia')}`, ic: 'card' }),
    stat({ label: 'Entregas lançadas', value: nf.format(t.deliveries), sub: `últimos ${days} dias`, ic: 'inbox' }),
    stat({ label: 'Erros abertos', value: nf.format(t.open_errors), sub: `${nf.format(t.error_hits)} ocorrências no período`, ic: 'alert', warn: t.open_errors > 0 }),
    stat({ label: 'Sugestões novas', value: nf.format(t.unread_feedback), ic: 'chat', warn: t.unread_feedback > 0 }),
  ].join('');
  badges(t);

  const cats = r.daily.map((d) => d.date);
  Charts.line($('chActive'), {
    title: 'Contas ativas por dia', label: 'Contas ativas', categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    values: r.daily.map((d) => d.active), yFmt: (v) => nf.format(Math.round(v)),
    tipExtra: (i) => `<div class="r"><span>Páginas abertas</span><b>${nf.format(r.daily[i].views)}</b></div>`,
  });
  Charts.columns($('chSignups'), {
    title: 'Novas contas por dia', categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    rows: r.daily.map((d) => ({ signups: d.signups })), series: [{ key: 'signups', label: 'Novas contas', color: 'var(--series-1)' }],
    empty: 'Nenhuma conta nova no período.',
  });
  Charts.columns($('chDeliveries'), {
    title: 'Entregas lançadas por dia', categories: cats, catLabel: ddmm, tipTitle: longDay, catHead: 'Dia',
    rows: r.daily.map((d) => ({ deliveries: d.deliveries })), series: [{ key: 'deliveries', label: 'Entregas', color: 'var(--series-1)' }],
    empty: 'Nenhuma entrega no período.',
  });
  const top = r.funnel[0].count;
  $('funnelSub').textContent = `Das ${plural(top, 'conta criada', 'contas criadas')} nos últimos ${days} dias, quantas chegaram a cada passo do guia (em ordem).`;
  Charts.barsH($('chFunnel'), {
    title: 'Funil de ativação', catHead: 'Passo', valueHead: 'Contas',
    rows: top ? r.funnel.map((f, i) => ({
      label: STEP_LABEL[f.key] || f.key, value: f.count,
      tip: `<div class="r"><span>Do total</span><b>${Math.round((f.count / top) * 100)}%</b></div>`
        + (i ? `<div class="r"><span>Do passo anterior</span><b>${r.funnel[i - 1].count ? Math.round((f.count / r.funnel[i - 1].count) * 100) : 0}%</b></div>` : ''),
    })) : [],
    fmt: (v) => (top ? `${nf.format(v)} · ${Math.round((v / top) * 100)}%` : nf.format(v)),
    empty: 'Nenhuma conta criada no período.',
  });
  const usageRows = (list, labelOf) => list.slice(0, 10).map((p) => ({
    label: labelOf(p.name), value: p.hits,
    tip: `<div class="r"><span>Contas diferentes</span><b>${nf.format(p.accounts)}</b></div>`,
  }));
  Charts.barsH($('chPages'), {
    title: 'Páginas mais usadas', catHead: 'Página', valueHead: 'Aberturas',
    rows: usageRows(r.pages, (n) => PAGE_LABEL[n] || n), empty: 'Ainda sem dados de uso no período.',
  });
  Charts.barsH($('chActions'), {
    title: 'Funções usadas', catHead: 'Função', valueHead: 'Usos',
    rows: usageRows(r.actions, (n) => n), empty: 'Ainda sem ações registradas no período.',
  });
}

function badges(t) {
  $('nErr').textContent = t.open_errors || '';
  $('nFb').textContent = t.unread_feedback || '';
}

/* ---------- contas ---------- */
async function loadAccounts() {
  accounts = await api('/api/admin/accounts');
  $('nAcc').textContent = accounts.length;
  renderAccounts();
}

function renderAccounts() {
  const q = $('accQ').value.trim().toLowerCase();
  const st = $('accStatus').value;
  const list = accounts.filter((a) => (!st || a.status === st)
    && (!q || `${a.name} ${a.owner_email || ''}`.toLowerCase().includes(q)));
  $('accRows').innerHTML = list.length ? list.map((a) => {
    const [cls, label, title] = STATUS[a.status];
    return `<tr>
      <td class="cell-main">${esc(a.name)}<div class="muted hist-sub">${esc(a.owner_email || '')} · desde ${when(a.created_at).slice(0, 8)}</div>
        ${a.open_errors ? `<div class="hist-sub" style="color:var(--danger)">${plural(a.open_errors, 'erro aberto', 'erros abertos')}</div>` : ''}</td>
      <td data-label="Uso"><span class="chip ${cls}" title="${title}">${label}</span></td>
      <td data-label="Plano">${planCell(a)}</td>
      <td data-label="Primeiros passos"><span class="steps-meter" title="${a.steps} de ${a.steps_total}">
        <span class="track"><span style="width:${(a.steps / a.steps_total) * 100}%"></span></span>${a.steps}/${a.steps_total}</span></td>
      <td data-label="Usuários" class="num"><button type="button" class="small ghost" data-users="${a.id}" aria-expanded="${openUsers.has(a.id)}"
        title="Ver e excluir usuários">${a.users} ${openUsers.has(a.id) ? '▴' : '▾'}</button></td>
      <td data-label="Entregadores" class="num">${a.drivers_active}</td>
      <td data-label="Entregas (30d / total)" class="num">${nf.format(a.deliveries_30d)} <span class="muted">/ ${nf.format(a.deliveries_total)}</span></td>
      <td data-label="Última atividade" title="${when(a.last_activity)}">${ago(a.last_activity)}</td>
      <td class="acc-acts"><button type="button" class="small ghost" data-bill="${a.id}" aria-expanded="${openBilling.has(a.id)}"
          title="Situação, histórico e conferência com o Asaas">Cobrança ${openBilling.has(a.id) ? '▴' : '▾'}</button>
        <button type="button" class="small ghost" data-acc="${a.id}" data-extend="7" title="Estender o teste grátis em 7 dias">+7 dias</button>
        <button type="button" class="small ghost" data-acc="${a.id}" data-exempt="${!a.billing.exempt}">${a.billing.exempt ? 'Cobrar' : 'Isentar'}</button></td>
    </tr>${openUsers.has(a.id) ? `<tr class="acc-users"><td colspan="9" id="accUsers${a.id}"><span class="muted">Carregando usuários…</span></td></tr>` : ''}${openBilling.has(a.id) ? `<tr class="acc-users"><td colspan="9" id="accBill${a.id}"><span class="muted">Carregando cobrança…</span></td></tr>` : ''}`;
  }).join('') : `<tr><td colspan="9"><div class="empty-state">${icon('users')}<div>Nenhuma conta encontrada.</div></div></td></tr>`;
  list.filter((a) => openUsers.has(a.id)).forEach((a) => loadUsers(a));
  list.filter((a) => openBilling.has(a.id)).forEach((a) => loadBilling(a));
}

/* usuários de uma conta: baixar backup e excluir */
const openUsers = new Set();
const ROLE = { dono: 'Dono', operador: 'Operador' };
async function loadUsers(acc) {
  const cell = $(`accUsers${acc.id}`);
  if (!cell) return;
  try {
    const users = await api(`/api/admin/accounts/${acc.id}/users`);
    cell.innerHTML = users.length ? `<ul class="acc-user-list">${users.map((u) => `<li>
        <span><b>${esc(u.name)}</b> <span class="chip">${ROLE[u.role] || u.role}</span>
          <span class="muted hist-sub">${esc(u.email)} · desde ${when(u.created_at).slice(0, 8)} · uso ${ago(u.last_activity)}</span></span>
        <span class="acc-acts">
          <a class="btn small ghost" href="/api/admin/users/${u.id}/backup" download title="O mesmo arquivo que vai por e-mail">Baixar backup</a>
          <button type="button" class="small danger" data-del-user="${u.id}" data-acc-id="${acc.id}" data-email="${esc(u.email)}"
            data-name="${esc(u.name)}" data-last="${users.length === 1}">Excluir</button>
        </span></li>`).join('')}</ul>` : '<span class="muted">Nenhum usuário.</span>';
  } catch (err) { cell.innerHTML = `<span style="color:var(--danger)">${esc(err.message)}</span>`; }
}

async function deleteUser(btn) {
  const acc = accounts.find((a) => a.id === Number(btn.dataset.accId));
  const last = btn.dataset.last === 'true';
  const { email, name } = btn.dataset;
  const msg = last
    ? `<b>${esc(name)}</b> é o único usuário de <b>${esc(acc?.name || 'empresa')}</b>. Serão apagados também <b>todos os dados da empresa</b>: entregas, clientes, entregadores, rotas e histórico.
       ${acc?.billing?.state && ['ativo', 'aguardando', 'atrasado'].includes(acc.billing.state) ? ' A assinatura no Asaas será cancelada.' : ''}
       Ficam só os registros financeiros (plano e pagamentos).`
    : `O usuário <b>${esc(name)}</b> e o histórico dele (registros de uso, ações e sugestões) serão apagados. A empresa e os outros usuários continuam.`;
  const r = await ask({
    title: 'Excluir usuário?',
    message: `${msg}<br><br>Antes de excluir, um backup do histórico é enviado para <b>${esc(email)}</b> (com cópia para você). Não dá para desfazer.`,
    fields: [{ name: 'confirm', label: 'Digite o e-mail do usuário para confirmar', placeholder: email, required: true }],
    ok: 'Excluir', danger: true,
  });
  if (!r) return;
  if (r.confirm.trim().toLowerCase() !== email.toLowerCase()) { toast('O e-mail digitado não confere. Nada foi excluído.', 'error'); return; }
  btn.disabled = true;
  try {
    const out = await api(`/api/admin/users/${btn.dataset.delUser}`, { method: 'DELETE' });
    toast(out.org_deleted ? 'Usuário e dados da empresa excluídos. Backup enviado por e-mail.'
      : `Usuário excluído. Backup enviado por e-mail.${out.promoted ? ` ${out.promoted} agora é dono.` : ''}`, 'success');
    if (out.org_deleted) openUsers.delete(Number(btn.dataset.accId));
    await loadAccounts();
  } catch (err) { btn.disabled = false; toast(err.message, 'error'); }
}

/* cobrança de uma conta: situação, histórico e conferência com o Asaas */
const openBilling = new Set();
const PLAN_NAME = { basico: 'Básico', pro: 'Pro', empresa: 'Empresa' };
const SUB_STATUS = { none: 'sem assinatura', pending: 'aguardando 1º pagamento', active: 'em dia', overdue: 'com fatura vencida', canceled: 'cancelada' };
const EVENT = {
  PAYMENT_RECEIVED: ['ok', 'Pagamento recebido'], PAYMENT_CONFIRMED: ['ok', 'Pagamento confirmado'],
  PAYMENT_AWAITING_CHARGEBACK_REVERSAL: ['ok', 'Chargeback revertido'],
  PAYMENT_OVERDUE: ['wait', 'Fatura vencida'], PAYMENT_CHARGEBACK_DISPUTE: ['wait', 'Chargeback em disputa'],
  PAYMENT_REFUNDED: ['bad', 'Estorno'], PAYMENT_CHARGEBACK_REQUESTED: ['bad', 'Chargeback'],
  SUBSCRIPTION_DELETED: ['bad', 'Assinatura apagada'], SUBSCRIPTION_INACTIVATED: ['bad', 'Assinatura inativada'],
  PAYMENT_CREATED: ['', 'Fatura criada'], PAYMENT_UPDATED: ['', 'Fatura alterada'], PAYMENT_DELETED: ['', 'Fatura removida'],
  ADMIN_EXEMPT: ['info', 'Isenção (admin)'], ADMIN_TRIAL_EXTENDED: ['info', 'Teste estendido (admin)'], RESYNC: ['info', 'Conferência com o Asaas'],
};
const brl = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
function eventDetail(e) {
  const d = e.detail || {};
  if (e.event === 'ADMIN_EXEMPT') return d.exempt ? 'Conta isenta de cobrança' : 'Isenção removida';
  if (e.event === 'ADMIN_TRIAL_EXTENDED') return `+${plural(d.days, 'dia', 'dias')}, teste até ${when(d.trial_ends_at).slice(0, 8)}`;
  if (e.event === 'RESYNC') {
    return `${plural(d.checked, 'cobrança conferida', 'cobranças conferidas')}, ${d.applied ? `${plural(d.applied, 'situação aplicada', 'situações aplicadas')}` : 'nada faltava'}`
      + (d.changed ? ` · situação: ${BILL[d.before]?.[1] || d.before} → ${BILL[d.after]?.[1] || d.after}` : '');
  }
  return [e.value != null ? brl(e.value) : '', e.due_date ? `vence ${brDate(e.due_date)}` : '', e.payment_id || ''].filter(Boolean).join(' · ');
}
async function loadBilling(acc) {
  const cell = $(`accBill${acc.id}`);
  if (!cell) return;
  try {
    const b = await api(`/api/admin/accounts/${acc.id}/billing`);
    const plan = b.plan ? `${PLAN_NAME[b.plan]}${b.next_plan ? ` (muda para ${PLAN_NAME[b.next_plan]} em ${brDate(b.next_plan_from)})` : ''}` : 'nenhum';
    const facts = [
      ['Plano', plan],
      ['Assinatura', SUB_STATUS[b.subscription_status] || b.subscription_status],
      ['Pago até', b.paid_until ? brDate(b.paid_until) : '—'],
      ['Teste até', when(b.trial_ends_at).slice(0, 8)],
      ...(b.upgrade_plan ? [['Upgrade pendente', `${PLAN_NAME[b.upgrade_plan]}, ${brl(b.upgrade_value)}`]] : []),
      ['Asaas', b.asaas_customer_id ? `${esc(b.asaas_customer_id)}${b.asaas_subscription_id ? ` · ${esc(b.asaas_subscription_id)}` : ''}` : 'nunca assinou'],
    ];
    cell.innerHTML = `<div class="acc-bill">
      <div class="acc-bill-head"><dl class="acc-bill-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
        ${b.can_resync ? `<button type="button" class="small" data-resync="${acc.id}" title="Lê as faturas e a assinatura no Asaas e aplica o que o webhook não trouxe">${icon('refresh')} Conferir com o Asaas</button>` : ''}</div>
      ${b.events.length ? `<table class="acc-bill-events"><thead><tr><th>Quando</th><th>Evento</th><th>Detalhe</th><th>Por</th></tr></thead><tbody>
        ${b.events.map((e) => {
          const [cls, label] = EVENT[e.event] || ['', e.event];
          return `<tr><td title="${when(e.received_at)}">${when(e.received_at)}</td><td><span class="chip ${cls}">${esc(label)}</span></td>
            <td>${esc(eventDetail(e))}</td><td class="muted">${esc(e.actor_email || 'Asaas')}</td></tr>`;
        }).join('')}</tbody></table>` : '<p class="muted">Nenhum evento de cobrança ainda.</p>'}
    </div>`;
  } catch (err) { cell.innerHTML = `<span style="color:var(--danger)">${esc(err.message)}</span>`; }
}
async function resync(btn) {
  btn.disabled = true;
  try {
    const r = await api(`/api/admin/accounts/${btn.dataset.resync}/billing/resync`, { method: 'POST' });
    toast(r.applied.length
      ? `${plural(r.applied.length, 'situação aplicada', 'situações aplicadas')}${r.changed ? `: ${BILL[r.before.state][1]} → ${BILL[r.after.state][1]}` : ''}.`
      : 'Conferido: estava tudo em dia com o Asaas.', 'success');
    await loadAccounts();
  } catch (err) { btn.disabled = false; toast(err.message, 'error'); }
}

const BILL = {
  isento: ['ok', 'Isenta'], teste: ['info', 'Teste'], aguardando: ['info', 'Aguardando'], ativo: ['ok', 'Pagante'],
  atrasado: ['wait', 'Atrasada'], cancelado: ['wait', 'Cancelada'], bloqueado: ['bad', 'Bloqueada'],
};
function planCell(a) {
  const [cls, label] = BILL[a.billing.state] || ['', a.billing.state];
  const plan = a.billing.plan ? ` · ${{ basico: 'Básico', pro: 'Pro', empresa: 'Empresa' }[a.billing.plan]}` : '';
  const extra = a.billing.state === 'teste' ? `${plural(a.billing.trial_days_left, 'dia', 'dias')}` : a.billing.until ? `até ${brDate(a.billing.until)}` : '';
  return `<span class="chip ${cls}">${label}${plan}</span>${extra ? `<div class="muted hist-sub">${extra}</div>` : ''}`;
}

$('accRows').addEventListener('click', async (e) => {
  const tog = e.target.closest('[data-users]');
  if (tog) {
    const id = Number(tog.dataset.users);
    if (openUsers.has(id)) openUsers.delete(id); else openUsers.add(id);
    renderAccounts();
    return;
  }
  const bill = e.target.closest('[data-bill]');
  if (bill) {
    const id = Number(bill.dataset.bill);
    if (openBilling.has(id)) openBilling.delete(id); else openBilling.add(id);
    renderAccounts();
    return;
  }
  const rs = e.target.closest('[data-resync]');
  if (rs) { resync(rs); return; }
  const del = e.target.closest('[data-del-user]');
  if (del) { deleteUser(del); return; }
  const btn = e.target.closest('[data-acc]');
  if (!btn) return;
  const body = btn.dataset.extend ? { extend_trial_days: Number(btn.dataset.extend) } : { exempt: btn.dataset.exempt === 'true' };
  try {
    await api(`/api/admin/accounts/${btn.dataset.acc}/billing`, { method: 'PUT', body });
    toast(btn.dataset.extend ? 'Teste estendido em 7 dias.' : body.exempt ? 'Conta isenta de cobrança.' : 'Isenção removida.', 'success');
    await loadAccounts();
  } catch (err) { toast(err.message, 'error'); }
});

/* ---------- erros ---------- */
async function loadErrors() {
  const list = await api(`/api/admin/errors?status=${errStatus}`);
  $('errRows').innerHTML = list.length ? list.map((e) => `
    <details class="err panel">
      <summary>
        <span class="chip ${e.source === 'servidor' ? 'bad' : 'wait'}">${e.source}</span>
        <span class="err-msg">${esc(e.message)}</span>
        <span class="err-meta"><b>${nf.format(e.count)}×</b> · ${plural(e.accounts, 'conta', 'contas')} · ${ago(e.last_at)}</span>
      </summary>
      <div class="err-body">
        <dl>
          <dt>Onde</dt><dd><code>${esc([e.method, e.path].filter(Boolean).join(' ') || '—')}</code></dd>
          <dt>Primeira vez</dt><dd>${when(e.first_at)}</dd>
          <dt>Última vez</dt><dd>${when(e.last_at)}${e.last_org_name ? ` · ${esc(e.last_org_name)}` : ''}</dd>
          ${e.user_agent ? `<dt>Navegador</dt><dd class="muted">${esc(e.user_agent)}</dd>` : ''}
        </dl>
        ${e.stack ? `<pre class="stack">${esc(e.stack)}</pre>` : ''}
        <button type="button" class="small ${e.resolved_at ? '' : 'primary'}" data-err="${e.id}" data-resolved="${!e.resolved_at}">
          ${e.resolved_at ? 'Reabrir' : `${icon('check')} Marcar como resolvido`}</button>
      </div>
    </details>`).join('')
    : `<div class="panel empty-state">${icon('check')}<div>${errStatus === 'open' ? 'Nenhum erro aberto. 🎉' : 'Nenhum erro resolvido ainda.'}</div></div>`;
}

/* ---------- sugestões ---------- */
async function loadFeedback() {
  const list = await api('/api/admin/feedback');
  $('nFb').textContent = list.filter((f) => !f.read_at).length || '';
  $('fbRows').innerHTML = list.length ? list.map((f) => {
    const [cls, label] = FB[f.kind] || ['', f.kind];
    return `<article class="panel fb ${f.read_at ? 'read' : ''}">
      <div class="fb-head"><span class="chip ${cls}">${label}</span>
        <b>${esc(f.org_name)}</b><span class="muted">${esc(f.user_name || '')}${f.user_email ? ` · <a href="mailto:${esc(f.user_email)}">${esc(f.user_email)}</a>` : ''}</span>
        <span class="muted fb-when" title="${when(f.at)}">${ago(f.at)}${f.page ? ` · em <code>${esc(f.page)}</code>` : ''}</span></div>
      <p>${esc(f.message).replace(/\n/g, '<br>')}</p>
      <button type="button" class="small ${f.read_at ? 'ghost' : ''}" data-fb="${f.id}" data-read="${!f.read_at}">${f.read_at ? 'Marcar como nova' : `${icon('check')} Marcar como lida`}</button>
    </article>`;
  }).join('') : `<div class="panel empty-state">${icon('chat')}<div>Nenhuma sugestão ainda. Os usuários enviam pelo botão “Enviar sugestão” no menu.</div></div>`;
}

/* ---------- abas e eventos ---------- */
const LOADERS = { geral: loadOverview, contas: loadAccounts, erros: loadErrors, sugestoes: loadFeedback };
function showTab(name) {
  if (!LOADERS[name]) name = 'geral';
  document.querySelectorAll('#tabs [data-tab]').forEach((b) => {
    const on = b.dataset.tab === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on);
  });
  document.querySelectorAll('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== name; });
  if (location.hash.slice(1) !== name) history.replaceState(null, '', `#${name}`);
  LOADERS[name]().catch((e) => toast(e.message, 'error'));
}

$('tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
$('days').addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]');
  if (!b) return;
  days = Number(b.dataset.d);
  $('days').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
  loadOverview().catch((err) => toast(err.message, 'error'));
});
$('accQ').addEventListener('input', renderAccounts);
$('accStatus').addEventListener('change', renderAccounts);
$('errStatus').addEventListener('click', (e) => {
  const b = e.target.closest('[data-s]');
  if (!b) return;
  errStatus = b.dataset.s;
  $('errStatus').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
  loadErrors().catch((err) => toast(err.message, 'error'));
});
$('errRows').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-err]');
  if (!b) return;
  try {
    await api(`/api/admin/errors/${b.dataset.err}`, { method: 'PUT', body: { resolved: b.dataset.resolved === 'true' } });
    toast(b.dataset.resolved === 'true' ? 'Erro marcado como resolvido.' : 'Erro reaberto.', 'success');
    await loadErrors();
    $('nErr').textContent = errStatus === 'open' ? ($('errRows').querySelectorAll('details').length || '') : $('nErr').textContent;
  } catch (err) { toast(err.message, 'error'); }
});
$('fbRows').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-fb]');
  if (!b) return;
  try {
    await api(`/api/admin/feedback/${b.dataset.fb}`, { method: 'PUT', body: { read: b.dataset.read === 'true' } });
    await loadFeedback();
  } catch (err) { toast(err.message, 'error'); }
});

(async () => {
  const me = await Shell.boot('admin');
  if (!me.user.is_admin) { $('denied').hidden = false; return; }
  $('adminApp').hidden = false;
  // contadores das abas já na abertura
  api('/api/admin/accounts').then((a) => { accounts = a; $('nAcc').textContent = a.length; }).catch(() => {});
  const first = location.hash.slice(1);
  if (first && first !== 'geral') api(`/api/admin/overview?days=${days}`).then((r) => badges(r.totals)).catch(() => {});
  showTab(first);
})();
