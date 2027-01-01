/* Marcar a casa no mapa: GPS e busca de endereço (páginas do cliente: entrega e cadastro). */
const byId = (id) => document.getElementById(id);

function homeIcon() {
  return L.divIcon({
    className: '',
    html: '<div class="pin" style="background:#0f7b5f;width:34px;height:34px"><span style="font-size:15px">🏠</span></div>',
    iconSize: [34, 34],
    iconAnchor: [17, 34],
  });
}

/** Botão #gps: pega a posição do celular. */
function wireGps(onPick) {
  byId('gps').addEventListener('click', () => {
    if (!navigator.geolocation) return toast('Seu celular não permite pegar a localização. Use a busca ou toque no mapa.');
    const btn = byId('gps');
    btn.disabled = true;
    btn.textContent = 'Pegando sua localização…';
    navigator.geolocation.getCurrentPosition((pos) => {
      onPick(pos.coords.latitude, pos.coords.longitude, 18);
      btn.disabled = false;
      btn.textContent = '📍 Usar minha localização atual';
      toast(pos.coords.accuracy > 60
        ? 'Localização aproximada. Arraste o pino até a entrada certa.'
        : 'Confira se o pino está na entrada certa.');
    }, (err) => {
      btn.disabled = false;
      btn.textContent = '📍 Usar minha localização atual';
      toast(err.code === 1 ? 'Permissão negada. Use a busca ou toque no mapa.' : 'Não consegui pegar a localização. Use a busca ou toque no mapa.');
    }, { enableHighAccuracy: true, timeout: 20000 });
  });
}

/** Campo #search + lista #results: busca de endereço em `url`. */
function wireAddressSearch(url, onPick) {
  async function doSearch() {
    const q = byId('search').value.trim();
    if (q.length < 4) return toast('Digite pelo menos rua e número.');
    byId('searchBtn').disabled = true;
    try {
      const results = await api(`${url}?q=${encodeURIComponent(q)}`);
      byId('results').innerHTML = results.length
        ? results.map((r, i) => `<li><button type="button" class="small" data-i="${i}" style="text-align:left;width:100%">${esc(r.address)}</button></li>`).join('')
        : '<li class="muted">Nada encontrado. Tente outro termo ou toque no mapa.</li>';
      byId('results').onclick = (e) => {
        const b = e.target.closest('button[data-i]');
        if (!b) return;
        const r = results[Number(b.dataset.i)];
        onPick(r.lat, r.lng, 18);
        byId('results').innerHTML = '';
        toast('Ajuste o pino até a entrada certa.');
      };
    } catch (e) {
      toast(e.message);
    } finally {
      byId('searchBtn').disabled = false;
    }
  }
  byId('searchBtn').addEventListener('click', doSearch);
  byId('search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });
}
