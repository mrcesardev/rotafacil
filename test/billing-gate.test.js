'use strict';
/**
 * Conta bloqueada (teste acabou, sem assinatura em dia): TODA rota de escrita
 * responde 402, menos as da lista ALLOWED abaixo. As rotas são lidas do próprio
 * Express, então uma rota nova sem `requireActive` faz este teste falhar até ser
 * bloqueada ou entrar na lista com o motivo.
 */
process.env.GEOCODING = 'off';
delete process.env.OSRM_URL;
delete process.env.VROOM_URL;

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createApp } = require('../src/server');
const { createTestDb } = require('./helpers');

/** Rotas de escrita liberadas para conta bloqueada, com o motivo. */
const ALLOWED = {
  'POST /api/auth/register': 'criar conta',
  'POST /api/auth/login': 'entrar',
  'POST /api/auth/logout': 'sair',
  'PUT /api/onboarding': 'guia inicial',
  'PUT /api/settings': 'configurações da empresa',
  'POST /api/users': 'equipe (o dono pode chamar alguém para regularizar)',
  'DELETE /api/users/:id': 'equipe e LGPD',
  'DELETE /api/drivers/:id': 'arquivar entregador (necessário para caber num plano menor)',
  'PUT /api/deliveries/:id': 'só status e observação: fechar o que já está na rua (o resto dá 402, testado abaixo)',
  'DELETE /api/deliveries/:id': 'limpeza',
  'DELETE /api/customers/:id': 'LGPD',
  'POST /api/driver/:token/start': 'link do entregador: nunca deixar ninguém parado no meio da rota',
  'POST /api/driver/:token/stops/:id': 'link do entregador',
  'POST /api/r/:token': 'link do destinatário',
  'POST /api/cadastro/:slug': 'página pública: responde 404, não cadastra (testado em signup.test.js)',
  'DELETE /api/customer-signups/:id': 'limpeza',
  'POST /api/billing/subscribe': 'regularizar',
  'POST /api/billing/cancel': 'cobrança',
  'POST /webhooks/asaas': 'cobrança',
  'POST /webhooks/whatsapp': 'responde 200 à Meta, mas não cria entregas (testado abaixo)',
  'POST /api/telemetry/error': 'telemetria',
  'POST /api/telemetry/usage': 'telemetria',
  'POST /api/feedback': 'falar com a gente',
  'PUT /api/admin/accounts/:id/billing': 'admin',
  'DELETE /api/admin/users/:id': 'admin',
  'PUT /api/admin/errors/:id': 'admin',
  'PUT /api/admin/feedback/:id': 'admin',
  'POST /api/admin/accounts/:id/billing/resync': 'admin',
};

let db;
let app;
let server;
let base;
let cookie = '';

async function call(path, { method = 'GET', body, raw, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body || raw ? { 'Content-Type': 'application/json' } : {}), cookie, ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

/** Todas as rotas de escrita registradas no app, como 'MÉTODO /caminho'. */
function writeRoutes() {
  const out = [];
  for (const layer of app._router.stack) {
    if (!layer.route) continue;
    for (const m of Object.keys(layer.route.methods)) {
      if (['post', 'put', 'patch', 'delete'].includes(m)) out.push(`${m.toUpperCase()} ${layer.route.path}`);
    }
  }
  return out;
}

test.before(async () => {
  process.env.BILLING_ENFORCE = '1';
  process.env.WHATSAPP_APP_SECRET = 'segredo';
  db = await createTestDb();
  app = createApp({ db });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.close();
  await db.drop();
  delete process.env.BILLING_ENFORCE;
  delete process.env.WHATSAPP_APP_SECRET;
});

test('conta bloqueada: toda rota de escrita fora da lista responde 402', async () => {
  await call('/api/auth/register', { method: 'POST', body: { org_name: 'Loja', user_name: 'Dona', email: 'dona@loja.com', password: '12345678' } });
  await call('/api/settings', { method: 'PUT', body: { whatsapp_phone_number_id: 'PNID1' } });
  const d = await call('/api/deliveries', { method: 'POST', body: { name: 'Ana', text: '-23.5,-46.6' } });
  assert.strictEqual(d.status, 201, JSON.stringify(d.data));
  await db.query(`UPDATE organizations SET trial_ends_at = now() - interval '1 hour'`);

  const routes = writeRoutes();
  assert.ok(routes.length > 20, 'achou as rotas do app');
  for (const k of Object.keys(ALLOWED)) assert.ok(routes.includes(k), `rota liberada que não existe mais: ${k}`);

  const blocked = routes.filter((r) => !ALLOWED[r]);
  const wrong = [];
  for (const r of blocked) {
    const [method, path] = r.split(' ');
    const res = await call(path.replace(':token', 'x').replace(/:id/g, String(d.data.id)), { method, body: {} });
    if (res.status !== 402 || res.data.code !== 'billing_blocked') wrong.push(`${r} → ${res.status}`);
  }
  assert.deepStrictEqual(wrong, [], 'rotas de escrita sem bloqueio (bloqueie ou ponha em ALLOWED com o motivo)');
  // as que já tinham bloqueio continuam na lista
  for (const r of ['POST /api/deliveries', 'POST /api/deliveries/customers', 'POST /api/routes/plan', 'POST /api/parse']) {
    assert.ok(blocked.includes(r), r);
  }
});

test('conta bloqueada: editar entrega só muda status e observação', async () => {
  const { id } = await db.one('SELECT id FROM deliveries');
  let r = await call(`/api/deliveries/${id}`, { method: 'PUT', body: { status: 'entregue', notes: 'deixado na portaria' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.status, 'entregue');
  r = await call(`/api/deliveries/${id}`, { method: 'PUT', body: { status: 'pendente', quantity: 3 } });
  assert.deepStrictEqual([r.status, r.data.code], [402, 'billing_blocked']);
  r = await call(`/api/deliveries/${id}`, { method: 'PUT', body: { lat: -23.4, lng: -46.5 } });
  assert.strictEqual(r.status, 402);
});

test('conta bloqueada: mensagem do WhatsApp não vira entrega', async () => {
  const count = async () => (await db.one(`SELECT count(*)::int AS n FROM deliveries WHERE source = 'whatsapp'`)).n;
  const payload = JSON.stringify({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: 'PNID1' },
      contacts: [{ wa_id: '5511977776666', profile: { name: 'Cliente Zap' } }],
      messages: [{ from: '5511977776666', type: 'location', location: { latitude: -23.52, longitude: -46.62 } }],
    } }] }],
  });
  const send = () => call('/webhooks/whatsapp', {
    method: 'POST', raw: payload,
    headers: { 'x-hub-signature-256': 'sha256=' + crypto.createHmac('sha256', 'segredo').update(payload).digest('hex') },
  });
  assert.strictEqual((await send()).status, 200);
  await new Promise((r) => setTimeout(r, 200));
  assert.strictEqual(await count(), 0);

  // regularizou (isenta aqui, para não depender do Asaas): volta a criar
  await db.query('UPDATE organizations SET billing_exempt = true');
  await send();
  await new Promise((r) => setTimeout(r, 200));
  assert.strictEqual(await count(), 1);
});
