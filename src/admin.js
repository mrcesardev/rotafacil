'use strict';
/**
 * Painel de administração do SaaS (dono do RotaFácil, não das empresas).
 * Acesso: e-mails listados em ADMIN_EMAILS (separados por vírgula).
 */
const D = require('./domain');
const billing = require('./billing');

const ADMIN_TZ = () => process.env.ADMIN_TZ || 'America/Sao_Paulo';

function isAdmin(user) {
  const list = String(process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return !!user && list.includes(String(user.email).toLowerCase());
}

const requireAdmin = (req, res, next) => (isAdmin(req.user) ? next() : res.status(403).json({ error: 'Acesso restrito à administração do RotaFácil.' }));

// última atividade de cada conta: uso do painel ou ação registrada (inclui o entregador)
const ACTIVITY = `(SELECT org_id, at FROM usage_events UNION ALL SELECT org_id, at FROM events WHERE actor_type IN ('usuario', 'entregador'))`;

async function overview(db, days) {
  const tz = ADMIN_TZ();
  const since = `now() - make_interval(days => ${days})`;
  const totals = await db.one(
    `SELECT (SELECT count(*)::int FROM organizations) AS accounts,
            (SELECT count(*)::int FROM organizations WHERE created_at >= ${since}) AS new_accounts,
            (SELECT count(DISTINCT org_id)::int FROM ${ACTIVITY} a WHERE at >= now() - interval '7 days') AS active_7d,
            (SELECT count(DISTINCT org_id)::int FROM ${ACTIVITY} a WHERE at >= ${since}) AS active_period,
            (SELECT count(*)::int FROM deliveries WHERE created_at >= ${since}) AS deliveries,
            (SELECT count(*)::int FROM app_errors WHERE resolved_at IS NULL) AS open_errors,
            (SELECT COALESCE(sum(count), 0)::int FROM app_errors WHERE last_at >= ${since}) AS error_hits,
            (SELECT count(*)::int FROM feedback WHERE read_at IS NULL) AS unread_feedback`,
  );
  // receita mensal recorrente: assinaturas em dia ou com atraso dentro da carência
  const P = billing.plans();
  const subs = await db.many(`SELECT plan, subscription_status, count(*)::int AS n FROM organizations
    WHERE NOT billing_exempt AND plan IS NOT NULL GROUP BY 1, 2`);
  totals.mrr = subs.filter((x) => ['active', 'overdue'].includes(x.subscription_status)).reduce((a, x) => a + P[x.plan].price * x.n, 0);
  totals.paying = subs.filter((x) => x.subscription_status === 'active').reduce((a, x) => a + x.n, 0);
  const daily = await db.many(
    `WITH d AS (SELECT generate_series(((now() AT TIME ZONE $1)::date - ($2::int - 1)), (now() AT TIME ZONE $1)::date, interval '1 day')::date AS day)
     SELECT to_char(d.day, 'YYYY-MM-DD') AS date,
            (SELECT count(DISTINCT org_id)::int FROM ${ACTIVITY} a WHERE (a.at AT TIME ZONE $1)::date = d.day) AS active,
            (SELECT count(*)::int FROM organizations o WHERE (o.created_at AT TIME ZONE $1)::date = d.day) AS signups,
            (SELECT count(*)::int FROM deliveries x WHERE (x.created_at AT TIME ZONE $1)::date = d.day) AS deliveries,
            (SELECT count(*)::int FROM usage_events u WHERE (u.at AT TIME ZONE $1)::date = d.day AND kind = 'page') AS views
     FROM d ORDER BY d.day`,
    [tz, days],
  );
  // funil de ativação das contas criadas no período (mesmos passos do guia)
  const cohort = await db.many(`SELECT ${D.ONBOARDING_SQL} FROM organizations o WHERE o.created_at >= ${since}`);
  const funnel = [{ key: 'signup', count: cohort.length },
    ...D.ONBOARDING_REQUIRED.map((key, i) => ({
      key, count: cohort.filter((r) => D.ONBOARDING_REQUIRED.slice(0, i + 1).every((k) => r[k])).length,
    }))];
  const usage = await db.many(
    `SELECT kind, name, count(*)::int AS hits, count(DISTINCT org_id)::int AS accounts
     FROM usage_events WHERE at >= ${since} GROUP BY kind, name ORDER BY hits DESC LIMIT 40`,
  );
  return { days, tz, totals, daily, funnel, pages: usage.filter((u) => u.kind === 'page'), actions: usage.filter((u) => u.kind === 'action') };
}

async function accounts(db) {
  const rows = await db.many(
    `SELECT o.id, o.name, o.created_at, o.timezone, o.trial_ends_at, o.plan, o.subscription_status, o.paid_until, o.billing_exempt,
            ${D.ONBOARDING_SQL},
            (SELECT email FROM users WHERE org_id = o.id AND role = 'dono' ORDER BY id LIMIT 1) AS owner_email,
            (SELECT count(*)::int FROM users WHERE org_id = o.id) AS users,
            (SELECT count(*)::int FROM drivers WHERE org_id = o.id AND archived_at IS NULL) AS drivers_active,
            (SELECT count(*)::int FROM deliveries WHERE org_id = o.id) AS deliveries_total,
            (SELECT count(*)::int FROM deliveries WHERE org_id = o.id AND created_at >= now() - interval '30 days') AS deliveries_30d,
            (SELECT max(at) FROM ${ACTIVITY} a WHERE a.org_id = o.id) AS last_activity,
            (SELECT count(*)::int FROM app_error_orgs eo JOIN app_errors e ON e.id = eo.error_id
              WHERE eo.org_id = o.id AND e.resolved_at IS NULL) AS open_errors
     FROM organizations o ORDER BY o.created_at DESC LIMIT 1000`,
  );
  const now = Date.now();
  return rows.map((r) => {
    const steps = D.ONBOARDING_REQUIRED.filter((k) => r[k]).length;
    const idle = r.last_activity ? (now - new Date(r.last_activity)) / 86400000 : Infinity;
    const age = (now - new Date(r.created_at)) / 86400000;
    const status = idle <= 7 ? (steps < D.ONBOARDING_REQUIRED.length ? 'configurando' : 'ativa')
      : !r.last_activity ? 'sem_uso' : age < 7 ? 'configurando' : 'parada';
    const b = billing.billingState(r);
    const out = {
      id: r.id, name: r.name, created_at: r.created_at, owner_email: r.owner_email, users: r.users, drivers_active: r.drivers_active,
      deliveries_total: r.deliveries_total, deliveries_30d: r.deliveries_30d, last_activity: r.last_activity, open_errors: r.open_errors,
      steps, steps_total: D.ONBOARDING_REQUIRED.length, status,
      billing: { state: b.state, plan: r.plan, until: b.until, trial_days_left: b.trial_days_left, exempt: r.billing_exempt },
    };
    return out;
  });
}

function register(app, db, { wrap, requireAuth }) {
  const days = (req) => ([7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30);

  app.get('/api/admin/overview', requireAuth, requireAdmin, wrap(async (req, res) => {
    res.json(await overview(db, days(req)));
  }));

  app.get('/api/admin/accounts', requireAuth, requireAdmin, wrap(async (req, res) => {
    res.json(await accounts(db));
  }));

  // ajustes manuais de cobrança: estender o teste ou isentar (parceiros, contas de demonstração)
  app.put('/api/admin/accounts/:id/billing', requireAuth, requireAdmin, wrap(async (req, res) => {
    const id = Number(req.params.id) || 0;
    const b = req.body || {};
    const days = Number(b.extend_trial_days);
    if (Number.isInteger(days) && days >= 1 && days <= 90) {
      await db.query(`UPDATE organizations SET trial_ends_at = GREATEST(trial_ends_at, now()) + make_interval(days => $2) WHERE id = $1`, [id, days]);
    }
    if (typeof b.exempt === 'boolean') await db.query('UPDATE organizations SET billing_exempt = $2 WHERE id = $1', [id, b.exempt]);
    const org = await db.one('SELECT * FROM organizations WHERE id = $1', [id]);
    if (!org) return res.status(404).json({ error: 'Conta não encontrada.' });
    res.json(billing.billingState(org));
  }));

  app.get('/api/admin/errors', requireAuth, requireAdmin, wrap(async (req, res) => {
    const resolved = req.query.status === 'resolved';
    res.json(await db.many(
      `SELECT e.id, e.source, e.message, e.stack, e.path, e.method, e.count, e.first_at, e.last_at, e.resolved_at, e.user_agent,
              (SELECT count(*)::int FROM app_error_orgs eo WHERE eo.error_id = e.id) AS accounts,
              o.name AS last_org_name
       FROM app_errors e LEFT JOIN organizations o ON o.id = e.last_org_id
       WHERE (e.resolved_at IS NOT NULL) = $1
       ORDER BY e.last_at DESC LIMIT 200`,
      [resolved],
    ));
  }));

  app.put('/api/admin/errors/:id', requireAuth, requireAdmin, wrap(async (req, res) => {
    const r = await db.query('UPDATE app_errors SET resolved_at = CASE WHEN $2 THEN now() END WHERE id = $1',
      [Number(req.params.id) || 0, req.body?.resolved === true]);
    res.status(r.rowCount ? 200 : 404).json({ ok: !!r.rowCount });
  }));

  app.get('/api/admin/feedback', requireAuth, requireAdmin, wrap(async (req, res) => {
    res.json(await db.many(
      `SELECT f.id, f.at, f.kind, f.message, f.page, f.read_at, o.name AS org_name, u.name AS user_name, u.email AS user_email
       FROM feedback f JOIN organizations o ON o.id = f.org_id LEFT JOIN users u ON u.id = f.user_id
       ORDER BY f.read_at IS NULL DESC, f.at DESC LIMIT 300`,
    ));
  }));

  app.put('/api/admin/feedback/:id', requireAuth, requireAdmin, wrap(async (req, res) => {
    const r = await db.query('UPDATE feedback SET read_at = CASE WHEN $2 THEN now() END WHERE id = $1',
      [Number(req.params.id) || 0, req.body?.read === true]);
    res.status(r.rowCount ? 200 : 404).json({ ok: !!r.rowCount });
  }));
}

module.exports = { isAdmin, requireAdmin, register };
