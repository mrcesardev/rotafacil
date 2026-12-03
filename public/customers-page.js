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
      <td class="cell-main">${esc(c.name || 'Sem nome')}</td>
      <td data-label="WhatsApp">${c.phone ? `<a href="https://wa.me/${waPhone(c.phone)}" target="_blank" rel="noopener">${esc(fmtPhone(c.phone))}</a>` : '<span class="muted">—</span>'}</td>
      <td data-label="Entregas" class="num">${c.deliveries}</td>
      <td data-label="Última">${c.last_date ? brDate(c.last_date) : '—'}</td>
      <td data-label="Local salvo">${place(c)}</td>
      <td style="text-align:right">${Shell.isOwner ? `<button class="small danger" data-del="${c.id}" data-name="${esc(c.name || '')}">Apagar dados</button>` : ''}</td>
    </tr>`).join('')
    : `<tr><td colspan="6"><div class="empty-state">${icon('users')}<div>${q ? 'Nenhum cliente encontrado.' : 'Nenhum cliente ainda. Eles aparecem aqui depois da primeira entrega.'}</div></div></td></tr>`;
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

(async () => { await Shell.boot('clientes'); await load(); })();
