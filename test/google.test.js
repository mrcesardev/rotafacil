'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const google = require('../src/routing/google');
const { planRoute } = require('../src/routing/optimizer');
const { searchAddress } = require('../src/location');

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const SA = {
  client_email: 'rotafacil@projeto-teste.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  project_id: 'projeto-teste',
};

const start = { lat: -23.55, lng: -46.63 };
const stops = [
  { id: 11, lat: -23.56, lng: -46.64 },
  { id: 12, lat: -23.57, lng: -46.65 },
  { id: 13, lat: -23.54, lng: -46.62 },
];

function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k]; }
  google._reset();
  return Promise.resolve(fn()).finally(() => {
    for (const k of Object.keys(old)) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; }
    google._reset();
  });
}

const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

test('decodifica polilinha do Google', () => {
  // exemplo da documentação do Google
  assert.deepStrictEqual(google.decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [
    [-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252],
  ]);
});

test('monta o pedido com uma parada por entrega e o entregador saindo da posição atual', () => {
  const req = google.buildRequest({ start, stops, returnToStart: true, serviceSeconds: 120 });
  assert.strictEqual(req.model.shipments.length, 3);
  assert.deepStrictEqual(req.model.shipments[0].deliveries[0], {
    arrivalLocation: { latitude: -23.56, longitude: -46.64 }, duration: '120s',
    // preferência por atender antes quem está perto: 60/h dividido pelas 3 paradas
    timeWindows: [{ softEndTime: req.model.globalStartTime, costPerHourAfterSoftEndTime: 20 }],
  });
  const off = google.buildRequest({ start, stops, returnToStart: true, serviceSeconds: 120, nearFirstWeight: 0 });
  assert.strictEqual(off.model.shipments[0].deliveries[0].timeWindows, undefined);
  assert.strictEqual(req.model.vehicles.length, 1);
  assert.deepStrictEqual(req.model.vehicles[0].startLocation, { latitude: -23.55, longitude: -46.63 });
  assert.deepStrictEqual(req.model.vehicles[0].endLocation, req.model.vehicles[0].startLocation);
  const noReturn = google.buildRequest({ start, stops, returnToStart: false, serviceSeconds: 120 });
  assert.strictEqual(noReturn.model.vehicles[0].endLocation, undefined);
});

test('atravessar a pé: o outro lado da pista vai como alternativa e volta como ponto de parada', () => {
  const other = { lat: -23.5601, lng: -46.64 };
  const crossings = { points: [start, ...stops, other], access: [[{ index: 0, walk: 0 }], [{ index: 1, walk: 0 }, { index: 4, walk: 50 }], [{ index: 2, walk: 0 }], [{ index: 3, walk: 0 }]] };
  const req = google.buildRequest({ start, stops, crossings, returnToStart: false, serviceSeconds: 120 });
  assert.deepStrictEqual(req.model.shipments.map((s) => s.deliveries.length), [2, 1, 1]);
  assert.strictEqual(req.model.shipments[0].deliveries[1].duration, '170s');
  const r = google.parseResponse({ routes: [{ visits: [{ shipmentIndex: 1 }, { visitRequestIndex: 1 }, { shipmentIndex: 2 }] }] }, { start, stops, crossings });
  assert.deepStrictEqual(r.parking, [null, other, null]);
});

test('lê a resposta: ordem, chegadas, distância e traçado', () => {
  const body = {
    routes: [{
      vehicleStartTime: '1971-01-01T00:00:00Z',
      vehicleEndTime: '1971-01-01T00:20:00Z',
      visits: [
        { shipmentIndex: 2, startTime: '1971-01-01T00:03:00Z' },
        { startTime: '1971-01-01T00:09:00Z' }, // shipmentIndex 0 vem omitido
        { shipmentIndex: 1, startTime: '1971-01-01T00:15:00Z' },
      ],
      metrics: { travelDistanceMeters: 5400 },
      routePolyline: { points: '_p~iF~ps|U_ulLnnqC' },
    }],
  };
  const r = google.parseResponse(body, { start, stops, returnToStart: false });
  assert.deepStrictEqual(r.stopIds, [13, 11, 12]);
  assert.deepStrictEqual(r.arrivals, [180, 540, 900]);
  assert.strictEqual(r.distance_m, 5400);
  assert.strictEqual(r.duration_s, 1200);
  assert.strictEqual(r.geometry.coordinates.length, 2);
});

test('parada ignorada pelo Google vira erro (para cair no plano B)', () => {
  const body = { routes: [{ visits: [{ startTime: '1971-01-01T00:03:00Z' }] }], skippedShipments: [{ index: 1 }] };
  assert.throws(() => google.parseResponse(body, { start, stops, returnToStart: false }), /não incluiu/);
});

test('otimiza pelo Google com login da conta de serviço', () => withEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA), GOOGLE_ROUTING: null }, async () => {
  assert.strictEqual(google.isEnabled(), true);
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.includes('oauth2')) {
      const assertion = new URLSearchParams(opts.body.toString()).get('assertion');
      const [h, c, sig] = assertion.split('.');
      const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${c}`), crypto.createPublicKey(SA.private_key), Buffer.from(sig, 'base64url'));
      assert.ok(ok, 'assinatura do JWT');
      assert.strictEqual(JSON.parse(Buffer.from(c, 'base64url')).iss, SA.client_email);
      return json(200, { access_token: 'tk', expires_in: 3600 });
    }
    assert.match(url, /projects\/projeto-teste:optimizeTours$/);
    assert.strictEqual(opts.headers.Authorization, 'Bearer tk');
    return json(200, {
      routes: [{
        vehicleStartTime: '1971-01-01T00:00:00Z',
        visits: [{ startTime: '1971-01-01T00:01:00Z' }, { shipmentIndex: 1, startTime: '1971-01-01T00:02:00Z' }],
        metrics: { travelDistanceMeters: 1000, totalDuration: '300s' },
      }],
    });
  };
  const r = await google.optimizeRoute({ start, stops: stops.slice(0, 2) }, { fetchImpl });
  assert.deepStrictEqual(r.stopIds, [11, 12]);
  assert.strictEqual(r.duration_s, 300);
  // o token fica em cache: o segundo pedido não faz login de novo
  await google.optimizeRoute({ start, stops: stops.slice(0, 2) }, { fetchImpl });
  assert.strictEqual(calls.filter((x) => x.url.includes('oauth2')).length, 1);
}));

test('sem credenciais o Google fica desligado', () => withEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: null, GOOGLE_APPLICATION_CREDENTIALS: null }, () => {
  assert.strictEqual(google.isEnabled(), false);
}));

test('GOOGLE_ROUTING=off desliga mesmo com credenciais', () => withEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA), GOOGLE_ROUTING: 'off' }, () => {
  assert.strictEqual(google.isEnabled(), false);
}));

test('credenciais em base64 também valem', () => withEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify(SA)).toString('base64'), GOOGLE_ROUTING: null }, () => {
  assert.strictEqual(google.isEnabled(), true);
}));

test('se o Google falhar, a rota sai pelo otimizador embutido', () => withEnv(
  { GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(SA), GOOGLE_ROUTING: null, OSRM_URL: null, VROOM_URL: null },
  async () => {
    const realFetch = global.fetch;
    global.fetch = async () => json(500, { error: 'falha' });
    try {
      const r = await planRoute({ start, stops });
      assert.strictEqual(r.engine, 'embutido');
      assert.deepStrictEqual([...r.stopIds].sort(), [11, 12, 13]);
    } finally {
      global.fetch = realFetch;
    }
  },
));

test('cota do mês: recusa quando passaria do limite e devolve em caso de falha', () => withEnv({ GOOGLE_MAX_STOPS_MONTH: '10' }, async () => {
  let stored = 0;
  const db = {
    one: async (sql, [n, limit]) => {
      if (stored + n > limit) return null;
      stored += n;
      return { stops: stored };
    },
    query: async (sql, [n]) => { stored = Math.max(stored - n, 0); },
  };
  assert.strictEqual(await google.reserveQuota(db, 6), true);
  assert.strictEqual(await google.reserveQuota(db, 6), false);
  assert.strictEqual(await google.reserveQuota(db, 11), false);
  await google.releaseQuota(db, 6);
  assert.strictEqual(await google.reserveQuota(db, 10), true);
}));

test('geocoding pelo Google quando há chave, Nominatim como reserva', () => withEnv({ GOOGLE_MAPS_API_KEY: 'chave', GEOCODING: null }, async () => {
  const urls = [];
  const ok = async (url) => {
    urls.push(url);
    return json(200, { status: 'OK', results: [{ geometry: { location: { lat: -1.5, lng: -48.5 } }, formatted_address: 'Rua A, 10' }] });
  };
  const [hit] = await searchAddress('Rua A, 10', { fetchImpl: ok });
  assert.deepStrictEqual(hit, { lat: -1.5, lng: -48.5, address: 'Rua A, 10' });
  assert.match(urls[0], /maps\.googleapis\.com\/maps\/api\/geocode\/json/);

  const fallback = async (url) => {
    if (url.includes('googleapis')) return json(200, { status: 'REQUEST_DENIED' });
    return json(200, [{ lat: '-2', lon: '-49', display_name: 'via OSM' }]);
  };
  const [osm] = await searchAddress('Rua B', { fetchImpl: fallback });
  assert.strictEqual(osm.address, 'via OSM');
}));
