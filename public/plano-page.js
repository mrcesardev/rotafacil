/* Plano e cobrança: situação da assinatura, planos, faturas e cancelamento. */
const $ = (id) => document.getElementById(id);
const brl = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(v);
let me;
let b;

const STATE = {
  isento: ['ok', 'Conta isenta', 'Sua conta não tem cobrança.'],
  teste: ['info', 'Teste grátis', ''],
  aguardando: ['info', 'Aguardando pagamento', 'A assinatura foi criada. Assim que a primeira fatura for paga, ela fica ativa.'],
  ativo: ['ok', 'Assinatura ativa', ''],
  atrasado: ['wait', 'Pagamento em atraso', ''],
  cancelado: ['wait', 'Assinatura cancelada', ''],
  bloqueado: ['bad', 'Conta bloqueada para novas operações', 'O histórico e os relatórios continuam abertos. Para lançar entregas, cadastrar entregadores e gerar rotas, escolha um plano.'],
};

function statusText() {
  const until = b.until ? brDate(b.until) : '';
  const plan = b.plan ? b.plans[b.plan] : null;
  switch (b.state) {
    case 'teste': return b.trial_days_left <= 1
      ? `Seu teste termina ${b.trial_days_left === 0 ? 'hoje' : 'amanhã'} (${until}). Escolha um plano para continuar operando.`
      : `Faltam ${b.trial_days_left} dias de teste (até ${until}), com tudo do plano Pro.`;
    case 'ativo': return `Plano ${plan.name}, ${brl(plan.price)} por mês.${b.paid_until ? ` Pago até ${brDate(b.paid_until)}.` : ''}${changeText()}`;
    case 'aguardando': return `Plano ${plan.name}. ${STATE.aguardando[2]}${b.trial_days_left ? ` Seu teste continua até ${until}.` : ''}`;
    case 'atrasado': return `Plano ${plan.name}. Há uma fatura vencida. A operação continua liberada até ${until}; depois disso, lançar entregas e gerar rotas fica bloqueado.`;
    case 'cancelado': return `O acesso continua até ${until}. Você pode assinar de novo a qualquer momento.`;
    default: return STATE[b.state][2];
  }
}

function changeText() {
  let t = '';
  if (b.next_plan) t += ` A partir de ${brDate(b.next_plan_from)} o plano passa a ser o ${b.plans[b.next_plan].name} (${brl(b.plans[b.next_plan].price)} por mês).`;
  if (b.pending_upgrade) t += ` A mudança para o ${b.plans[b.pending_upgrade.plan].name} entra assim que a diferença de ${brl(b.pending_upgrade.value)} for paga.`;
  return t;
}

function renderStatus() {
  const [cls, title] = STATE[b.state] || ['', b.state];
  const limit = b.driver_limit;
  const full = limit != null && b.drivers >= limit;
  const usage = `<div class="usage-meter ${full ? 'full' : ''}">
      <div class="muted" style="font-size:.85rem">Entregadores ativos</div>
      <b>${b.drivers}${limit != null ? ` de ${limit}` : ''}</b>${limit == null ? ' <span class="muted">· sem limite</span>' : ''}
      ${limit != null ? `<div class="track"><span style="width:${Math.min(100, (b.drivers / limit) * 100)}%"></span></div>` : ''}
      ${full ? '<div class="muted" style="font-size:.8rem;margin-top:.3rem">Limite atingido: troque de plano para cadastrar mais.</div>' : ''}
    </div>`;
  const canCancel = Shell.isOwner && b.subscription_live;
  $('statusPanel').innerHTML = `<div class="plan-status">
      <div class="grow">
        <h2>${esc(title)} <span class="chip ${cls}">${b.plan ? esc(b.plans[b.plan].name) : b.state === 'teste' ? 'Pro (teste)' : b.state === 'isento' ? 'Isento' : 'Sem plano'}</span></h2>
        <div class="muted">${esc(statusText())}</div>
        ${canCancel ? '<button type="button" class="small ghost" id="cancelSub" style="margin-top:.6rem;padding-left:0">Cancelar assinatura</button>' : ''}
      </div>
      ${usage}
    </div>`;
}

function renderPlans() {
  const owner = Shell.isOwner;
  $('plans').innerHTML = Object.entries(b.plans).map(([key, p]) => {
    const current = b.plan === key && ['ativo', 'aguardando', 'atrasado'].includes(b.state);
    const tooMany = p.drivers != null && b.drivers > p.drivers;
    let btn;
    const upgradeDue = b.pending_upgrade && b.pending_upgrade.plan === key;
    if (current && owner && b.next_plan) btn = `<button type="button" class="block" data-plan="${key}">Manter o ${esc(p.name)}</button>`;
    else if (current) btn = '<button type="button" class="block" disabled>Seu plano atual</button>';
    else if (b.next_plan === key) btn = `<button type="button" class="block" disabled>Começa em ${brDate(b.next_plan_from)}</button>`;
    else if (owner && upgradeDue && b.pending_upgrade.invoice_url) btn = `<a class="btn block primary" href="${esc(b.pending_upgrade.invoice_url)}" target="_blank" rel="noopener">Pagar diferença (${brl(b.pending_upgrade.value)}) ${icon('external')}</a>`;
    else if (!owner) btn = '<button type="button" class="block" disabled title="Só o dono da conta pode alterar o plano">Só o dono pode assinar</button>';
    else if (!b.configured) btn = '<button type="button" class="block" disabled>Indisponível no momento</button>';
    else if (b.subscription_live && b.state === 'atrasado') btn = '<button type="button" class="block" disabled title="Pague a fatura vencida para trocar de plano">Regularize a fatura vencida</button>';
    else if (tooMany) btn = `<button type="button" class="block" disabled title="Você tem ${b.drivers} entregadores ativos">Você tem mais de ${p.drivers} entregadores</button>`;
    else btn = `<button type="button" class="block ${key === 'pro' ? 'primary' : ''}" data-plan="${key}">${b.subscription_live ? `Mudar para ${esc(p.name)}` : `Assinar ${esc(p.name)}`}</button>`;
    return `<article class="plan-card ${current ? 'current' : ''}">
      <div class="pname">${esc(p.name)}${key === 'pro' ? ' <span class="chip info">mais escolhido</span>' : ''}${current ? ' <span class="chip ok">atual</span>' : ''}</div>
      <div class="price">${brl(p.price)}<small> /mês</small></div>
      <div class="muted" style="font-size:.88rem">${esc(p.blurb)}</div>
      <ul>
        <li>${icon('check')}<span><b>${p.drivers == null ? 'Entregadores ilimitados' : `Até ${p.drivers} entregadores ativos`}</b></span></li>
        <li>${icon('check')}<span>Rotas otimizadas e link para o entregador</span></li>
        <li>${icon('check')}<span>Cliente marca o local pelo link</span></li>
        <li>${icon('check')}<span>Relatórios, histórico e planilhas</span></li>
        <li>${icon('check')}<span>Equipe sem limite de usuários</span></li>
      </ul>
      ${btn}
    </article>`;
  }).join('');
}

async function loadInvoices() {
  if (!Shell.isOwner || !b.configured || !b.plan) { $('invoicesPanel').hidden = true; return; }
  const list = await api('/api/billing/invoices').catch(() => []);
  $('invoicesPanel').hidden = !list.length;
  const CLS = { RECEIVED: 'ok', CONFIRMED: 'ok', RECEIVED_IN_CASH: 'ok', OVERDUE: 'bad', PENDING: 'wait' };
  $('invoices').innerHTML = list.map((p) => `<tr>
    <td class="cell-main">${brDate(p.due_date)}${p.kind === 'avulsa' ? '<div class="muted" style="font-size:.8rem">Diferença de plano</div>' : ''}</td>
    <td data-label="Valor" class="num">${brl(p.value)}</td>
    <td data-label="Situação"><span class="chip ${CLS[p.status] || ''}">${esc(p.status_label)}</span></td>
    <td data-label="Pago em">${p.paid_at ? brDate(p.paid_at) : '—'}</td>
    <td style="text-align:right">${p.invoice_url ? `<a class="btn small ${['PENDING', 'OVERDUE'].includes(p.status) ? 'primary' : ''}" href="${esc(p.invoice_url)}" target="_blank" rel="noopener">${['PENDING', 'OVERDUE'].includes(p.status) ? 'Pagar' : 'Ver fatura'} ${icon('external')}</a>` : ''}</td>
  </tr>`).join('');
}

async function load() {
  b = await api('/api/billing');
  $('trialDays').textContent = b.trial_days;
  renderStatus();
  renderPlans();
  const nc = $('notConfigured');
  nc.classList.toggle('hidden', b.configured);
  nc.innerHTML = me.user.is_admin
    ? '⚙️ A cobrança online está desligada neste servidor: defina <code>ASAAS_API_KEY</code> e <code>ASAAS_WEBHOOK_TOKEN</code> (veja o README). Enquanto isso, nenhuma conta é bloqueada.'
    : 'A assinatura online ainda não está disponível. Enquanto isso, sua conta continua liberada.';
  await loadInvoices();
}

$('plans').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-plan]');
  if (!btn) return;
  const key = btn.dataset.plan;
  const p = b.plans[key];
  let body = { plan: key };
  if (b.subscription_live) {
    const cur = b.plans[b.plan];
    const down = p.drivers != null && (cur.drivers == null || p.drivers < cur.drivers);
    const limit = down ? ` O limite passa a ser de ${p.drivers} entregadores ativos.` : '';
    let ok;
    if (key === b.plan) {
      ok = await confirmDialog(`Manter o plano ${p.name}?`, `A mudança agendada é cancelada e a mensalidade continua <b>${brl(p.price)}</b>.`, `Manter o ${p.name}`);
    } else if (!b.in_paid_period) {
      ok = await confirmDialog(`Mudar para o plano ${p.name}?`,
        `A mensalidade passa de <b>${brl(cur.price)}</b> para <b>${brl(p.price)}</b>, já na fatura em aberto.${limit}`, `Mudar para ${p.name}`);
    } else if (p.price > cur.price) {
      ok = await confirmDialog(`Mudar para o plano ${p.name}?`,
        `Vamos gerar uma fatura com a diferença proporcional aos dias que faltam até ${brDate(b.paid_until)}. O plano ${p.name} é liberado assim que ela for paga, e as próximas mensalidades passam a ser de <b>${brl(p.price)}</b>.`,
        'Gerar fatura da diferença');
    } else {
      ok = await confirmDialog(`Mudar para o plano ${p.name}?`,
        `Você continua no ${cur.name} até ${brDate(b.paid_until)}, que já está pago. Depois disso o plano passa a ser o ${p.name}, por <b>${brl(p.price)}</b> por mês.${limit}`,
        `Agendar mudança`);
    }
    if (!ok) return;
  } else {
    const first = b.trial_days_left > 0 ? `A primeira cobrança vence em <b>${brDate(b.until)}</b>, no fim do seu teste.` : 'A primeira cobrança vence <b>hoje</b>.';
    const fields = b.has_customer ? [] : [
      { name: 'name', label: 'Nome ou razão social (aparece na fatura)', value: me.name, required: true },
      { name: 'cpf_cnpj', label: 'CPF ou CNPJ', placeholder: 'Só números ou com pontuação', required: true },
    ];
    const r = await ask({
      title: `Assinar o plano ${p.name}`,
      message: `<b>${brl(p.price)} por mês</b>. ${first} Na fatura do Asaas você escolhe Pix, boleto ou cartão.`,
      fields, ok: 'Continuar para o pagamento',
    });
    if (!r) return;
    if (r !== true) body = { ...body, ...r };
  }
  const done = busy(btn, 'Aguarde…');
  try {
    const r = await api('/api/billing/subscribe', { method: 'POST', body });
    track(b.subscription_live ? 'plano.trocar' : 'plano.assinar');
    if (r.upgrade) {
      await ask({
        title: `Fatura da diferença: ${brl(r.value)}`,
        message: `O plano ${esc(p.name)} é liberado assim que o pagamento for confirmado. ${r.invoice_url ? `<a href="${esc(r.invoice_url)}" target="_blank" rel="noopener" class="btn primary" style="margin-top:.8rem">Abrir fatura ${icon('external')}</a>` : 'A fatura aparece em instantes.'}`,
        ok: 'Fechar', cancel: 'Depois',
      });
    } else if (r.scheduled) {
      toast(`Mudança agendada: o plano ${p.name} começa em ${brDate(r.starts)}.`, 'success');
    } else if (r.kept) {
      toast(`Você continua no plano ${p.name}.`, 'success');
    } else if (r.invoice_url) {
      await ask({
        title: 'Assinatura criada 🎉',
        message: `Agora é só pagar a primeira fatura${r.first_due_date ? ` (vence em ${brDate(r.first_due_date)})` : ''}. <a href="${esc(r.invoice_url)}" target="_blank" rel="noopener" class="btn primary" style="margin-top:.8rem">Abrir fatura ${icon('external')}</a>`,
        ok: 'Fechar', cancel: 'Depois',
      });
    } else {
      toast(r.changed ? `Plano alterado para ${p.name}.` : 'Assinatura criada. A fatura aparece em instantes.', 'success');
    }
  } catch (err) {
    toast(err.message, 'error');
  } finally { done(); }
  await load();
});

$('statusPanel').addEventListener('click', async (e) => {
  if (!e.target.closest('#cancelSub')) return;
  const ok = await confirmDialog('Cancelar a assinatura?',
    `Não há multa. ${b.paid_until ? `O acesso continua até <b>${brDate(b.paid_until)}</b>, o fim do período já pago.` : 'Faturas em aberto são canceladas.'} Depois disso, o histórico continua disponível, mas lançar entregas e gerar rotas fica bloqueado.`,
    'Cancelar assinatura', true);
  if (!ok) return;
  try {
    await api('/api/billing/cancel', { method: 'POST' });
    track('plano.cancelar');
    toast('Assinatura cancelada.', 'success');
    await load();
  } catch (err) { toast(err.message, 'error'); }
});

(async () => {
  me = await Shell.boot('plano');
  await load().catch((e) => toast(e.message, 'error'));
})();
