'use strict';
/**
 * OSRM de mentira: uma avenida de pista dupla na direção leste-oeste.
 * Lado A (lat 0) só vai para leste; lado B (lat +20 m) só para oeste; retornos a cada `uturn` metros.
 */
const http = require('node:http');

const M = 1 / 111195; // 1 metro em graus (no equador)
const point = (x, side) => ({ lat: side === 'B' ? 20 * M : 0, lng: x * M });

function drive(a, b, uturn) {
  const up = (x) => Math.ceil(x / uturn - 1e-6) * uturn;
  const down = (x) => Math.floor(x / uturn + 1e-6) * uturn;
  if (a.side === b.side) {
    const ahead = a.side === 'A' ? b.x - a.x : a.x - b.x;
    if (ahead >= -0.5) return Math.max(0, ahead);
    return a.side === 'A' ? 2 * (up(a.x) - down(b.x)) + b.x - a.x : 2 * (up(b.x) - down(a.x)) + a.x - b.x;
  }
  if (a.side === 'A') { const t = Math.max(up(a.x), up(b.x)); return 2 * t - a.x - b.x; }
  const t = Math.min(down(a.x), down(b.x));
  return a.x + b.x - 2 * t;
}

async function fakeOsrm({ uturn = 1000, nameB = 'Avenida Brasil' } = {}) {
  const srv = http.createServer((req, res) => {
    const pts = decodeURIComponent(req.url).split('/')[4].split('?')[0].split(';').map((c) => {
      const [lng, lat] = c.split(',').map(Number);
      return { lng, lat, x: lng / M, side: lat > 10 * M ? 'B' : 'A' };
    });
    let body;
    if (req.url.startsWith('/nearest')) {
      const p = pts[0];
      const at = (x, side) => ({ location: [point(x, side).lng, point(x, side).lat], name: side === 'B' ? nameB : 'Avenida Brasil' });
      // a própria pista, um trecho vizinho dela e a pista oposta
      body = { code: 'Ok', waypoints: [at(p.x, p.side), at(p.x + 15, p.side), at(p.x, p.side === 'A' ? 'B' : 'A')] };
    } else if (req.url.startsWith('/table')) {
      const distances = pts.map((a) => pts.map((b) => (a === b ? 0 : drive(a, b, uturn))));
      body = { code: 'Ok', distances, durations: distances.map((r) => r.map((d) => d / 10)) };
    } else {
      body = { code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates: pts.map((p) => [p.lng, p.lat]) } }] };
    }
    res.end(JSON.stringify(body));
  }).listen(0);
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}

module.exports = { fakeOsrm, point };
