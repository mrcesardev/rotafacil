'use strict';
/**
 * Coleta própria para melhorar o produto: erros (servidor e navegador), uso
 * do painel (páginas e ações) e sugestões dos usuários. Nada vai para
 * serviços de terceiros, e nada sobre os clientes finais é guardado: as
 * mensagens de erro passam por `scrub`, e o uso guarda só nomes de páginas.
 */
const crypto = require('node:crypto');
const { rateLimit } = require('./recipient');
const { parseCookies, sha256 } = require('./auth');

const PAGE_NAME = /^[a-z0-9_.:-]{1,60}$/;
const FEEDBACK_KINDS = ['sugestao', 'problema', 'elogio'];

/** Tira dados pessoais de mensagens e stacks: e-mails, telefones, números longos e tokens. */
function scrub(text, max = 4000) {
  if (text == null) return null;
  return String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/-?\d{1,3}\.\d{4,}/g, '[coord]')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '[número]')
    .replace(/\b(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}\b/g, '[token]')
    .slice(0, max);
}

/** Caminho sem ids e tokens: /api/deliveries/12 -> /api/deliveries/:id; /e/abc... -> /e/:token */
function normalizePath(p) {
  if (!p) return null;
  let s = String(p).split(/[?#]/)[0].slice(0, 200);
  s = s.replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\/(e|r|api\/r|api\/e)\/[^/]+/g, '/$1/:token');
  return s;
}

function fingerprint(source, message, stack, path) {
  const msg = String(message).replace(/\d+/g, 'N');
  // primeira linha de stack que aponta para código, sem linha:coluna
  const frame = String(stack || '').split('\n').map((l) => l.trim())
    .find((l) => /^at |@/.test(l)) || '';
  const where = frame.replace(/:\d+:\d+\)?$/, '').replace(/\?.*$/, '');
  return sha256(`${source}|${msg}|${where}|${path || ''}`);
}

/** Grava (ou soma) um erro. Nunca lança: telemetria não pode derrubar a requisição. */
async function recordError(db, { source, message, stack, path, method, orgId, userAgent }) {
  try {
    const msg = scrub(message || 'Erro sem mensagem', 500);
    const st = scrub(stack, 4000);
    const p = normalizePath(path);
    const fp = fingerprint(source, msg, st, p);
    const row = await db.one(
      `INSERT INTO app_errors (fingerprint, source, message, stack, path, method, last_org_id, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (fingerprint) DO UPDATE SET
         count = app_errors.count + 1, last_at = now(), message = EXCLUDED.message,
         stack = COALESCE(EXCLUDED.stack, app_errors.stack), last_org_id = COALESCE(EXCLUDED.last_org_id, app_errors.last_org_id),
         user_agent = COALESCE(EXCLUDED.user_agent, app_errors.user_agent),
         resolved_at = NULL
       RETURNING id`,
      [fp, source, msg, st, p, method || null, orgId || null, userAgent ? String(userAgent).slice(0, 300) : null],
    );
    if (orgId) {
      await db.query('INSERT INTO app_error_orgs (error_id, org_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [row.id, orgId]);
    }
    return row.id;
  } catch (e) {
    console.error('[telemetria] não gravou erro:', e.message);
    return null;
  }
}

async function track(db, { orgId, userId, kind, name }) {
  if (!orgId || !['page', 'action'].includes(kind) || !PAGE_NAME.test(String(name || ''))) return false;
  await db.query('INSERT INTO usage_events (org_id, user_id, kind, name) VALUES ($1, $2, $3, $4)', [orgId, userId || null, kind, name]);
  return true;
}

async function purge(db) {
  const usage = (await db.query(`DELETE FROM usage_events WHERE at < now() - interval '180 days'`)).rowCount;
  const errors = (await db.query(`DELETE FROM app_errors WHERE last_at < now() - interval '90 days'`)).rowCount;
  return { usage, errors };
}

/** Sessão opcional: identifica a conta se houver login, sem exigir (páginas do entregador/cliente). */
async function optionalOrg(db, req) {
  const token = parseCookies(req.headers.cookie).sid;
  if (!token) return null;
  const r = await db.one(
    `SELECT u.org_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  ).catch(() => null);
  return r ? r.org_id : null;
}

function register(app, db, { wrap, requireAuth }) {
  const errorLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 30 });
  const usageLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 600 });
  const feedbackLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 10 });

  // erros do navegador (inclusive das páginas do entregador e do cliente, sem login)
  app.post('/api/telemetry/error', errorLimit, wrap(async (req, res) => {
    const b = req.body || {};
    if (!b.message) return res.status(400).json({ error: 'Sem mensagem.' });
    await recordError(db, {
      source: 'navegador', message: b.message, stack: b.stack, path: b.page,
      orgId: await optionalOrg(db, req), userAgent: req.headers['user-agent'],
    });
    res.status(204).end();
  }));

  app.post('/api/telemetry/usage', requireAuth, usageLimit, wrap(async (req, res) => {
    const ok = await track(db, { orgId: req.org.id, userId: req.user.id, kind: req.body?.kind, name: req.body?.name });
    res.status(ok ? 204 : 400).end();
  }));

  app.post('/api/feedback', requireAuth, feedbackLimit, wrap(async (req, res) => {
    const b = req.body || {};
    const message = String(b.message || '').trim().slice(0, 2000);
    if (!message) return res.status(400).json({ error: 'Escreva a sua mensagem.' });
    const kind = FEEDBACK_KINDS.includes(b.kind) ? b.kind : 'sugestao';
    await db.query('INSERT INTO feedback (org_id, user_id, kind, message, page) VALUES ($1, $2, $3, $4, $5)',
      [req.org.id, req.user.id, kind, message, normalizePath(b.page)]);
    res.status(201).json({ ok: true });
  }));
}

module.exports = { scrub, normalizePath, fingerprint, recordError, track, purge, register, FEEDBACK_KINDS };
