/* Utilitários compartilhados entre o painel e a página do entregador. */
const COLORS = ['#1f77b4', '#d62728', '#2ca02c', '#9467bd', '#ff7f0e', '#17becf', '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22'];

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Erro ${res.status}`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Aviso rápido. kind: '' | 'success' | 'error'. */
function toast(msg, ms = 3500, kind = '') {
  if (typeof ms === 'string') { kind = ms; ms = 3500; }
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? Math.max(ms, 5000) : ms);
}

// ---------- ícones (SVG em linha, traço herdando a cor do texto) ----------
const ICONS = {
  truck: '<path d="M3 6h11v9H3z"/><path d="M14 9h4l3 3v3h-7"/><circle cx="7" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/>',
  pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/>',
  route: '<circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="5" r="2.2"/><path d="M8.2 19H16a3.5 3.5 0 0 0 0-7H8a3.5 3.5 0 0 1 0-7h7.8"/>',
  link: '<path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5M5 12h11"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  card: '<rect x="3" y="5.5" width="18" height="13" rx="2"/><path d="M3 10h18M7 15h4"/>',
  nav: '<path d="M3 11 21 3l-8 18-2-8-8-2z"/>',
  locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  chat: '<path d="M20 12a8 8 0 0 1-11.8 7L4 20l1.1-4A8 8 0 1 1 20 12z"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
  home: '<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  bike: '<circle cx="5.5" cy="17" r="3"/><circle cx="18.5" cy="17" r="3"/><path d="M5.5 17 9 9h5l4.5 8M12 9l2-4h3"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4.3L4 9"/><path d="M4 4v5h5"/><path d="M4 13a8 8 0 0 0 14.3 4.3L20 15"/><path d="M20 20v-5h-5"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M4 20h16"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/>',
  grid: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6l-8-3z"/><path d="m9 12 2 2 4-4"/>',
  alert: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17.5v.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
};
function icon(name, extra = '') {
  return `<svg class="ico ${extra}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}
/** Troca <i data-icon="nome"></i> pelo SVG (para o HTML estático). */
function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon, el.className); });
}
document.addEventListener('DOMContentLoaded', () => hydrateIcons());
if (document.readyState !== 'loading') hydrateIcons();

// ---------- diálogos (substituem prompt/confirm do navegador) ----------
/**
 * Abre um diálogo e resolve com os valores dos campos (objeto), true (sem campos) ou null (cancelado).
 * fields: [{ name, label, value, placeholder, type: 'text'|'textarea'|'tel', quick: ['opção', …] }]
 */
function ask({ title, message = '', fields = [], ok = 'Confirmar', cancel = 'Cancelar', danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal';
    const inputs = fields.map((f, i) => {
      const id = `askf${i}`;
      const common = `id="${id}" name="${esc(f.name)}" placeholder="${esc(f.placeholder || '')}"${f.required ? ' required' : ''}`;
      const control = f.type === 'textarea'
        ? `<textarea ${common} rows="${f.rows || 3}">${esc(f.value || '')}</textarea>`
        : f.type === 'select'
        ? `<select id="${id}" name="${esc(f.name)}">${f.options.map(([v, l]) => `<option value="${esc(v)}"${v === f.value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`
        : `<input ${common} type="${f.type || 'text'}" value="${esc(f.value || '')}" autocomplete="off">`;
      const quick = f.quick ? `<div class="quick">${f.quick.map((q) => `<button type="button" data-quick="${id}">${esc(q)}</button>`).join('')}</div>` : '';
      return `<label for="${id}">${esc(f.label)}</label>${control}${quick}`;
    }).join('');
    dlg.innerHTML = `
      <form method="dialog">
        <div class="modal-head"><h2>${esc(title)}</h2>
          <button type="button" class="icon ghost" data-close aria-label="Fechar">${icon('x')}</button></div>
        <div class="modal-body">${message ? `<p class="muted" style="font-size:.92rem">${message}</p>` : ''}${inputs}</div>
        <div class="modal-foot">
          <button type="button" data-close>${esc(cancel)}</button>
          <button type="submit" class="${danger ? 'danger-solid' : 'primary'}">${esc(ok)}</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    let result = null;
    const form = dlg.querySelector('form');
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
      const q = e.target.closest('[data-quick]');
      if (q) { const inp = dlg.querySelector(`#${q.dataset.quick}`); inp.value = q.textContent; inp.focus(); }
    });
    form.addEventListener('submit', (e) => {
      if (!form.reportValidity()) { e.preventDefault(); return; }
      result = fields.length ? Object.fromEntries(fields.map((f) => [f.name, form.elements[f.name].value])) : true;
    });
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    dlg.showModal();
    const first = dlg.querySelector('input, textarea, select');
    if (first) { first.focus(); first.select?.(); } else dlg.querySelector('[type=submit]').focus();
  });
}
const confirmDialog = (title, message, ok = 'Confirmar', danger = false) => ask({ title, message, ok, danger });

/** Abre/fecha um <dialog> já existente na página. */
function openModal(id) {
  const d = document.getElementById(id);
  if (!d.dataset.wired) {
    d.dataset.wired = '1';
    d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
  }
  d.showModal();
}

/** Botão em carregamento: desabilita e mostra o texto temporário. Devolve a função que restaura. */
function busy(btn, text) {
  if (!btn) return () => {};
  const html = btn.innerHTML;
  btn.disabled = true;
  btn.classList.add('loading');
  if (text) btn.textContent = text;
  return () => { btn.disabled = false; btn.classList.remove('loading'); btn.innerHTML = html; };
}

/** (62) 99988-7766 a partir de qualquer formato brasileiro. */
function fmtPhone(p) {
  let d = String(p || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.length > 11 && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return p;
}
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

function fmtKm(m) { return `${(m / 1000).toFixed(1).replace('.', ',')} km`; }
function fmtDuration(s) {
  const min = Math.round(s / 60);
  return min >= 60 ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}` : `${min} min`;
}

/** Chip "3 entregas" quando o mesmo destinatário recebe mais de uma entrega na parada. */
function qtyChip(n) {
  return n > 1 ? `<span class="chip qty" title="${n} entregas para este destinatário">📦 ${n} entregas</span>` : '';
}
/** Número da parada na rota; concluída fica fora da sequência (✓), pendente ainda sem rota (•). */
function stopLabel(s) {
  return s.status !== 'pendente' ? '✓' : s.stop_order || '•';
}

function numberedIcon(n, color, hl = false) {
  return L.divIcon({
    className: '',
    html: `<div class="pin${hl ? ' hl' : ''}" style="background:${color}"><span>${esc(n)}</span></div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 28],
    popupAnchor: [0, -24],
  });
}
function depotIcon() {
  return L.divIcon({ className: '', html: `<div class="depot-pin">${icon('home')}</div>`, iconSize: [32, 32], iconAnchor: [16, 16] });
}

function navLinks(lat, lng) {
  return {
    google: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`,
    waze: `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`,
  };
}

function waPhone(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = '55' + d; // número brasileiro sem DDI
  return d;
}

async function makeMap(el) {
  const cfg = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
  const map = L.map(el, { zoomControl: true }).setView([-15.78, -47.93], 4);
  const streets = L.tileLayer(cfg.tileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: cfg.tileAttribution || '&copy; colaboradores do OpenStreetMap',
  }).addTo(map);
  if (cfg.satelliteUrl) {
    const sat = L.tileLayer(cfg.satelliteUrl, { maxZoom: 19, attribution: cfg.satelliteAttribution || '' });
    L.control.layers({ Mapa: streets, Satélite: sat }, null, { position: 'topright' }).addTo(map);
  }
  return { map, cfg };
}

/* ---------- telemetria própria: erros do navegador e uso do painel ----------
   Vai só para o nosso servidor (/api/telemetry). Mensagens são limpas lá
   (sem e-mails, telefones e coordenadas). No máximo 5 erros por página aberta. */
const Telemetry = (() => {
  const seen = new Set();
  const post = (url, body) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    credentials: 'same-origin', keepalive: true,
  }).catch(() => {});
  function report(message, stack) {
    const msg = String(message || '').slice(0, 500);
    if (!msg || seen.has(msg) || seen.size >= 5) return;
    seen.add(msg);
    post('/api/telemetry/error', { message: msg, stack: String(stack || '').slice(0, 4000), page: location.pathname });
  }
  window.addEventListener('error', (e) => {
    if (!e.message || e.message === 'Script error.' || /ResizeObserver loop/.test(e.message)) return;
    if (e.filename && !e.filename.startsWith(location.origin)) return; // extensões e scripts de fora
    report(e.message, e.error?.stack || `${e.filename}:${e.lineno}:${e.colno}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    if (r && r.status) return; // resposta de erro da API: o servidor já registrou o que importa
    report(r?.message || String(r), r?.stack);
  });
  return { report, track: (kind, name) => post('/api/telemetry/usage', { kind, name }) };
})();
/** Registra o uso de uma função do painel (só o nome, ex.: 'entregas.csv'). */
const track = (name) => Telemetry.track('action', name);
