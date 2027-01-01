/* Cadastro de clientes pela página da empresa (/<slug>/cadastro). */
const $ = (id) => document.getElementById(id);
const base = `/api/cadastro/${encodeURIComponent(decodeURIComponent(location.pathname.split('/')[1]))}`;
let map;
let pin = null;

function placePin(lat, lng, zoom) {
  if (pin) pin.setLatLng([lat, lng]);
  else pin = L.marker([lat, lng], { draggable: true, icon: homeIcon() }).addTo(map);
  if (zoom) map.setView([lat, lng], zoom);
}

async function load() {
  let data;
  try {
    data = await api(base);
  } catch (e) {
    $('title').textContent = e.status === 404 ? 'Cadastro indisponível' : 'Não foi possível carregar';
    $('subtitle').textContent = e.status === 404 ? 'Confira se o link está completo ou fale com a empresa.' : e.message;
    return;
  }
  $('store').textContent = data.company_name;
  document.title = `Cadastro · ${data.company_name}`;
  $('title').textContent = 'Faça seu cadastro';
  $('subtitle').textContent = 'Leva um minuto. Assim sua entrega vai direto ao lugar certo.';
  $('consentText').textContent = `Concordo que ${data.company_name} guarde meu nome, telefone e localização para realizar minhas entregas. Posso pedir a exclusão quando quiser.`;
  $('form').classList.remove('hidden');
  ({ map } = await makeMap('map'));
  if (data.map_center) map.setView([data.map_center.lat, data.map_center.lng], 13);
  map.on('click', (e) => placePin(e.latlng.lat, e.latlng.lng));
  map.invalidateSize();
}

wireGps(placePin);
wireAddressSearch(`${base}/search`, placePin);

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('formError').classList.add('hidden');
  const fail = (msg, field) => {
    $('formError').textContent = msg;
    $('formError').classList.remove('hidden');
    if (field) $(field).focus();
  };
  if (!$('name').value.trim()) return fail('Informe seu nome.', 'name');
  if ($('phone').value.replace(/\D/g, '').length < 10) return fail('Informe seu WhatsApp com DDD.', 'phone');
  if (!pin) return fail('Marque no mapa onde você recebe.');
  if (!$('consent').checked) return fail('Para continuar, marque a caixa de concordância.', 'consent');
  const p = pin.getLatLng();
  const done = busy($('confirmBtn'), 'Enviando…');
  try {
    await api(base, {
      method: 'POST',
      body: {
        name: $('name').value, phone: $('phone').value, lat: p.lat, lng: p.lng,
        reference: $('reference').value, consent: true, website: $('website').value,
      },
    });
    $('form').classList.add('hidden');
    $('title').textContent = '✅ Cadastro recebido';
    $('subtitle').textContent = 'Obrigado! Você já pode fechar esta página.';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    fail(err.message);
  } finally {
    done();
  }
});

load();
