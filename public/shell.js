/* Casca do painel: menu lateral, proteção de login e menu no celular.
   Cada página chama `Shell.boot('chave')` e recebe os dados da conta (/api/me). */
const NAV = [
  { group: 'Operação', items: [
    { key: 'inicio', href: '/', label: 'Início', icon: 'grid' },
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
    return this.me;
  },
  get isOwner() { return this.me?.user?.role === 'dono'; },
  render(active) {
    const me = this.me;
    const nav = document.getElementById('nav');
    nav.innerHTML = `
      <div class="nav-brand"><a href="/" class="brand"><span class="brand-mark">${icon('route')}</span>RotaFácil</a>
        <button type="button" class="icon ghost nav-close" aria-label="Fechar menu">${icon('x')}</button></div>
      <div class="nav-org" title="${esc(me.name)}">${esc(me.name)}</div>
      <div class="nav-scroll">
        ${NAV.map((g) => `<div class="nav-group">${esc(g.group)}</div>
          ${g.items.map((i) => `<a href="${i.href}" class="nav-item ${i.key === active ? 'active' : ''}" ${i.key === active ? 'aria-current="page"' : ''}>${icon(i.icon)}<span>${esc(i.label)}</span></a>`).join('')}`).join('')}
      </div>
      <div class="nav-user">
        <span class="avatar-sm">${esc(initials(me.user.name))}</span>
        <div class="grow"><div class="nm">${esc(me.user.name)}</div><div class="muted">${me.user.role === 'dono' ? 'Dono' : 'Operador'}</div></div>
        <button type="button" class="icon ghost" id="navLogout" aria-label="Sair" title="Sair">${icon('logout')}</button>
      </div>`;
    const cur = NAV.flatMap((g) => g.items).find((i) => i.key === active);
    const bar = document.getElementById('pagebar');
    if (bar) {
      bar.insertAdjacentHTML('afterbegin', `<button type="button" class="icon ghost nav-open" aria-label="Abrir menu">${icon('menu')}</button>`);
      if (!bar.querySelector('h1') && cur) bar.insertAdjacentHTML('beforeend', `<h1>${esc(cur.label)}</h1>`);
    }
    document.title = `${cur ? cur.label : 'Painel'} · RotaFácil`;
    const shell = document.querySelector('.shell');
    document.addEventListener('click', (e) => {
      if (e.target.closest('.nav-open')) shell.classList.add('nav-shown');
      else if (e.target.closest('.nav-close') || e.target.classList.contains('nav-scrim')) shell.classList.remove('nav-shown');
    });
    if (!shell.querySelector('.nav-scrim')) shell.insertAdjacentHTML('beforeend', '<div class="nav-scrim"></div>');
    document.getElementById('navLogout').addEventListener('click', async () => {
      if (!await confirmDialog('Sair da conta?', 'Você vai precisar entrar de novo com e-mail e senha.', 'Sair')) return;
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      location.href = '/entrar';
    });
  },
};

/* utilitários de data compartilhados pelas páginas do painel */
const brDate = (iso) => String(iso).split('-').reverse().join('/');
function shiftDate(iso, days) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
