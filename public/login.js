/* Entrar / criar conta. Depois do login volta para a página pedida (?next=). */
const $ = (id) => document.getElementById(id);
const next = (() => {
  const n = new URLSearchParams(location.search).get('next') || '/painel';
  return n.startsWith('/') && !n.startsWith('//') ? n : '/painel'; // só caminhos do próprio site
})();
let mode = 'login';

// já entrou? vai direto
api('/api/me').then(() => location.replace(next)).catch(() => {});

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  mode = b.dataset.mode;
  document.querySelectorAll('.tabs button').forEach((x) => {
    x.classList.toggle('active', x === b);
    x.setAttribute('aria-selected', x === b);
  });
  const reg = mode === 'register';
  $('nameField').classList.toggle('hidden', !reg);
  $('pwHint').classList.toggle('hidden', !reg);
  $('authOrg').required = reg;
  $('authName').required = reg;
  $('authPassword').autocomplete = reg ? 'new-password' : 'current-password';
  $('authSubmit').textContent = reg ? 'Criar conta' : 'Entrar';
  $('authError').classList.add('hidden');
  (reg ? $('authOrg') : $('authEmail')).focus();
}));

// vindo da página inicial com "Criar conta": abre direto na aba de cadastro
if (location.hash === '#criar-conta') document.querySelector('.tabs button[data-mode="register"]').click();

$('pwToggle').addEventListener('click', () => {
  const show = $('authPassword').type === 'password';
  $('authPassword').type = show ? 'text' : 'password';
  $('pwToggle').setAttribute('aria-label', show ? 'Esconder senha' : 'Mostrar senha');
});

$('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('authError').classList.add('hidden');
  const done = busy($('authSubmit'), mode === 'register' ? 'Criando conta…' : 'Entrando…');
  try {
    await api(`/api/auth/${mode}`, {
      method: 'POST',
      body: { org_name: $('authOrg').value, user_name: $('authName').value, email: $('authEmail').value, password: $('authPassword').value },
    });
    location.replace(next);
  } catch (err) {
    $('authError').textContent = err.message;
    $('authError').classList.remove('hidden');
    done();
  }
});
