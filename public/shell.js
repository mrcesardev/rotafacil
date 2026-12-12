/* Casca do painel: menu lateral, proteção de login e menu no celular.
   Cada página chama `Shell.boot('chave')` e recebe os dados da conta (/api/me). */
/** Versão do painel (front). Mantida igual à do package.json pelo teste test/version.test.js. */
const APP_VERSION = '0.10.0';

const NAV = [
  { group: 'Operação', items: [
    { key: 'inicio', href: '/painel', label: 'Início', icon: 'grid' },
    { key: 'operacao', href: '/operacao', label: 'Operação do dia', icon: 'map' },
    { key: 'entregas', href: '/entregas', label: 'Entregas', icon: 'inbox' },
  ] },
  { group: 'Cadastros', items: [
    { key: 'entregadores', href: '/entregadores', label: 'Entregadores', icon: 'bike' },
    { key: 'clientes', href: '/clientes', label: 'Clientes', icon: 'users' },
  ] },
  { group: 'Análise', items: [
    { key: 'relatorios', href: '/relatorios', label: 'Relatórios', icon: 'chart' },
  ] },
  { group: 'Conta', items: [
    { key: 'equipe', href: '/equipe', label: 'Equipe', icon: 'shield' },
    { key: 'plano', href: '/plano', label: 'Plano e cobrança', icon: 'card' },
    { key: 'configuracoes', href: '/configuracoes', label: 'Configurações', icon: 'settings' },
  ] },
];

const Shell = {
  me: null,
  async boot(active) {
    try {
      this.me = await api('/api/me');
    } catch (e) {
      if (e.status === 401) {
        location.replace(`/entrar?next=${encodeURIComponent(location.pathname + location.search)}`);
        return new Promise(() => {}); // a página não continua
      }
      throw e;
    }
    this.render(active);
    Telemetry.track('page', active);
    return this.me;
  },
  get isOwner() { return this.me?.user?.role === 'dono'; },
  render(active) {
    const me = this.me;
    const nav = document.getElementById('nav');
    const groups = me.user.is_admin
      ? [...NAV, { group: 'Administração', items: [{ key: 'admin', href: '/admin', label: 'Painel admin', icon: 'eye' }] }]
      : NAV;
    nav.innerHTML = `
      <div class="nav-brand"><a href="/painel" class="brand"><span class="brand-mark">${icon('route')}</span>RotaFácil</a>
        <button type="button" class="icon ghost nav-close" aria-label="Fechar menu">${icon('x')}</button></div>
      <div class="nav-org" title="${esc(me.name)}">${esc(me.name)}</div>
      <div class="nav-scroll">
        ${groups.map((g) => `<div class="nav-group">${esc(g.group)}</div>
          ${g.items.map((i) => `<a href="${i.href}" class="nav-item ${i.key === active ? 'active' : ''}" ${i.key === active ? 'aria-current="page"' : ''}>${icon(i.icon)}<span>${esc(i.label)}</span></a>`).join('')}`).join('')}
      </div>
      <button type="button" class="nav-item nav-feedback" id="navFeedback">${icon('chat')}<span>Enviar sugestão</span></button>
      <div class="nav-user">
        <span class="avatar-sm">${esc(initials(me.user.name))}</span>
        <div class="grow"><div class="nm">${esc(me.user.name)}</div><div class="muted">${me.user.role === 'dono' ? 'Dono' : 'Operador'}</div></div>
        <button type="button" class="icon ghost" id="navLogout" aria-label="Sair" title="Sair">${icon('logout')}</button>
      </div>
      <div class="nav-version">RotaFácil v${APP_VERSION}</div>`;
    const cur = groups.flatMap((g) => g.items).find((i) => i.key === active);
    const bar = document.getElementById('pagebar');
    if (bar) {
      bar.insertAdjacentHTML('afterbegin', `<button type="button" class="icon ghost nav-open" aria-label="Abrir menu">${icon('menu')}</button>`);
      if (!bar.querySelector('h1') && cur) bar.insertAdjacentHTML('beforeend', `<h1>${esc(cur.label)}</h1>`);
    }
    document.title = `${cur ? cur.label : 'Painel'} · RotaFácil`;
    const banner = active === 'plano' ? null : billingBanner(me.billing, this.isOwner);
    if (bar && banner) bar.insertAdjacentHTML('afterend', banner);
    const shell = document.querySelector('.shell');
    document.addEventListener('click', (e) => {
      if (e.target.closest('.nav-open')) shell.classList.add('nav-shown');
      else if (e.target.closest('.nav-close') || e.target.classList.contains('nav-scrim')) shell.classList.remove('nav-shown');
    });
    if (!shell.querySelector('.nav-scrim')) shell.insertAdjacentHTML('beforeend', '<div class="nav-scrim"></div>');
    document.getElementById('navFeedback').addEventListener('click', () => {
      shell.classList.remove('nav-shown');
      sendFeedback();
    });
    document.getElementById('navLogout').addEventListener('click', async () => {
      if (!await confirmDialog('Sair da conta?', 'Você vai precisar entrar de novo com e-mail e senha.', 'Sair')) return;
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      location.href = '/entrar';
    });
  },
};

/** Faixa de aviso de cobrança: teste acabando, pagamento pendente/atrasado ou conta bloqueada. */
function billingBanner(b, owner) {
  if (!b || !b.enforced) return null;
  const when = (n) => (n <= 0 ? 'hoje' : n === 1 ? 'amanhã' : `em ${n} dias`);
  const until = b.until ? brDate(b.until) : '';
  const msgs = {
    teste: b.trial_days_left <= 3 && ['info', `Seu teste grátis termina ${when(b.trial_days_left)}. Escolha um plano para não interromper a operação.`, 'Ver planos'],
    aguardando: ['info', 'Assinatura criada: falta pagar a primeira fatura.', 'Ver fatura'],
    atrasado: ['warn', `Pagamento em atraso. A operação continua liberada até ${until}.`, 'Regularizar'],
    cancelado: ['info', `Assinatura cancelada. O acesso continua até ${until}.`, 'Assinar de novo'],
    bloqueado: ['bad', 'Seu teste acabou. O histórico e os relatórios continuam abertos, mas para lançar entregas e gerar rotas é preciso um plano.', 'Escolher plano'],
  };
  const m = msgs[b.state];
  if (!m) return null;
  const [kind, text, cta] = m;
  return `<div class="billing-banner ${kind}" role="status">${icon(kind === 'info' ? 'clock' : 'alert')}<span>${esc(text)}</span>
    ${owner ? `<a href="/plano" class="btn small ${kind === 'info' ? '' : 'primary'}">${esc(cta)}</a>` : '<span class="muted">Fale com o dono da conta.</span>'}</div>`;
}

/** Sugestão, problema ou elogio: vai para o painel de administração do RotaFácil. */
async function sendFeedback() {
  const r = await ask({
    title: 'Enviar sugestão',
    message: 'Conte o que podemos melhorar, um problema que encontrou ou algo de que gostou. A equipe do RotaFácil lê todas as mensagens.',
    fields: [
      { name: 'kind', label: 'Tipo', type: 'select', value: 'sugestao', options: [['sugestao', '💡 Sugestão'], ['problema', '🐞 Problema'], ['elogio', '👏 Elogio']] },
      { name: 'message', label: 'Mensagem', type: 'textarea', rows: 5, required: true, placeholder: 'Ex.: seria ótimo poder…' },
    ],
    ok: 'Enviar',
  });
  if (!r) return;
  try {
    await api('/api/feedback', { method: 'POST', body: { ...r, page: location.pathname } });
    toast('Obrigado! Sua mensagem foi enviada.', 'success');
  } catch (e) { toast(e.message, 'error'); }
}

/* utilitários de data compartilhados pelas páginas do painel */
const brDate = (iso) => String(iso).split('-').reverse().join('/');
function shiftDate(iso, days) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
