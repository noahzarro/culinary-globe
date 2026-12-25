// Fullscreen landing page: log in or sign up. Resolves once the user is authenticated; the globe is only loaded after that.
import './ui.css';
import { api } from './api.js';

export async function requireLogin() {
  if (api.loggedIn) {
    try { await api.me(); return; } catch (e) { if (e.status === 0) return; } // offline: let the stored session in
  }
  await new Promise((done) => {
    const gate = document.createElement('div');
    gate.id = 'cg-gate';
    gate.className = 'wood';
    document.body.append(gate);
    let mode = 'login';
    const draw = () => {
      const el = (t, a = {}, ...k) => { const n = document.createElement(t); Object.assign(n, a); n.append(...k); return n; };
      const err = el('p', { className: 'err' });
      const u = el('input', { autocomplete: 'username', required: true });
      const p = el('input', { type: 'password', required: true, autocomplete: mode === 'login' ? 'current-password' : 'new-password' });
      const code = el('input', { autocomplete: 'off', required: true });
      const submit = el('button', { className: 'gold small', type: 'submit' }, mode === 'login' ? 'Log in' : 'Sign up');
      const form = el('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          submit.disabled = true; err.textContent = '';
          try {
            if (mode === 'login') await api.login(u.value.trim(), p.value); else await api.register(u.value.trim(), p.value, code.value.trim());
            gate.remove(); done();
          } catch (x) { err.textContent = x.message; submit.disabled = false; }
        },
      }, el('label', {}, 'Username', u), el('label', {}, 'Password', p), ...(mode === 'register' ? [el('label', {}, 'Invite code', code)] : []), err, el('div', { className: 'cg-row' }, submit));
      const tab = (m, t) => el('button', { className: 'gold small' + (mode === m ? ' on' : ''), type: 'button', onclick: () => { mode = m; draw(); } }, t);
      gate.replaceChildren(
        el('h1', { className: 'title' }, 'Culinary Globe'),
        el('p', { className: 'tagline' }, 'A dinner party around the world'),
        el('div', { className: 'cg-page wood' }, el('div', { className: 'cg-tabs', style: 'margin-top:0' }, tab('login', 'Log in'), tab('register', 'Sign up')),
          ...(mode === 'register' ? [el('p', { className: 'muted' }, 'You need an invite code to sign up.')] : []), form),
      );
      u.focus();
    };
    draw();
  });
}
