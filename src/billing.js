'use strict';
/**
 * Planos e cobrança. Assinatura mensal pelo Asaas (Pix, boleto ou cartão,
 * à escolha do cliente na fatura). Os planos diferem pelo número de
 * entregadores ativos. Toda conta nova tem 7 dias de teste grátis.
 *
 * Sem ASAAS_API_KEY a cobrança fica desligada: nada é bloqueado (útil para
 * rodar localmente ou numa instalação própria). BILLING_ENFORCE=1 liga o
 * bloqueio mesmo sem chave (para testar).
 *
 * Todas as chamadas ao Asaas estão em `asaasClient`, para facilitar ajustes.
 */
const crypto = require('node:crypto');
const { todayIn } = require('./domain');

/** Preços em reais por mês. Ajuste aqui (ou com PLAN_PRICES='{"basico":59,...}'). */
const PLANS = {
  basico: { name: 'Básico', price: 49, drivers: 2, blurb: 'Para quem está começando com 1 ou 2 entregadores.' },
  pro: { name: 'Pro', price: 99, drivers: 10, blurb: 'Para operações com uma equipe de entregadores.' },
  empresa: { name: 'Empresa', price: 199, drivers: null, blurb: 'Entregadores ilimitados para operações maiores.' },
};
const TRIAL_DAYS = 7;
const TRIAL_DRIVERS = 10; // no teste, tudo do Pro
const OVERDUE_GRACE_DAYS = 7; // pagamento atrasado: continua operando por mais 7 dias
const PENDING_GRACE_DAYS = 3; // primeira fatura (Pix/boleto) pode levar uns dias para compensar

function plans() {
  let over = {};
  try { over = JSON.parse(process.env.PLAN_PRICES || '{}'); } catch { over = {}; }
  return Object.fromEntries(Object.entries(PLANS).map(([k, p]) => [k, { ...p, price: Number(over[k]) > 0 ? Number(over[k]) : p.price }]));
}

const configured = () => !!process.env.ASAAS_API_KEY;
const enforced = () => configured() || process.env.BILLING_ENFORCE === '1';

class BillingError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const MIN_CHARGE = 5; // menor cobrança avulsa que o Asaas aceita (R$)
const PERIOD_DAYS = 30; // base do cálculo proporcional

const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const isoDate = (d) => (d == null ? null : (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)));

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/** Plano em vigor: um downgrade agendado (next_plan) só vale depois do período pago. */
function effectivePlan(org, today) {
  const paidUntil = isoDate(org.paid_until);
  if (org.next_plan && paidUntil && today > paidUntil) return org.next_plan;
  return org.plan;
}

/**
 * Valor da cobrança avulsa de um upgrade: a diferença de preço proporcional aos
 * dias que faltam do período pago (contando hoje), com o mínimo do Asaas e
 * nunca mais que a diferença do mês inteiro.
 */
function upgradeCharge(curPrice, newPrice, today, paidUntil) {
  const diff = newPrice - curPrice;
  const days = Math.min(PERIOD_DAYS, Math.max(1, daysBetween(today, paidUntil) + 1));
  const v = Math.round((diff * days * 100) / PERIOD_DAYS) / 100;
  return Math.min(diff, Math.max(MIN_CHARGE, v));
}

/**
 * Situação da conta. `state`: isento | teste | aguardando | ativo | atrasado | cancelado | bloqueado.
 * `can_operate`: pode lançar entregas, cadastrar entregadores e gerar rotas.
 */
function billingState(org, now = new Date()) {
  const today = todayIn(org.timezone, now);
  const trialEnd = new Date(org.trial_ends_at);
  const trialEndDay = todayIn(org.timezone, trialEnd);
  const inTrial = trialEnd > now;
  const paidUntil = isoDate(org.paid_until);
  const st = org.subscription_status;
  let state;
  let until = null; // até quando o estado atual garante acesso
  if (org.billing_exempt) state = 'isento';
  else if (st === 'active') { state = 'ativo'; until = paidUntil; }
  else if (st === 'overdue') {
    const base = [paidUntil, trialEndDay].filter(Boolean).sort().pop() || today;
    until = addDays(base, OVERDUE_GRACE_DAYS);
    state = today <= until ? 'atrasado' : 'bloqueado';
  } else if (st === 'canceled') {
    if (paidUntil && paidUntil >= today) { state = 'cancelado'; until = paidUntil; } else if (inTrial) { state = 'teste'; until = trialEndDay; } else state = 'bloqueado';
  } else if (st === 'pending' && paidUntil && paidUntil >= today) {
    // assinou de novo depois de cancelar: o período antigo, já pago, continua valendo
    state = 'ativo'; until = paidUntil;
  } else if (st === 'pending') {
    until = inTrial ? trialEndDay : addDays(trialEndDay, PENDING_GRACE_DAYS);
    state = inTrial || today <= until ? 'aguardando' : 'bloqueado';
  } else if (inTrial) { state = 'teste'; until = trialEndDay; } else state = 'bloqueado';

  const P = plans();
  const plan = effectivePlan(org, today);
  const planLimit = plan ? P[plan].drivers : null;
  let driverLimit;
  if (state === 'isento' || !enforced()) driverLimit = null;
  else if (state === 'teste' || state === 'aguardando') driverLimit = plan && planLimit === null ? null : Math.max(TRIAL_DRIVERS, planLimit || 0);
  else driverLimit = plan ? planLimit : TRIAL_DRIVERS;

  const daysLeft = Math.max(0, Math.ceil((trialEnd - now) / 86400000));
  const nextPlan = org.next_plan && org.next_plan !== plan ? org.next_plan : null;
  return {
    state, plan, subscription_status: st,
    next_plan: nextPlan, next_plan_from: nextPlan && paidUntil ? addDays(paidUntil, 1) : null, paid_until: paidUntil, until,
    trial_ends_at: org.trial_ends_at, trial_days_left: inTrial ? daysLeft : 0,
    can_operate: !enforced() || state !== 'bloqueado',
    driver_limit: driverLimit, enforced: enforced(), configured: configured(),
  };
}

/* ---------- CPF/CNPJ (validação local, para não mandar lixo ao Asaas) ---------- */
function validCpfCnpj(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (/^(\d)\1+$/.test(d)) return null;
  const dv = (base, weights) => {
    const s = base.split('').reduce((acc, n, i) => acc + Number(n) * weights[i], 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  if (d.length === 11) {
    const a = dv(d.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]);
    const b = dv(d.slice(0, 10), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    return a === Number(d[9]) && b === Number(d[10]) ? d : null;
  }
  if (d.length === 14) {
    const a = dv(d.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    const b = dv(d.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    return a === Number(d[12]) && b === Number(d[13]) ? d : null;
  }
  return null;
}

/* ---------- cliente da API do Asaas (v3) ---------- */
function asaasClient() {
  const key = process.env.ASAAS_API_KEY;
  if (!key) throw new BillingError(503, 'A cobrança online ainda não foi configurada neste servidor.', 'billing_not_configured');
  const base = (process.env.ASAAS_API_URL
    || (process.env.ASAAS_ENV === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3')).replace(/\/$/, '');
  const call = async (method, path, body) => {
    let res;
    try {
      res = await fetch(base + path, {
        method,
        headers: { 'Content-Type': 'application/json', access_token: key, 'User-Agent': 'RotaFacil' },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) {
      throw new BillingError(502, 'Não foi possível falar com o Asaas agora. Tente de novo em instantes.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.errors?.map((e) => e.description).filter(Boolean).join(' ') || `O Asaas recusou a operação (${res.status}).`;
      throw new BillingError(res.status >= 500 ? 502 : 400, msg);
    }
    return data;
  };
  return {
    createCustomer: (c) => call('POST', '/customers', c),
    createSubscription: (s) => call('POST', '/subscriptions', s),
    getSubscription: (id) => call('GET', `/subscriptions/${encodeURIComponent(id)}`),
    updateSubscription: (id, s) => call('PUT', `/subscriptions/${encodeURIComponent(id)}`, s),
    deleteSubscription: (id) => call('DELETE', `/subscriptions/${encodeURIComponent(id)}`),
    createPayment: (p) => call('POST', '/payments', p),
    deletePayment: (id) => call('DELETE', `/payments/${encodeURIComponent(id)}`),
    customerPayments: (id) => call('GET', `/payments?customer=${encodeURIComponent(id)}&limit=24`),
    subscriptionPayments: (id) => call('GET', `/subscriptions/${encodeURIComponent(id)}/payments?limit=24`),
  };
}

const PAYMENT_STATUS = {
  PENDING: 'Aguardando pagamento', RECEIVED: 'Pago', CONFIRMED: 'Pago', RECEIVED_IN_CASH: 'Pago',
  OVERDUE: 'Vencida', REFUNDED: 'Estornada', REFUND_REQUESTED: 'Estorno solicitado', DELETED: 'Cancelada',
};

async function countDrivers(db, orgId) {
  return (await db.one('SELECT count(*)::int AS n FROM drivers WHERE org_id = $1 AND archived_at IS NULL', [orgId])).n;
}

function register(app, db, { wrap, requireAuth, requireOwner }) {
  const loadOrg = (id) => db.one('SELECT * FROM organizations WHERE id = $1', [id]);

  app.get('/api/billing', requireAuth, wrap(async (req, res) => {
    res.json({
      ...billingState(req.org), plans: plans(), drivers: await countDrivers(db, req.org.id), trial_days: TRIAL_DAYS,
      has_customer: !!req.org.asaas_customer_id,
      in_paid_period: !!req.org.paid_until && req.org.subscription_status !== 'overdue' && isoDate(req.org.paid_until) >= todayIn(req.org.timezone),
      pending_upgrade: req.org.upgrade_plan ? {
        plan: req.org.upgrade_plan, value: Number(req.org.upgrade_value), invoice_url: req.org.upgrade_invoice_url,
      } : null,
      subscription_live: !!req.org.asaas_subscription_id && ['pending', 'active', 'overdue'].includes(req.org.subscription_status),
    });
  }));

  app.get('/api/billing/invoices', requireAuth, requireOwner, wrap(async (req, res) => {
    if (!req.org.asaas_customer_id || !configured()) return res.json([]);
    // todas as cobranças do cliente: mensalidades e diferenças de upgrade
    const r = await asaasClient().customerPayments(req.org.asaas_customer_id);
    res.json((r.data || []).filter((p) => !p.deleted).map((p) => ({
      id: p.id, value: p.value, kind: p.subscription ? 'mensalidade' : 'avulsa', description: p.description || null, due_date: p.dueDate, paid_at: p.paymentDate || p.clientPaymentDate || null,
      status: p.status, status_label: PAYMENT_STATUS[p.status] || p.status, invoice_url: p.invoiceUrl || null,
    })));
  }));

  // assinar (primeira vez) ou trocar de plano
  app.post('/api/billing/subscribe', requireAuth, requireOwner, wrap(async (req, res) => {
    const P = plans();
    const planKey = req.body?.plan;
    const plan = P[planKey];
    if (!plan) throw new BillingError(400, 'Escolha um plano.');
    const drivers = await countDrivers(db, req.org.id);
    if (plan.drivers !== null && drivers > plan.drivers) {
      throw new BillingError(400, `Você tem ${drivers} entregadores ativos e o plano ${plan.name} permite ${plan.drivers}. Arquive alguns antes de trocar.`);
    }
    const asaas = asaasClient();
    const org = req.org;
    const description = `RotaFácil — plano ${plan.name}`;
    const live = org.asaas_subscription_id && ['pending', 'active', 'overdue'].includes(org.subscription_status);

    if (live) return res.json(await changePlan(db, asaas, org, planKey));

    let customerId = org.asaas_customer_id;
    if (!customerId) {
      const doc = validCpfCnpj(req.body?.cpf_cnpj);
      if (!doc) throw new BillingError(400, 'Informe um CPF ou CNPJ válido para emitir as faturas.');
      const c = await asaas.createCustomer({
        name: clip(req.body?.name, 100) || org.name, cpfCnpj: doc, email: req.user.email, externalReference: `org:${org.id}`,
      });
      customerId = c.id;
      await db.query('UPDATE organizations SET asaas_customer_id = $2 WHERE id = $1', [org.id, customerId]);
    }
    // primeira cobrança no fim do teste (ou hoje, se o teste já acabou). Quem
    // cancelou e assina de novo com período ainda pago começa a pagar no dia
    // seguinte ao fim dele, e o plano novo só entra ali: para ter o plano maior
    // antes, faz o upgrade e paga a diferença, como qualquer assinante.
    const today = todayIn(org.timezone);
    const trialEnd = todayIn(org.timezone, new Date(org.trial_ends_at));
    const paidUntil = isoDate(org.paid_until);
    const carry = !!(paidUntil && paidUntil >= today && org.plan);
    const current = carry ? effectivePlan(org, today) : planKey;
    const nextDueDate = carry ? addDays(paidUntil, 1) : (trialEnd > today ? trialEnd : today);
    const sub = await asaas.createSubscription({
      customer: customerId, billingType: 'UNDEFINED', value: plan.price, nextDueDate, cycle: 'MONTHLY',
      description, externalReference: `org:${org.id}`,
    });
    await db.query(
      `UPDATE organizations SET plan = $2, next_plan = $4, asaas_subscription_id = $3, subscription_status = 'pending',
              upgrade_plan = NULL, upgrade_payment_id = NULL, upgrade_value = NULL, upgrade_invoice_url = NULL WHERE id = $1`,
      [org.id, current, sub.id, current !== planKey ? planKey : null],
    );
    let invoiceUrl = null;
    try {
      const pays = await asaas.subscriptionPayments(sub.id);
      invoiceUrl = (pays.data || []).find((p) => p.invoiceUrl)?.invoiceUrl || null;
    } catch { /* a fatura aparece depois na lista */ }
    res.status(201).json({ ok: true, plan: planKey, first_due_date: nextDueDate, invoice_url: invoiceUrl });
  }));

  app.post('/api/billing/cancel', requireAuth, requireOwner, wrap(async (req, res) => {
    const org = req.org;
    if (!org.asaas_subscription_id || org.subscription_status === 'canceled') throw new BillingError(400, 'Não há assinatura ativa.');
    await asaasClient().deleteSubscription(org.asaas_subscription_id);
    await db.query(`UPDATE organizations SET subscription_status = 'canceled' WHERE id = $1`, [org.id]);
    const fresh = await loadOrg(org.id);
    res.json({ ok: true, ...billingState(fresh) });
  }));

  // webhook do Asaas: confirma pagamentos, atrasos e cancelamentos
  app.post('/webhooks/asaas', wrap(async (req, res) => {
    const expected = process.env.ASAAS_WEBHOOK_TOKEN;
    if (!expected) return res.sendStatus(503);
    const got = String(req.headers['asaas-access-token'] || '');
    const a = Buffer.from(got);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);
    await handleWebhook(db, req.body || {});
    res.json({ received: true });
  }));
}

/**
 * Eventos de pagamento que desfazem ou refazem um período já pago:
 *  - estorno ou chargeback: o período que aquela mensalidade pagou deixa de contar;
 *  - chargeback contestado e ganho (aguardando o repasse): o período volta a contar.
 * PAYMENT_CHARGEBACK_DISPUTE (disputa aberta) e os estornos parciais ou ainda em
 * andamento só ficam registrados em billing_events.
 */
const PAYMENT_LOST = ['PAYMENT_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED'];
const PAYMENT_PAID = ['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED', 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL'];

const CLEAR_UPGRADE = 'upgrade_plan = NULL, upgrade_payment_id = NULL, upgrade_value = NULL, upgrade_invoice_url = NULL';

/** Cancela no Asaas a cobrança de um upgrade que não foi pago (se houver). */
async function dropUpgrade(asaas, org) {
  if (!org.upgrade_payment_id) return;
  try { await asaas.deletePayment(org.upgrade_payment_id); } catch { /* já paga ou já removida */ }
}

/**
 * Troca de plano com assinatura em andamento.
 *  - Nada pago ainda (1ª fatura em aberto): troca na hora e ajusta a fatura.
 *  - Período pago, upgrade: cobrança avulsa proporcional; o plano entra quando
 *    o pagamento é confirmado (webhook).
 *  - Período pago, downgrade: a assinatura já passa a cobrar o valor menor e o
 *    plano menor entra quando o período pago acabar.
 *  - Fatura vencida: regularize antes.
 */
async function changePlan(db, asaas, org, planKey) {
  const P = plans();
  const plan = P[planKey];
  const today = todayIn(org.timezone);
  const paidUntil = isoDate(org.paid_until);
  const current = effectivePlan(org, today);
  const cur = P[current];
  const desc = (p) => `RotaFácil — plano ${p.name}`;

  if (org.subscription_status === 'overdue') {
    throw new BillingError(400, 'Há uma fatura vencida. Pague-a antes de trocar de plano.');
  }
  if (!paidUntil || paidUntil < today) {
    if (current === planKey) throw new BillingError(400, 'Este já é o seu plano.');
    await asaas.updateSubscription(org.asaas_subscription_id, { value: plan.price, description: desc(plan), updatePendingPayments: true });
    await dropUpgrade(asaas, org);
    await db.query(`UPDATE organizations SET plan = $2, next_plan = NULL, ${CLEAR_UPGRADE} WHERE id = $1`, [org.id, planKey]);
    return { ok: true, changed: true, plan: planKey };
  }

  if (planKey === current) {
    if (!org.next_plan && !org.upgrade_plan) throw new BillingError(400, 'Este já é o seu plano.');
    // desistiu de uma troca agendada ou de um upgrade ainda não pago
    if (org.next_plan) await asaas.updateSubscription(org.asaas_subscription_id, { value: cur.price, description: desc(cur), updatePendingPayments: true });
    await dropUpgrade(asaas, org);
    await db.query(`UPDATE organizations SET plan = $2, next_plan = NULL, ${CLEAR_UPGRADE} WHERE id = $1`, [org.id, current]);
    return { ok: true, kept: true, plan: current };
  }

  if (plan.price > cur.price) {
    if (org.upgrade_plan === planKey && org.upgrade_payment_id) {
      return { ok: true, upgrade: true, plan: planKey, value: Number(org.upgrade_value), invoice_url: org.upgrade_invoice_url, paid_until: paidUntil };
    }
    const value = upgradeCharge(cur.price, plan.price, today, paidUntil);
    await dropUpgrade(asaas, org);
    const [y, m, d] = paidUntil.split('-');
    const pay = await asaas.createPayment({
      customer: org.asaas_customer_id, billingType: 'UNDEFINED', value, dueDate: today,
      description: `RotaFácil — mudança do plano ${cur.name} para o ${plan.name} (proporcional até ${d}/${m}/${y})`,
      externalReference: `org:${org.id}:upgrade:${planKey}`,
    });
    await db.query(
      'UPDATE organizations SET upgrade_plan = $2, upgrade_payment_id = $3, upgrade_value = $4, upgrade_invoice_url = $5 WHERE id = $1',
      [org.id, planKey, pay.id, value, pay.invoiceUrl || null],
    );
    return { ok: true, upgrade: true, plan: planKey, value, invoice_url: pay.invoiceUrl || null, paid_until: paidUntil };
  }

  // downgrade
  await asaas.updateSubscription(org.asaas_subscription_id, { value: plan.price, description: desc(plan), updatePendingPayments: true });
  await dropUpgrade(asaas, org);
  await db.query(`UPDATE organizations SET plan = $2, next_plan = $3, ${CLEAR_UPGRADE} WHERE id = $1`, [org.id, current, planKey]);
  return { ok: true, scheduled: true, plan: planKey, starts: addDays(paidUntil, 1) };
}

const clip = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));

async function handleWebhook(db, body) {
  const event = String(body.event || '');
  const pay = body.payment || null;
  const sub = body.subscription || null;
  const eventId = String(body.id || `${event}:${pay?.id || sub?.id || ''}:${pay?.status || ''}`);
  const subId = pay?.subscription || sub?.id || null;
  const ref = pay?.externalReference || sub?.externalReference || '';
  const refMatch = /^org:(\d+)(?::upgrade:(basico|pro|empresa))?$/.exec(ref);
  // cobrança avulsa de upgrade (não pertence à assinatura)
  const upgradeTo = pay && !pay.subscription && refMatch?.[2] ? refMatch[2] : null;
  let syncSubscription = null; // assinatura a ajustar no Asaas depois de gravar

  const cols = 'id, subscription_status, asaas_subscription_id, upgrade_payment_id';
  await db.tx(async (q) => {
    let org = subId ? await q.one(`SELECT ${cols} FROM organizations WHERE asaas_subscription_id = $1`, [subId]) : null;
    if (!org && refMatch) org = await q.one(`SELECT ${cols} FROM organizations WHERE id = $1`, [Number(refMatch[1])]);
    const ins = await q.one(
      `INSERT INTO billing_events (event_id, event, org_id, payment_id, status, value, due_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (event_id) DO NOTHING RETURNING id`,
      [eventId, event, org?.id || null, pay?.id || null, pay?.status || sub?.status || null,
        Number.isFinite(Number(pay?.value)) ? Number(pay.value) : null, /^\d{4}-\d{2}-\d{2}$/.test(pay?.dueDate || '') ? pay.dueDate : null],
    );
    if (!ins || !org) return; // reentrega do mesmo evento, ou cobrança que não é nossa
    // eventos de uma assinatura antiga (já trocada) não mexem na atual
    if (subId && org.asaas_subscription_id && subId !== org.asaas_subscription_id) return;

    if (upgradeTo) {
      if (event === 'PAYMENT_RECEIVED' || event === 'PAYMENT_CONFIRMED') {
        await q.query(`UPDATE organizations SET plan = $2, next_plan = NULL, ${CLEAR_UPGRADE} WHERE id = $1`, [org.id, upgradeTo]);
        if (org.asaas_subscription_id && ['pending', 'active', 'overdue'].includes(org.subscription_status)) {
          syncSubscription = { id: org.asaas_subscription_id, plan: upgradeTo, orgId: org.id };
        }
      } else if (['PAYMENT_DELETED', 'PAYMENT_OVERDUE', 'PAYMENT_REFUNDED'].includes(event) && pay.id === org.upgrade_payment_id) {
        await q.query(`UPDATE organizations SET ${CLEAR_UPGRADE} WHERE id = $1`, [org.id]);
      } else if (PAYMENT_LOST.includes(event)) {
        // diferença de um upgrade que já tinha sido aplicado: o plano não volta sozinho
        console.warn(`[billing] ${event} na cobrança de upgrade ${pay.id} da org ${org.id} (plano ${upgradeTo}): revisar à mão.`);
      }
      return; // nunca mexe no status nem no período da assinatura
    }

    if (PAYMENT_PAID.includes(event) && pay?.dueDate) {
      // pagamento de um período novo: um downgrade agendado entra em vigor
      await q.query(
        `UPDATE organizations SET subscription_status = CASE WHEN subscription_status = 'canceled' THEN 'canceled' ELSE 'active' END,
                plan = CASE WHEN next_plan IS NOT NULL AND $2::date > COALESCE(paid_until, '1970-01-01') THEN next_plan ELSE plan END,
                next_plan = CASE WHEN $2::date > COALESCE(paid_until, '1970-01-01') THEN NULL ELSE next_plan END,
                paid_until = GREATEST(COALESCE(paid_until, '1970-01-01'), ($2::date + interval '1 month' - interval '1 day')::date)
         WHERE id = $1`,
        [org.id, pay.dueDate],
      );
    } else if (PAYMENT_LOST.includes(event) && pay?.dueDate) {
      // estorno/chargeback de mensalidade: se era o período pago mais recente, ele deixa de
      // contar (o pago vai até a véspera do vencimento) e a conta fica em atraso, com a mesma
      // carência de uma fatura vencida. Estorno de um mês antigo, já coberto por outros, só fica registrado.
      await q.query(
        `UPDATE organizations SET paid_until = ($2::date - 1),
                subscription_status = CASE WHEN subscription_status IN ('active', 'pending') THEN 'overdue' ELSE subscription_status END
         WHERE id = $1 AND paid_until BETWEEN $2::date AND ($2::date + interval '1 month' - interval '1 day')::date`,
        [org.id, pay.dueDate],
      );
    } else if (event === 'PAYMENT_OVERDUE') {
      await q.query(`UPDATE organizations SET subscription_status = 'overdue' WHERE id = $1 AND subscription_status IN ('active', 'pending')`, [org.id]);
    } else if (event === 'SUBSCRIPTION_DELETED' || event === 'SUBSCRIPTION_INACTIVATED') {
      await q.query(`UPDATE organizations SET subscription_status = 'canceled' WHERE id = $1`, [org.id]);
    }
  });

  // upgrade pago: as próximas mensalidades passam a ter o valor do plano novo
  if (syncSubscription && configured()) {
    const p = plans()[syncSubscription.plan];
    try {
      await asaasClient().updateSubscription(syncSubscription.id, { value: p.price, description: `RotaFácil — plano ${p.name}`, updatePendingPayments: true });
    } catch (e) {
      console.error(`[billing] upgrade da org ${syncSubscription.orgId} pago, mas a assinatura ${syncSubscription.id} não foi atualizada no Asaas: ${e.message}`);
    }
  }
}

/** Situação atual de cada cobrança no Asaas -> evento de webhook equivalente. */
const STATUS_EVENT = {
  RECEIVED: 'PAYMENT_RECEIVED', CONFIRMED: 'PAYMENT_RECEIVED', RECEIVED_IN_CASH: 'PAYMENT_RECEIVED',
  OVERDUE: 'PAYMENT_OVERDUE', REFUNDED: 'PAYMENT_REFUNDED',
  CHARGEBACK_REQUESTED: 'PAYMENT_CHARGEBACK_REQUESTED', CHARGEBACK_DISPUTE: 'PAYMENT_CHARGEBACK_DISPUTE',
  AWAITING_CHARGEBACK_REVERSAL: 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
};

/** Registra no histórico de cobrança uma ação que não veio do Asaas (admin, conferência). */
async function logBillingAction(db, orgId, event, { actor = null, detail = null } = {}) {
  await db.query(
    `INSERT INTO billing_events (event_id, event, org_id, actor_email, detail) VALUES ($1, $2, $3, $4, $5)`,
    [`${event.toLowerCase()}:${crypto.randomUUID()}`, event, orgId, actor, detail ? JSON.stringify(detail) : null],
  );
}

/**
 * Confere uma conta com o Asaas: lê a situação atual das cobranças e da assinatura
 * e passa pelo mesmo tratamento do webhook o que não chegou (event_id
 * `resync:<cobrança>:<status>`, então cada situação entra uma vez só).
 * Cobranças de upgrade só entram se forem o upgrade ainda pendente: um upgrade
 * antigo, já aplicado, não pode desfazer uma troca de plano feita depois.
 */
async function reconcileOrg(db, orgId, { actor = null } = {}) {
  const org = await db.one('SELECT * FROM organizations WHERE id = $1', [orgId]);
  if (!org) throw new BillingError(404, 'Conta não encontrada.');
  if (!org.asaas_customer_id) throw new BillingError(400, 'Esta conta nunca assinou: não há nada no Asaas para conferir.');
  const asaas = asaasClient();
  const before = billingState(org);
  const seen = new Set((await db.many('SELECT event_id FROM billing_events WHERE org_id = $1', [orgId])).map((r) => r.event_id));

  const pays = ((await asaas.customerPayments(org.asaas_customer_id)).data || [])
    .filter((p) => !p.deleted && STATUS_EVENT[p.status] && p.dueDate)
    .filter((p) => p.subscription || p.id === org.upgrade_payment_id)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const bodies = pays.map((p) => ({ id: `resync:${p.id}:${p.status}`, event: STATUS_EVENT[p.status], payment: p }));
  const live = org.asaas_subscription_id && ['pending', 'active', 'overdue'].includes(org.subscription_status);
  if (live) {
    const sub = await asaas.getSubscription(org.asaas_subscription_id);
    if (sub.deleted || (sub.status && sub.status !== 'ACTIVE')) {
      bodies.push({ id: `resync:${sub.id}:${sub.deleted ? 'DELETED' : sub.status}`, event: 'SUBSCRIPTION_DELETED', subscription: sub });
    }
  }
  const applied = [];
  for (const body of bodies) {
    if (seen.has(body.id)) continue;
    await handleWebhook(db, body);
    applied.push({ event: body.event, payment_id: body.payment?.id || null, due_date: body.payment?.dueDate || null });
  }
  const after = billingState(await db.one('SELECT * FROM organizations WHERE id = $1', [orgId]));
  const changed = ['state', 'plan', 'paid_until', 'subscription_status'].some((k) => before[k] !== after[k]);
  await logBillingAction(db, orgId, 'RESYNC', {
    actor, detail: { checked: bodies.length, applied: applied.length, before: before.state, after: after.state, changed },
  });
  return { checked: bodies.length, applied, changed, before, after };
}

/** Bloqueia operações quando o teste acabou e não há assinatura em dia. */
function requireActive(req, res, next) {
  const b = billingState(req.org);
  if (b.can_operate) return next();
  res.status(402).json({
    error: req.user?.role === 'dono'
      ? 'Seu período de teste acabou ou a assinatura está pendente. Escolha um plano em Plano e cobrança para continuar.'
      : 'A assinatura desta conta está pendente. Peça ao dono da conta para regularizar em Plano e cobrança.',
    code: 'billing_blocked',
  });
}

/** Limite de entregadores do plano (para o cadastro de um novo). */
async function checkDriverLimit(db, org) {
  const b = billingState(org);
  if (b.driver_limit == null) return;
  const n = await countDrivers(db, org.id);
  if (n >= b.driver_limit) {
    const P = plans();
    const name = b.plan && (b.state === 'ativo' || b.state === 'atrasado' || b.state === 'cancelado') ? `do plano ${P[b.plan].name}` : 'do período de teste';
    throw new BillingError(402, `Você chegou ao limite ${name} (${b.driver_limit} entregadores ativos). Troque de plano em Plano e cobrança ou arquive um entregador.`, 'driver_limit');
  }
}

module.exports = {
  PLANS, plans, TRIAL_DAYS, billingState, effectivePlan, upgradeCharge, asaasClient, validCpfCnpj, requireActive, checkDriverLimit, register, handleWebhook, reconcileOrg, logBillingAction, BillingError, configured, enforced,
};
