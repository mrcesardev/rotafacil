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
  const pay = { object: 'payment', id: 'pay_1', subscription: row.asaas_subscription_id, value: sub.value, status: 'RECEIVED', dueDate: '2026-12-10', externalReference: `org:${row.id}` };
  assert.strictEqual((await hook({ id: 'evt_1', event: 'PAYMENT_RECEIVED', payment: pay })).status, 200);
  assert.strictEqual((await hook({ id: 'evt_1', event: 'PAYMENT_RECEIVED', payment: pay })).status, 200, 'reentrega aceita');
  assert.strictEqual((await db.one('SELECT count(*)::int AS n FROM billing_events')).n, 1, 'mas gravada uma vez só');
  let o = await db.one('SELECT subscription_status, paid_until::text FROM organizations');
  assert.deepStrictEqual([o.subscription_status, o.paid_until], ['active', '2027-01-09']);

  // plano Básico: até 2 entregadores
  for (const n of ['A', 'B']) assert.strictEqual((await call('/api/drivers', { method: 'POST', body: { name: n } })).status, 201);
  r = await call('/api/drivers', { method: 'POST', body: { name: 'C' } });
  assert.deepStrictEqual([r.status, r.data.code], [402, 'driver_limit']);

  // trocar para o Pro: atualiza a assinatura (e as faturas em aberto)
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro' } });
  assert.strictEqual(r.status, 200);
  const upd = fake.calls.find((c) => c.method === 'PUT');
  assert.deepStrictEqual([upd.body.value, upd.body.updatePendingPayments], [B.plans().pro.price, true]);
  assert.strictEqual((await call('/api/drivers', { method: 'POST', body: { name: 'C' } })).status, 201);
  // voltar ao Básico com 3 entregadores: recusado
  r = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'basico' } });
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /3 entregadores/);

  // faturas vêm do Asaas
  const inv = (await call('/api/billing/invoices')).data;
  assert.strictEqual(inv.length, 1);
  assert.deepStrictEqual([inv[0].status_label, inv[0].value], ['Aguardando pagamento', B.plans().pro.price]);

  // atraso: continua operando durante a carência
  await hook({ id: 'evt_2', event: 'PAYMENT_OVERDUE', payment: { ...pay, id: 'pay_2', status: 'OVERDUE', dueDate: '2027-01-10' } });
  b = (await call('/api/billing')).data;
  assert.deepStrictEqual([b.state, b.until], ['atrasado', '2027-01-16']);

  // cancelar: apaga no Asaas, acesso até o fim do período pago
  r = await call('/api/billing/cancel', { method: 'POST' });
  assert.strictEqual(r.status, 200);
  assert.ok(fake.calls.some((c) => c.method === 'DELETE'));
  assert.deepStrictEqual([r.data.state, r.data.until], ['cancelado', '2027-01-09']);
  // evento de uma assinatura antiga não reativa a conta
  await hook({ id: 'evt_3', event: 'PAYMENT_RECEIVED', payment: { ...pay, id: 'pay_x', subscription: 'sub_antiga' } });
  assert.strictEqual((await db.one('SELECT subscription_status FROM organizations')).subscription_status, 'canceled');

  // operador não mexe em cobrança
  await call('/api/users', { method: 'POST', body: { name: 'Op', email: 'op@loja.com', password: '12345678', role: 'operador' } });
  const ownerCookie = cookie;
  await call('/api/auth/login', { method: 'POST', body: { email: 'op@loja.com', password: '12345678' } });
  assert.strictEqual((await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'empresa' } })).status, 403);
  assert.strictEqual((await call('/api/billing')).status, 200, 'mas vê a situação');
  cookie = ownerCookie;
});
