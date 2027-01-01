'use strict';
const { buildMatrix } = require('./matrix');
const heuristic = require('./heuristic');
const google = require('./google');
const { findCrossings, bestDurations, chooseSides } = require('./crossing');

// peso de atender antes quem está perto (0 = só o menor tempo total)
function nearFirstWeight() {
  const w = Number(process.env.NEAR_FIRST_WEIGHT || 1);
  return Number.isFinite(w) && w >= 0 ? w : 1;
}

/**
 * Otimiza a ordem das paradas de UM entregador, saindo de onde ele está.
 * (A escolha de quais entregas vão para cada entregador é do operador.)
 *
 * @param {object} p
 * @param {{lat:number,lng:number}} p.start  posição atual do entregador
 * @param {{id:number,lat:number,lng:number}[]} p.stops
 * @param {boolean} p.returnToStart  volta ao ponto de partida no fim
 * @param {number} p.serviceSeconds  tempo parado em cada entrega
 * @param {boolean} p.crossOnFoot  em pista dupla, pode parar de um lado e atravessar a pé (precisa do OSRM)
 * @param {object} [p.db]  banco, para controlar a cota mensal do Google
 */
async function planRoute({ start, stops, returnToStart = false, serviceSeconds = 180, crossOnFoot = false, db = null }) {
  if (!stops.length) throw new Error('Nenhuma entrega pendente com localização para este entregador.');

  const crossings = crossOnFoot ? await findCrossings({ start, stops }) : null;

  // 1º Google Route Optimization (se configurado e dentro da cota do mês)
  if (google.isEnabled()) {
    let reserved = false;
    try {
      reserved = await google.reserveQuota(db, stops.length);
      if (!reserved) {
        console.warn('[optimizer] cota mensal do Google atingida; usando VROOM/otimizador embutido.');
      } else {
        const r = await google.optimizeRoute({
          start, stops, crossings, returnToStart, serviceSeconds, nearFirstWeight: nearFirstWeight(),
        });
        return { engine: 'google', matrixSource: 'google', ...r };
      }
    } catch (e) {
      console.warn(`[optimizer] Google indisponível (${e.message}); usando VROOM/otimizador embutido.`);
      // falhou: as paradas não foram cobradas, devolve à cota
      if (reserved) await google.releaseQuota(db, stops.length).catch(() => {});
    }
  }

  const weight = nearFirstWeight();
  const n = stops.length;
  const matrix = crossings ? crossings.matrix : await buildMatrix([start, ...stops]);

  let engine = 'embutido';
  const bestOrder = async (durations) => {
    let seq = null;
    if (process.env.VROOM_URL) {
      try {
        seq = await solveWithVroom({ durations, n, returnToStart, serviceSeconds });
        engine = 'vroom';
      } catch (e) {
        console.warn(`[optimizer] VROOM indisponível (${e.message}); usando otimizador embutido.`);
      }
    }
    if (!seq) seq = heuristic.solve({ durations, nJobs: n, returnToDepot: returnToStart }).order;
    // VROOM e embutido só minimizam o tempo total; aqui entra a preferência por quem está perto
    return heuristic.nearFirst({ durations, order: seq, returnToDepot: returnToStart, weight });
  };

  // sides[k] = onde parar na k-ésima entrega: índice na matriz e tempo de atravessar
  let seq = await bestOrder(matrix.durations.slice(0, n + 1).map((row) => row.slice(0, n + 1)));
  let sides = seq.map((index) => ({ index, walk: 0 }));
  if (crossings) {
    let best = null;
    for (const order of [seq, await bestOrder(bestDurations(crossings))]) {
      const r = chooseSides({ ...crossings, order, returnToDepot: returnToStart, weight });
      if (!best || r.cost < best.cost) best = { ...r, order };
    }
    seq = best.order;
    sides = best.chosen;
  }

  let dist = 0;
  let dur = 0;
  let prev = 0;
  const arrivals = [];
  for (const { index, walk } of sides) {
    dist += matrix.distances[prev][index];
    dur += matrix.durations[prev][index];
    arrivals.push(dur + Math.round(walk / 2));
    dur += walk + serviceSeconds;
    prev = index;
  }
  if (returnToStart) {
    dist += matrix.distances[prev][0];
    dur += matrix.durations[prev][0];
  }
  return {
    engine,
    matrixSource: matrix.source,
    stopIds: seq.map((idx) => stops[idx - 1].id),
    parking: sides.map(({ index }) => (index > n ? crossings.points[index] : null)),
    arrivals,
    distance_m: dist,
    duration_s: dur,
  };
}

async function solveWithVroom({ durations, n, returnToStart, serviceSeconds }) {
  const body = {
    vehicles: [{ id: 0, profile: 'car', start_index: 0, ...(returnToStart ? { end_index: 0 } : {}) }],
    jobs: Array.from({ length: n }, (_, i) => ({ id: i + 1, location_index: i + 1, service: serviceSeconds })),
    matrices: { car: { durations } },
  };
  const res = await fetch(process.env.VROOM_URL.replace(/\/$/, ''), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  const out = await res.json();
  if (out.code !== 0) throw new Error(out.error || `código ${out.code}`);
  const seq = (out.routes?.[0]?.steps || []).filter((s) => s.type === 'job').map((s) => s.job);
  if (seq.length !== n) throw new Error('VROOM não incluiu todas as paradas');
  return seq;
}

module.exports = { planRoute };
