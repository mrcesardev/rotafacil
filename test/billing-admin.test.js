'use strict';
/** Cobrança no admin: histórico, registro dos ajustes e conferência com o Asaas. */
process.env.GEOCODING = 'off';
delete process.env.OSRM_URL;
delete process.env.VROOM_URL;

const test = require('node:test');
const assert = require('node:assert');
const { createFakeAsaas } = require('./fake-asaas');
const { createApp } = require('../src/server');
const { createTestDb } = require('./helpers');

let db;
let server;
let base;
let fake;
let cookie = '';
let orgId;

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
const org = () => db.one('SELECT subscription_status, paid_until::text, billing_exempt FROM organizations WHERE id = $1', [orgId]);
const resync = () => call(`/api/admin/accounts/${orgId}/billing/resync`, { method: 'POST' });
const history = async () => (await call(`/api/admin/accounts/${orgId}/billing`)).data;

test.before(async () => {
  fake = createFakeAsaas({ key: 'chave-teste' });
  await new Promise((r) => fake.server.listen(0, r));
  process.env.ASAAS_API_KEY = 'chave-teste';
  process.env.ASAAS_API_URL = `http://127.0.0.1:${fake.server.address().port}/v3`;
  process.env.ASAAS_WEBHOOK_TOKEN = 'tok-webhook';
  process.env.ADMIN_EMAILS = 'dona@loja.com';
  db = await createTestDb();
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call('/api/auth/register', { method: 'POST', body: { org_name: 'Loja', user_name: 'Dona', email: 'dona@loja.com', password: '12345678' } });
  orgId = (await db.one('SELECT id FROM organizations')).id;
});
test.after(async () => {
  server.close();
  fake.server.close();
  await db.drop();
  for (const k of ['ASAAS_API_KEY', 'ASAAS_API_URL', 'ASAAS_WEBHOOK_TOKEN', 'ADMIN_EMAILS']) delete process.env[k];
});

test('só a administração vê e mexe na cobrança das contas', async () => {
  process.env.ADMIN_EMAILS = 'outra@pessoa.com';
  try {
    assert.strictEqual((await call(`/api/admin/accounts/${orgId}/billing`)).status, 403);
    assert.strictEqual((await resync()).status, 403);
  } finally { process.env.ADMIN_EMAILS = 'dona@loja.com'; }
});

test('isentar e estender o teste ficam no histórico com quem fez', async () => {
  await call(`/api/admin/accounts/${orgId}/billing`, { method: 'PUT', body: { extend_trial_days: 7 } });
  await call(`/api/admin/accounts/${orgId}/billing`, { method: 'PUT', body: { exempt: true } });
  await call(`/api/admin/accounts/${orgId}/billing`, { method: 'PUT', body: { exempt: false } });
  const h = await history();
  assert.deepStrictEqual(h.events.map((e) => [e.event, e.actor_email, e.detail.exempt ?? e.detail.days]), [
    ['ADMIN_EXEMPT', 'dona@loja.com', false],
    ['ADMIN_EXEMPT', 'dona@loja.com', true],
    ['ADMIN_TRIAL_EXTENDED', 'dona@loja.com', 7],
  ]);
  assert.strictEqual(h.can_resync, false, 'nunca assinou: nada para conferir');
  const r = await resync();
  assert.deepStrictEqual([r.status, r.data.error], [400, 'Esta conta nunca assinou: não há nada no Asaas para conferir.']);
  assert.strictEqual((await call('/api/admin/accounts/999999/billing', { method: 'PUT', body: { exempt: true } })).status, 404);
});

test('conferir com o Asaas aplica o pagamento que o webhook não trouxe, uma vez só', async () => {
  await db.query(`UPDATE organizations SET trial_ends_at = now() - interval '1 day' WHERE id = $1`, [orgId]);
  const r0 = await call('/api/billing/subscribe', { method: 'POST', body: { plan: 'pro', cpf_cnpj: '529.982.247-25' } });
  assert.strictEqual(r0.status, 201, JSON.stringify(r0.data));
  const { asaas_subscription_id: subId } = await db.one('SELECT asaas_subscription_id FROM organizations WHERE id = $1', [orgId]);
  const [pay] = fake.payments.get(subId);

  // sem nada pago no Asaas: conferir não muda nada
  let r = await resync();
  assert.deepStrictEqual([r.status, r.data.applied.length, r.data.changed], [200, 0, false]);

  // pagou, mas o webhook se perdeu
  pay.status = 'RECEIVED';
  assert.strictEqual((await org()).subscription_status, 'pending');
  r = await resync();
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual([r.data.applied.map((a) => a.event), r.data.changed, r.data.after.state], [['PAYMENT_RECEIVED'], true, 'ativo']);
  assert.strictEqual((await org()).subscription_status, 'active');
  const paidUntil = (await org()).paid_until;
  assert.ok(paidUntil);

  // de novo: nada a aplicar
  r = await resync();
  assert.deepStrictEqual([r.data.applied.length, r.data.changed], [0, false]);

  // estornado no Asaas sem webhook: a conferência desfaz o período
  pay.status = 'REFUNDED';
  r = await resync();
  assert.deepStrictEqual(r.data.applied.map((a) => a.event), ['PAYMENT_REFUNDED']);
  assert.strictEqual((await org()).subscription_status, 'overdue');
  assert.ok((await org()).paid_until < paidUntil);

  // assinatura apagada direto no Asaas
  fake.subs.get(subId).deleted = true;
  r = await resync();
  assert.deepStrictEqual(r.data.applied.map((a) => a.event), ['SUBSCRIPTION_DELETED']);
  assert.strictEqual((await org()).subscription_status, 'canceled');

  // histórico mostra o que veio da conferência e cada conferência
  const h = await history();
  const resyncs = h.events.filter((e) => e.event === 'RESYNC');
  assert.strictEqual(resyncs.length, 5);
  assert.deepStrictEqual([resyncs[0].actor_email, resyncs[0].detail.before, resyncs[0].detail.after], ['dona@loja.com', 'atrasado', 'bloqueado']);
  assert.ok(h.events.some((e) => e.event === 'PAYMENT_RECEIVED' && e.payment_id === pay.id && e.actor_email === null));
});
