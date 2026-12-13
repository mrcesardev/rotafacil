'use strict';
/**
 * Asaas de mentira (API v3) para testes e para rodar o painel localmente:
 *   node test/fake-asaas.js 4010   ->  ASAAS_API_URL=http://localhost:4010/v3 ASAAS_API_KEY=teste
 * Guarda tudo em memória e registra as chamadas em `calls`.
 */
const http = require('node:http');

function createFakeAsaas({ key = 'teste' } = {}) {
  const calls = [];
  const customers = new Map();
  const subs = new Map();
  const payments = new Map(); // subId -> [payment]
  const single = new Map(); // cobranças avulsas: id -> payment
  let seq = 0;
  const id = (p) => `${p}_${String(++seq).padStart(6, '0')}`;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      const url = new URL(req.url, 'http://x');
      const path = url.pathname.replace(/^\/v3/, '');
      calls.push({ method: req.method, path, body, headers: req.headers });
      const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      if (req.headers.access_token !== key) return send(401, { errors: [{ code: 'invalid_access_token', description: 'Chave inválida.' }] });

      let m;
      if (req.method === 'POST' && path === '/customers') {
        if (!body.cpfCnpj) return send(400, { errors: [{ description: 'O campo cpfCnpj deve ser informado.' }] });
        const c = { object: 'customer', id: id('cus'), ...body };
        customers.set(c.id, c);
        return send(200, c);
      }
      if (req.method === 'POST' && path === '/subscriptions') {
        if (!customers.has(body.customer)) return send(400, { errors: [{ description: 'Cliente inexistente.' }] });
        const s = { object: 'subscription', id: id('sub'), status: 'ACTIVE', deleted: false, ...body };
        subs.set(s.id, s);
        const p = { object: 'payment', id: id('pay'), subscription: s.id, customer: s.customer, value: s.value, status: 'PENDING', dueDate: s.nextDueDate, billingType: s.billingType, invoiceUrl: `https://sandbox.asaas.com/i/${s.id}`, externalReference: s.externalReference };
        payments.set(s.id, [p]);
        return send(200, s);
      }
      if ((m = path.match(/^\/subscriptions\/([^/]+)$/))) {
        const s = subs.get(m[1]);
        if (!s) return send(404, { errors: [{ description: 'Assinatura não encontrada.' }] });
        if (req.method === 'PUT') {
          Object.assign(s, body);
          if (body.updatePendingPayments) for (const p of payments.get(s.id)) if (p.status === 'PENDING') p.value = body.value ?? p.value;
          return send(200, s);
        }
        if (req.method === 'DELETE') { s.deleted = true; s.status = 'INACTIVE'; return send(200, { deleted: true, id: s.id }); }
        if (req.method === 'GET') return send(200, s);
      }
      if (req.method === 'POST' && path === '/payments') {
        if (!customers.has(body.customer)) return send(400, { errors: [{ description: 'Cliente inexistente.' }] });
        if (!(body.value >= 5)) return send(400, { errors: [{ description: 'O valor mínimo da cobrança é R$ 5,00.' }] });
        const p = { object: 'payment', id: id('pay'), status: 'PENDING', deleted: false, invoiceUrl: `https://sandbox.asaas.com/i/avulsa${seq}`, ...body };
        single.set(p.id, p);
        return send(200, p);
      }
      if (req.method === 'DELETE' && (m = path.match(/^\/payments\/([^/]+)$/))) {
        const p = single.get(m[1]);
        if (!p) return send(404, { errors: [{ description: 'Cobrança não encontrada.' }] });
        p.deleted = true;
        return send(200, { deleted: true, id: p.id });
      }
      if (req.method === 'GET' && path === '/payments') {
        const cus = url.searchParams.get('customer');
        const list = [...[...payments.values()].flat(), ...single.values()].filter((p) => p.customer === cus && !p.deleted);
        return send(200, { object: 'list', hasMore: false, totalCount: list.length, limit: 24, offset: 0, data: list });
      }
      if (req.method === 'GET' && (m = path.match(/^\/subscriptions\/([^/]+)\/payments$/))) {
        const list = payments.get(m[1]) || [];
        return send(200, { object: 'list', hasMore: false, totalCount: list.length, limit: 24, offset: 0, data: list });
      }
      send(404, { errors: [{ description: `Rota de teste não existe: ${req.method} ${path}` }] });
    });
  });
  return { server, calls, customers, subs, payments, single };
}

module.exports = { createFakeAsaas };

if (require.main === module) {
  const port = Number(process.argv[2] || 4010);
  const f = createFakeAsaas({ key: process.env.ASAAS_API_KEY || 'teste' });
  f.server.listen(port, () => console.log(`Asaas de mentira em http://localhost:${port}/v3`));
}
