'use strict';
process.env.GEOCODING = 'off';
delete process.env.OSRM_URL;
delete process.env.VROOM_URL;

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { createApp } = require('../src/server');
const { createTestDb } = require('./helpers');
const { fakeOsrm, point } = require('./fake-osrm');
const D = require('../src/domain');

let db;
let server;
let base;
let cookie = '';
const DATE = '2026-11-21';

async function call(path, { method = 'GET', body, headers = {}, raw, as } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), cookie: as ?? cookie, ...headers },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  const set = res.headers.get('set-cookie');
  if (set && as === undefined) cookie = set.split(';')[0];
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, setCookie: set };
}
const deliveries = async (date = DATE) => (await call(`/api/deliveries?date=${date}`)).data;
const anon = { as: '' }; // chamada sem login (entregador/cliente)

test.before(async () => {
  db = await createTestDb();
  server = createApp({ db }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.close();
  await db.drop();
});

let carlos;
let bia;

test('health e config informam a versão do sistema', async () => {
  const { version } = require('../package.json');
  const h = await call('/api/health', anon);
  assert.deepStrictEqual(h.data, { ok: true, version });
  assert.strictEqual((await call('/api/config', anon)).data.version, version);
});

test('cadastro cria empresa + dono; sessão guardada só como hash', async () => {
  assert.strictEqual((await call('/api/me')).status, 401);
  const r = await call('/api/auth/register', { method: 'POST', body: { org_name: 'Loja Teste', user_name: 'Ana Dona', email: 'a@b.com', password: '12345678' } });
  assert.strictEqual(r.status, 201);
  const token = cookie.split('=')[1];
  const rows = await db.many('SELECT token_hash FROM sessions');
  assert.strictEqual(rows.length, 1);
  assert.notStrictEqual(rows[0].token_hash, token);
  assert.strictEqual(rows[0].token_hash, crypto.createHash('sha256').update(token).digest('hex'));

  const me = (await call('/api/me')).data;
  assert.strictEqual(me.name, 'Loja Teste');
  assert.strictEqual(me.user.role, 'dono');
  assert.strictEqual(me.timezone, 'America/Sao_Paulo');
  assert.strictEqual((await call('/api/auth/register', { method: 'POST', body: { org_name: 'X', email: 'A@B.com', password: '12345678' }, as: '' })).status, 409);
});

test('equipe: dono adiciona operador; operador não mexe em configurações', async () => {
  let r = await call('/api/users', { method: 'POST', body: { name: 'Op', email: 'op@b.com', password: 'senha-op-1', role: 'operador' } });
  assert.strictEqual(r.status, 201);
  const login = await call('/api/auth/login', { method: 'POST', body: { email: 'OP@b.com', password: 'senha-op-1' }, as: '' });
  const opCookie = login.setCookie.split(';')[0];
  r = await call('/api/me', { as: opCookie });
  assert.strictEqual(r.data.user.role, 'operador');
  assert.strictEqual(r.data.name, 'Loja Teste', 'mesma empresa');
  assert.strictEqual((await call('/api/settings', { method: 'PUT', body: { start_time: '10:00' }, as: opCookie })).status, 403);
  assert.strictEqual((await call('/api/users', { method: 'POST', body: { name: 'X', email: 'x@b.com', password: '12345678' }, as: opCookie })).status, 403);
  assert.strictEqual((await call('/api/drivers', { as: opCookie })).status, 200, 'operador trabalha normalmente');
  assert.strictEqual((await call('/api/users')).data.length, 2);
});

test('configurações validam fuso e horário', async () => {
  assert.strictEqual((await call('/api/settings', { method: 'PUT', body: { timezone: 'Lua/Base' } })).status, 400);
  assert.strictEqual((await call('/api/settings', { method: 'PUT', body: { start_time: '25:00' } })).status, 400);
  const r = await call('/api/settings', { method: 'PUT', body: { start_time: '09:00', service_minutes: 4 } });
  assert.strictEqual(r.data.start_time, '09:00');
});

test('entregadores e entregas atribuídas na colagem', async () => {
  carlos = (await call('/api/drivers', { method: 'POST', body: { name: 'Carlos', phone: '11999990000' } })).data;
  bia = (await call('/api/drivers', { method: 'POST', body: { name: 'Bia' } })).data;

  let r = await call('/api/deliveries/bulk', {
    method: 'POST',
    body: { date: DATE, driver_id: carlos.id, text: 'Maria - https://maps.google.com/?q=-23.50,-46.60\nJosé -23.51, -46.61\nLia -23.49, -46.59' },
  });
  assert.strictEqual(r.data.results.filter((x) => x.ok).length, 3);
  r = await call('/api/deliveries/bulk', { method: 'POST', body: { date: DATE, text: 'Ana -23.60, -46.70\nPaulo -23.61, -46.71' } });
  assert.strictEqual(r.data.results.length, 2);

  const list = await deliveries();
  assert.strictEqual(list.filter((d) => d.driver_id === carlos.id).length, 3);
  assert.strictEqual(list.filter((d) => d.driver_id == null).length, 2);
  assert.strictEqual(list.find((d) => d.customer_name === 'Maria').location_source, 'colado');
});

test('rota exige ponto de partida (do entregador ou base padrão)', async () => {
  const r = await call('/api/routes/plan', { method: 'POST', body: { date: DATE, driver_ids: [carlos.id] } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.results[0].ok, false);
  assert.match(r.data.results[0].error, /ponto de partida/);
});

test('rota individual sai de onde o entregador está e só usa as entregas dele', async () => {
  let r = await call(`/api/drivers/${carlos.id}`, { method: 'PUT', body: { start_lat: -23.48, start_lng: -46.58, start_address: 'WhatsApp' } });
  assert.strictEqual(r.data.start_lat, -23.48);
  assert.ok(r.data.start_updated_at);

  r = await call('/api/routes/plan', { method: 'POST', body: { date: DATE, driver_ids: [carlos.id] } });
  assert.ok(r.data.results[0].ok, JSON.stringify(r.data));
  assert.strictEqual(r.data.routes.length, 1);
  const route = r.data.routes[0];
  assert.strictEqual(route.driver_id, carlos.id);
  assert.strictEqual(Number(route.stops), 3);
  assert.strictEqual(route.start_lat, -23.48);
  assert.strictEqual(route.version, 1);

  const mine = (await deliveries()).filter((d) => d.driver_id === carlos.id).sort((a, b) => a.stop_order - b.stop_order);
  assert.deepStrictEqual(mine.map((d) => d.customer_name), ['Lia', 'Maria', 'José']);
  // data no futuro: previsões partem do horário de saída (09:00 no fuso da empresa)
  assert.deepStrictEqual(mine.map((d) => d.eta >= '09:00'), [true, true, true]);
  assert.ok((await deliveries()).filter((d) => d.driver_id == null).every((d) => d.route_id == null));
});

test('distribuir: atribuir em lote e gerar a rota de todos (link estável, nova versão)', async () => {
  const free = (await deliveries()).filter((d) => d.driver_id == null).map((d) => d.id);
  let r = await call('/api/deliveries/assign', { method: 'POST', body: { ids: free, driver_id: bia.id } });
  assert.strictEqual(r.data.changed, 2);
  await call('/api/settings', { method: 'PUT', body: { depot_lat: -23.55, depot_lng: -46.63 } });

  const before = (await call(`/api/routes?date=${DATE}`)).data[0].token;
  r = await call('/api/routes/plan', { method: 'POST', body: { date: DATE } });
  assert.ok(r.data.results.every((x) => x.ok), JSON.stringify(r.data.results));
  assert.strictEqual(r.data.routes.length, 2);
  const carlosRoute = r.data.routes.find((x) => x.driver_id === carlos.id);
  assert.strictEqual(carlosRoute.token, before, 'o link do entregador não muda ao recalcular');
  assert.strictEqual(carlosRoute.version, 2, 'recalcular cria uma versão nova');
  const versions = (await call(`/api/routes/${carlosRoute.id}/versions`)).data;
  assert.deepStrictEqual(versions.map((v) => v.version), [1, 2]);
  const biaRoute = r.data.routes.find((x) => x.driver_id === bia.id);
  assert.strictEqual(biaRoute.start_lat, -23.55, 'sem posição, sai da base');
});

test('mover uma entrega de entregador tira ela da rota antiga sem apagar o histórico', async () => {
  const lia = (await deliveries()).find((d) => d.customer_name === 'Lia');
  const r = await call(`/api/deliveries/${lia.id}`, { method: 'PUT', body: { driver_id: bia.id } });
  assert.strictEqual(r.data.driver_id, bia.id);
  assert.strictEqual(r.data.route_id, null, 'não aparece mais na rota do Carlos');
  const old = await db.one('SELECT count(*)::int AS n FROM route_stops WHERE delivery_id = $1', [lia.id]);
  assert.ok(old.n >= 1, 'versões antigas continuam guardadas');
  assert.strictEqual((await call(`/api/deliveries/${lia.id}`, { method: 'PUT', body: { driver_id: 99999 } })).status, 400);
  await call(`/api/deliveries/${lia.id}`, { method: 'PUT', body: { driver_id: carlos.id } });
});

test('entregador: marca com GPS e recalcula pela posição só com as pendentes', async () => {
  const routes = (await call('/api/routes/plan', { method: 'POST', body: { date: DATE, driver_ids: [carlos.id] } })).data.routes;
  const token = routes.find((x) => x.driver_id === carlos.id).token;

  let page = await call(`/api/driver/${token}`, anon);
  assert.strictEqual(page.status, 200);
  const first = page.data.stops[0];
  assert.strictEqual(first.customer_name, 'Lia');
  let r = await call(`/api/driver/${token}/stops/${first.id}`, { method: 'POST', body: { status: 'entregue', lat: -23.4901, lng: -46.5899 }, ...anon });
  assert.strictEqual(r.status, 200);
  const e = await db.one(`SELECT lat, lng, actor_type, data FROM events WHERE type = 'delivery.status' AND delivery_id = $1`, [first.id]);
  assert.deepStrictEqual([e.lat, e.lng, e.actor_type, e.data.status], [-23.4901, -46.5899, 'entregador', 'entregue']);

  r = await call(`/api/driver/${token}/start`, { method: 'POST', body: { lat: -23.515, lng: -46.615 }, ...anon });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  page = await call(`/api/driver/${token}`, anon);
  // a rota nova numera só as pendentes; a já entregue continua no link, mas fora da sequência e sem previsão
  assert.deepStrictEqual(page.data.stops.map((s) => [s.stop_order, s.customer_name, s.status]), [
    [1, 'José', 'pendente'], [2, 'Maria', 'pendente'], [null, 'Lia', 'entregue'],
  ]);
  assert.ok(page.data.stops[0].eta, 'a primeira pendente tem previsão');
  assert.strictEqual(page.data.stops[2].eta, null);
  const lia = (await deliveries()).find((d) => d.customer_name === 'Lia');
  assert.deepStrictEqual([lia.stop_order, lia.status, !!lia.route_id], [null, 'entregue', true], 'a concluída segue ligada à rota');
  // desfazer a entrega volta a parada para a rota (ainda sem número até recalcular)
  r = await call(`/api/driver/${token}/stops/${first.id}`, { method: 'POST', body: { status: 'pendente' }, ...anon });
  assert.strictEqual(r.status, 200);
  r = await call(`/api/driver/${token}/stops/${first.id}`, { method: 'POST', body: { status: 'entregue' }, ...anon });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(page.data.start.lat, -23.515);
  const positions = await db.many('SELECT source FROM driver_positions WHERE driver_id = $1 ORDER BY recorded_at', [carlos.id]);
  assert.deepStrictEqual(positions.map((p) => p.source), ['whatsapp', 'gps'], 'histórico de posições');
  const plan = await db.one(`SELECT created_by FROM route_plans p JOIN routes r ON r.current_plan_id = p.id WHERE r.token = $1`, [token]);
  assert.strictEqual(plan.created_by, 'entregador');

  assert.strictEqual((await call(`/api/driver/${token}/start`, { method: 'POST', body: { lat: 'x', lng: 1 }, ...anon })).status, 400);
  assert.strictEqual((await call('/api/driver/token-invalido', anon)).status, 404);
  r = await call(`/api/driver/${token}/stops/${page.data.stops.find((s) => s.customer_name === 'José').id}`, { method: 'POST', body: { status: 'falhou', notes: 'cliente ausente' }, ...anon });
  assert.strictEqual(r.status, 200);
  const jose = (await deliveries()).find((d) => d.customer_name === 'José');
  assert.strictEqual(jose.status, 'falhou');
  assert.ok(jose.completed_at);
  assert.match(jose.notes, /cliente ausente/);
});

test('banco recusa dados inconsistentes (CHECKs)', async () => {
  const d = (await deliveries())[0];
  await assert.rejects(db.query(`UPDATE deliveries SET status = 'perdida' WHERE id = $1`, [d.id]), /check/);
  await assert.rejects(db.query(`UPDATE deliveries SET status = 'entregue', completed_at = NULL WHERE id = $1`, [d.id]), /check/);
  await assert.rejects(db.query(`UPDATE deliveries SET lat = 10, lng = NULL WHERE id = $1`, [d.id]), /check/);
});

test('cliente recorrente: mesmo telefone reaproveita cadastro e último local', async () => {
  let r = await call('/api/deliveries', { method: 'POST', body: { date: DATE, customer_name: 'Rosa', phone: '(11) 98888-7777', lat: -23.53, lng: -46.62 } });
  const first = r.data.delivery;
  r = await call('/api/deliveries', { method: 'POST', body: { date: '2026-11-22', customer_name: 'Rosa Lima', phone: '11988887777' } });
  assert.strictEqual(r.data.recurring, true);
  const second = r.data.delivery;
  assert.strictEqual(second.customer_id, first.customer_id, 'mesmo cliente');
  assert.strictEqual(second.lat, -23.53);
  assert.strictEqual(second.location_source, 'recorrente');
  assert.strictEqual(second.customer_name, 'Rosa Lima', 'nome atualizado no cadastro');
  const found = (await call('/api/customers?q=8888')).data;
  assert.strictEqual(found.length, 1);
  assert.strictEqual(Number(found[0].deliveries), 2);
});

test('cliente recorrente pelo nome: sem acento/maiúsculas, só quando o nome é único', async () => {
  const post = (body) => call('/api/deliveries', { method: 'POST', body: { date: DATE, ...body } });
  const first = (await post({ customer_name: 'João  Conceição', lat: -23.51, lng: -46.61 })).data.delivery;
  // sem telefone, mesmo nome escrito de outro jeito: mesmo cliente, local salvo
  let r = await post({ customer_name: 'joao conceicao' });
  assert.strictEqual(r.data.matched_by, 'nome');
  assert.strictEqual(r.data.recurring, true);
  assert.strictEqual(r.data.delivery.customer_id, first.customer_id);
  assert.strictEqual(r.data.delivery.lat, -23.51);

  // busca por parte do nome, sem acento, já traz o local que será usado
  const found = (await call('/api/customers?q=conceic')).data;
  assert.strictEqual(found.length, 1);
  assert.deepStrictEqual([found[0].lat, found[0].lng], [-23.51, -46.61]);

  // dois clientes com o mesmo nome: não adivinha, cria um novo sem local
  await post({ customer_name: 'Ana Paula', phone: '11911112222', lat: -23.4, lng: -46.4 });
  await post({ customer_name: 'Ana Paula', phone: '11933334444', lat: -23.6, lng: -46.7 });
  r = await post({ customer_name: 'ana paula' });
  assert.strictEqual(r.data.matched_by, null);
  assert.strictEqual(r.data.delivery.lat, null);

  // o operador escolhe na busca: customer_id define o cliente e o local
  const second = (await call('/api/customers?q=11933334444')).data[0];
  assert.strictEqual(second.phone, '11933334444', 'telefone exato vem primeiro');
  r = await post({ customer_id: second.id, customer_name: 'Ana Paula' });
  assert.strictEqual(r.data.matched_by, 'id');
  assert.strictEqual(r.data.delivery.customer_id, second.id);
  assert.deepStrictEqual([r.data.delivery.lat, r.data.delivery.lng], [-23.6, -46.7]);

  // colar só o nome de um cliente conhecido usa o local salvo
  const bulk = (await call('/api/deliveries/bulk', { method: 'POST', body: { date: DATE, text: 'Joao Conceicao' } })).data.results;
  assert.deepStrictEqual(bulk.map((x) => [x.ok, x.recurring]), [[true, true]]);
  const d = (await deliveries()).find((x) => x.id === bulk[0].id);
  assert.strictEqual(d.customer_id, first.customer_id);
  assert.strictEqual(d.location_source, 'recorrente');
});

test('fila de clientes: vários clientes cadastrados viram entregas de uma vez', async () => {
  const DAY = '2026-11-25';
  const post = (body) => call('/api/deliveries', { method: 'POST', body: { date: DAY, ...body } });
  const lia = (await post({ customer_name: 'Lia Fila', phone: '11955550001', lat: -23.52, lng: -46.62 })).data.delivery;
  const rui = (await post({ customer_name: 'Rui Fila', phone: '11955550002', lat: -23.53, lng: -46.63 })).data.delivery;
  const sem = (await post({ customer_name: 'Sem Local Fila', phone: '11955550003' })).data.delivery; // sem local salvo
  const driver = (await call('/api/drivers')).data[0];

  const r = await call('/api/deliveries/customers', {
    method: 'POST',
    body: { date: '2026-11-26', driver_id: driver.id, customer_ids: [lia.customer_id, rui.customer_id, sem.customer_id, lia.customer_id, 999999] },
  });
  assert.strictEqual(r.status, 201);
  // repetido na fila conta uma vez; id desconhecido volta como não encontrado
  assert.deepStrictEqual(r.data.results.map((x) => [x.customer_id, x.ok, x.recurring ?? null]), [
    [lia.customer_id, true, true], [rui.customer_id, true, true], [sem.customer_id, true, false], [999999, false, null],
  ]);
  const ds = await deliveries('2026-11-26');
  assert.strictEqual(ds.length, 3);
  assert.ok(ds.every((d) => d.driver_id === driver.id));
  assert.deepStrictEqual([ds.find((d) => d.customer_id === rui.customer_id).lat, ds.find((d) => d.customer_id === sem.customer_id).lat], [-23.53, null]);

  assert.strictEqual((await call('/api/deliveries/customers', { method: 'POST', body: { date: DAY, customer_ids: [] } })).status, 400);
});

test('quantidade de entregas para o mesmo destinatário (fila, colagem, edição)', async () => {
  const DAY = '2026-11-27';
  const ana = (await call('/api/deliveries', { method: 'POST', body: { date: DAY, customer_name: 'Ana Qtd', phone: '11955550011', lat: -23.52, lng: -46.62 } })).data.delivery;
  assert.strictEqual(ana.quantity, 1, 'sem quantidade vale 1');
  const bento = (await call('/api/deliveries', { method: 'POST', body: { date: DAY, customer_name: 'Bento Qtd', phone: '11955550012', lat: -23.53, lng: -46.63, quantity: 2 } })).data.delivery;
  assert.strictEqual(bento.quantity, 2);
  assert.strictEqual((await call('/api/deliveries', { method: 'POST', body: { date: DAY, customer_name: 'X', quantity: 0 } })).status, 400);
  assert.strictEqual((await call('/api/deliveries', { method: 'POST', body: { date: DAY, customer_name: 'X', quantity: 100 } })).status, 400);

  // fila: quantidade por cliente; uma parada só por cliente
  const OTHER = '2026-11-28';
  let r = await call('/api/deliveries/customers', {
    method: 'POST', body: { date: OTHER, items: [{ customer_id: ana.customer_id, quantity: 3 }, { customer_id: bento.customer_id }] },
  });
  assert.strictEqual(r.status, 201);
  assert.deepStrictEqual(r.data.results.map((x) => x.quantity), [3, 1]);
  let ds = await deliveries(OTHER);
  assert.strictEqual(ds.length, 2);
  assert.strictEqual(ds.find((d) => d.customer_id === ana.customer_id).quantity, 3);
  r = await call('/api/deliveries/customers', { method: 'POST', body: { date: OTHER, items: [{ customer_id: ana.customer_id, quantity: 'muitas' }] } });
  assert.strictEqual(r.status, 400);

  // colagem: "nome - quantidade link"; sem quantidade = 1; cliente conhecido pelo nome com quantidade
  r = await call('/api/deliveries/bulk', {
    method: 'POST',
    body: { date: '2026-11-29', text: 'Caio - 4 https://maps.google.com/?q=-23.54,-46.64\nDora - -23.55, -46.65\nAna Qtd - 2' },
  });
  assert.deepStrictEqual(r.data.results.map((x) => [x.name, x.quantity, x.ok]), [['Caio', 4, true], ['Dora', 1, true], ['Ana Qtd', 2, true]]);
  ds = await deliveries('2026-11-29');
  assert.deepStrictEqual(ds.map((d) => [d.customer_name, d.quantity]).sort(), [['Ana Qtd', 2], ['Caio', 4], ['Dora', 1]]);

  // edição
  const caio = ds.find((d) => d.customer_name === 'Caio');
  r = await call(`/api/deliveries/${caio.id}`, { method: 'PUT', body: { quantity: '5' } });
  assert.strictEqual(r.data.quantity, 5);
  assert.strictEqual((await call(`/api/deliveries/${caio.id}`, { method: 'PUT', body: { quantity: -1 } })).status, 400);
  const ev = await db.one(`SELECT data FROM events WHERE type = 'delivery.quantity' AND delivery_id = $1`, [caio.id]);
  assert.deepStrictEqual(ev.data, { from: 4, to: 5 });
});

test('outra empresa não enxerga nem mexe nos dados', async () => {
  const other = (await call('/api/auth/register', { method: 'POST', body: { org_name: 'Outra', email: 'c@d.com', password: '12345678' }, as: '' })).setCookie.split(';')[0];
  const o = { as: other };
  assert.strictEqual((await call(`/api/deliveries?date=${DATE}`, o)).data.length, 0);
  assert.strictEqual((await call('/api/drivers', o)).data.length, 0);
  assert.strictEqual((await call('/api/customers', o)).data.length, 0);
  const someId = (await deliveries())[0].id;
  assert.strictEqual((await call(`/api/deliveries/${someId}`, { method: 'PUT', body: { notes: 'hack' }, ...o })).status, 404);
  assert.strictEqual((await call('/api/deliveries/assign', { method: 'POST', body: { ids: [someId], driver_id: carlos.id }, ...o })).status, 400);
  assert.strictEqual((await call('/api/deliveries/assign', { method: 'POST', body: { ids: [someId], driver_id: null }, ...o })).data.changed, 0);
  assert.strictEqual((await call(`/api/deliveries/${someId}/link`, { method: 'POST', ...o })).status, 404);
  // customer_id de outra empresa é ignorado: cria um cliente próprio
  const theirs = (await call('/api/customers?q=conceicao')).data[0];
  const mine = await call('/api/deliveries', { method: 'POST', body: { date: DATE, customer_id: theirs.id, customer_name: 'X' }, ...o });
  assert.notStrictEqual(mine.data.delivery.customer_id, theirs.id);
  const viaFila = await call('/api/deliveries/customers', { method: 'POST', body: { date: DATE, customer_ids: [theirs.id] }, ...o });
  assert.deepStrictEqual(viaFila.data.results.map((x) => x.ok), [false]);
  assert.strictEqual(mine.data.delivery.lat, null);
  // e o banco recusa entrega ou local ligados a cliente de outra empresa
  const otherOrg = (await db.one('SELECT org_id FROM deliveries WHERE id = $1', [mine.data.delivery.id])).org_id;
  await assert.rejects(db.query(
    `INSERT INTO deliveries (org_id, date, customer_id, source) VALUES ($1, $2, $3, 'manual')`, [otherOrg, DATE, theirs.id]), /customer_org_fk/);
  await assert.rejects(db.query(
    'INSERT INTO customer_places (org_id, customer_id, lat, lng) VALUES ($1, $2, 0, 0)', [otherOrg, theirs.id]), /customer_org_fk/);
});

test('destinatário: link → marca o local → acompanha → entregue', async () => {
  let r = await call('/api/deliveries', { method: 'POST', body: { date: DATE, customer_name: 'Rita Souza', phone: '11977776666', driver_id: carlos.id, notes: 'cliente chata, cobrar frete' } });
  const id = r.data.delivery.id;
  r = await call(`/api/deliveries/${id}/link`, { method: 'POST' });
  const token = r.data.token;
  assert.strictEqual((await call(`/api/deliveries/${id}/link`, { method: 'POST' })).data.token, token, 'link é estável');

  let page = await call(`/api/r/${token}`, anon);
  assert.strictEqual(page.data.phase, 'confirmar');
  assert.strictEqual(page.data.customer_name, 'Rita Souza');
  assert.ok(!JSON.stringify(page.data).includes('cobrar frete'), 'observação interna não pode vazar');
  assert.deepStrictEqual(page.data.map_center, { lat: -23.55, lng: -46.63 });

  assert.strictEqual((await call(`/api/r/${token}`, { method: 'POST', body: { lat: -23.47, lng: -46.57 }, ...anon })).status, 400, 'exige aceite');
  assert.strictEqual((await call(`/api/r/${token}`, { method: 'POST', body: { consent: true }, ...anon })).status, 400, 'exige pino');
  assert.strictEqual((await call('/api/r/nao-existe', anon)).status, 404);

  r = await call(`/api/r/${token}`, { method: 'POST', body: { lat: -23.47, lng: -46.57, consent: true, reference: 'Portão azul' }, ...anon });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.phase, 'confirmado');

  const row = await db.one('SELECT consent_version, location_source, customer_confirmed_at FROM deliveries WHERE id = $1', [id]);
  assert.strictEqual(row.consent_version, '2026-11-v1');
  assert.strictEqual(row.location_source, 'cliente');
  const place = await db.one('SELECT cp.confirmed_by_customer, cp.reference FROM customer_places cp JOIN deliveries d ON d.customer_id = cp.customer_id WHERE d.id = $1', [id]);
  assert.deepStrictEqual([place.confirmed_by_customer, place.reference], [true, 'Portão azul'], 'local salvo para a próxima compra');

  const plan = await call('/api/routes/plan', { method: 'POST', body: { date: DATE, driver_ids: [carlos.id] } });
  const routeToken = plan.data.routes.find((x) => x.driver_id === carlos.id).token;
  page = await call(`/api/r/${token}`, anon);
  assert.strictEqual(page.data.phase, 'em_rota');
  assert.strictEqual(page.data.tracking.driver_first_name, 'Carlos');
  assert.match(page.data.tracking.eta, /^\d{2}:\d{2}$/);
  const stops = (await call(`/api/driver/${routeToken}`, anon)).data.stops;
  const mine = stops.find((s) => s.id === id);
  assert.strictEqual(mine.reference, 'Portão azul');
  const expectedAhead = stops.filter((s) => s.status === 'pendente' && s.stop_order < mine.stop_order).length;
  assert.strictEqual(page.data.tracking.stops_ahead, expectedAhead);

  assert.strictEqual((await call(`/api/r/${token}`, { method: 'POST', body: { lat: -23.4, lng: -46.5, consent: true }, ...anon })).status, 409);

  for (const s of stops.filter((x) => x.status === 'pendente' && x.stop_order < mine.stop_order)) {
    await call(`/api/driver/${routeToken}/stops/${s.id}`, { method: 'POST', body: { status: 'entregue' }, ...anon });
  }
  assert.strictEqual((await call(`/api/r/${token}`, anon)).data.tracking.stops_ahead, 0);
  await call(`/api/driver/${routeToken}/stops/${id}`, { method: 'POST', body: { status: 'entregue' }, ...anon });
  page = await call(`/api/r/${token}`, anon);
  assert.strictEqual(page.data.phase, 'entregue');
  assert.ok(page.data.completed_at);
});

test('fuso horário da empresa: "hoje" e previsões no horário local', async () => {
  await call('/api/settings', { method: 'PUT', body: { timezone: 'America/Manaus', start_time: '00:00' } });
  const me = (await call('/api/me')).data;
  assert.strictEqual(me.today, D.todayIn('America/Manaus'));
  await call('/api/deliveries', { method: 'POST', body: { customer_name: 'Hoje', lat: -3.1, lng: -60.0, driver_id: bia.id } });
  const r = await call('/api/routes/plan', { method: 'POST', body: { driver_ids: [bia.id] } });
  assert.ok(r.data.results[0].ok, JSON.stringify(r.data));
  const d = (await deliveries(me.today)).find((x) => x.customer_name === 'Hoje');
  const nowManaus = D.hhmmIn(new Date(), 'America/Manaus');
  assert.ok(d.eta >= nowManaus || nowManaus >= '23:00', `eta ${d.eta} antes de agora ${nowManaus} (Manaus)`);
  assert.strictEqual(d.eta, D.hhmmIn(d.eta_at, 'America/Manaus'));
  await call('/api/settings', { method: 'PUT', body: { timezone: 'America/Sao_Paulo', start_time: '09:00' } });
});

test('eventos registram o histórico sem dados pessoais', async () => {
  const types = (await db.many('SELECT DISTINCT type FROM events ORDER BY 1')).map((r) => r.type);
  for (const t of ['delivery.created', 'delivery.assigned', 'delivery.status', 'delivery.customer_confirmed', 'route.planned', 'driver.position']) {
    assert.ok(types.includes(t), `faltou evento ${t}`);
  }
  const all = JSON.stringify(await db.many('SELECT data FROM events'));
  for (const pii of ['Rita', 'Maria', '11977776666', 'Portão']) assert.ok(!all.includes(pii), `evento com dado pessoal: ${pii}`);
});

test('editar cliente: nome, telefone, local e referência, sem mexer nas entregas lançadas', async () => {
  const date = '2026-12-20';
  const add = async (customer_name, phone) => (await call('/api/deliveries', { method: 'POST', body: { date, customer_name, phone, lat: -23.5, lng: -46.6 } })).data.delivery;
  const a = await add('Edita Um', '11955550001');
  await add('Edita Dois', '11955550002');
  const put = (body, o = {}) => call(`/api/customers/${a.customer_id}`, { method: 'PUT', body, ...o });
  const get = async () => (await call('/api/customers?q=Editad')).data.find((c) => c.id === a.customer_id);

  assert.strictEqual((await put({ name: 'Editada', phone: '(11) 95555-0009', lat: -23.7, lng: -46.8, reference: 'casa verde' })).status, 200);
  let c = await get();
  assert.deepStrictEqual([c.name, c.phone, c.lat, c.lng, c.reference, c.verified_by], ['Editada', '(11) 95555-0009', -23.7, -46.8, 'casa verde', 'operador']);
  const d = (await deliveries(date)).find((x) => x.id === a.id);
  assert.deepStrictEqual([d.customer_name, d.lat, d.lng], ['Editada', -23.5, -46.6], 'nome acompanha; pino da entrega lançada não muda');
  assert.strictEqual((await call('/api/deliveries/customers', { method: 'POST', body: { date, customer_ids: [a.customer_id] } })).status, 201);
  assert.ok((await deliveries(date)).some((x) => x.customer_id === a.customer_id && x.lat === -23.7), 'próxima entrega usa o local novo');

  assert.strictEqual((await put({ reference: '', phone: '' })).status, 200);
  c = await get();
  assert.deepStrictEqual([c.reference, c.phone, c.lat], [null, null, -23.7], 'dá para limpar sem perder o local');

  assert.strictEqual((await put({ phone: '11 95555-0002' })).status, 409, 'telefone de outro cliente');
  for (const bad of [{ name: ' ' }, { phone: '123' }, { lat: 95, lng: 0 }, { lat: null, lng: null }, { lat: -23 }]) {
    assert.strictEqual((await put(bad)).status, 400, JSON.stringify(bad));
  }
  assert.strictEqual((await call('/api/customers/999999', { method: 'PUT', body: { name: 'X' } })).status, 404);
  assert.strictEqual((await put({ name: 'X' }, anon)).status, 401);
  const mine = cookie;
  cookie = '';
  await call('/api/auth/register', { method: 'POST', body: { org_name: 'Vizinha', user_name: 'V', email: 'v@vizinha.com', password: '12345678' } });
  assert.strictEqual((await put({ name: 'X' })).status, 404, 'outra empresa não edita');
  cookie = mine;
  assert.strictEqual((await get()).name, 'Editada');
});

test('atravessar a pé: configuração da empresa chega à rota e ao link do entregador', async () => {
  const date = '2026-11-28';
  const mine = cookie;
  cookie = '';
  const osrm = await fakeOsrm();
  process.env.OSRM_URL = osrm.url;
  try {
    await call('/api/auth/register', { method: 'POST', body: { org_name: 'Avenida', user_name: 'Rui', email: 'rui@avenida.com', password: '12345678' } });
    assert.strictEqual((await call('/api/me')).data.cross_on_foot, false, 'desligada por padrão');
    const driver = (await call('/api/drivers', { method: 'POST', body: { name: 'Davi' } })).data;
    const s = point(5, 'A');
    await call(`/api/drivers/${driver.id}`, { method: 'PUT', body: { start_lat: s.lat, start_lng: s.lng } });
    const org = (await db.one("SELECT id FROM organizations WHERE name = 'Avenida'")).id;
    for (const x of [300, 1100, 1900]) {
      const c = await db.one('INSERT INTO customers (org_id, name) VALUES ($1, $2) RETURNING id', [org, `C${x}`]);
      const p = point(x, 'B');
      await db.query('INSERT INTO deliveries (org_id, customer_id, driver_id, date, lat, lng, source) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [org, c.id, driver.id, date, p.lat, p.lng, 'manual']);
    }
    const plan = async () => {
      const r = await call('/api/routes/plan', { method: 'POST', body: { date, driver_ids: [driver.id] } });
      assert.ok(r.data.results?.[0].ok, JSON.stringify(r.data));
      return (await call(`/api/driver/${r.data.routes[0].token}`, anon)).data;
    };
    let route = await plan();
    assert.deepStrictEqual(route.stops.map((x) => x.customer_name), ['C1900', 'C1100', 'C300']);
    assert.ok(route.stops.every((x) => x.park_lat === null));

    const set = await call('/api/settings', { method: 'PUT', body: { cross_on_foot: true } });
    assert.strictEqual(set.data.cross_on_foot, true);
    route = await plan();
    assert.deepStrictEqual(route.stops.map((x) => x.customer_name), ['C300', 'C1100', 'C1900']);
    for (const x of route.stops) {
      assert.ok(Math.abs(x.park_lat) < 1e-6, 'para na pista de cá');
      assert.ok(x.lat > 1e-4, 'o pino continua no endereço do cliente');
    }
  } finally {
    delete process.env.OSRM_URL;
    osrm.close();
    cookie = mine;
  }
});

test('LGPD: apagar dados de um cliente', async () => {
  const rita = (await call('/api/customers?q=Rita')).data[0];
  assert.ok(rita);
  assert.strictEqual((await call(`/api/customers/${rita.id}`, { method: 'DELETE' })).status, 200);
  const c = await db.one('SELECT name, phone, anonymized_at FROM customers WHERE id = $1', [rita.id]);
  assert.deepStrictEqual([c.name, c.phone, !!c.anonymized_at], [null, null, true]);
  const d = await db.one('SELECT lat, reference, notes, public_token, status FROM deliveries WHERE customer_id = $1', [rita.id]);
  assert.deepStrictEqual([d.lat, d.reference, d.notes, d.public_token, d.status], [null, null, null, null, 'entregue'], 'status fica para a estatística');
  assert.strictEqual((await db.one('SELECT count(*)::int AS n FROM customer_places WHERE customer_id = $1', [rita.id])).n, 0);
});

test('LGPD: retenção apaga dados pessoais antigos e sessões vencidas', async () => {
  const org = await db.one(`SELECT id FROM organizations WHERE name = 'Loja Teste'`);
  await db.query('UPDATE organizations SET retention_days = 30 WHERE id = $1', [org.id]);
  const c = await db.one(`INSERT INTO customers (org_id, name, phone, created_at) VALUES ($1, 'Antigo', '119', now() - interval '400 days') RETURNING id`, [org.id]);
  const old = await db.one(
    `INSERT INTO deliveries (org_id, date, customer_id, lat, lng, address, notes, source, status, completed_at)
     VALUES ($1, '2025-01-10', $2, -23.5, -46.6, 'Rua X', 'obs', 'manual', 'entregue', '2025-01-10 15:00Z') RETURNING id`,
    [org.id, c.id],
  );
  await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at) SELECT 'velha', id, now() - interval '1 day' FROM users LIMIT 1`);
  // data relativa a hoje: com data fixa, o teste vencia junto com o prazo de retenção
  const recent = await db.one(
    `INSERT INTO deliveries (org_id, date, customer_id, lat, lng, source)
     SELECT $1, current_date - 5, id, -23.5, -46.6, 'manual' FROM customers WHERE org_id = $1 AND name IS NOT NULL AND id <> $2 LIMIT 1 RETURNING id`,
    [org.id, c.id],
  );
  const out = await D.purgeExpired(db);
  assert.ok(out.deliveries >= 1 && out.customers >= 1 && out.sessions >= 1, JSON.stringify(out));
  const d = await db.one('SELECT lat, address, notes, status FROM deliveries WHERE id = $1', [old.id]);
  assert.deepStrictEqual([d.lat, d.address, d.notes, d.status], [null, null, null, 'entregue']);
  assert.strictEqual((await db.one('SELECT name FROM customers WHERE id = $1', [c.id])).name, null);
  assert.strictEqual((await db.one('SELECT lat FROM deliveries WHERE id = $1', [recent.id])).lat, -23.5, 'dados recentes continuam');
  await db.query('UPDATE organizations SET retention_days = 365 WHERE id = $1', [org.id]);
});

test('webhook do WhatsApp cria entrega e cliente a partir da localização', async () => {
  process.env.WHATSAPP_APP_SECRET = 'segredo';
  await call('/api/settings', { method: 'PUT', body: { whatsapp_phone_number_id: 'PNID1' } });
  const payload = JSON.stringify({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: 'PNID1' },
      contacts: [{ wa_id: '5511988887777', profile: { name: 'Cliente Zap' } }],
      messages: [{ from: '5511988887777', type: 'location', location: { latitude: -23.52, longitude: -46.62, address: 'Rua do Zap, 1' } }],
    } }] }],
  });
  const bad = await call('/webhooks/whatsapp', { method: 'POST', raw: payload, headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=00' } });
  assert.strictEqual(bad.status, 401);
  const sig = 'sha256=' + crypto.createHmac('sha256', 'segredo').update(payload).digest('hex');
  const ok = await call('/webhooks/whatsapp', { method: 'POST', raw: payload, headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig } });
  assert.strictEqual(ok.status, 200);
  await new Promise((r) => setTimeout(r, 200));
  const today = (await call('/api/me')).data.today;
  const d = (await deliveries(today)).find((x) => x.source === 'whatsapp');
  assert.ok(d, 'entrega do WhatsApp não foi criada');
  assert.strictEqual(d.customer_name, 'Cliente Zap', 'mesmo telefone da Rosa (5511988887777): cadastro atualizado');
  assert.strictEqual(d.driver_id, null);
});

test('destinatário: limite de tentativas por IP', async () => {
  let last;
  for (let i = 0; i < 25; i++) last = await call('/api/r/qualquer', { method: 'POST', body: {}, ...anon });
  assert.strictEqual(last.status, 429);
});

test('arquivar entregador mantém as rotas e libera as entregas pendentes', async () => {
  const pend = (await deliveries()).filter((d) => d.driver_id === bia.id && d.status === 'pendente').length;
  assert.strictEqual((await call(`/api/drivers/${bia.id}`, { method: 'DELETE' })).status, 200);
  assert.ok(!(await call('/api/drivers')).data.some((d) => d.id === bia.id));
  assert.strictEqual((await deliveries()).filter((d) => d.driver_id === bia.id && d.status === 'pendente').length, 0);
  assert.ok(pend >= 0);
  const routes = await db.one('SELECT count(*)::int AS n FROM routes WHERE driver_id = $1', [bia.id]);
  assert.ok(routes.n >= 1, 'rotas antigas continuam no histórico');
});

test('histórico de entregas: período, busca, filtros, paginação e isolamento', async () => {
  const o = { as: (await call('/api/auth/register', { method: 'POST', body: { org_name: 'Hist', email: 'h@h.com', password: '12345678' }, as: '' })).setCookie.split(';')[0] };
  const dr = (await call('/api/drivers', { method: 'POST', body: { name: 'Rui' }, ...o })).data;
  await call('/api/deliveries/bulk', { method: 'POST', body: { date: '2026-10-01', driver_id: dr.id, text: 'Joana Prado 11977776666 -23.50,-46.60\nTeo -23.51,-46.61' }, ...o });
  await call('/api/deliveries/bulk', { method: 'POST', body: { date: '2026-10-05', text: 'Joana Prado 11977776666 -23.52,-46.62' }, ...o });
  const h = async (qs) => (await call(`/api/deliveries/history?from=2026-09-01&to=2026-10-31&${qs}`, o)).data;

  let r = await h('');
  assert.strictEqual(r.total, 3);
  assert.deepStrictEqual(r.deliveries.map((d) => d.date), ['2026-10-05', '2026-10-01', '2026-10-01'], 'mais recentes primeiro');
  assert.strictEqual(r.deliveries[1].driver_name, 'Rui');

  r = await h('q=joana');
  assert.strictEqual(r.total, 2);
  r = await h('q=7776666');
  assert.strictEqual(r.total, 2, 'busca por telefone');
  r = await h(`driver_id=${dr.id}`);
  assert.strictEqual(r.total, 2);
  r = await h('driver_id=none');
  assert.strictEqual(r.total, 1);

  const id = r.deliveries[0].id;
  await call(`/api/deliveries/${id}`, { method: 'PUT', body: { status: 'entregue' }, ...o });
  r = await h('status=entregue');
  assert.strictEqual(r.total, 1);
  assert.deepStrictEqual(r.counts, { total: 3, pendente: 2, entregue: 1, falhou: 0 });

  r = await h('limit=2&offset=2');
  assert.strictEqual(r.deliveries.length, 1);
  assert.strictEqual(r.total, 3);

  assert.strictEqual((await call('/api/deliveries/history?from=2026-10-10&to=2026-10-01', o)).status, 400);
  // a empresa principal não vê as entregas desta
  assert.strictEqual((await call('/api/deliveries/history?from=2026-09-01&to=2026-10-31')).data.total, 0);
});

test('primeiros passos: progresso vem dos dados e o guia pode ser ocultado', async () => {
  const o = { as: (await call('/api/auth/register', { method: 'POST', body: { org_name: 'Nova', email: 'n@n.com', password: '12345678' }, as: '' })).setCookie.split(';')[0] };
  const get = async () => (await call('/api/onboarding', o)).data;
  const done = (ob) => ob.steps.filter((s) => s.done).map((s) => s.key);
  let ob = await get();
  assert.deepStrictEqual(done(ob), []);
  assert.strictEqual(ob.complete, false);
  assert.strictEqual(ob.dismissed, false);

  await call('/api/settings', { method: 'PUT', body: { depot_lat: -23.5, depot_lng: -46.6, depot_address: 'Base' }, ...o });
  const dr = (await call('/api/drivers', { method: 'POST', body: { name: 'Zé' }, ...o })).data;
  await call('/api/deliveries/bulk', { method: 'POST', body: { date: DATE, driver_id: dr.id, text: 'Lia -23.49, -46.59' }, ...o });
  ob = await get();
  assert.deepStrictEqual(done(ob), ['base', 'drivers', 'deliveries']);

  assert.strictEqual((await call('/api/onboarding', { method: 'PUT', body: { dismissed: true }, ...o })).status, 200);
  assert.strictEqual((await get()).dismissed, true);
  await call('/api/onboarding', { method: 'PUT', body: { dismissed: false }, ...o });
  assert.strictEqual((await get()).dismissed, false);
  // a empresa principal (com rota e entregador usando o link) não é afetada
  assert.strictEqual((await call('/api/onboarding')).data.dismissed, false);
});

test('telemetria: erros agrupados e sem dados pessoais, uso, sugestões e painel admin', async () => {
  const T = require('../src/telemetry');
  // erro do navegador sem login (página do entregador): mensagem limpa, path sem token
  const e1 = { message: 'TypeError: falhou para ana@x.com tel 11 98888-7777 em -23.55123,-46.63321', stack: 'at f (http://h/driver.js:10:5)', page: '/e/AbCdEf123456?x=1' };
  assert.strictEqual((await call('/api/telemetry/error', { method: 'POST', body: e1, ...anon })).status, 204);
  assert.strictEqual((await call('/api/telemetry/error', { method: 'POST', body: { ...e1, stack: 'at f (http://h/driver.js:99:1)' }, ...anon })).status, 204);
  let rows = await db.many("SELECT * FROM app_errors WHERE source = 'navegador' AND path = '/e/:token'");
  assert.strictEqual(rows.length, 1, 'mesmo erro (linha diferente) agrupado');
  assert.strictEqual(rows[0].count, 2);
  assert.ok(!/ana@x|98888|23\.55/.test(rows[0].message), rows[0].message);
  // erro do servidor registrado pela função usada no middleware
  await T.recordError(db, { source: 'servidor', message: 'boom 123', stack: 'Error: boom\n    at x (/app/src/server.js:1:1)', path: '/api/deliveries/55', method: 'PUT' });
  rows = await db.many("SELECT path FROM app_errors WHERE source = 'servidor'");
  assert.deepStrictEqual(rows.map((r) => r.path), ['/api/deliveries/:id']);

  // uso e sugestões exigem login
  assert.strictEqual((await call('/api/telemetry/usage', { method: 'POST', body: { kind: 'page', name: 'inicio' }, ...anon })).status, 401);
  assert.strictEqual((await call('/api/telemetry/usage', { method: 'POST', body: { kind: 'page', name: 'inicio' } })).status, 204);
  assert.strictEqual((await call('/api/telemetry/usage', { method: 'POST', body: { kind: 'action', name: 'Nome Livre <b>' } })).status, 400);
  assert.strictEqual((await call('/api/feedback', { method: 'POST', body: { kind: 'problema', message: '  ' } })).status, 400);
  assert.strictEqual((await call('/api/feedback', { method: 'POST', body: { kind: 'problema', message: 'O mapa demora', page: '/operacao' } })).status, 201);

  // painel admin: só para ADMIN_EMAILS
  delete process.env.ADMIN_EMAILS;
  assert.strictEqual((await call('/api/admin/overview')).status, 403);
  assert.strictEqual((await call('/api/me')).data.user.is_admin, false);
  process.env.ADMIN_EMAILS = 'outra@pessoa.com, A@B.com';
  try {
    assert.strictEqual((await call('/api/me')).data.user.is_admin, true);
    const ov = (await call('/api/admin/overview?days=7')).data;
    assert.strictEqual(ov.daily.length, 7);
    assert.ok(ov.totals.accounts >= 2 && ov.totals.open_errors >= 2 && ov.totals.unread_feedback >= 1);
    assert.strictEqual(ov.funnel[0].key, 'signup');
    assert.ok(ov.pages.some((p) => p.name === 'inicio'));
    const acc = (await call('/api/admin/accounts')).data;
    assert.ok(acc.find((a) => a.owner_email === 'a@b.com').steps >= 3);
    const errs = (await call('/api/admin/errors')).data;
    const id = errs.find((x) => x.source === 'navegador').id;
    assert.strictEqual((await call(`/api/admin/errors/${id}`, { method: 'PUT', body: { resolved: true } })).status, 200);
    assert.ok((await call('/api/admin/errors?status=resolved')).data.some((x) => x.id === id));
    // voltou a acontecer: reabre sozinho
    await call('/api/telemetry/error', { method: 'POST', body: e1, ...anon });
    assert.ok((await call('/api/admin/errors')).data.some((x) => x.id === id));
    const fb = (await call('/api/admin/feedback')).data;
    assert.strictEqual(fb[0].message, 'O mapa demora');
    assert.strictEqual((await call(`/api/admin/feedback/${fb[0].id}`, { method: 'PUT', body: { read: true } })).status, 200);
  } finally {
    delete process.env.ADMIN_EMAILS;
  }
  const purged = await T.purge(db);
  assert.deepStrictEqual(Object.keys(purged), ['usage', 'errors']);
});
