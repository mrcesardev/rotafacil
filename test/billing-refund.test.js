'use strict';
/** Estorno e chargeback de mensalidade (webhook do Asaas). */
process.env.GEOCODING = 'off';
delete process.env.OSRM_URL;
delete process.env.VROOM_URL;

const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../src/server');
const { createTestDb } = require('./helpers');
const { todayIn } = require('../src/domain');

let db;
let server;
let base;
let cookie = '';
let orgId;
const SUB = 'sub_1';

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(base + path, {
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
const hook = (body) => call('/webhooks/asaas', { method: 'POST', body, headers: { 'asaas-access-token': 'tok-webhook' } });
let seq = 0;
/** evento de uma mensalidade da assinatura, com vencimento `dueDate` */
const payEvent = (event, dueDate, id = `pay_${dueDate}`) => hook({
  id: `evt_${++seq}`, event,
  payment: { object: 'payment', id, subscription: SUB, value: 99, status: event.replace('PAYMENT_', ''), dueDate, externalReference: `org:${orgId}` },
});
const day = async (n) => (await db.one('SELECT ($1::date + $2::int)::text AS d', [todayIn('America/Sao_Paulo'), n])).d;
const monthEnd = async (d) => (await db.one(`SELECT ($1::date + interval '1 month' - interval '1 day')::date::text AS d`, [d])).d;
const org = () => db.one('SELECT subscription_status, paid_until::text, plan FROM organizations WHERE id = $1', [orgId]);
const state = async () => (await call('/api/billing')).data;

/** conta com o teste vencido há tempo e a assinatura Pro ativa, sem nada pago ainda */
async function reset(status = 'active') {
  await db.query(`DELETE FROM billing_events`);
  await db.query(
    `UPDATE organizations SET trial_ends_at = now() - interval '90 days', plan = 'pro', next_plan = NULL,
            subscription_status = $2, paid_until = NULL, asaas_subscription_id = $3, asaas_customer_id = 'cus_1' WHERE id = $1`,
    [orgId, status, SUB],
  );
}

test.before(async () => {
  process.env.BILLING_ENFORCE = '1';
  process.env.ASAAS_WEBHOOK_TOKEN = 'tok-webhook';
  db = await createTestDb();
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('/api/auth/register', { method: 'POST', body: { org_name: 'Loja', user_name: 'Dona', email: 'dona@loja.com', password: '12345678' } });
  orgId = (await db.one('SELECT id FROM organizations')).id;
});
test.after(async () => {
  server.close();
  await db.drop();
  delete process.env.BILLING_ENFORCE;
  delete process.env.ASAAS_WEBHOOK_TOKEN;
});

test('estorno no começo do mês pago: período deixa de contar, conta em atraso com carência', async () => {
  await reset();
  const due = await day(-2);
  await payEvent('PAYMENT_RECEIVED', due);
  assert.deepStrictEqual(await org(), { subscription_status: 'active', paid_until: await monthEnd(due), plan: 'pro' });

  assert.strictEqual((await payEvent('PAYMENT_REFUNDED', due)).status, 200);
  assert.deepStrictEqual(await org(), { subscription_status: 'overdue', paid_until: await day(-3), plan: 'pro' });
  const b = await state();
  assert.deepStrictEqual([b.state, b.can_operate, b.until], ['atrasado', true, await day(4)], 'carência de 7 dias a partir do fim do pago');
  // reentrega do mesmo evento não muda nada
  const n = (await db.one('SELECT count(*)::int AS n FROM billing_events')).n;
  await hook({ id: `evt_${seq}`, event: 'PAYMENT_REFUNDED', payment: { id: `pay_${due}`, subscription: SUB, dueDate: due } });
  assert.strictEqual((await db.one('SELECT count(*)::int AS n FROM billing_events')).n, n);
});

test('chargeback de um mês já em uso há mais de 7 dias: bloqueia na hora', async () => {
  await reset();
  const due = await day(-10);
  await payEvent('PAYMENT_CONFIRMED', due);
  await payEvent('PAYMENT_CHARGEBACK_REQUESTED', due);
  const b = await state();
  assert.deepStrictEqual([b.state, b.can_operate], ['bloqueado', false]);
  assert.strictEqual((await call('/api/deliveries', { method: 'POST', body: { name: 'Ana', text: '-23.5,-46.6' } })).status, 402);

  // disputa aberta: só registra
  await payEvent('PAYMENT_CHARGEBACK_DISPUTE', due);
  assert.strictEqual((await state()).state, 'bloqueado');
  // disputa ganha: o período volta a contar
  await payEvent('PAYMENT_AWAITING_CHARGEBACK_REVERSAL', due);
  assert.deepStrictEqual(await org(), { subscription_status: 'active', paid_until: await monthEnd(due), plan: 'pro' });
  assert.deepStrictEqual([(await state()).state, (await state()).can_operate], ['ativo', true]);
});

test('estorno de um mês antigo, já coberto pelo seguinte: só fica registrado', async () => {
  await reset();
  const first = await day(-40);
  const second = await (async () => (await db.one(`SELECT ($1::date + interval '1 month')::date::text AS d`, [first])).d)();
  await payEvent('PAYMENT_RECEIVED', first);
  await payEvent('PAYMENT_RECEIVED', second);
  const before = await org();
  assert.strictEqual(before.paid_until, await monthEnd(second));
  await payEvent('PAYMENT_REFUNDED', first);
  assert.deepStrictEqual(await org(), before);
  assert.strictEqual((await db.one(`SELECT count(*)::int AS n FROM billing_events WHERE event = 'PAYMENT_REFUNDED'`)).n, 1);
});

test('estorno depois de cancelar: o acesso do período estornado acaba', async () => {
  await reset();
  const due = await day(-1);
  await payEvent('PAYMENT_RECEIVED', due);
  await db.query(`UPDATE organizations SET subscription_status = 'canceled' WHERE id = $1`, [orgId]);
  assert.strictEqual((await state()).state, 'cancelado');
  await payEvent('PAYMENT_REFUNDED', due);
  const o = await org();
  assert.deepStrictEqual([o.subscription_status, o.paid_until], ['canceled', await day(-2)]);
  assert.strictEqual((await state()).state, 'bloqueado');
});

test('estorno de uma cobrança de outra assinatura não mexe na atual', async () => {
  await reset();
  const due = await day(-2);
  await payEvent('PAYMENT_RECEIVED', due);
  const before = await org();
  await hook({ id: 'evt_outra', event: 'PAYMENT_REFUNDED', payment: { id: 'pay_velho', subscription: 'sub_antiga', dueDate: due, externalReference: `org:${orgId}` } });
  assert.deepStrictEqual(await org(), before);
});

test('estorno da diferença de um upgrade já aplicado: plano fica, assinatura não muda', async () => {
  await reset();
  const due = await day(-2);
  await payEvent('PAYMENT_RECEIVED', due);
  const before = await org();
  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(m);
  try {
    await hook({ id: 'evt_up', event: 'PAYMENT_REFUNDED', payment: { id: 'pay_up', dueDate: await day(0), externalReference: `org:${orgId}:upgrade:pro` } });
  } finally { console.warn = warn; }
  assert.deepStrictEqual(await org(), before);
  assert.match(warnings.join('\n'), /pay_up.*revisar à mão/);
});
