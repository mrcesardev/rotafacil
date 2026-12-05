/* Equipe: quem acessa o painel. */
const $ = (id) => document.getElementById(id);
let me;

async function load() {
  const users = await api('/api/users');
  $('users').innerHTML = users.map((u) => `
    <li><span class="avatar-sm">${esc(initials(u.name))}</span>
      <div class="grow"><div class="title">${esc(u.name)} <span class="chip ${u.role === 'dono' ? 'info' : ''}">${u.role === 'dono' ? 'Dono' : 'Operador'}</span>${u.id === me.user.id ? ' <span class="muted">(você)</span>' : ''}</div>
        <div class="muted">${esc(u.email)}</div></div>
      ${Shell.isOwner && u.id !== me.user.id ? `<button class="icon ghost danger" data-del="${u.id}" data-name="${esc(u.name)}" title="Remover acesso" aria-label="Remover acesso de ${esc(u.name)}">${icon('trash')}</button>` : ''}</li>`).join('');
}

$('userForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('userForm').reportValidity()) return;
  try {
    await api('/api/users', { method: 'POST', body: { name: $('userName').value, email: $('userEmail').value, password: $('userPassword').value, role: $('userRole').value } });
    toast('Acesso criado. Passe o e-mail e a senha inicial para a pessoa.', 'success');
    ['userName', 'userEmail', 'userPassword'].forEach((id) => { $(id).value = ''; });
    load();
  } catch (err) { toast(err.message, 'error'); }
});

$('users').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-del]');
  if (!b || !await confirmDialog(`Remover o acesso de ${b.dataset.name}?`, 'A pessoa não vai mais conseguir entrar no painel.', 'Remover', true)) return;
  try {
    await api(`/api/users/${b.dataset.del}`, { method: 'DELETE' });
    toast('Acesso removido.', 'success');
  } catch (err) { toast(err.message, 'error'); }
  load();
});

(async () => {
  me = await Shell.boot('equipe');
  document.querySelectorAll('.owner-only').forEach((el) => el.classList.toggle('hidden', !Shell.isOwner));
  await load();
})();
