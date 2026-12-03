/* Entregadores: cadastro e desempenho dos últimos 30 dias. */
const $ = (id) => document.getElementById(id);
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
let me;
let drivers = [];

async function load() {
  const today = me.today;
  const [list, rep] = await Promise.all([
    api('/api/drivers'),
    api(`/api/reports/drivers?from=${shiftDate(today, -29)}&to=${today}`).catch(() => ({ drivers: [] })),
  ]);
  drivers = list;
  const stats = new Map(rep.drivers.map((d) => [d.driver_id, d]));
  $('list').innerHTML = drivers.length ? drivers.map((d, i) => {
    const s = stats.get(d.id);
    const start = d.start_lat == null ? 'Sem ponto de partida'
      : d.start_stale ? 'Posição antiga: atualize na operação' : `Partida: ${esc(d.start_address || 'definida')}`;
    return `
    <article class="dcard">
      <div class="top">
        <span class="avatar" style="background:${COLORS[i % COLORS.length]}">${esc(initials(d.name))}</span>
        <div style="flex:1;min-width:0"><a class="dcard-link" href="/entregador?id=${d.id}"><div class="nm">${esc(d.name)}</div></a>
          <div class="muted">${esc(fmtPhone(d.phone) || 'Sem WhatsApp')}</div></div>
      </div>
      <div class="muted" style="font-size:.82rem">${icon('pin')} ${start}</div>
      <div class="mini">
        <div><b>${s ? s.deliveries : 0}</b><span>entregas</span></div>
        <div><b>${pct(s?.success_rate)}</b><span>sucesso</span></div>
        <div><b>${pct(s?.on_time_rate)}</b><span>no horário</span></div>
      </div>
      <div class="acts">
        <a class="btn small primary" href="/entregador?id=${d.id}">${icon('chart')} Desempenho</a>
        <button type="button" class="small" data-edit="${d.id}">${icon('edit')} Editar</button>
        ${d.phone ? `<a class="btn small" href="https://wa.me/${waPhone(d.phone)}" target="_blank" rel="noopener">${icon('chat')} WhatsApp</a>` : ''}
        <span class="spacer"></span>
        <button type="button" class="small icon ghost danger" data-del="${d.id}" aria-label="Remover ${esc(d.name)}" title="Remover">${icon('trash')}</button>
      </div>
    </article>`;
  }).join('') : `<div class="panel empty-state" style="grid-column:1/-1">${icon('bike')}<div>Nenhum entregador cadastrado.</div>
      <button type="button" class="primary small" style="margin-top:.8rem" onclick="document.getElementById('addDriver').click()">${icon('plus')} Cadastrar o primeiro</button></div>`;
}

const form = (d = {}) => [
  { name: 'name', label: 'Nome', value: d.name || '', required: true },
  { name: 'phone', label: 'WhatsApp (opcional)', type: 'tel', value: d.phone || '', placeholder: '(62) 99999-0000' },
];

$('addDriver').addEventListener('click', async () => {
  const r = await ask({ title: 'Novo entregador', fields: form(), ok: 'Cadastrar' });
  if (!r) return;
  try {
    await api('/api/drivers', { method: 'POST', body: r });
    toast(`${r.name} cadastrado.`, 'success');
    load();
  } catch (e) { toast(e.message, 'error'); }
});

$('list').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = drivers.find((x) => String(x.id) === (b.dataset.edit || b.dataset.del));
  if (!d) return;
  if (b.dataset.edit) {
    const r = await ask({ title: `Editar ${d.name}`, fields: form(d), ok: 'Salvar' });
    if (!r) return;
    try {
      await api(`/api/drivers/${d.id}`, { method: 'PUT', body: r });
      toast('Entregador atualizado.', 'success');
      load();
    } catch (err) { toast(err.message, 'error'); }
  } else if (await confirmDialog(`Remover ${d.name}?`, 'As entregas pendentes dele ficam sem entregador. O histórico continua nos relatórios.', 'Remover', true)) {
    try {
      await api(`/api/drivers/${d.id}`, { method: 'DELETE' });
      toast(`${d.name} removido.`, 'success');
      load();
    } catch (err) { toast(err.message, 'error'); }
  }
});

(async () => { me = await Shell.boot('entregadores'); await load(); })();
