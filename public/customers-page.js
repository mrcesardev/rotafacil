/* Clientes: busca, local salvo e exclusão de dados (LGPD). */
const $ = (id) => document.getElementById(id);
let timer;
let seq = 0;

function place(c) {
  if (c.lat == null) return '<span class="muted">Sem local salvo</span>';
  const who = c.verified_by === 'cliente' ? '<span class="chip ok">marcado pelo cliente</span>'
    : c.verified_by === 'operador' ? '<span class="chip info">corrigido</span>' : '';
  const where = c.address && !['Marcado pelo cliente', 'Ajustado no mapa'].includes(c.address) ? esc(c.address) : 'Local no mapa';
  return `<span title="${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}">${where}</span> ${who}${c.reference ? `<div class="muted">📝 ${esc(c.reference)}</div>` : ''}`;
}

async function load() {
  const q = $('q').value.trim();
  const my = ++seq;
  const list = await api(`/api/customers?limit=50&q=${encodeURIComponent(q)}`);
  if (my !== seq) return;
  $('info').textContent = q ? `${plural(list.length, 'resultado', 'resultados')}${list.length === 50 ? ' (mostrando 50)' : ''}` : 'Mais recentes';
  $('rows').innerHTML = list.length ? list.map((c) => `
    <tr>
      <td class="cell-main">${esc(c.name || 'Sem nome')}${c.registered_at ? ' <span class="chip info">pelo link</span>' : ''}</td>
      <td data-label="WhatsApp">${c.phone ? `<a href="https://wa.me/${waPhone(c.phone)}" target="_blank" rel="noopener">${esc(fmtPhone(c.phone))}</a>` : '<span class="muted">—</span>'}</td>
      <td data-label="Entregas" class="num">${c.deliveries}</td>
      <td data-label="Última">${c.last_date ? brDate(c.last_date) : '—'}</td>
      <td data-label="Local salvo">${place(c)}</td>
      <td style="text-align:right">${Shell.isOwner ? `<button class="small danger" data-del="${c.id}" data-name="${esc(c.name || '')}">Apagar dados</button>` : ''}</td>
    </tr>`).join('')
    : `<tr><td colspan="6"><div class="empty-state">${icon('users')}<div>${q ? 'Nenhum cliente encontrado.' : 'Nenhum cliente ainda. Envie o link de cadastro ou crie a primeira entrega.'}</div></div></td></tr>`;
}

$('q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load().catch((e) => toast(e.message, 'error')), 250); });

$('rows').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-del]');
  if (!b) return;
  const ok = await confirmDialog(`Apagar dados de ${b.dataset.name || 'cliente'}?`,
    'Nome, telefone e localizações serão apagados. <b>Isso não pode ser desfeito.</b> As entregas continuam nos números, sem identificar a pessoa.',
    'Apagar dados', true);
  if (!ok) return;
  try {
    await api(`/api/customers/${b.dataset.del}`, { method: 'DELETE' });
    toast('Dados do cliente apagados.', 'success');
    load();
  } catch (err) { toast(err.message, 'error'); }
});

// ---------- link de cadastro da empresa ----------
function renderSignupLink(me) {
  const link = `${location.origin}/${me.slug}/cadastro`;
  const settings = Shell.isOwner ? ' <a href="/configuracoes#signup">Alterar</a>' : '';
  $('signupPanel').innerHTML = me.signup_enabled
    ? `<div class="panel-head"><h2>Link de cadastro</h2>${settings}</div>
      <p class="panel-sub">Envie para seus clientes: eles informam nome, WhatsApp e onde recebem.</p>
      <div class="row">
        <input readonly value="${esc(link)}" aria-label="Link de cadastro" id="signupLink">
        <button type="button" class="shrink" id="copySignup">${icon('copy')} Copiar</button>
        <a class="btn shrink" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`Faça seu cadastro para receber suas entregas: ${link}`)}">${icon('chat')} WhatsApp</a>
      </div>`
    : `<div class="panel-head"><h2>Link de cadastro</h2>${settings}</div><p class="muted" style="margin:0">A página de cadastro está desligada.</p>`;
  $('copySignup')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(link); toast('Link copiado.', 'success'); } catch { $('signupLink').select(); }
  });
}

// ---------- pedidos de quem já é cliente ----------
const mapLink = (lat, lng, text) => `<a href="https://www.google.com/maps?q=${lat},${lng}" target="_blank" rel="noopener">${text}</a>`;
async function loadPending() {
  const list = await api('/api/customer-signups');
  $('pendingPanel').classList.toggle('hidden', !list.length);
  $('pendingPanel').innerHTML = `
    <div class="panel-head"><h2>Conferir atualizações (${list.length})</h2></div>
    <p class="panel-sub">Alguém preencheu o cadastro com o telefone de um cliente que já existe. Na dúvida, confirme com ele pelo WhatsApp antes de aceitar.</p>
    <ul class="list">${list.map((s) => `<li>
      <div class="grow">
        <div class="title">${esc(s.current_name || 'Sem nome')} <a href="https://wa.me/${waPhone(s.phone)}" target="_blank" rel="noopener">${esc(fmtPhone(s.phone))}</a></div>
        <div class="muted">${s.name !== s.current_name ? `Novo nome: <b>${esc(s.name)}</b> · ` : ''}${mapLink(s.lat, s.lng, 'Novo local')}${s.current_lat != null ? ` · ${mapLink(s.current_lat, s.current_lng, 'Local atual')}` : ' · hoje sem local salvo'}${s.reference ? ` · 📝 ${esc(s.reference)}` : ''}</div>
      </div>
      <button type="button" class="small primary" data-accept="${s.id}">Aceitar</button>
      <button type="button" class="small" data-reject="${s.id}">Recusar</button>
    </li>`).join('')}</ul>`;
}
$('pendingPanel').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-accept], [data-reject]');
  if (!b) return;
  const { accept, reject } = b.dataset;
  const restore = busy(b);
  try {
    await api(accept ? `/api/customer-signups/${accept}/accept` : `/api/customer-signups/${reject}`, { method: accept ? 'POST' : 'DELETE' });
    toast(accept ? 'Cadastro atualizado.' : 'Pedido recusado.', 'success');
    await Promise.all([loadPending(), load()]);
  } catch (err) { toast(err.message, 'error'); restore(); }
});

(async () => {
  renderSignupLink(await Shell.boot('clientes'));
  await Promise.all([load(), loadPending()]);
})().catch((e) => toast(e.message, 'error'));
