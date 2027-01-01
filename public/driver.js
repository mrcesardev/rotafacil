/* Página do entregador: abre pelo link enviado no WhatsApp, sem login. */
const token = location.pathname.split('/').pop();
let map;
let layer;
let data;

async function load(fit = false) {
  try {
    data = await api(`/api/driver/${token}`);
  } catch (e) {
    document.getElementById('title').textContent = e.message;
    document.getElementById('map').classList.add('hidden');
    document.getElementById('recalc').classList.add('hidden');
    return;
  }
  const done = data.stops.filter((s) => s.status !== 'pendente').length;
  document.getElementById('title').textContent = `Rota de ${data.driver_name || 'entregador'}`;
  document.getElementById('summary').textContent =
    `${data.date.split('-').reverse().join('/')} · ${data.stops.length} entregas · ${fmtKm(data.distance_m)} · ${fmtDuration(data.duration_s)} · ${done} concluídas`;

  if (!map) {
    ({ map } = await makeMap('map'));
    layer = L.layerGroup().addTo(map);
  }
  layer.clearLayers();
  const bounds = [];
  if (data.geometry) L.geoJSON(data.geometry, { style: { color: COLORS[0], weight: 5, opacity: 0.7 } }).addTo(layer);
  if (data.start.lat != null) {
    L.marker([data.start.lat, data.start.lng], { icon: L.divIcon({ className: '', html: `<div class="depot-pin" style="background:#0f7b5f">${icon('bike')}</div>`, iconSize: [32, 32], iconAnchor: [16, 16] }) })
      .bindPopup('Ponto de partida').addTo(layer);
    bounds.push([data.start.lat, data.start.lng]);
  }
  const next = data.stops.find((s) => s.status === 'pendente');
  for (const s of data.stops) {
    const color = s.status !== 'pendente' ? '#999' : s === next ? '#0f7b5f' : COLORS[0];
    L.marker([s.lat, s.lng], { icon: numberedIcon(stopLabel(s), color) })
      .bindPopup(`<b>${s.stop_order ? `${s.stop_order}. ` : ''}${esc(s.customer_name || 'Cliente')}</b>${s.quantity > 1 ? `<br>📦 ${s.quantity} entregas` : ''}`).addTo(layer);
    bounds.push([s.lat, s.lng]);
  }
  if (fit && bounds.length) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 16 });

  const pct = data.stops.length ? Math.round((done / data.stops.length) * 100) : 0;
  const bar = document.getElementById('progress');
  bar.classList.remove('hidden');
  bar.setAttribute('aria-valuenow', pct);
  bar.firstElementChild.style.width = `${pct}%`;

  const stopCard = (s) => {
    // pista dupla: navega até o lado em que ele para, não até o retorno
    const cross = s.park_lat != null;
    const nav = cross ? navLinks(s.park_lat, s.park_lng) : navLinks(s.lat, s.lng);
    const pend = s.status === 'pendente';
    const isNext = s === next;
    const cls = !pend ? 'done' : isNext ? 'next' : '';
    const label = s.status === 'entregue' ? '<span class="chip ok">entregue</span>' : s.status === 'falhou' ? '<span class="chip bad">não entregue</span>' : '';
    const color = !pend ? '#9aa4ae' : isNext ? 'var(--accent)' : COLORS[0];
    if (!pend) {
      return `
      <div class="card stop done">
        <div class="head">
          <span class="badge" style="background:${color}">${stopLabel(s)}</span>
          <div style="flex:1;min-width:0"><div class="title">${esc(s.customer_name || 'Cliente')} ${qtyChip(s.quantity)} ${label}</div>
            ${s.notes ? `<div class="muted"><i>${esc(s.notes)}</i></div>` : ''}</div>
          <button type="button" class="small" data-status="pendente" data-id="${s.id}">Desfazer</button>
        </div>
      </div>`;
    }
    return `
    <div class="card stop ${cls}">
      ${isNext ? '<div class="tag">Próxima entrega</div>' : ''}
      <div class="head">
        <span class="badge" style="background:${color}">${stopLabel(s)}</span>
        <div style="flex:1;min-width:0">
          <div class="title">${esc(s.customer_name || 'Cliente')} ${qtyChip(s.quantity)}</div>
          <div class="muted">${[s.eta ? `Previsão ≈ ${esc(s.eta)}` : '', esc(s.address || '')].filter(Boolean).join(' · ')}</div>
          ${cross ? '<div class="ref">🚶 Pare deste lado da pista e atravesse a pé, com cuidado. A entrega é do outro lado.</div>' : ''}
          ${s.reference ? `<div class="ref">📝 ${esc(s.reference)}</div>` : ''}
          ${s.notes ? `<div class="muted" style="margin-top:.25rem"><i>${esc(s.notes)}</i></div>` : ''}
        </div>
      </div>
      <div class="actions">
        <a href="${nav.google}" target="_blank" rel="noopener" class="btn">${icon('nav')} Google Maps</a>
        <a href="${nav.waze}" target="_blank" rel="noopener" class="btn">${icon('nav')} Waze</a>
        ${s.phone ? `<a href="https://wa.me/${waPhone(s.phone)}" target="_blank" rel="noopener" class="btn" aria-label="WhatsApp do cliente">${icon('chat')}</a>
          <a href="tel:+${waPhone(s.phone)}" class="btn" aria-label="Ligar para o cliente">${icon('phone')}</a>` : ''}
      </div>
      <div class="actions main">
        <button type="button" class="primary" data-status="entregue" data-id="${s.id}">${icon('check')} Entregue</button>
        <button type="button" class="danger" data-status="falhou" data-id="${s.id}">${icon('x')} Não entregue</button>
      </div>
    </div>`;
  };

  const pending = data.stops.filter((s) => s.status === 'pendente');
  const finished = data.stops.filter((s) => s.status !== 'pendente');
  const allDone = data.stops.length && !pending.length;
  document.getElementById('recalc').classList.toggle('hidden', allDone);
  document.getElementById('stops').innerHTML = (allDone
    ? `<div class="card finished"><div class="big">🎉</div><h2 style="margin:.5rem 0 .2rem">Rota concluída!</h2>
        <p class="muted" style="margin:0">${data.stops.filter((s) => s.status === 'entregue').length} entregues de ${data.stops.length}. Bom trabalho.</p></div>`
    : pending.map(stopCard).join(''))
    + (finished.length ? `<details class="done-group" ${allDone ? 'open' : ''}><summary>Concluídas (${finished.length})</summary>${finished.map(stopCard).join('')}</details>` : '');
}

document.getElementById('stops').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-status]');
  if (!b) return;
  let notes;
  if (b.dataset.status === 'falhou') {
    const r = await ask({
      title: 'Por que não foi entregue?',
      fields: [{ name: 'notes', label: 'Motivo', placeholder: 'Escolha abaixo ou escreva',
        quick: ['Cliente ausente', 'Endereço não encontrado', 'Cliente recusou', 'Local fechado', 'Sem acesso ao local'] }],
      ok: 'Marcar não entregue',
      danger: true,
    });
    if (r === null) return;
    notes = r.notes;
  }
  const restore = busy(b, b.dataset.status === 'pendente' ? null : 'Salvando…');
  try {
    // posição de onde a entrega foi feita: corrige pinos errados no futuro
    const gps = b.dataset.status === 'pendente' ? null : await quickPosition();
    await api(`/api/driver/${token}/stops/${b.dataset.id}`, {
      method: 'POST',
      body: { status: b.dataset.status, notes, ...(gps ? { lat: gps.latitude, lng: gps.longitude } : {}) },
    });
    await load();
  } catch (err) {
    toast(err.message, 'error');
    restore();
  }
});

/** Posição rápida (até 4 s, aceita leitura de até 2 min); sem GPS, segue sem ela. */
function quickPosition() {
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition((p) => resolve(p.coords), () => resolve(null),
      { enableHighAccuracy: true, timeout: 4000, maximumAge: 120000 });
  });
}

document.getElementById('recalc').addEventListener('click', () => {
  const btn = document.getElementById('recalc');
  if (!navigator.geolocation) return toast('Este celular não permite pegar a localização.');
  const restore = busy(btn, 'Pegando sua localização…');
  navigator.geolocation.getCurrentPosition(async (pos) => {
    try {
      await api(`/api/driver/${token}/start`, { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude } });
      await load(true);
      toast('Rota recalculada a partir de onde você está.', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      restore();
    }
  }, (err) => {
    restore();
    toast(err.code === 1 ? 'Permita o acesso à localização para recalcular.' : 'Não consegui pegar sua localização.', 'error');
  }, { enableHighAccuracy: true, timeout: 20000 });
});

load(true);
