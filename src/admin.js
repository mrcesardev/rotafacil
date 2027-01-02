'use strict';
/**
 * Painel de administração do SaaS (dono do RotaFácil, não das empresas).
 * Acesso: e-mails listados em ADMIN_EMAILS (separados por vírgula).
 */
const D = require('./domain');
const billing = require('./billing');
const mailer = require('./mailer');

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
    `SELECT (SELECT count(*)::int FROM organizations WHERE deleted_at IS NULL) AS accounts,
            (SELECT count(*)::int FROM organizations WHERE created_at >= ${since} AND deleted_at IS NULL) AS new_accounts,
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
    WHERE NOT billing_exempt AND plan IS NOT NULL AND deleted_at IS NULL GROUP BY 1, 2`);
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
  const cohort = await db.many(`SELECT ${D.ONBOARDING_SQL} FROM organizations o WHERE o.created_at >= ${since} AND o.deleted_at IS NULL`);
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
     FROM organizations o WHERE o.deleted_at IS NULL ORDER BY o.created_at DESC LIMIT 1000`,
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

/**
 * Exclui um usuário e tudo que é dele, menos as informações financeiras.
 *  - Sessões, eventos, registros de uso e sugestões do usuário são apagados.
 *  - Se a empresa ainda tem outros usuários, ela continua; se ele era o único
 *    dono, o usuário mais antigo que sobrou vira dono.
 *  - Se era o último usuário, os dados operacionais da empresa também são apagados
 *    e a assinatura no Asaas é cancelada. A linha da empresa (plano, assinatura,
 *    ids do Asaas) e billing_events ficam como registro financeiro, com deleted_at.
 */
// colunas que nunca vão para o backup (senhas e links secretos)
const SECRET_COLS = "'password_hash', 'token', 'public_token', 'token_hash', 'asaas_customer_id', 'asaas_subscription_id'";
const rowsOf = (q, from, params) => q.many(`SELECT to_jsonb(t) - ARRAY[${SECRET_COLS}] AS r FROM ${from} ORDER BY t.id`, params).then((x) => x.map((y) => y.r));

/** Histórico do usuário (e, se a empresa vai ser apagada, de toda a empresa) em JSON. */
async function buildBackup(db, user, wipeOrg) {
  const u = [user.id];
  const o = [user.org_id];
  const out = {
    gerado_em: new Date().toISOString(),
    motivo: 'Exclusão do usuário pela administração do RotaFácil',
    escopo: wipeOrg ? 'usuario_e_empresa' : 'usuario',
    usuario: (await rowsOf(db, 'users t WHERE t.id = $1', u))[0],
    empresa: (await rowsOf(db, 'organizations t WHERE t.id = $1', o))[0],
  };
  if (!wipeOrg) {
    out.eventos = await rowsOf(db, 'events t WHERE t.user_id = $1', u);
    out.uso = await rowsOf(db, 'usage_events t WHERE t.user_id = $1', u);
    out.sugestoes = await rowsOf(db, 'feedback t WHERE t.user_id = $1', u);
    return out;
  }
  Object.assign(out, {
    usuarios: await rowsOf(db, 'users t WHERE t.org_id = $1', o),
    entregadores: await rowsOf(db, 'drivers t WHERE t.org_id = $1', o),
    posicoes_entregadores: await rowsOf(db, 'driver_positions t WHERE t.org_id = $1', o),
    clientes: await rowsOf(db, 'customers t WHERE t.org_id = $1', o),
    locais_clientes: await rowsOf(db, 'customer_places t WHERE t.org_id = $1', o),
    pedidos_cadastro: await rowsOf(db, 'customer_signups t WHERE t.org_id = $1', o),
    entregas: await rowsOf(db, 'deliveries t WHERE t.org_id = $1', o),
    rotas: await rowsOf(db, 'routes t WHERE t.org_id = $1', o),
    planos_rota: await rowsOf(db, 'route_plans t WHERE t.route_id IN (SELECT id FROM routes WHERE org_id = $1)', o),
    paradas_rota: (await db.many(
      `SELECT to_jsonb(t) AS r FROM route_stops t JOIN route_plans p ON p.id = t.plan_id JOIN routes r ON r.id = p.route_id
       WHERE r.org_id = $1 ORDER BY t.plan_id, t.seq`, o)).map((x) => x.r),
    eventos: await rowsOf(db, 'events t WHERE t.org_id = $1', o),
    uso: await rowsOf(db, 'usage_events t WHERE t.org_id = $1', o),
    sugestoes: await rowsOf(db, 'feedback t WHERE t.org_id = $1', o),
  });
  return out;
}

const csvCell = (v) => {
  const s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Planilha simples das entregas (abre no Excel em português: separador ;). */
async function deliveriesCsv(db, orgId) {
  const rows = await db.many(
    `SELECT d.date, c.name AS cliente, c.phone AS telefone, d.address AS endereco, d.reference AS referencia,
            d.status, dr.name AS entregador, d.completed_at AS concluida_em, d.notes AS observacoes, d.lat, d.lng
     FROM deliveries d JOIN customers c ON c.id = d.customer_id LEFT JOIN drivers dr ON dr.id = d.driver_id
     WHERE d.org_id = $1 ORDER BY d.date, d.id`, [orgId]);
  const cols = ['date', 'cliente', 'telefone', 'endereco', 'referencia', 'status', 'entregador', 'concluida_em', 'observacoes', 'lat', 'lng'];
  const fmt = (r) => cols.map((k) => csvCell(k === 'date' && r[k] instanceof Date ? r[k].toISOString().slice(0, 10) : r[k])).join(';');
  return `﻿${['data', ...cols.slice(1)].join(';')}\r\n${rows.map(fmt).join('\r\n')}\r\n`;
}

async function sendBackup(db, user, wipeOrg, adminEmail) {
  const data = await buildBackup(db, user, wipeOrg);
  const stamp = new Date().toISOString().slice(0, 10);
  const attachments = [{ filename: `rotafacil-backup-${stamp}.json`, content: JSON.stringify(data, null, 2), contentType: 'application/json' }];
  if (wipeOrg) attachments.push({ filename: `rotafacil-entregas-${stamp}.csv`, content: await deliveriesCsv(db, user.org_id), contentType: 'text/csv' });
  const empresa = data.empresa?.name || 'sua empresa';
  await mailer.send({
    to: user.email,
    bcc: adminEmail || undefined,
    subject: 'RotaFácil: backup do seu histórico',
    text: [
      `Olá, ${data.usuario?.name || ''}.`.trim(),
      '',
      wipeOrg
        ? `O seu acesso ao RotaFácil e os dados de ${empresa} foram excluídos. Em anexo está uma cópia de todo o histórico: entregas, clientes, entregadores, rotas e registros (JSON), e uma planilha das entregas (CSV, abre no Excel).`
        : `O seu usuário em ${empresa} no RotaFácil foi excluído. Em anexo está uma cópia do seu histórico de uso (JSON).`,
      '',
      'Guarde este e-mail: depois da exclusão não é possível recuperar os dados.',
      '',
      'Equipe RotaFácil',
    ].join('\n'),
    attachments,
  });
  return data;
}

const LIVE_SUB = ['pending', 'active', 'overdue'];

async function deleteUser(db, userId, { actor } = {}) {
  const user = await db.one('SELECT id, org_id, name, email, role FROM users WHERE id = $1', [userId]);
  if (!user) return null;
  const others = await db.one('SELECT count(*)::int AS n FROM users WHERE org_id = $1 AND id <> $2', [user.org_id, userId]);
  const wipeOrg = others.n === 0;

  // 1) backup por e-mail, 2) cancelar a cobrança, 3) apagar; se 1 ou 2 falhar, nada é apagado
  await sendBackup(db, user, wipeOrg, actor);
  let subscriptionCanceled = false;
  if (wipeOrg) {
    const org = await db.one('SELECT asaas_subscription_id, subscription_status FROM organizations WHERE id = $1', [user.org_id]);
    if (org.asaas_subscription_id && LIVE_SUB.includes(org.subscription_status)) {
      await billing.asaasClient().deleteSubscription(org.asaas_subscription_id);
      subscriptionCanceled = true;
    }
  }

  return db.tx(async (q) => {
    await q.query('SELECT id FROM organizations WHERE id = $1 FOR UPDATE', [user.org_id]);
    // o que pertence ao usuário (sessions sai em cascata com o usuário)
    for (const t of ['events', 'usage_events', 'feedback']) await q.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
    let promoted = null;
    if (wipeOrg) {
      const org = user.org_id;
      // ordem respeita as chaves: entregas antes de clientes (RESTRICT), rotas antes de entregadores
      for (const t of ['events', 'usage_events', 'feedback', 'app_error_orgs', 'deliveries', 'routes', 'driver_positions', 'drivers', 'customer_signups', 'customer_places', 'customers']) {
        await q.query(`DELETE FROM ${t} WHERE org_id = $1`, [org]);
      }
      await q.query('UPDATE app_errors SET last_org_id = NULL WHERE last_org_id = $1', [org]);
      await q.query(
        `UPDATE organizations SET deleted_at = now(), depot_address = NULL, depot_lat = NULL, depot_lng = NULL,
           whatsapp_phone_number_id = NULL,
           subscription_status = CASE WHEN subscription_status IN ('pending', 'active', 'overdue') THEN 'canceled' ELSE subscription_status END
         WHERE id = $1`,
        [org],
      );
    }
    await q.query('DELETE FROM users WHERE id = $1', [userId]);
    if (!wipeOrg && user.role === 'dono') {
      promoted = await q.one(
        `UPDATE users SET role = 'dono' WHERE id = (SELECT id FROM users WHERE org_id = $1 ORDER BY id LIMIT 1)
           AND NOT EXISTS (SELECT 1 FROM users WHERE org_id = $1 AND role = 'dono')
         RETURNING id, email`,
        [user.org_id],
      );
    }
    if (!wipeOrg) {
      await q.query(`INSERT INTO events (org_id, type, actor_type, data) VALUES ($1, 'user.removed', 'sistema', $2)`,
        [user.org_id, { user_id: userId, by: 'admin', admin: actor || null, promoted_user_id: promoted?.id || null }]);
    }
    return { ok: true, backup_sent_to: user.email, org_id: user.org_id, org_deleted: wipeOrg, subscription_canceled: subscriptionCanceled, promoted: promoted?.email || null };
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
    const actor = req.user.email;
    if (!(await db.one('SELECT id FROM organizations WHERE id = $1', [id]))) return res.status(404).json({ error: 'Conta não encontrada.' });
    if (Number.isInteger(days) && days >= 1 && days <= 90) {
      const r = await db.one(
        `UPDATE organizations SET trial_ends_at = GREATEST(trial_ends_at, now()) + make_interval(days => $2) WHERE id = $1 RETURNING trial_ends_at`,
        [id, days],
      );
      await billing.logBillingAction(db, id, 'ADMIN_TRIAL_EXTENDED', { actor, detail: { days, trial_ends_at: r.trial_ends_at } });
    }
    if (typeof b.exempt === 'boolean') {
      await db.query('UPDATE organizations SET billing_exempt = $2 WHERE id = $1', [id, b.exempt]);
      await billing.logBillingAction(db, id, 'ADMIN_EXEMPT', { actor, detail: { exempt: b.exempt } });
    }
    const org = await db.one('SELECT * FROM organizations WHERE id = $1', [id]);
    res.json(billing.billingState(org));
  }));

  // cobrança de uma conta: situação, dados do Asaas e histórico (eventos do Asaas + ajustes da administração)
  app.get('/api/admin/accounts/:id/billing', requireAuth, requireAdmin, wrap(async (req, res) => {
    const org = await db.one('SELECT * FROM organizations WHERE id = $1', [Number(req.params.id) || 0]);
    if (!org) return res.status(404).json({ error: 'Conta não encontrada.' });
    const events = await db.many(
      `SELECT received_at, event, payment_id, status, value::float AS value, due_date::text AS due_date, actor_email, detail
       FROM billing_events WHERE org_id = $1 ORDER BY received_at DESC, id DESC LIMIT 100`,
      [org.id],
    );
    res.json({
      ...billing.billingState(org),
      exempt: org.billing_exempt, trial_ends_at: org.trial_ends_at,
      asaas_customer_id: org.asaas_customer_id, asaas_subscription_id: org.asaas_subscription_id,
      upgrade_plan: org.upgrade_plan, upgrade_value: org.upgrade_value == null ? null : Number(org.upgrade_value),
      can_resync: !!org.asaas_customer_id && billing.configured(),
      events,
    });
  }));

  // confere a conta com o Asaas e aplica o que o webhook não trouxe
  app.post('/api/admin/accounts/:id/billing/resync', requireAuth, requireAdmin, wrap(async (req, res) => {
    try {
      res.json(await billing.reconcileOrg(db, Number(req.params.id) || 0, { actor: req.user.email }));
    } catch (e) {
      if (e instanceof billing.BillingError) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  }));

  app.get('/api/admin/accounts/:id/users', requireAuth, requireAdmin, wrap(async (req, res) => {
    res.json(await db.many(
      `SELECT u.id, u.name, u.email, u.role, u.created_at,
              (SELECT max(at) FROM usage_events x WHERE x.user_id = u.id) AS last_activity
       FROM users u WHERE u.org_id = $1 ORDER BY u.role, u.id`,
      [Number(req.params.id) || 0],
    ));
  }));

  // o mesmo backup que vai por e-mail, para o admin baixar antes de excluir
  app.get('/api/admin/users/:id/backup', requireAuth, requireAdmin, wrap(async (req, res) => {
    const user = await db.one('SELECT id, org_id, name, email, role FROM users WHERE id = $1', [Number(req.params.id) || 0]);
    if (!user) return res.status(404).json({ error: 'Usuário não encontrado.' });
    const others = await db.one('SELECT count(*)::int AS n FROM users WHERE org_id = $1 AND id <> $2', [user.org_id, user.id]);
    res.setHeader('Content-Disposition', `attachment; filename="rotafacil-backup-usuario-${user.id}.json"`);
    res.json(await buildBackup(db, user, others.n === 0));
  }));

  app.delete('/api/admin/users/:id', requireAuth, requireAdmin, wrap(async (req, res) => {
    const id = Number(req.params.id) || 0;
    if (id === req.user.id) return res.status(400).json({ error: 'Você não pode excluir o seu próprio usuário pelo admin.' });
    try {
      const out = await deleteUser(db, id, { actor: req.user.email });
      if (!out) return res.status(404).json({ error: 'Usuário não encontrado.' });
      res.json(out);
    } catch (e) {
      if (e instanceof mailer.MailError) {
        return res.status(e.status).json({ error: `O backup não foi enviado por e-mail, então nada foi excluído. ${e.message}` });
      }
      if (e instanceof billing.BillingError) {
        return res.status(e.status).json({ error: `A assinatura no Asaas não foi cancelada, então nada foi excluído. ${e.message}` });
      }
      throw e;
    }
  }));

  app.get('/api/admin/errors',
 requireAuth, requireAdmin, wrap(async (req, res) => {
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

module.exports = { isAdmin, requireAdmin, register, deleteUser, buildBackup };
