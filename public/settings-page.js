/* Configurações da empresa (só o dono altera). */
const $ = (id) => document.getElementById(id);
let me;
let map;
let depot;

const previewSlug = () => { $('slugPreview').textContent = `${location.host}/${$('slug').value.trim().toLowerCase() || '…'}/cadastro`; };

function fill() {
  $('startTime').value = me.start_time;
  $('serviceMin').value = me.service_minutes;
  $('returnStart').checked = me.return_to_start;
  $('crossOnFoot').checked = me.cross_on_foot;
  $('signupEnabled').checked = me.signup_enabled;
  $('slug').value = me.slug;
  previewSlug();
  $('timezone').value = me.timezone;
  $('retention').value = me.retention_days;
  $('waId').value = me.whatsapp_phone_number_id || '';
  $('depotInfo').innerHTML = me.depot_lat != null
    ? `${icon('home')} ${esc(me.depot_address || 'Base definida')} <span class="muted">(${me.depot_lat.toFixed(4)}, ${me.depot_lng.toFixed(4)})</span>`
    : 'Sem base padrão.';
  if (map) {
    if (depot) depot.remove();
    depot = null;
    if (me.depot_lat != null) {
      depot = L.marker([me.depot_lat, me.depot_lng], { icon: depotIcon() }).addTo(map);
      map.setView([me.depot_lat, me.depot_lng], 14);
    }
  }
}

async function save(extra = {}) {
  const org = await api('/api/settings', {
    method: 'PUT',
    body: {
      start_time: $('startTime').value || '08:00',
      service_minutes: $('serviceMin').value,
      return_to_start: $('returnStart').checked,
      cross_on_foot: $('crossOnFoot').checked,
      signup_enabled: $('signupEnabled').checked,
      slug: $('slug').value,
      timezone: $('timezone').value,
      retention_days: $('retention').value,
      whatsapp_phone_number_id: $('waId').value,
      ...extra,
    },
  });
  me = { ...me, ...org };
  fill();
}

$('slug').addEventListener('input', previewSlug);

$('saveSettings').addEventListener('click', async () => {
  if ($('slug').value.trim().toLowerCase() !== me.slug
    && !(await confirmDialog('Mudar o endereço do cadastro?', 'Os links que você já enviou aos clientes param de funcionar.', 'Mudar endereço'))) return;
  const done = busy($('saveSettings'), 'Salvando…');
  try { await save(); toast('Configurações salvas.', 'success'); } catch (e) { toast(e.message, 'error'); } finally { done(); }
});

$('depotFromInput').addEventListener('click', async () => {
  if (!$('depotInput').value.trim()) return $('depotInput').focus();
  const done = busy($('depotFromInput'));
  try {
    const r = await api('/api/parse', { method: 'POST', body: { input: $('depotInput').value } });
    if (r.error) return toast(r.error, 'error');
    await save({ depot_lat: r.lat, depot_lng: r.lng, depot_address: r.address || $('depotInput').value });
    $('depotInput').value = '';
    toast('Base padrão definida.', 'success');
  } catch (e) { toast(e.message, 'error'); } finally { done(); }
});

(async () => {
  me = await Shell.boot('configuracoes');
  const owner = Shell.isOwner;
  document.querySelectorAll('.page input, .page select, .page button').forEach((el) => { el.disabled = !owner; });
  $('ownerOnly').classList.toggle('hidden', owner);
  ({ map } = await makeMap('depotMap'));
  map.on('click', async (e) => {
    if (!owner) return;
    try {
      await save({ depot_lat: e.latlng.lat, depot_lng: e.latlng.lng, depot_address: 'Marcado no mapa' });
      toast('Base padrão definida.', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });
  fill();
})();

$('reopenGuide').addEventListener('click', async () => {
  try {
    await api('/api/onboarding', { method: 'PUT', body: { dismissed: false } });
    location.href = '/painel';
  } catch (e) { toast(e.message, 'error'); }
});
