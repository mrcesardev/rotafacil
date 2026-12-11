'use strict';
process.env.GEOCODING = 'off';
delete process.env.OSRM_URL;
delete process.env.VROOM_URL;

const test = require('node:test');
const assert = require('node:assert');
const { createFakeAsaas } = require('./fake-asaas');
const B = require('../src/billing');
const { createApp } = require('../src/server');
const { createTestDb } = require('./helpers');
const { todayIn } = require('../src/domain');

/* ---------- regras puras ---------- */
const H = 3600 * 1000;
const NOW = new Date('2026-12-10T15:00:00Z');
const base = { timezone: 'America/Sao_Paulo', billing_exempt: false, plan: null, subscription_status: 'none', paid_until: null };
const org = (o) => ({ ...base, ...o });

test('CPF e CNPJ: dígitos verificadores', () => {
  assert.strictEqual(B.validCpfCnpj('529.982.247-25'), '52998224725');
  assert.strictEqual(B.validCpfCnpj('11.222.333/0001-81'), '11222333000181');
  assert.strictEqual(B.validCpfCnpj('529.982.247-26'), null);
  assert.strictEqual(B.validCpfCnpj('111.111.111-11'), null);
  assert.strictEqual(B.validCpfCnpj('123'), null);
});

test('situação da conta: teste, bloqueio, carência, cancelamento e isenção', () => {
  process.env.BILLING_ENFORCE = '1';
  try {
    const st = (o) => B.billingState(org(o), NOW);
    let s = st({ trial_ends_at: new Date(+NOW + 50 * H) });
    assert.deepStrictEqual([s.state, s.can_operate, s.trial_days_left, s.driver_limit], ['teste', true, 3, 10]);

    s = st({ trial_ends_at: new Date(+NOW - H) });
    assert.deepStrictEqual([s.state, s.can_operate], ['bloqueado', false]);

    // assinou, primeira fatura ainda não compensou: 3 dias de folga depois do teste
    s = st({ trial_ends_at: new Date(+NOW - 2 * 24 * H), subscription_status: 'pending', plan: 'basico' });
    assert.deepStrictEqual([s.state, s.can_operate, s.driver_limit], ['aguardando', true, 10]);
    s = st({ trial_ends_at: new Date(+NOW - 5 * 24 * H), subscription_status: 'pending', plan: 'basico' });
    assert.strictEqual(s.state, 'bloqueado');

    s = st({ trial_ends_at: new Date(+NOW - 30 * 24 * H), subscription_status: 'active', plan: 'basico', paid_until: '2027-01-05' });
    assert.deepStrictEqual([s.state, s.can_operate, s.driver_limit], ['ativo', true, 2]);
    s = st({ trial_ends_at: new Date(+NOW - 30 * 24 * H), subscription_status: 'active', plan: 'empresa', paid_until: '2027-01-05' });
    assert.strictEqual(s.driver_limit, null, 'Empresa: ilimitado');

    // atrasado: 7 dias depois do fim do período pago
    s = st({ trial_ends_at: new Date(+NOW - 60 * 24 * H), subscription_status: 'overdue', plan: 'pro', paid_until: '2026-12-05' });
    assert.deepStrictEqual([s.state, s.until, s.can_operate], ['atrasado', '2026-12-12', true]);
    s = st({ trial_ends_at: new Date(+NOW - 60 * 24 * H), subscription_status: 'overdue', plan: 'pro', paid_until: '2026-11-30' });
    assert.deepStrictEqual([s.state, s.can_operate], ['bloqueado', false]);

    s = st({ trial_ends_at: new Date(+NOW - 60 * 24 * H), subscription_status: 'canceled', plan: 'pro', paid_until: '2026-12-20' });
    assert.deepStrictEqual([s.state, s.until, s.can_operate], ['cancelado', '2026-12-20', true]);

    s = st({ trial_ends_at: new Date(+NOW - 60 * 24 * H), billing_exempt: true });
    assert.deepStrictEqual([s.state, s.can_operate, s.driver_limit], ['isento', true, null]);
  } finally { delete process.env.BILLING_ENFORCE; }

  // sem Asaas configurado: nada é bloqueado
  const key = process.env.ASAAS_API_KEY;
  delete process.env.ASAAS_API_KEY;
  try {
    const s = B.billingState(org({ trial_ends_at: new Date(+NOW - H) }), NOW);
    assert.deepStrictEqual([s.state, s.can_operate, s.enforced, s.driver_limit], ['bloqueado', true, false, null]);
  } finally { if (key) process.env.ASAAS_API_KEY = key; }
});

test('upgrade proporcional e downgrade agendado: regras puras', () => {
  // 49 -> 99 com 15 dias restantes (contando hoje): 50 * 15/30 = 25
  assert.strictEqual(B.upgradeCharge(49, 99, '2026-12-10', '2026-12-24'), 25);
  // período inteiro pela frente: no máximo a diferença do mês
  assert.strictEqual(B.upgradeCharge(49, 99, '2026-12-10', '2027-01-09'), 50);
  // último dia: o mínimo do Asaas (R$ 5)
  assert.strictEqual(B.upgradeCharge(49, 99, '2026-12-10', '2026-12-10'), 5);
  assert.strictEqual(B.upgradeCharge(99, 199, '2026-12-10', '2026-12-16'), 23.33);

  const o = { plan: 'pro', next_plan: 'basico', paid_until: '2026-12-20' };
  assert.strictEqual(B.effectivePlan(o, '2026-12-20'), 'pro', 'downgrade só depois do período pago');
  assert.strictEqual(B.effectivePlan(o, '2026-12-21'), 'basico');
  process.env.BILLING_ENFORCE = '1';
  try {
    const s = B.billingState({ ...base, ...o, subscription_status: 'active', trial_ends_at: new Date(+NOW - 60 * 24 * H) }, NOW);
    assert.deepStrictEqual([s.plan, s.driver_limit, s.next_plan, s.next_plan_from], ['pro', 10, 'basico', '2026-12-21']);
  } finally { delete process.env.BILLING_ENFORCE; }
});

/* ---------- fluxo completo pela API, com Asaas de mentira ---------- */
let db;
let server;
let base2;
let fake;
let cookie = '';

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(base2 + path, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie, ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const hook = (body, token = 'tok-webhook') => call('/webhooks/asaas', { method: 'POST', body, headers: { 'asaas-access-token': token } });

test.before(async () => {
  fake = createFakeAsaas({ key: 'chave-teste' });
  await new Promise((r) => fake.server.listen(0, r));
  process.env.ASAAS_API_KEY = 'chave-teste';
  process.env.ASAAS_API_URL = `http://127.0.0.1:${fake.server.address().port}/v3`;
  process.env.ASAAS_WEBHOOK_TOKEN = 'tok-webhook';
  db = await createTestDb();
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base2 = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.close();
  fake.server.close();
  await db.drop();
  for (const k of ['ASAAS_API_KEY', 'ASAAS_API_URL', 'ASAAS_WEBHOOK_TOKEN']) delete process.env[k];
});

test('assinatura: teste, bloqueio, assinar, webhook, limite, troca, atraso e cancelamento', async () => {
  await call('/api/auth/register', { method: 'POST', body: { org_name: 'Loja Paga', user_name: 'Dona', email: 'dona@loja.com', password: '12345678' } });
  let b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.state, b.enforced, b.configured, b.driver_limit, b.trial_days_left], ['teste', true, true, 10, 7]);
  assert.strictEqual((await call('/api/me')).data.billing.state, 'teste');

  // teste acabou: operações bloqueadas, histórico liberado
  await db.query(`UPDATE organizations SET trial_ends_at = now() - interval '1 hour'`);
  let r = await call('/api/deliveries', { method: 'POST', body: { name: 'Ana', text: '-23.5,-46.6' } });
  assert.strictEqual(r.status, 402);
  assert.strictEqual(r.data.code, 'billing_blocked');
  assert.strictEqual((await call('/api/drivers', { method: 'POST', body: { name: 'Zé' } })).status, 402);
  assert.strictEqual((await call('/api/deliveries/history')).status, 200);

  // assinar: CPF inválido não chega ao Asaas
  const before = fake.calls.length;
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'basico', cpf_cnpj: '123' } });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(fake.calls.length, before);

  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'basico', cpf_cnpj: '529.982.247-25', name: 'Loja Paga LTDA' } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.match(r.data.invoice_url, /^https:\/\//);
  const cust = fake.calls.find((c) => c.path === '/customers');
  assert.deepStrictEqual([cust.body.cpfCnpj, cust.body.name, cust.body.email], ['52998224725', 'Loja Paga LTDA', 'dona@loja.com']);
  assert.strictEqual(cust.headers['user-agent'], 'RotaFacil');
  const sub = fake.calls.find((c) => c.path === '/subscriptions').body;
  assert.deepStrictEqual([sub.billingType, sub.cycle, sub.value], ['UNDEFINED', 'MONTHLY', B.plans().basico.price]);
  const row = await db.one('SELECT * FROM organizations');
  assert.strictEqual(sub.nextDueDate, r.data.first_due_date);
  assert.strictEqual(sub.externalReference, `org:${row.id}`);
  assert.doesNotMatch(JSON.stringify(row), /52998224725/, 'CPF não fica no nosso banco');

  // primeira fatura pendente: folga de 3 dias, pode operar
  b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.state, b.can_operate, b.subscription_live], ['aguardando', true, true]);

  // webhook: token errado é recusado; pagamento confirmado ativa a assinatura
  assert.strictEqual((await hook({ id: 'evt_1', event: 'PAYMENT_RECEIVED' }, 'errado')).status, 401);
  const today = todayIn('America/Sao_Paulo');
  const monthEnd = async (d) => (await db.one(`SELECT ($1::date + interval '1 month' - interval '1 day')::date::text AS d`, [d])).d;
  const plusDays = async (d, n) => (await db.one('SELECT ($1::date + $2::int)::text AS d', [d, n])).d;
  const paidUntil = await monthEnd(today);
  const pay = { object: 'payment', id: 'pay_1', subscription: row.asaas_subscription_id, value: sub.value, status: 'RECEIVED', dueDate: today, externalReference: `org:${row.id}` };
  assert.strictEqual((await hook({ id: 'evt_1', event: 'PAYMENT_RECEIVED', payment: pay })).status, 200);
  assert.strictEqual((await hook({ id: 'evt_1', event: 'PAYMENT_RECEIVED', payment: pay })).status, 200, 'reentrega aceita');
  assert.strictEqual((await db.one('SELECT count(*)::int AS n FROM billing_events')).n, 1, 'mas gravada uma vez só');
  let o = await db.one('SELECT subscription_status, paid_until::text FROM organizations');
  assert.deepStrictEqual([o.subscription_status, o.paid_until], ['active', paidUntil]);

  // plano Básico: até 2 entregadores
  for (const n of ['A', 'B']) assert.strictEqual((await call('/api/drivers', { method: 'POST', body: { name: n } })).status, 201);
  r = await call('/api/drivers', { method: 'POST', body: { name: 'C' } });
  assert.deepStrictEqual([r.status, r.data.code], [402, 'driver_limit']);

  // upgrade com o mês pago: gera cobrança avulsa proporcional e NÃO libera o plano antes do pagamento
  const P = B.plans();
  const charge = B.upgradeCharge(P.basico.price, P.pro.price, today, paidUntil);
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual([r.data.upgrade, r.data.value], [true, charge]);
  assert.match(r.data.invoice_url, /^https:\/\//);
  assert.ok(!fake.calls.some((c) => c.method === 'PUT'), 'assinatura não muda antes do pagamento');
  const avulsa = [...fake.single.values()][0];
  assert.deepStrictEqual([avulsa.value, avulsa.dueDate, avulsa.billingType, avulsa.externalReference], [charge, today, 'UNDEFINED', `org:${row.id}:upgrade:pro`]);
  b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.plan, b.driver_limit, b.pending_upgrade.plan, b.pending_upgrade.value], ['basico', 2, 'pro', charge]);
  assert.strictEqual((await call('/api/drivers', { method: 'POST', body: { name: 'C' } })).status, 402, 'ainda no Básico');
  // pedir de novo devolve a mesma cobrança
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  assert.strictEqual(r.data.invoice_url, avulsa.invoiceUrl);
  assert.strictEqual(fake.single.size, 1);

  // pagou a diferença: plano Pro liberado, assinatura passa a cobrar o Pro, período pago não muda
  const upPay = { object: 'payment', id: avulsa.id, value: charge, status: 'RECEIVED', dueDate: today, externalReference: avulsa.externalReference };
  await hook({ id: 'evt_up', event: 'PAYMENT_RECEIVED', payment: upPay });
  o = await db.one('SELECT plan, subscription_status, paid_until::text, upgrade_plan FROM organizations');
  assert.deepStrictEqual([o.plan, o.subscription_status, o.paid_until, o.upgrade_plan], ['pro', 'active', paidUntil, null]);
  const upd = fake.calls.find((c) => c.method === 'PUT');
  assert.deepStrictEqual([upd.path, upd.body.value, upd.body.updatePendingPayments], [`/subscriptions/${row.asaas_subscription_id}`, P.pro.price, true]);
  assert.strictEqual((await call('/api/drivers', { method: 'POST', body: { name: 'C' } })).status, 201);
  // voltar ao Básico com 3 entregadores: recusado
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'basico' } });
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /3 entregadores/);

  // downgrade: Pro continua até o fim do período pago; a próxima mensalidade já vem menor
  await db.query(`UPDATE drivers SET archived_at = now() WHERE name = 'C'`);
  const puts = () => fake.calls.filter((c) => c.method === 'PUT').map((c) => c.body.value);
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'basico' } });
  assert.deepStrictEqual([r.status, r.data.scheduled, r.data.starts], [200, true, await plusDays(paidUntil, 1)]);
  assert.strictEqual(puts().at(-1), P.basico.price);
  b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.plan, b.driver_limit, b.next_plan], ['pro', 10, 'basico']);
  // desistiu: volta a cobrar o Pro
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  assert.deepStrictEqual([r.status, r.data.kept], [200, true]);
  assert.strictEqual(puts().at(-1), P.pro.price);
  assert.strictEqual((await call('/api/billing')).data.next_plan, null);
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  assert.strictEqual(r.status, 400, 'agora sim já é o plano');
  // agenda de novo e o próximo mês é pago: o Básico entra
  await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'basico' } });
  const nextDue = await plusDays(paidUntil, 1);
  await hook({ id: 'evt_next', event: 'PAYMENT_RECEIVED', payment: { ...pay, id: 'pay_next', value: P.basico.price, dueDate: nextDue } });
  o = await db.one('SELECT plan, next_plan, paid_until::text FROM organizations');
  assert.deepStrictEqual([o.plan, o.next_plan, o.paid_until], ['basico', null, await monthEnd(nextDue)]);
  // volta ao Pro para o resto do fluxo (pagando a diferença)
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  assert.strictEqual(r.data.upgrade, true);
  // a cobrança do upgrade venceu sem pagamento: some a pendência, a assinatura não fica atrasada
  const up2 = [...fake.single.values()].at(-1);
  await hook({ id: 'evt_up2', event: 'PAYMENT_OVERDUE', payment: { object: 'payment', id: up2.id, status: 'OVERDUE', dueDate: today, externalReference: up2.externalReference } });
  o = await db.one('SELECT plan, subscription_status, upgrade_plan FROM organizations');
  assert.deepStrictEqual([o.plan, o.subscription_status, o.upgrade_plan], ['basico', 'active', null]);
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  const up3 = [...fake.single.values()].at(-1);
  await hook({ id: 'evt_up3', event: 'PAYMENT_CONFIRMED', payment: { object: 'payment', id: up3.id, status: 'CONFIRMED', dueDate: today, externalReference: up3.externalReference } });
  await db.query(`UPDATE drivers SET archived_at = NULL WHERE name = 'C'`);
  assert.strictEqual((await db.one('SELECT plan FROM organizations')).plan, 'pro');
  const finalPaidUntil = await monthEnd(nextDue);

  // faturas vêm do Asaas
  const inv = (await call('/api/billing/invoices')).data;
  const mens = inv.filter((i) => i.kind === 'mensalidade');
  assert.strictEqual(mens.length, 1);
  assert.deepStrictEqual([mens[0].status_label, mens[0].value], ['Aguardando pagamento', B.plans().pro.price]);
  assert.ok(inv.some((i) => i.kind === 'avulsa' && i.value === charge), 'a fatura da diferença aparece na lista');

  // atraso: continua operando durante a carência
  await hook({ id: 'evt_2', event: 'PAYMENT_OVERDUE', payment: { ...pay, id: 'pay_2', status: 'OVERDUE', dueDate: await plusDays(finalPaidUntil, 1) } });
  b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.state, b.until], ['atrasado', await plusDays(finalPaidUntil, 7)]);
  // com fatura vencida não dá para trocar de plano
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'empresa' } });
  assert.deepStrictEqual([r.status, /vencida/.test(r.data.error)], [400, true]);

  // cancelar: apaga no Asaas, acesso até o fim do período pago
  r = await call('/api/billing/cancel', { method: 'POST' });
  assert.strictEqual(r.status, 200);
  assert.ok(fake.calls.some((c) => c.method === 'DELETE'));
  assert.deepStrictEqual([r.data.state, r.data.until], ['cancelado', finalPaidUntil]);
  // evento de uma assinatura antiga não reativa a conta
  await hook({ id: 'evt_3', event: 'PAYMENT_RECEIVED', payment: { ...pay, id: 'pay_x', subscription: 'sub_antiga' } });
  assert.strictEqual((await db.one('SELECT subscription_status FROM organizations')).subscription_status, 'canceled');

  // cancelou com período pago e assinou de novo um plano maior: não ganha o plano de graça
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'empresa' } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.strictEqual(r.data.first_due_date, await plusDays(finalPaidUntil, 1), 'primeira mensalidade só depois do período já pago');
  b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.state, b.plan, b.next_plan, b.driver_limit], ['ativo', 'pro', 'empresa', 10]);
  // cancelar de novo não deixa o Empresa
  await call('/api/billing/cancel', { method: 'POST' });
  b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.state, b.plan, b.driver_limit], ['cancelado', 'pro', 10]);
  // assina de novo e faz o upgrade: aí sim paga a diferença
  await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'empresa' } });
  assert.deepStrictEqual([r.status, r.data.upgrade], [200, true]);

  // operador não mexe em cobrança
  await call('/api/users', { method: 'POST', body: { name: 'Op', email: 'op@loja.com', password: '12345678', role: 'operador' } });
  const ownerCookie = cookie;
  await call('/api/auth/login', { method: 'POST', body: { email: 'op@loja.com', password: '12345678' } });
  assert.strictEqual((await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'empresa' } })).status, 403);
  assert.strictEqual((await call('/api/billing')).status, 200, 'mas vê a situação');
  cookie = ownerCookie;
});
