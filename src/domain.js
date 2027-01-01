'use strict';
/**
 * Regras de negócio sobre o banco: fuso horário, eventos, clientes recorrentes,
 * consultas de leitura e retenção de dados (LGPD).
 */

// ---------- fuso horário ----------
function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
/** Dia de hoje (YYYY-MM-DD) no fuso da organização. */
const todayIn = (tz, at = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
/** Hora local HH:MM de um instante, no fuso da organização. */
const hhmmIn = (instant, tz) => (instant
  ? new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(instant))
  : null);

// ---------- eventos ----------
/**
 * Registra um acontecimento. Não coloque dados pessoais em `data` (nomes,
 * telefones, endereços): eventos são guardados para estatística.
 */
function logEvent(q, { orgId, type, actor = 'usuario', userId = null, driverId = null, deliveryId = null, routeId = null, lat = null, lng = null, data = {} }) {
  return q.query(
    `INSERT INTO events (org_id, type, actor_type, user_id, driver_id, delivery_id, route_id, lat, lng, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [orgId, type, actor, userId, driverId, deliveryId, routeId, lat, lng, JSON.stringify(data)],
  );
}

// ---------- clientes ----------
function phoneDigits(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = '55' + d; // número brasileiro sem DDI
  return d.length >= 12 ? d : null;
}

/**
 * Acha o cliente recorrente ou cria um novo. Ordem de busca:
 *  1. customerId: o operador escolheu o cliente na busca;
 *  2. telefone: chave única por empresa (55 + DDD + número);
 *  3. nome, sem telefone: só reaproveita se houver exatamente um cliente com
 *     esse nome (sem acento/maiúsculas). Com dois "Maria", cria um novo, para
 *     não misturar os locais de pessoas diferentes.
 * Devolve a linha do cliente com is_new e matched_by ('id' | 'telefone' | 'nome' | null).
 */
async function findOrCreateCustomer(q, orgId, { name, phone, customerId = null }) {
  const digits = phoneDigits(phone);
  if (customerId) {
    const c = await q.one(
      'SELECT * FROM customers WHERE id = $1 AND org_id = $2 AND anonymized_at IS NULL FOR UPDATE', [customerId, orgId]);
    if (c) {
      // telefone novo que já é de outro cliente: o telefone manda (é a chave única)
      if (digits && digits !== c.phone_digits) {
        const owner = await q.one('SELECT id FROM customers WHERE org_id = $1 AND phone_digits = $2', [orgId, digits]);
        if (owner) return findOrCreateCustomer(q, orgId, { name, phone });
      }
      const row = await q.one(
        `UPDATE customers SET name = COALESCE($2, name),
           phone = CASE WHEN $4::text IS NULL THEN phone ELSE $3 END, phone_digits = COALESCE($4, phone_digits)
         WHERE id = $1 RETURNING *`,
        [c.id, name || null, phone || null, digits],
      );
      return { ...row, is_new: false, matched_by: 'id' };
    }
  }
  if (digits) {
    const row = await q.one(
      `INSERT INTO customers (org_id, name, phone, phone_digits) VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, phone_digits) WHERE phone_digits IS NOT NULL
       DO UPDATE SET name = COALESCE(EXCLUDED.name, customers.name), phone = EXCLUDED.phone, anonymized_at = NULL
       RETURNING *, (xmax = 0) AS is_new`,
      [orgId, name || null, phone, digits],
    );
    return { ...row, matched_by: row.is_new ? null : 'telefone' };
  }
  if (name) {
    const same = await q.many(
      `SELECT * FROM customers WHERE org_id = $1 AND anonymized_at IS NULL AND name_key = rf_name_key($2) LIMIT 2`,
      [orgId, name],
    );
    if (same.length === 1) return { ...same[0], is_new: false, matched_by: 'nome' };
  }
  const row = await q.one(
    'INSERT INTO customers (org_id, name, phone) VALUES ($1, $2, $3) RETURNING *',
    [orgId, name || null, phone || null],
  );
  return { ...row, is_new: true, matched_by: null };
}

/**
 * Busca para o operador escolher o cliente: por nome (parte do nome, sem
 * acento) ou por telefone (4+ dígitos). Traz o local que será usado na
 * próxima entrega, para não precisar pedir de novo.
 */
function searchCustomers(q, orgId, text, limit = 10) {
  const t = String(text || '').trim().slice(0, 100) || null;
  const digits = String(t || '').replace(/\D/g, '');
  return q.many(
    `SELECT c.id, c.name, c.phone, c.created_at, c.registered_at,
            (SELECT count(*) FROM deliveries d WHERE d.customer_id = c.id) AS deliveries,
            (SELECT max(date) FROM deliveries d WHERE d.customer_id = c.id) AS last_date,
            p.lat, p.lng, p.address, p.reference, p.verified_by, p.last_used_at AS place_used_at
     FROM customers c
     LEFT JOIN LATERAL (SELECT * FROM customer_places cp WHERE cp.customer_id = c.id
                        ORDER BY verified_at DESC NULLS LAST, last_used_at DESC LIMIT 1) p ON true
     WHERE c.org_id = $1 AND c.anonymized_at IS NULL
       AND ($2::text IS NULL OR c.name_key LIKE '%' || rf_name_key($2) || '%'
            OR ($3 <> '' AND c.phone_digits LIKE '%' || $3 || '%'))
     ORDER BY ($3 <> '' AND c.phone_digits LIKE '%' || $3) DESC, (c.name_key = rf_name_key($2)) DESC NULLS LAST,
              COALESCE((SELECT max(date) FROM deliveries d WHERE d.customer_id = c.id), c.created_at::date) DESC, c.created_at DESC
     LIMIT $4`,
    [orgId, t, digits.length >= 4 ? digits : '', limit],
  );
}

/**
 * Local a usar na próxima entrega: o verificado mais recentemente (confirmado
 * pelo cliente ou corrigido pelo operador); sem nenhum verificado, o último usado.
 */
function lastPlace(q, customerId) {
  return q.one(
    `SELECT * FROM customer_places WHERE customer_id = $1
     ORDER BY verified_at DESC NULLS LAST, last_used_at DESC LIMIT 1`,
    [customerId],
  );
}

/**
 * Guarda o local para a próxima entrega; pontos a menos de ~30 m contam como o mesmo lugar.
 * verifiedBy: 'cliente' (ele marcou no link) ou 'operador' (correção do pino).
 */
async function savePlace(q, orgId, customerId, { lat, lng, address = null, reference = null, confirmed = false, verifiedBy = null }) {
  const near = await q.one(
    `SELECT id FROM customer_places WHERE customer_id = $1 AND abs(lat - $2) < 0.0003 AND abs(lng - $3) < 0.0003
     ORDER BY last_used_at DESC LIMIT 1`,
    [customerId, lat, lng],
  );
  if (near) {
    await q.query(
      `UPDATE customer_places SET lat = $2, lng = $3, address = COALESCE($4, address), reference = COALESCE($5, reference),
       confirmed_by_customer = confirmed_by_customer OR $6, last_used_at = now(),
       verified_at = CASE WHEN $7::text IS NULL THEN verified_at ELSE now() END,
       verified_by = COALESCE($7, verified_by)
       WHERE id = $1`,
      [near.id, lat, lng, address, reference, confirmed, verifiedBy],
    );
  } else {
    await q.query(
      `INSERT INTO customer_places (org_id, customer_id, lat, lng, address, reference, confirmed_by_customer, verified_at, verified_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $8::text IS NULL THEN NULL ELSE now() END, $8)`,
      [orgId, customerId, lat, lng, address, reference, confirmed, verifiedBy],
    );
  }
}

/** LGPD: apaga os dados pessoais de um cliente, mantendo números agregados. */
async function anonymizeCustomer(q, orgId, customerId) {
  const c = await q.one('SELECT id FROM customers WHERE id = $1 AND org_id = $2', [customerId, orgId]);
  if (!c) return false;
  await q.query(
    `UPDATE customers SET name = NULL, phone = NULL, phone_digits = NULL, anonymized_at = now() WHERE id = $1`, [customerId]);
  await q.query('DELETE FROM customer_places WHERE customer_id = $1', [customerId]);
  await q.query('DELETE FROM customer_signups WHERE customer_id = $1', [customerId]);
  await q.query(
    `UPDATE deliveries SET lat = NULL, lng = NULL, address = NULL, reference = NULL, raw_input = NULL, notes = NULL, public_token = NULL
     WHERE customer_id = $1`, [customerId]);
  await q.query(
    `UPDATE events SET lat = NULL, lng = NULL WHERE delivery_id IN (SELECT id FROM deliveries WHERE customer_id = $1)`, [customerId]);
  return true;
}

// ---------- leituras ----------
const DELIVERY_SELECT = `
  SELECT d.id, d.date, d.customer_id, c.name AS customer_name, c.phone, d.driver_id,
         d.lat, d.lng, d.address, d.reference, d.location_source, d.raw_input, d.source, d.notes, d.quantity,
         d.status, d.completed_at, d.public_token, d.customer_confirmed_at, d.created_at,
         cs.route_id, cs.seq AS stop_order, cs.eta AS eta_at
  FROM deliveries d
  JOIN customers c ON c.id = d.customer_id
  LEFT JOIN current_stops cs ON cs.delivery_id = d.id`;

const shapeDelivery = (tz) => (r) => ({ ...r, eta: hhmmIn(r.eta_at, tz) });

async function listDeliveries(db, org, date) {
  const rows = await db.many(
    `${DELIVERY_SELECT} WHERE d.org_id = $1 AND d.date = $2
     ORDER BY d.driver_id IS NULL, d.driver_id, cs.seq IS NULL, cs.seq, d.id`,
    [org.id, date],
  );
  return rows.map(shapeDelivery(org.timezone));
}

/**
 * Histórico de entregas num período, com busca (nome, telefone, endereço ou
 * referência) e filtros de situação e entregador. Paginado; devolve também a
 * contagem por situação do recorte sem o filtro de situação, para os chips
 * mostrarem quanto há em cada uma.
 */
async function searchDeliveries(db, org, { from, to, q, status, driverId, limit = 50, offset = 0 }) {
  const t = String(q || '').trim().slice(0, 100) || null;
  const digits = String(t || '').replace(/\D/g, '');
  const params = [org.id, from, to, t, digits.length >= 4 ? digits : ''];
  let where = `d.org_id = $1 AND d.date BETWEEN $2 AND $3
    AND ($4::text IS NULL OR c.name_key LIKE '%' || rf_name_key($4) || '%'
         OR ($5 <> '' AND c.phone_digits LIKE '%' || $5 || '%')
         OR d.address ILIKE '%' || $4 || '%' OR d.reference ILIKE '%' || $4 || '%')`;
  if (driverId === 'none') where += ' AND d.driver_id IS NULL';
  else if (driverId) { params.push(driverId); where += ` AND d.driver_id = $${params.length}`; }

  const counts = await db.one(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE d.status = 'pendente')::int AS pendente,
            count(*) FILTER (WHERE d.status = 'entregue')::int AS entregue,
            count(*) FILTER (WHERE d.status = 'falhou')::int AS falhou
     FROM deliveries d JOIN customers c ON c.id = d.customer_id WHERE ${where}`,
    params,
  );
  const p2 = [...params];
  let w2 = where;
  if (status) { p2.push(status); w2 += ` AND d.status = $${p2.length}`; }
  p2.push(limit, offset);
  const rows = await db.many(
    `SELECT x.*, dr.name AS driver_name FROM (${DELIVERY_SELECT} WHERE ${w2}) x
     LEFT JOIN drivers dr ON dr.id = x.driver_id
     ORDER BY x.date DESC, x.driver_id IS NULL, dr.name, x.driver_id, x.stop_order IS NULL, x.stop_order, x.id DESC
     LIMIT $${p2.length - 1} OFFSET $${p2.length}`,
    p2,
  );
  return { total: status ? counts[status] : counts.total, counts, deliveries: rows.map(shapeDelivery(org.timezone)) };
}

async function getDelivery(q, org, id) {
  const r = await q.one(`${DELIVERY_SELECT} WHERE d.org_id = $1 AND d.id = $2`, [org.id, id]);
  return r && shapeDelivery(org.timezone)(r);
}

/** Posição de partida considerada "atual" (mais antiga que isso é ignorada). */
const POSITION_MAX_AGE_HOURS = 16;

function listDrivers(db, orgId) {
  return db.many(
    `SELECT dr.id, dr.name, dr.phone, p.lat AS start_lat, p.lng AS start_lng, p.label AS start_address,
            p.source AS start_source, p.recorded_at AS start_updated_at,
            (p.recorded_at < now() - make_interval(hours => ${POSITION_MAX_AGE_HOURS})) AS start_stale
     FROM drivers dr
     LEFT JOIN LATERAL (SELECT * FROM driver_positions WHERE driver_id = dr.id ORDER BY recorded_at DESC LIMIT 1) p ON true
     WHERE dr.org_id = $1 AND dr.archived_at IS NULL
     ORDER BY dr.name, dr.id`,
    [orgId],
  );
}

async function listRoutes(db, orgId, date) {
  const rows = await db.many(
    `SELECT r.id, r.driver_id, r.date, r.token, dr.name AS driver_name, dr.phone AS driver_phone,
            p.version, p.distance_m, p.duration_s, p.geometry, p.engine, p.matrix_source,
            p.start_lat, p.start_lng, p.created_at AS planned_at,
            (SELECT count(*) FROM current_stops cs WHERE cs.route_id = r.id) AS stops,
            (SELECT count(*) FROM current_stops cs JOIN deliveries d ON d.id = cs.delivery_id
              WHERE cs.route_id = r.id AND d.status <> 'pendente') AS done
     FROM routes r
     JOIN drivers dr ON dr.id = r.driver_id
     JOIN route_plans p ON p.id = r.current_plan_id
     WHERE r.org_id = $1 AND r.date = $2
     ORDER BY dr.name, dr.id`,
    [orgId, date],
  );
  return rows.filter((r) => r.stops > 0);
}

// ---------- retenção (LGPD) ----------
/**
 * Apaga dados pessoais mais antigos que o prazo de retenção de cada organização.
 * Mantém o que é estatística (status, datas, km), sem ligar a uma pessoa.
 */
async function purgeExpired(db) {
  const cutoff = `((now() AT TIME ZONE o.timezone)::date - o.retention_days)`;
  const age = `make_interval(days => o.retention_days)`;
  const out = {};
  out.deliveries = (await db.query(
    `UPDATE deliveries d SET lat = NULL, lng = NULL, address = NULL, reference = NULL, raw_input = NULL, notes = NULL, public_token = NULL
     FROM organizations o WHERE o.id = d.org_id AND d.date < ${cutoff}
     AND (d.lat IS NOT NULL OR d.address IS NOT NULL OR d.reference IS NOT NULL OR d.raw_input IS NOT NULL
          OR d.notes IS NOT NULL OR d.public_token IS NOT NULL)`)).rowCount;
  out.routePlans = (await db.query(
    `UPDATE route_plans p SET geometry = NULL, start_lat = NULL, start_lng = NULL
     FROM routes r JOIN organizations o ON o.id = r.org_id
     WHERE p.route_id = r.id AND r.date < ${cutoff} AND (p.geometry IS NOT NULL OR p.start_lat IS NOT NULL)`)).rowCount;
  out.driverPositions = (await db.query(
    `DELETE FROM driver_positions dp USING organizations o
     WHERE o.id = dp.org_id AND dp.recorded_at < now() - ${age}`)).rowCount;
  out.events = (await db.query(
    `UPDATE events e SET lat = NULL, lng = NULL FROM organizations o
     WHERE o.id = e.org_id AND e.at < now() - ${age} AND e.lat IS NOT NULL`)).rowCount;
  out.customers = (await db.query(
    `UPDATE customers c SET name = NULL, phone = NULL, phone_digits = NULL, anonymized_at = now()
     FROM organizations o
     WHERE o.id = c.org_id AND c.anonymized_at IS NULL AND c.created_at < now() - ${age}
     AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.customer_id = c.id AND d.date >= ${cutoff})`)).rowCount;
  await db.query(
    `DELETE FROM customer_places cp USING customers c WHERE cp.customer_id = c.id AND c.anonymized_at IS NOT NULL`);
  // pedidos de atualização que ninguém conferiu em 90 dias
  await db.query(
    `DELETE FROM customer_signups s USING customers c
     WHERE s.customer_id = c.id AND (c.anonymized_at IS NOT NULL OR s.created_at < now() - interval '90 days')`);
  out.sessions = (await db.query('DELETE FROM sessions WHERE expires_at < now()')).rowCount;
  return out;
}

/**
 * Passos do guia de primeiros passos, calculados pelos dados da conta (alias "o"
 * para organizations). Usado pelo guia no Início e pelo funil do painel admin.
 */
const ONBOARDING_SQL = `o.depot_lat IS NOT NULL AS base,
  EXISTS (SELECT 1 FROM drivers WHERE org_id = o.id) AS drivers,
  EXISTS (SELECT 1 FROM deliveries WHERE org_id = o.id) AS deliveries,
  EXISTS (SELECT 1 FROM routes WHERE org_id = o.id AND current_plan_id IS NOT NULL) AS route,
  EXISTS (SELECT 1 FROM events WHERE org_id = o.id AND actor_type = 'entregador') AS driver_used,
  (SELECT count(*) FROM users WHERE org_id = o.id) > 1 AS team,
  o.whatsapp_phone_number_id IS NOT NULL AS whatsapp`;
const ONBOARDING_REQUIRED = ['base', 'drivers', 'deliveries', 'route', 'driver_used'];
const ONBOARDING_OPTIONAL = ['team', 'whatsapp'];

module.exports = {
  ONBOARDING_SQL, ONBOARDING_REQUIRED, ONBOARDING_OPTIONAL,
  isValidTimeZone, todayIn, hhmmIn,
  logEvent,
  phoneDigits, findOrCreateCustomer, searchCustomers, lastPlace, savePlace, anonymizeCustomer,
  listDeliveries, searchDeliveries, getDelivery, listDrivers, listRoutes, POSITION_MAX_AGE_HOURS,
  purgeExpired,
};
