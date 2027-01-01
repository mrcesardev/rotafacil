'use strict';
process.env.GEOCODING = 'off';
const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('../src/server');
const { createTestDb } = require('./helpers');
const D = require('../src/domain');

let db; let server; let base;
const jar = {};
async function call(path, { method = 'GET', body, as } = {}) {
  const res = await fetch(base + path, {
    method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie: jar[as] || '' }, body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set && as) jar[as] = set.split(';')[0];
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const signup = (slug, extra = {}) => call(`/api/cadastro/${slug}`, {
  method: 'POST', body: { name: 'João Silva', phone: '(66) 99999-1111', lat: -11.86, lng: -55.5, reference: 'portão azul', consent: true, ...extra },
});

test.before(async () => {
  db = await createTestDb();
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [as, org_name] of [['a', 'Padaria São José'], ['b', 'Padaria Sao Jose!']]) {
    await call('/api/auth/register', { method: 'POST', as, body: { org_name, user_name: 'Dono', email: `${as}@x.com`, password: '12345678' } });
  }
});
test.after(async () => { server.close(); await db.drop(); });

test('cada empresa ganha um endereço próprio a partir do nome', async () => {
  assert.strictEqual((await call('/api/me', { as: 'a' })).data.slug, 'padaria-sao-jose');
  assert.strictEqual((await call('/api/me', { as: 'b' })).data.slug, 'padaria-sao-jose-2');
  const slugs = (await db.many(`INSERT INTO organizations (name) VALUES ('Zé'), ('API'), ('!!!'), ('!!!') RETURNING slug`)).map((x) => x.slug);
  assert.deepStrictEqual(slugs, ['empresa-ze', 'empresa-api', 'empresa', 'empresa-2']);
});

test('página pública: abre pelo slug e só mostra o nome e a região', async () => {
  await call('/api/settings', { method: 'PUT', as: 'a', body: { depot_lat: -11.86432, depot_lng: -55.50987 } });
  const r = await call('/api/cadastro/Padaria-Sao-Jose');
  assert.deepStrictEqual(r.data, { company_name: 'Padaria São José', map_center: { lat: -11.86, lng: -55.51 } });
  assert.strictEqual((await call('/api/cadastro/nao-existe')).status, 404);
  const page = await call('/padaria-sao-jose/cadastro');
  assert.ok(page.status === 200 && page.data.includes('/signup.js'));
});

test('cadastro novo vira cliente só daquela empresa, com local e aceite', async () => {
  assert.strictEqual((await signup('padaria-sao-jose')).status, 201);
  const [c, ...rest] = (await call('/api/customers', { as: 'a' })).data;
  assert.strictEqual(rest.length, 0);
  assert.deepStrictEqual([c.name, c.lat, c.lng, c.reference, c.verified_by], ['João Silva', -11.86, -55.5, 'portão azul', 'cliente']);
  const row = await db.one('SELECT phone_digits, consent_at, consent_version, registered_at FROM customers WHERE id = $1', [c.id]);
  assert.strictEqual(row.phone_digits, '5566999991111');
  assert.ok(row.consent_at && row.consent_version && row.registered_at);
  assert.strictEqual((await call('/api/customers', { as: 'b' })).data.length, 0);
});

test('dados incompletos são recusados; robô não cadastra', async () => {
  for (const bad of [{ name: ' ' }, { phone: '123' }, { lat: null }, { lat: 95 }, { lng: 'x' }, { consent: false }, { consent: 'false' }]) {
    assert.strictEqual((await signup('padaria-sao-jose-2', bad)).status, 400, JSON.stringify(bad));
  }
  assert.strictEqual((await signup('padaria-sao-jose-2', { website: 'http://spam' })).status, 201);
  assert.strictEqual((await call('/api/customers', { as: 'b' })).data.length, 0);
});

test('telefone que já é cliente não muda nada até a empresa aceitar', async () => {
  const before = (await call('/api/customers', { as: 'a' })).data[0];
  const r = await signup('padaria-sao-jose', { name: 'Intruso', phone: '66999991111', lat: -12, lng: -56 });
  assert.deepStrictEqual([r.status, r.data], [201, { ok: true }], 'mesma resposta: não revela quem é cliente');
  assert.deepStrictEqual((await call('/api/customers', { as: 'a' })).data[0], before);

  let [s] = (await call('/api/customer-signups', { as: 'a' })).data;
  assert.deepStrictEqual([s.name, s.current_name, s.lat, s.current_lat], ['Intruso', 'João Silva', -12, -11.86]);
  assert.deepStrictEqual((await call('/api/customer-signups', { as: 'b' })).data, []);
  assert.strictEqual((await call(`/api/customer-signups/${s.id}/accept`, { method: 'POST', as: 'b' })).status, 404, 'outra empresa não aceita');
  assert.strictEqual((await call(`/api/customer-signups/${s.id}`, { method: 'DELETE', as: 'a' })).status, 200);
  assert.deepStrictEqual((await call('/api/customers', { as: 'a' })).data[0], before, 'recusado: nada mudou');

  await signup('padaria-sao-jose', { name: 'João S.', lat: -11.9, lng: -55.6 });
  [s] = (await call('/api/customer-signups', { as: 'a' })).data;
  assert.strictEqual((await call(`/api/customer-signups/${s.id}/accept`, { method: 'POST', as: 'a' })).status, 200);
  const after = (await call('/api/customers', { as: 'a' })).data[0];
  assert.deepStrictEqual([after.id, after.name, after.lat], [before.id, 'João S.', -11.9]);
  assert.strictEqual((await call(`/api/customer-signups/${s.id}/accept`, { method: 'POST', as: 'a' })).status, 404);
  assert.strictEqual((await call('/api/customer-signups')).status, 401);
});

test('LGPD: apagar o cliente apaga o pedido pendente', async () => {
  await signup('padaria-sao-jose', { name: 'Outro' });
  const { id, org_id } = await db.one(`SELECT id, org_id FROM customers WHERE phone_digits = '5566999991111'`);
  await D.anonymizeCustomer(db, org_id, id);
  assert.strictEqual((await db.one('SELECT count(*)::int AS n FROM customer_signups')).n, 0);
});

test('endereço: o dono muda, mas não repete nem usa reservado ou inválido', async () => {
  const put = (body) => call('/api/settings', { method: 'PUT', as: 'a', body });
  assert.strictEqual((await put({ slug: 'padaria-sao-jose-2' })).status, 409);
  for (const slug of ['admin', 'ab', 'com espaço', '-x-', 'á'.repeat(5), '']) assert.strictEqual((await put({ slug })).status, 400, slug);
  assert.strictEqual((await put({ slug: 'Pao-Quente' })).data.slug, 'pao-quente');
  assert.strictEqual((await call('/api/cadastro/pao-quente')).status, 200);
  assert.strictEqual((await call('/api/cadastro/padaria-sao-jose')).status, 404);
});

test('página some quando desligada, com a conta bloqueada ou excluída; limite diário', async () => {
  const gone = async () => {
    assert.strictEqual((await call('/api/cadastro/pao-quente')).status, 404);
    assert.strictEqual((await signup('pao-quente', { phone: '66988887777' })).status, 404);
  };
  await call('/api/settings', { method: 'PUT', as: 'a', body: { signup_enabled: false } });
  await gone();
  await call('/api/settings', { method: 'PUT', as: 'a', body: { signup_enabled: true } });

  process.env.BILLING_ENFORCE = '1';
  await db.query(`UPDATE organizations SET trial_ends_at = now() - interval '1 hour' WHERE slug = 'pao-quente'`);
  try { await gone(); } finally { delete process.env.BILLING_ENFORCE; }

  process.env.SIGNUP_MAX_PER_DAY = '0';
  try { assert.strictEqual((await signup('pao-quente', { phone: '66988887777' })).status, 429); } finally { delete process.env.SIGNUP_MAX_PER_DAY; }

  await db.query(`UPDATE organizations SET deleted_at = now() WHERE slug = 'pao-quente'`);
  await gone();
});
