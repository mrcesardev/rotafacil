'use strict';
/**
 * Pista dupla: parar de um lado e atravessar a pé para entregar do outro.
 *
 * Para cada parada, procura no OSRM a outra pista da MESMA rua (mesmo nome,
 * perto do local). Cada parada passa a ter um ou mais pontos de acesso: o
 * próprio local (sem caminhada) e, do outro lado, um ponto com o tempo de
 * atravessar e voltar a pé. A escolha do ponto é feita junto com a ordem da rota.
 */
const { haversine, buildMatrix } = require('./matrix');

const MAX_POINTS = 400; // início + paradas + pontos do outro lado, numa só tabela do OSRM
const MAX_PER_STOP = 3;
const WALK_MPS = 1.2;

function maxDistance() {
  const m = Number(process.env.CROSSING_MAX_M || 60);
  return Number.isFinite(m) && m >= 0 ? m : 60;
}

async function otherSides(base, stop) {
  const res = await fetch(`${base}/nearest/v1/driving/${stop.lng},${stop.lat}?number=10`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`OSRM respondeu ${res.status}`);
  const points = ((await res.json()).waypoints || [])
    .map((w) => ({ lng: w.location[0], lat: w.location[1], name: w.name }));
  const own = points[0];
  if (!own || !own.name) return [];
  const found = [];
  for (const p of points.slice(1)) {
    if (p.name !== own.name || haversine(stop, p) > maxDistance()) continue;
    const cross = haversine(own, p);
    if (cross < 5 || found.some((f) => haversine(f, p) < 5)) continue;
    found.push({ lat: p.lat, lng: p.lng, cross, walk: Math.round((2 * cross) / WALK_MPS) });
  }
  return found.slice(0, MAX_PER_STOP);
}

/**
 * Devolve { matrix, points, access } ou null se não há onde atravessar.
 * access[i] = opções da parada i (1..n; access[0] é o início), como
 * { index, walk } — index aponta para points e para a matriz.
 */
async function findCrossings({ start, stops }) {
  const base = process.env.OSRM_URL?.replace(/\/$/, '');
  if (!base || !(maxDistance() > 0) || stops.length + 1 >= MAX_POINTS) return null;
  try {
    const sides = new Array(stops.length);
    let next = 0;
    await Promise.all(Array.from({ length: 10 }, async () => {
      while (next < stops.length) { const i = next++; sides[i] = await otherSides(base, stops[i]); }
    }));
    const points = [start, ...stops];
    const access = points.map((_, index) => [{ index, walk: 0 }]);
    const extra = [];
    for (let k = 0; k < MAX_PER_STOP; k++) {
      sides.forEach((s, i) => {
        if (!s[k] || points.length >= MAX_POINTS) return;
        extra.push({ stop: i + 1, index: points.length, ...s[k] });
        points.push({ lat: s[k].lat, lng: s[k].lng });
      });
    }
    if (!extra.length) return null;
    const matrix = await buildMatrix(points);
    if (matrix.source !== 'osrm') return null;
    // só é "outro lado" se, de carro, for preciso dar a volta nos dois sentidos;
    // senão é apenas outro trecho da mesma pista
    for (const e of extra) {
      const drive = Math.min(matrix.distances[e.stop][e.index], matrix.distances[e.index][e.stop]);
      if (drive > Math.max(80, 3 * e.cross)) access[e.stop].push({ index: e.index, walk: e.walk });
    }
    return access.some((a) => a.length > 1) ? { matrix, points, access } : null;
  } catch (e) {
    console.warn(`[crossing] sem opção de atravessar (${e.message}).`);
    return null;
  }
}

/** Tempo entre paradas usando, em cada par, os lados mais convenientes (para decidir a ordem). */
function bestDurations({ matrix, access }) {
  return access.map((from, i) => access.map((to, j) => {
    if (i === j) return 0;
    let best = Infinity;
    for (const a of from) for (const b of to) best = Math.min(best, matrix.durations[a.index][b.index] + b.walk);
    return best;
  }));
}

/**
 * Para uma ordem fixa, escolhe o lado de cada parada com o menor custo (o mesmo
 * da nearFirst: viagem + weight × média das chegadas). Programação dinâmica, exata.
 */
function chooseSides({ matrix, access, order, returnToDepot, weight }) {
  const n = order.length;
  let layer = [{ cost: 0, index: 0, chosen: [] }];
  order.forEach((stop, k) => {
    const factor = 1 + (weight * (n - k)) / n; // este trecho atrasa as n-k paradas seguintes
    layer = access[stop].map((option) => {
      let best = null;
      for (const prev of layer) {
        const cost = prev.cost + factor * (matrix.durations[prev.index][option.index] + option.walk);
        if (!best || cost < best.cost) best = { cost, prev };
      }
      return { cost: best.cost, index: option.index, chosen: [...best.prev.chosen, option] };
    });
  });
  let best = null;
  for (const l of layer) {
    const cost = l.cost + (returnToDepot ? matrix.durations[l.index][0] : 0);
    if (!best || cost < best.cost) best = { cost, chosen: l.chosen };
  }
  return best;
}

module.exports = { findCrossings, bestDurations, chooseSides };
