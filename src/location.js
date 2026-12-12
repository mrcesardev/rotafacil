'use strict';
/**
 * Extrai coordenadas do que o cliente manda no WhatsApp:
 *  - coordenadas soltas: "-23.5505, -46.6333"
 *  - links do Google Maps (longos e curtos maps.app.goo.gl / goo.gl/maps)
 *  - links "geo:" e de Waze / Apple Maps / OpenStreetMap
 *  - endereço em texto (geocodificado via Nominatim, se habilitado)
 */

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';
const SEP = '\\s*,\\s*|\\s*%2C\\s*|\\s+';

const URL_PATTERNS = [
  new RegExp(`!3d${NUM}!4d${NUM}`),                       // .../data=!3d-23.5!4d-46.6 (ponto exato do pino)
  new RegExp(`[?&](?:q|query|ll|destination|daddr|center|sll)=(?:loc:)?${NUM}(?:${SEP})${NUM}`, 'i'),
  new RegExp(`/(?:place|search|dir)/${NUM}(?:${SEP})\\+?${NUM}`, 'i'),
  new RegExp(`@${NUM},${NUM}`),                            // .../@-23.5,-46.6,17z (centro do mapa)
  new RegExp(`geo:${NUM},${NUM}`, 'i'),
  new RegExp(`[?&]mlat=${NUM}&mlon=${NUM}`, 'i'),          // openstreetmap.org
  new RegExp(`#map=\\d+/${NUM}/${NUM}`, 'i'),              // openstreetmap.org
];

const SHORT_LINK = /https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|g\.co\/kgs)\/[^\s]+/i;
const ANY_URL = /https?:\/\/[^\s<>"]+/i;
const BARE_COORDS = new RegExp(`(?:^|[^\\d.\\-])${NUM}\\s*[,;]\\s*${NUM}(?![\\d.])`);

function valid(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

/** Tenta extrair coordenadas de um texto/URL sem acessar a rede. */
function extractCoords(text) {
  if (!text) return null;
  let s = String(text);
  try { s = decodeURIComponent(s.replace(/\+/g, ' ')); } catch { /* texto com % solto */ }

  for (const re of URL_PATTERNS) {
    const m = s.match(re);
    if (m) {
      const lat = parseFloat(m[1]);
      const lng = parseFloat(m[2]);
      if (valid(lat, lng)) return { lat, lng };
    }
  }
  // Waze: ll=lat,lng já coberto; Apple Maps usa ll= ou q= também.
  const withoutUrls = s.replace(/https?:\/\/[^\s]+/g, ' ');
  const m = withoutUrls.match(BARE_COORDS);
  if (m) {
    const lat = parseFloat(m[1]);
    const lng = parseFloat(m[2]);
    // exige casas decimais para não confundir com números de casa/telefone
    if (valid(lat, lng) && m[1].includes('.') && m[2].includes('.')) return { lat, lng };
  }
  return null;
}

/** Segue redirecionamentos de links curtos (sem baixar conteúdo pesado). */
async function resolveShortLink(url, { fetchImpl = fetch, maxHops = 5 } = {}) {
  let current = url;
  for (let i = 0; i < maxHops; i++) {
    const res = await fetchImpl(current, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000) });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      current = new URL(loc, current).toString();
      if (extractCoords(current)) return current;
      continue;
    }
    // algumas páginas devolvem 200 com a URL final embutida no HTML
    if (res.ok) {
      const body = (await res.text()).slice(0, 200000);
      const m = body.match(/https:\/\/www\.google\.[a-z.]+\/maps\/[^"'\s\\]+/);
      if (m && extractCoords(m[0])) return m[0];
    }
    break;
  }
  return current;
}

/**
 * Geocoding do Google (só endereços em texto; links e pinos do WhatsApp já trazem
 * as coordenadas e não gastam nada). Faixa grátis: 10.000 consultas por mês.
 */
async function searchGoogle(address, { fetchImpl = fetch, limit = 1 } = {}) {
  const params = new URLSearchParams({
    address,
    key: process.env.GOOGLE_MAPS_API_KEY,
    language: 'pt-BR',
    region: process.env.GEOCODE_COUNTRY || 'br',
    components: `country:${(process.env.GEOCODE_COUNTRY || 'br').toUpperCase()}`,
  });
  const res = await fetchImpl(`https://maps.googleapis.com/maps/api/geocode/json?${params}`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`Google Geocoding respondeu ${res.status}`);
  const body = await res.json();
  if (body.status === 'ZERO_RESULTS') return [];
  if (body.status !== 'OK') throw new Error(`Google Geocoding: ${body.status} ${body.error_message || ''}`.trim());
  return body.results.slice(0, limit).map((h) => ({
    lat: h.geometry.location.lat, lng: h.geometry.location.lng, address: h.formatted_address,
  }));
}

let lastNominatimCall = 0;
/**
 * Busca endereços: Google Geocoding se GOOGLE_MAPS_API_KEY estiver definida
 * (com o Nominatim como reserva), senão Nominatim (OpenStreetMap).
 * Devolve até `limit` resultados.
 */
async function searchAddress(address, { fetchImpl = fetch, limit = 1 } = {}) {
  if (process.env.GEOCODING === 'off') return [];
  if (process.env.GOOGLE_MAPS_API_KEY) {
    try {
      return await searchGoogle(address, { fetchImpl, limit });
    } catch (e) {
      console.warn(`[geocode] ${e.message}; usando Nominatim.`);
    }
  }
  const base = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';
  // política do Nominatim público: no máximo 1 requisição por segundo
  const wait = lastNominatimCall + 1100 - Date.now();
  lastNominatimCall = Math.max(Date.now(), lastNominatimCall + 1100);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const params = new URLSearchParams({ q: address, format: 'jsonv2', limit: String(limit), countrycodes: process.env.GEOCODE_COUNTRY || 'br' });
  const res = await fetchImpl(`${base}/search?${params}`, {
    headers: { 'User-Agent': 'RotaFacil/0.1 (roteirizador de entregas)', 'Accept-Language': 'pt-BR' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return [];
  const hits = await res.json();
  return hits.map((h) => ({ lat: parseFloat(h.lat), lng: parseFloat(h.lon), address: h.display_name }));
}

async function geocode(address, opts = {}) {
  const [hit] = await searchAddress(address, { ...opts, limit: 1 });
  return hit || null;
}

/**
 * Converte a entrada (mensagem, link ou endereço) em coordenadas.
 * Retorna { lat, lng, method, address? } ou { error }.
 */
async function resolveLocation(input, opts = {}) {
  const text = String(input || '').trim();
  if (!text) return { error: 'Entrada vazia' };

  const direct = extractCoords(text);
  if (direct) return { ...direct, method: 'coordenadas' };

  const short = text.match(SHORT_LINK);
  if (short) {
    try {
      const finalUrl = await resolveShortLink(short[0], opts);
      const c = extractCoords(finalUrl);
      if (c) return { ...c, method: 'link-curto' };
      // link de lugar sem coordenadas: tenta o nome do lugar contido na URL
      const place = finalUrl.match(/\/place\/([^/@?]+)/) || finalUrl.match(/[?&]q=([^&]+)/);
      if (place) {
        const name = decodeURIComponent(place[1].replace(/\+/g, ' '));
        const g = await geocode(name, opts);
        if (g) return { ...g, method: 'link-geocodificado' };
      }
      return { error: 'Não consegui ler as coordenadas desse link. Peça ao cliente para enviar a localização fixa (📎 → Localização).' };
    } catch (e) {
      return { error: `Falha ao abrir o link curto: ${e.message}` };
    }
  }

  if (ANY_URL.test(text) && !text.replace(ANY_URL, '').trim()) {
    return { error: 'Link sem coordenadas reconhecíveis.' };
  }

  try {
    const g = await geocode(text.replace(ANY_URL, '').trim(), opts);
    if (g) return { ...g, method: 'endereco' };
  } catch (e) {
    return { error: `Falha na geocodificação: ${e.message}` };
  }
  return { error: 'Endereço não encontrado. Confirme o ponto no mapa.' };
}

/**
 * Quebra um texto colado (várias mensagens do WhatsApp) em entradas individuais.
 * Cada linha com localização vira uma entrega; o texto antes do link vira o nome.
 * Também entende o formato de "exportar conversa": "21/11/2026 10:02 - Maria: localização: https://..."
 */
/** Quantidade máxima de entregas para o mesmo destinatário numa linha. */
const MAX_QUANTITY = 99;
// "Maria - 3", "Maria - 3x", "Maria - 3 entregas": nome, separador e quantidade no fim
const NAME_QTY = /^(.*?)\s*[-–|]\s*(\d{1,2})\s*(?:x|un\.?|unid\.?|entregas?)?$/i;

/** Quantidade de entregas válida (1 a 99); vazio ou inválido vale 1. */
function parseQuantity(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_QUANTITY ? n : 1;
}

/**
 * Separa o texto colado em itens, um por linha: { name, input, quantity }.
 * Formato: <nome> - <quantidade> <link ou coordenadas>. Sem quantidade, vale 1.
 * Ex.: "Maria - 3 https://maps.app.goo.gl/…" = 3 entregas para a Maria no mesmo local.
 * Também aceita "Maria Souza - 2" (cliente já cadastrado, usa o local salvo).
 */
function splitBulk(text) {
  const items = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    let name = '';
    let quantity = 1;
    const exp = line.match(/^\[?\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?::\d{2})?\]?\s*-?\s*([^:]+):\s*(.*)$/);
    if (exp) { name = exp[1].trim(); line = exp[2].trim(); }
    line = line.replace(/^(localiza[cç][aã]o|location)\s*:\s*/i, '');
    let input = line;
    const url = line.match(ANY_URL);
    let coords = !url && line.match(BARE_COORDS);
    if (coords && !(coords[1].includes('.') && coords[2].includes('.'))) coords = null; // "Rua 12, 345" não é coordenada
    const cut = url ? url.index : coords ? coords.index + coords[0].indexOf(coords[1]) : -1;
    if (cut >= 0) {
      let before = line.slice(0, cut).replace(/[-–:|]+\s*$/, '').trim();
      const q = before.match(NAME_QTY);
      if (q) { quantity = parseQuantity(q[2]); before = q[1].trim(); }
      else if (/^\d{1,2}$/.test(before) && name) { quantity = parseQuantity(before); before = ''; } // "João Silva: 3 link"
      if (!name && before) name = before;
      if (cut > 0) input = line.slice(cut).trim();
    } else {
      const q = line.match(NAME_QTY);
      if (q && q[1].trim()) {
        // "Maria Souza - 2": cliente conhecido pelo nome, com a quantidade
        quantity = parseQuantity(q[2]);
        input = q[1].trim();
      } else if (!name) {
        // "Nome - endereço" (sem link): separa no primeiro " - "
        const m = line.match(/^(.{2,60}?)\s+[-–|]\s+(.+)$/);
        if (m) { name = m[1].trim(); input = m[2].trim(); }
      }
    }
    items.push({ name, input, quantity });
  }
  return items;
}

module.exports = { extractCoords, resolveLocation, resolveShortLink, geocode, searchAddress, splitBulk, parseQuantity, MAX_QUANTITY };
