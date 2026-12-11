'use strict';
process.env.GEOCODING = 'off';
delete process.env.OSRM_URL;
delete process.env.VROOM_URL;

const test = require('node:test');
const assert = require('node:assert');
const { createFakeAsaas } = require('./fake-asaas');
const mailer = require('../src/mailer');
const { createApp } = require('../src/server');
const { createTestDb } = require('./helpers');

let db;
let server;
let base;
let fake;
const sent = [];
const DATE = '2026-11-21';

async function call(path, { method = 'GET', body, as = '' } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie: as },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}
const register = async (org, email) => (await call('/api/auth/register', {
  method: 'POST', body: { org_name: org, user_name: `Dono ${org}`, email, password: '12345678' },
})).cookie;
const login = async (email, password) => (await call('/api/auth/login', { method: 'POST', body: { email, password } })).cookie;

test.before(async () => {
  db = await createTestDb();
  fake = createFakeAsaas({ key: 'chave-teste' });
  await new Promise((r) => fake.server.listen(0, r));
  process.env.ASAAS_API_KEY = 'chave-teste';
  process.env.ASAAS_API_URL = `http://127.0.0.1:${fake.server.address().port}/v3`;
  process.env.ADMIN_EMAILS = 'admin@rf.com';
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.close();
  fake.server.close();
  mailer.setTransportForTests(null);
  for (const k of ['ASAAS_API_KEY', 'ASAAS_API_URL', 'ADMIN_EMAILS', 'SMTP_HOST', 'MAIL_FROM']) delete process.env[k];
  await db.drop();
});

async function asaasPost(path, body) {
  const r = await fetch(`${process.env.ASAAS_API_URL}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', access_token: 'chave-teste' }, body: JSON.stringify(body),
  });
  return r.json();
}

/** quantas linhas cada tabela com org_id ainda tem para a empresa */
async function leftovers(orgId) {
  const tables = await db.many(`SELECT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'org_id' ORDER BY 1`);
  const out = {};
  for (const { table_name: t } of tables) {
    const { n } = await db.one(`SELECT count(*)::int AS n FROM ${t} WHERE org_id = $1`, [orgId]);
    if (n) out[t] = n;
  }
  return out;
}

test('admin exclui usuários: backup por e-mail, cascata e financeiro preservado', async () => {
  const admin = await register('RotaFácil', 'admin@rf.com');
  const dono = await register('Loja A', 'dono@a.com');
  const orgId = (await call('/api/me', { as: dono })).data.id;
  const { id: opId } = (await call('/api/users', { method: 'POST', as: dono, body: { name: 'Op', email: 'op@a.com', password: 'senha-op-1' } })).data;
  const donoId = (await db.one("SELECT id FROM users WHERE email = 'dono@a.com'")).id;
  const op = await login('op@a.com', 'senha-op-1');

  // dados operacionais e de uso
  const drv = (await call('/api/drivers', { method: 'POST', as: dono, body: { name: 'Carlos' } })).data;
  await call('/api/deliveries/bulk', { method: 'POST', as: dono, body: { date: DATE, driver_id: drv.id, text: 'Maria -23.50, -46.60\nJosé; "aspas" -23.51, -46.61' } });
  await call('/api/feedback', { method: 'POST', as: dono, body: { kind: 'ideia', message: 'Ideia do dono' } });
  await call('/api/telemetry/usage', { method: 'POST', as: dono, body: { kind: 'page', name: 'inicio' } });
  await call('/api/telemetry/usage', { method: 'POST', as: op, body: { kind: 'page', name: 'inicio' } });

  // assinatura ativa no Asaas e um evento financeiro
  const cus = await asaasPost('/customers', { name: 'Loja A', cpfCnpj: '52998224725' });
  const sub = await asaasPost('/subscriptions', { customer: cus.id, value: 49, billingType: 'UNDEFINED', nextDueDate: '2026-12-20', cycle: 'MONTHLY' });
  await db.query(`UPDATE organizations SET plan = 'basico', subscription_status = 'active', asaas_customer_id = $2, asaas_subscription_id = $3 WHERE id = $1`, [orgId, cus.id, sub.id]);
  await db.query(`INSERT INTO billing_events (event_id, event, org_id, payment_id, status, value) VALUES ('evt_1', 'PAYMENT_RECEIVED', $1, 'pay_1', 'RECEIVED', 49)`, [orgId]);

  // só admin; e não pode excluir a si mesmo
  assert.strictEqual((await call(`/api/admin/users/${opId}`, { method: 'DELETE', as: dono })).status, 403);
  const adminId = (await db.one("SELECT id FROM users WHERE email = 'admin@rf.com'")).id;
  assert.strictEqual((await call(`/api/admin/users/${adminId}`, { method: 'DELETE', as: admin })).status, 400);
  assert.strictEqual((await call('/api/admin/users/999999', { method: 'DELETE', as: admin })).status, 404);

  // lista de usuários da conta
  const users = (await call(`/api/admin/accounts/${orgId}/users`, { as: admin })).data;
  assert.deepStrictEqual(users.map((u) => u.email).sort(), ['dono@a.com', 'op@a.com']);

  // sem SMTP: bloqueia e não apaga nada
  let r = await call(`/api/admin/users/${donoId}`, { method: 'DELETE', as: admin });
  assert.strictEqual(r.status, 503);
  assert.match(r.data.error, /nada foi excluído/);
  assert.ok(await db.one('SELECT 1 FROM users WHERE id = $1', [donoId]));

  process.env.SMTP_HOST = 'smtp.teste';
  process.env.MAIL_FROM = 'RotaFácil <nao-responda@teste>';
  mailer.setTransportForTests({
    name: 'teste', version: '1',
    send(mail, cb) { sent.push(mail.data); cb(null, { envelope: mail.message.getEnvelope(), messageId: `m${sent.length}` }); },
  });

  // 1) dono sai, operador fica: só o que é do dono some, e o operador vira dono
  r = await call(`/api/admin/users/${donoId}`, { method: 'DELETE', as: admin });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual([r.data.org_deleted, r.data.promoted, r.data.subscription_canceled], [false, 'op@a.com', false]);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].to, 'dono@a.com');
  assert.strictEqual(sent[0].bcc, 'admin@rf.com');
  const b1 = JSON.parse(sent[0].attachments[0].content);
  assert.strictEqual(b1.escopo, 'usuario');
  assert.strictEqual(b1.usuario.email, 'dono@a.com');
  assert.ok(!('password_hash' in b1.usuario));
  assert.ok(b1.sugestoes.some((f) => f.message === 'Ideia do dono'));
  for (const t of ['events', 'usage_events', 'feedback', 'sessions']) {
    assert.strictEqual((await db.one(`SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`, [donoId])).n, 0, t);
  }
  assert.strictEqual((await call('/api/me', { as: dono })).status, 401, 'sessão do excluído caiu');
  assert.strictEqual((await db.one('SELECT role FROM users WHERE id = $1', [opId])).role, 'dono');
  assert.strictEqual((await db.one('SELECT count(*)::int AS n FROM deliveries WHERE org_id = $1', [orgId])).n, 2, 'dados da empresa ficam');
  assert.strictEqual((await call('/api/me', { as: op })).status, 200);

  // 2) último usuário: empresa apagada, assinatura cancelada, financeiro preservado
  r = await call(`/api/admin/users/${opId}`, { method: 'DELETE', as: admin });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual([r.data.org_deleted, r.data.subscription_canceled], [true, true]);
  assert.strictEqual(sent.length, 2);
  const b2 = JSON.parse(sent[1].attachments[0].content);
  assert.strictEqual(b2.escopo, 'usuario_e_empresa');
  assert.strictEqual(b2.entregas.length, 2);
  assert.ok(b2.entregas.every((d) => !('public_token' in d)));
  assert.ok(!('asaas_subscription_id' in b2.empresa));
  const csv = sent[1].attachments[1].content;
  assert.match(csv, /^﻿data;cliente;/);
  assert.match(csv, /"José; ""aspas"""/);

  assert.deepStrictEqual(await leftovers(orgId), { billing_events: 1 }, 'só o financeiro fica');
  const org = await db.one('SELECT * FROM organizations WHERE id = $1', [orgId]);
  assert.ok(org.deleted_at);
  assert.deepStrictEqual([org.plan, org.subscription_status, org.asaas_subscription_id], ['basico', 'canceled', sub.id]);
  assert.ok(fake.calls.some((c) => c.method === 'DELETE' && c.path === `/subscriptions/${sub.id}`));
  const acc = (await call('/api/admin/accounts', { as: admin })).data;
  assert.ok(!acc.some((a) => a.id === orgId), 'empresa excluída sai da lista');
  // o e-mail fica livre para um novo cadastro
  assert.ok(await register('Loja A de novo', 'op@a.com'));
});

test('falha no Asaas: nada é apagado', async () => {
  const admin = await login('admin@rf.com', '12345678');
  await register('Loja B', 'dono@b.com');
  const u = await db.one("SELECT id, org_id FROM users WHERE email = 'dono@b.com'");
  await db.query(`UPDATE organizations SET plan = 'pro', subscription_status = 'active', asaas_subscription_id = 'sub_inexistente' WHERE id = $1`, [u.org_id]);
  const r = await call(`/api/admin/users/${u.id}`, { method: 'DELETE', as: admin });
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /Asaas.*nada foi excluído/);
  assert.ok(await db.one('SELECT 1 FROM users WHERE id = $1', [u.id]));
  assert.strictEqual((await db.one('SELECT deleted_at FROM organizations WHERE id = $1', [u.org_id])).deleted_at, null);
});
