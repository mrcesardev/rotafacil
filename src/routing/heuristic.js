'use strict';
/**
 * Otimizador embutido da ordem de paradas de UM entregador (problema do
 * caixeiro-viajante, com volta ao início opcional). Usado quando o VROOM
 * não está disponível.
 *
 * 1. Inserção mais distante: monta o contorno da rota pelas paradas extremas
 *    e encaixa as demais onde aumentam menos o tempo.
 * 2. Busca local: realocação de paradas (or-opt) e 2-opt até não melhorar.
 *
 * Índice 0 da matriz = ponto de partida. Paradas = 1..n.
 */

const END = -1;

function solve({ durations, nJobs, returnToDepot = false, maxIterations = 500 }) {
  const cost = (a, b) => (b === END ? (returnToDepot ? durations[a][0] : 0) : durations[a][b]);
  const at = (r, i) => (i < 0 ? 0 : i >= r.length ? END : r[i]);
  const routeCost = (r) => {
    let c = 0;
    for (let i = 0; i <= r.length; i++) c += cost(at(r, i - 1), at(r, i));
    return r.length ? c : 0;
  };
  const insertDelta = (r, pos, x) => cost(at(r, pos - 1), x) + cost(x, at(r, pos)) - cost(at(r, pos - 1), at(r, pos));
  const removeDelta = (r, pos) => cost(at(r, pos - 1), at(r, pos + 1)) - cost(at(r, pos - 1), r[pos]) - cost(r[pos], at(r, pos + 1));

  const route = [];
  const left = new Set(Array.from({ length: nJobs }, (_, i) => i + 1));

  // 1. inserção mais distante
  while (left.size) {
    let far = null;
    let farScore = -1;
    for (const j of left) {
      const score = Math.min(durations[0][j] + durations[j][0], ...route.map((k) => durations[k][j] + durations[j][k]));
      if (score > farScore) { farScore = score; far = j; }
    }
    let bestPos = 0;
    let best = Infinity;
    for (let p = 0; p <= route.length; p++) {
      const d = insertDelta(route, p, far);
      if (d < best) { best = d; bestPos = p; }
    }
    route.splice(bestPos, 0, far);
    left.delete(far);
  }

  // 2. busca local
  const EPS = 1e-6;
  for (let iter = 0; iter < maxIterations; iter++) {
    let improved = false;

    // realocação: tira uma parada e coloca em outra posição
    for (let i = 0; i < route.length && !improved; i++) {
      const x = route[i];
      const gain = removeDelta(route, i);
      const rest = route.filter((_, k) => k !== i);
      for (let p = 0; p <= rest.length; p++) {
        if (p === i) continue;
        if (gain + insertDelta(rest, p, x) < -EPS) {
          rest.splice(p, 0, x);
          route.splice(0, route.length, ...rest);
          improved = true;
          break;
        }
      }
    }

    // 2-opt: inverte um trecho (desfaz cruzamentos)
    let base = routeCost(route);
    for (let i = 0; i < route.length - 1; i++) {
      for (let j = i + 1; j < route.length; j++) {
        const cand = route.slice(0, i).concat(route.slice(i, j + 1).reverse(), route.slice(j + 1));
        const c = routeCost(cand);
        if (c < base - EPS) { route.splice(0, route.length, ...cand); base = c; improved = true; }
      }
    }
    if (!improved) break;
  }

  return { order: route, cost: routeCost(route) };
}

/**
 * Reordena uma rota para atender primeiro quem está mais perto.
 *
 * Só o menor tempo total não basta: começar pelo ponto mais distante e voltar
 * entregando costuma empatar (ou ganhar por pouco) de ir entregando do mais
 * perto para o mais longe. Aqui cada rota custa
 *
 *   tempo de viagem + weight × média do tempo de viagem até cada parada
 *
 * e a viagem nunca passa de (1 + maxExtra) × a da rota recebida.
 * Busca local com realocação de trechos (até 3 paradas) e 2-opt; cada movimento
 * é avaliado em O(1) com somas acumuladas, e vale para matriz assimétrica (mão única).
 */
function nearFirst({ durations: d, order, returnToDepot = false, weight = 1, maxExtra = 0.25, maxPasses = 50 }) {
  const n = order.length;
  if (n < 2 || !(weight > 0)) return order.slice();

  const travel = (r) => {
    let t = returnToDepot ? d[r[n - 1]][0] : 0;
    for (let i = 0; i < n; i++) t += d[i ? r[i - 1] : 0][r[i]];
    return t;
  };
  const EPS = 1e-6;
  const limit = travel(order) * (1 + maxExtra) + EPS;

  const improve = (r) => {
    // F/B: tempo acumulado percorrendo r na ida / na volta; SF/SB: somas de F/B
    const F = new Array(n); const B = new Array(n); const SF = new Array(n + 1); const SB = new Array(n + 1);
    const prepare = () => {
      SF[0] = SB[0] = 0;
      for (let i = 0; i < n; i++) {
        F[i] = i ? F[i - 1] + d[r[i - 1]][r[i]] : 0;
        B[i] = i ? B[i - 1] + d[r[i]][r[i - 1]] : 0;
        SF[i + 1] = SF[i] + F[i];
        SB[i + 1] = SB[i] + B[i];
      }
    };
    let last; let t; let sum; // rota parcial: última parada, tempo e soma das chegadas
    const add = (i, j, reversed) => { // emenda o trecho r[i..j]
      if (i > j) return;
      const k = j - i + 1;
      const t0 = t + d[last][reversed ? r[j] : r[i]];
      if (reversed) {
        sum += k * (t0 + B[j]) - (SB[j + 1] - SB[i]);
        t = t0 + B[j] - B[i];
        last = r[i];
      } else {
        sum += k * (t0 - F[i]) + (SF[j + 1] - SF[i]);
        t = t0 + F[j] - F[i];
        last = r[j];
      }
    };
    const evaluate = (parts) => {
      last = 0; t = 0; sum = 0;
      for (const [i, j, rev] of parts) add(i, j, rev);
      if (returnToDepot) t += d[last][0];
      return t + (weight * sum) / n;
    };

    prepare();
    let cost = evaluate([[0, n - 1, false]]);
    let time = t;
    for (let pass = 0; pass < maxPasses; pass++) {
      let improved = false;
      for (let i = 0; i < n; i++) {
        // melhor movimento de um trecho que começa em i
        let best = null; let bestCost = cost - EPS; let bestTime = time;
        const attempt = (parts) => {
          const c = evaluate(parts);
          if (c < bestCost && (t <= limit || t < time)) { best = parts; bestCost = c; bestTime = t; }
        };
        for (let j = i; j < n; j++) {
          if (j > i) attempt([[0, i - 1, false], [i, j, true], [j + 1, n - 1, false]]);
          if (j - i > 2) continue;
          for (const rev of j > i ? [false, true] : [false]) {
            for (let p = 0; p < i; p++) attempt([[0, p - 1, false], [i, j, rev], [p, i - 1, false], [j + 1, n - 1, false]]);
            for (let p = j + 1; p < n; p++) attempt([[0, i - 1, false], [j + 1, p, false], [i, j, rev], [p + 1, n - 1, false]]);
          }
        }
        if (!best) continue;
        r = best.flatMap(([from, to, rev]) => (rev ? r.slice(from, to + 1).reverse() : r.slice(from, to + 1)));
        cost = bestCost;
        time = bestTime;
        improved = true;
        prepare();
      }
      if (!improved) break;
    }
    return { route: r, cost, time };
  };

  // partidas: a rota recebida, ela ao contrário e "sempre o vizinho mais próximo"
  const nearest = [];
  const left = new Set(order);
  while (left.size) {
    const from = nearest.length ? nearest[nearest.length - 1] : 0;
    let next = null;
    for (const j of left) if (next === null || d[from][j] < d[from][next]) next = j;
    nearest.push(next);
    left.delete(next);
  }
  let best = null;
  for (const r of [order.slice(), order.slice().reverse(), nearest]) {
    const c = improve(r);
    if (c.time <= limit && (!best || c.cost < best.cost - EPS)) best = c;
  }
  return best.route;
}

module.exports = { solve, nearFirst };
