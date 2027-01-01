'use strict';
/**
 * Otimização da rota pelo Google (Route Optimization API, método optimizeTours).
 *
 * O Google calcula as distâncias pelas ruas dele e devolve a melhor ordem das
 * paradas, os horários de chegada e o traçado. Cada rota é de UM entregador,
 * então a cobrança cai no SKU "Route Optimization - Single Vehicle Routing",
 * que é cobrado POR PARADA (shipment), não por requisição. A faixa grátis é de
 * 5.000 paradas por mês; GOOGLE_MAX_STOPS_MONTH (padrão 5000) limita o uso e,
 * ao atingir o limite, o RotaFácil volta para VROOM/OSRM ou o otimizador embutido.
 *
 * Autenticação: essa API não aceita chave de API, só OAuth. Use uma conta de
 * serviço do Google Cloud (JSON) em GOOGLE_SERVICE_ACCOUNT_JSON (conteúdo do
 * arquivo, puro ou em base64) ou GOOGLE_APPLICATION_CREDENTIALS (caminho).
 */
const fs = require('node:fs');
const crypto = require('node:crypto');

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const API = 'https://routeoptimization.googleapis.com/v1';

let cachedCreds;
function credentials() {
  if (cachedCreds !== undefined) return cachedCreds;
  let raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw && process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    raw = fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8');
  }
  if (!raw) return (cachedCreds = null);
  raw = raw.trim();
  if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
  const c = JSON.parse(raw);
  if (!c.client_email || !c.private_key) throw new Error('JSON da conta de serviço sem client_email/private_key');
  cachedCreds = { ...c, project_id: process.env.GOOGLE_CLOUD_PROJECT || c.project_id };
  return cachedCreds;
}

/** O Google está configurado (e não foi desligado com GOOGLE_ROUTING=off)? */
function isEnabled() {
  if (process.env.GOOGLE_ROUTING === 'off') return false;
  try {
    return !!credentials();
  } catch (e) {
    console.warn(`[google] credenciais inválidas: ${e.message}`);
    return false;
  }
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

let token = null; // { value, expiresAt }
async function accessToken({ fetchImpl = fetch } = {}) {
  if (token && token.expiresAt - 60000 > Date.now()) return token.value;
  const c = credentials();
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({
    iss: c.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }));
  const signature = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${claims}`), c.private_key);
  const res = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${b64url(signature)}`,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) throw new Error(`login no Google falhou: ${body.error_description || body.error || res.status}`);
  token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in || 3600) * 1000 };
  return token.value;
}

/** "123.5s" → 123.5 */
const seconds = (d) => (d == null ? 0 : parseFloat(String(d)) || 0);
const toLatLng = (p) => ({ latitude: p.lat, longitude: p.lng });
const toSec = (t) => (t ? Date.parse(t) / 1000 : 0);

/** Decodifica polilinha codificada do Google em coordenadas GeoJSON [lng, lat]. */
function decodePolyline(str) {
  const coords = [];
  let i = 0; let lat = 0; let lng = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0; let result = 0; let b;
      do {
        b = str.charCodeAt(i++) - 63;
        result |= (b & 0x1f) << shift;
        shift += 5;
      } while (b >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta; else lng += delta;
    }
    coords.push([lng / 1e5, lat / 1e5]);
  }
  return coords;
}

// início do modelo (padrão da API); os horários devolvidos são relativos a ele
const MODEL_START = '1970-01-01T00:00:00Z';
const COST_PER_HOUR = 60;

/** Onde o entregador pode parar para a entrega i: o local e, se puder atravessar a pé, o outro lado da pista. */
function accessPoints(stops, crossings, i) {
  if (!crossings) return [{ point: stops[i], walk: 0 }];
  return crossings.access[i + 1].map(({ index, walk }) => ({ point: crossings.points[index], walk }));
}

function buildRequest({ start, stops, crossings = null, returnToStart, serviceSeconds, nearFirstWeight = 1 }) {
  // Cada hora até chegar a uma parada também custa: assim o entregador atende
  // primeiro quem está perto, em vez de ir ao mais distante e voltar entregando.
  const waiting = nearFirstWeight > 0
    ? { timeWindows: [{ softEndTime: MODEL_START, costPerHourAfterSoftEndTime: (COST_PER_HOUR * nearFirstWeight) / stops.length }] }
    : {};
  return {
    model: {
      globalStartTime: MODEL_START,
      shipments: stops.map((s, i) => ({
        label: String(s.id),
        // alternativas: o Google escolhe uma
        deliveries: accessPoints(stops, crossings, i).map(({ point, walk }) => ({
          arrivalLocation: toLatLng(point), duration: `${Math.round(serviceSeconds + walk)}s`, ...waiting,
        })),
      })),
      vehicles: [{
        label: 'entregador',
        travelMode: 'DRIVING',
        startLocation: toLatLng(start),
        ...(returnToStart ? { endLocation: toLatLng(start) } : {}),
        costPerHour: COST_PER_HOUR, // minimiza o tempo total
        costPerKilometer: 1, // e desempata pela distância
      }],
    },
    populatePolylines: true,
    label: 'rotafacil',
  };
}

/** Converte a resposta do optimizeTours no formato do planRoute. */
function parseResponse(body, { start, stops, crossings = null, returnToStart }) {
  const route = body.routes?.[0];
  const visits = route?.visits || [];
  const skipped = body.skippedShipments || [];
  if (skipped.length || visits.length !== stops.length) {
    throw new Error(`Google não incluiu ${skipped.length || stops.length - visits.length} parada(s)`);
  }
  const t0 = toSec(route.vehicleStartTime);
  const order = visits.map((v) => v.shipmentIndex || 0); // índice 0 vem omitido no JSON
  const parking = visits.map((v, k) => (v.visitRequestIndex
    ? accessPoints(stops, crossings, order[k])[v.visitRequestIndex].point : null));
  const metrics = route.metrics || {};
  const transitions = route.transitions || [];
  const distance = metrics.travelDistanceMeters
    ?? transitions.reduce((acc, t) => acc + (t.travelDistanceMeters || 0), 0);
  const end = route.vehicleEndTime ? toSec(route.vehicleEndTime) - t0 : null;
  const points = route.routePolyline?.points;
  const geometry = points
    ? { type: 'LineString', coordinates: decodePolyline(points) }
    : {
      type: 'LineString',
      coordinates: [start, ...order.map((i, k) => parking[k] || stops[i]), ...(returnToStart ? [start] : [])].map((p) => [p.lng, p.lat]),
    };
  return {
    stopIds: order.map((i) => stops[i].id),
    parking,
    arrivals: visits.map((v) => Math.round(toSec(v.startTime) - t0)),
    distance_m: Math.round(distance || 0),
    duration_s: Math.round(end ?? seconds(metrics.totalDuration)),
    geometry,
  };
}

async function optimizeRoute({ start, stops, crossings = null, returnToStart = false, serviceSeconds = 180, nearFirstWeight = 1 }, { fetchImpl = fetch } = {}) {
  const c = credentials();
  const tk = await accessToken({ fetchImpl });
  const res = await fetchImpl(`${API}/projects/${encodeURIComponent(c.project_id)}:optimizeTours`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tk}`,
      'Content-Type': 'application/json',
      'X-Goog-User-Project': c.project_id,
    },
    body: JSON.stringify(buildRequest({ start, stops, crossings, returnToStart, serviceSeconds, nearFirstWeight })),
    signal: AbortSignal.timeout(60000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google respondeu ${res.status}: ${body.error?.message || ''}`.trim());
  return parseResponse(body, { start, stops, crossings, returnToStart });
}

/**
 * Reserva `n` paradas da cota do mês. Devolve false se passaria do limite.
 * Sem banco (testes, scripts), não controla.
 */
async function reserveQuota(db, n) {
  if (!db) return true;
  const limit = Number(process.env.GOOGLE_MAX_STOPS_MONTH || 5000);
  if (n > limit) return false;
  const row = await db.one(
    `INSERT INTO google_usage (month, stops) VALUES (to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), $1)
     ON CONFLICT (month) DO UPDATE SET stops = google_usage.stops + EXCLUDED.stops, updated_at = now()
       WHERE google_usage.stops + EXCLUDED.stops <= $2
     RETURNING stops`,
    [n, limit],
  );
  return !!row;
}

async function releaseQuota(db, n) {
  if (!db) return;
  await db.query(
    `UPDATE google_usage SET stops = GREATEST(stops - $1, 0), updated_at = now()
     WHERE month = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')`,
    [n],
  );
}

async function usage(db) {
  const limit = Number(process.env.GOOGLE_MAX_STOPS_MONTH || 5000);
  const row = await db.one(
    `SELECT stops FROM google_usage WHERE month = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')`,
  );
  return { used: row ? row.stops : 0, limit };
}

function _reset() { cachedCreds = undefined; token = null; }

module.exports = {
  isEnabled, optimizeRoute, buildRequest, parseResponse, decodePolyline, reserveQuota, releaseQuota, usage, _reset,
};
