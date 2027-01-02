'use strict';
/**
 * Cadastro de clientes pela página pública da empresa (/<slug>/cadastro), sem login:
 * nome, telefone e localização.
 *
 * Telefone novo vira cliente na hora, com o local salvo para a próxima entrega.
 * Telefone que já é de um cliente NÃO altera nada: a página é aberta, e qualquer
 * pessoa que soubesse o número poderia desviar as entregas dele. O pedido fica
 * para a empresa conferir em Clientes. A resposta é igual nos dois casos, para
 * não revelar quem é cliente da empresa.
 */
const { searchAddress } = require('./location');
const { rateLimit } = require('./recipient');
const billing = require('./billing');
const D = require('./domain');

/** Versão do texto de consentimento mostrado na página (guardada com o aceite). */
const CONSENT_VERSION = 'cadastro-2027-01-v1';
/** Cadastros novos por empresa em 24 h: segura robôs que trocam de IP. */
const maxPerDay = () => Number(process.env.SIGNUP_MAX_PER_DAY || 500);

const clean = (v, max) => (v == null ? null : String(v).trim().slice(0, max) || null);

function register(app, db, { wrap, requireAuth, requireActive }) {
  const readLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 120 });
  const writeLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 20 });
  const searchLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 30 });

  // empresa desligou a página, foi excluída ou está bloqueada: some, sem dizer o motivo
  const bySlug = async (slug) => {
    const org = await db.one(
      'SELECT * FROM organizations WHERE slug = $1 AND signup_enabled AND deleted_at IS NULL', [String(slug).toLowerCase()]);
    return org && billing.billingState(org).can_operate ? org : null;
  };
  const notFound = (res) => res.status(404).json({ error: 'Página de cadastro não encontrada ou indisponível.' });

  app.get('/api/cadastro/:slug', readLimit, wrap(async (req, res) => {
    const org = await bySlug(req.params.slug);
    if (!org) return notFound(res);
    res.json({
      company_name: org.name,
      // região da empresa, arredondada (~1 km) para não expor o endereço exato
      map_center: org.depot_lat != null ? { lat: Math.round(org.depot_lat * 100) / 100, lng: Math.round(org.depot_lng * 100) / 100 } : null,
    });
  }));

  app.get('/api/cadastro/:slug/search', searchLimit, wrap(async (req, res) => {
    if (!(await bySlug(req.params.slug))) return notFound(res);
    const q = clean(req.query.q, 200);
    if (!q || q.length < 4) return res.json([]);
    res.json(await searchAddress(q, { limit: 5 }).catch(() => []));
  }));

  app.post('/api/cadastro/:slug', writeLimit, wrap(async (req, res) => {
    const org = await bySlug(req.params.slug);
    if (!org) return notFound(res);
    const b = req.body || {};
    const fail = (error) => res.status(400).json({ error });
    if (b.website) return res.status(201).json({ ok: true }); // campo invisível: só robô preenche

    const name = clean(b.name, 120);
    const phone = clean(b.phone, 30);
    const digits = D.phoneDigits(phone);
    const lat = Number(b.lat);
    const lng = Number(b.lng);
    const reference = clean(b.reference, 300);
    if (!name) return fail('Informe seu nome.');
    if (!digits || digits.length > 15) return fail('Informe seu WhatsApp com DDD.');
    if (b.lat == null || b.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return fail('Marque no mapa onde você recebe.');
    }
    if (b.consent !== true) return fail('É preciso aceitar o uso dos dados.');

    const { n } = await db.one(
      `SELECT count(*)::int AS n FROM customers WHERE org_id = $1 AND registered_at > now() - interval '24 hours'`, [org.id]);
    if (n >= maxPerDay()) return res.status(429).json({ error: 'Muitos cadastros hoje. Tente de novo mais tarde.' });

    await db.tx(async (q) => {
      const created = await q.one(
        `INSERT INTO customers (org_id, name, phone, phone_digits, registered_at, consent_at, consent_version)
         VALUES ($1, $2, $3, $4, now(), now(), $5)
         ON CONFLICT (org_id, phone_digits) WHERE phone_digits IS NOT NULL DO NOTHING RETURNING id`,
        [org.id, name, phone, digits, CONSENT_VERSION],
      );
      if (created) {
        await D.savePlace(q, org.id, created.id, { lat, lng, address: 'Marcado pelo cliente', reference, confirmed: true, verifiedBy: 'cliente' });
      } else {
        await q.query(
          `INSERT INTO customer_signups (org_id, customer_id, name, lat, lng, reference, consent_version)
           SELECT $1, id, $3, $4, $5, $6, $7 FROM customers WHERE org_id = $1 AND phone_digits = $2
           ON CONFLICT (customer_id) DO UPDATE SET name = EXCLUDED.name, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
             reference = EXCLUDED.reference, consent_version = EXCLUDED.consent_version, created_at = now()`,
          [org.id, digits, name, lat, lng, reference, CONSENT_VERSION],
        );
      }
      await D.logEvent(q, { orgId: org.id, type: created ? 'customer.registered' : 'customer.signup_pending', actor: 'cliente' });
    });
    res.status(201).json({ ok: true });
  }));

  // ---------- conferência pela empresa ----------
  app.get('/api/customer-signups', requireAuth, wrap(async (req, res) => {
    res.json(await db.many(
      `SELECT s.id, s.name, s.lat, s.lng, s.reference, s.created_at,
              c.name AS current_name, c.phone, p.lat AS current_lat, p.lng AS current_lng, p.reference AS current_reference
       FROM customer_signups s JOIN customers c ON c.id = s.customer_id
       LEFT JOIN LATERAL (SELECT * FROM customer_places cp WHERE cp.customer_id = c.id
                          ORDER BY verified_at DESC NULLS LAST, last_used_at DESC LIMIT 1) p ON true
       WHERE s.org_id = $1 ORDER BY s.created_at LIMIT 100`,
      [req.org.id],
    ));
  }));

  const take = (q, req) => q.one('DELETE FROM customer_signups WHERE id = $1 AND org_id = $2 RETURNING *', [Number(req.params.id) || 0, req.org.id]);
  const gone = (res) => res.status(404).json({ error: 'Pedido não encontrado. Ele pode já ter sido conferido.' });
  const log = (q, req, type) => D.logEvent(q, { orgId: req.org.id, userId: req.user.id, type });

  app.post('/api/customer-signups/:id/accept', requireAuth, requireActive, wrap(async (req, res) => {
    const done = await db.tx(async (q) => {
      const s = await take(q, req);
      if (!s) return false;
      await q.query('UPDATE customers SET name = $2, consent_at = $3, consent_version = $4 WHERE id = $1',
        [s.customer_id, s.name, s.created_at, s.consent_version]);
      await D.savePlace(q, req.org.id, s.customer_id, {
        lat: s.lat, lng: s.lng, address: 'Marcado pelo cliente', reference: s.reference, confirmed: true, verifiedBy: 'cliente',
      });
      await log(q, req, 'customer.signup_accepted');
      return true;
    });
    return done ? res.json({ ok: true }) : gone(res);
  }));

  app.delete('/api/customer-signups/:id', requireAuth, wrap(async (req, res) => {
    const done = await db.tx(async (q) => {
      const s = await take(q, req);
      if (s) await log(q, req, 'customer.signup_rejected');
      return !!s;
    });
    return done ? res.json({ ok: true }) : gone(res);
  }));
}

module.exports = { register, CONSENT_VERSION };
