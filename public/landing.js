/* Landing page: menu no celular e botões de quem já está logado. */
(function () {
  const btn = document.getElementById('menuBtn');
  const nav = document.getElementById('nav');
  const close = () => {
    nav.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
  };
  btn.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    btn.setAttribute('aria-expanded', String(open));
  });
  nav.addEventListener('click', (e) => { if (e.target.closest('a')) close(); });

  // header com sombra depois de rolar
  const top = document.querySelector('.top');
  const onScroll = () => top.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // já logado: troca "Entrar / Criar conta" por "Abrir painel"
  fetch('/api/me', { credentials: 'same-origin' })
    .then((r) => {
      if (!r.ok) return;
      document.querySelectorAll('[data-guest]').forEach((el) => el.classList.add('hidden'));
      document.querySelectorAll('[data-member]').forEach((el) => el.classList.remove('hidden'));
    })
    .catch(() => {});
})();
