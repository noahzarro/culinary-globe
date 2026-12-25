// User interface: wooden menu bar with golden buttons (account, event, tickets, info) and the pages it opens. Talks to the backend via api.js.
import './ui.css';
import { api } from './api.js';
import { game as store } from './game.js';
import { EDIT } from './dataBase.js';


const ICONS = {
  account: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
  event: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>',
};

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k);
  return el;
}

const fmt = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
function left(iso) {
  const s = Math.max(0, (new Date(iso) - Date.now()) / 1000);
  const d = Math.floor(s / 86400), hr = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}min` : `${Math.max(1, m)}min`;
}

function init() {
  const bar = h('div', { id: 'cg-bar', class: 'wood' });
  const modal = h('div', { id: 'cg-modal' });
  document.body.append(modal, bar);

  const goldBtn = (label, icon, onclick) => h('button', { class: 'gold', type: 'button', onclick },
    (() => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = ICONS[icon]; return s; })(), label);

  let current = null; // name of the open page
  const close = () => { modal.classList.remove('open'); modal.replaceChildren(); current = null; buttons.forEach((b) => b.classList.remove('on')); };
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) close(); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') { close(); store.setTicketMode(false); } });

  let timer = null;
  const open = (name, build) => {
    if (current === name) return close();
    close();
    store.setTicketMode(false);
    current = name;
    clearInterval(timer);
    const page = h('div', { class: 'cg-page wood' });
    modal.append(h('div', { class: 'cg-frame' }, page, h('button', { class: 'gold cg-close', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: close }, '✕')));
    modal.classList.add('open');
    buttons.forEach((b) => b.classList.toggle('on', b.dataset.page === name));
    build(page);
  };
  const rerender = (name, build) => { if (current === name) { current = null; open(name, build); } };

  // ---- tickets counter
  const ticketNum = h('span', { class: 'num' }, '–');
  const tickets = h('button', { class: 'gold', type: 'button', title: 'Use a ticket: pick a city to travel to', onclick: () => { close(); store.setTicketMode(!store.ticketMode); } }, ticketNum, 'Tickets');
  const hint = h('div', { id: 'cg-hint', class: 'wood' }, 'Pick a city with a silver ball to travel there');
  document.body.append(hint);
  store.onMode((on) => { tickets.classList.toggle('on', on); hint.classList.toggle('show', on); });
  let user = null, game = null;
  async function loadUser() {
    if (!api.loggedIn) { user = game = null; ticketNum.textContent = '–'; return; }
    try {
      [user] = await Promise.all([api.me(), store.refresh()]);
      game = store.state;
      ticketNum.textContent = user.tickets;
    } catch { /* offline: keep the last values */ }
  }

  store.onChange((s) => { game = s; if (s) ticketNum.textContent = s.tickets; });

  // ---- account page
  function accountPage(page) { profile(page); }
  function profile(page) {
    const city = game?.current_city;
    page.append(
      h('h2', {}, user?.username ?? 'Account'),
      user?.is_admin && h('span', { class: 'cg-badge' }, 'admin'),
      h('h3', {}, 'Tickets'), h('p', {}, h('b', {}, String(user?.tickets ?? '–')), ' available'),
      h('h3', {}, 'The party is in'), h('p', {}, city ? `${city.name}, ${city.country}` : 'not started yet'),
      game?.reachable_cities?.length > 0 && h('p', { class: 'muted' }, 'Next stops: ' + game.reachable_cities.map((c) => c.name).join(', ')),
      h('div', { class: 'cg-row' }, h('button', { class: 'gold small', type: 'button', onclick: async () => { await api.logout(); await loadUser(); rerender('account', accountPage); } }, 'Log out')),
    );
    if (!user) loadUser().then(() => rerender('account', accountPage));
  }
  const openAccount = () => open('account', accountPage);

  // ---- event page
  function eventPage(page) {
    if (!api.loggedIn) {
      page.append(h('h2', {}, 'Next event'), h('p', {}, 'Please log in to see the next event.'),
        h('div', { class: 'cg-row' }, h('button', { class: 'gold small', type: 'button', onclick: openAccountForced }, 'Log in')));
      return;
    }
    page.append(h('h2', {}, 'Next event'), h('p', { class: 'muted' }, 'Loading…'));
    load();
    async function load() {
      let ev, people = [];
      try {
        ev = await api.nextEvent();
        if (ev) people = await api.participants(ev.id);
      } catch (x) { return page.replaceChildren(h('h2', {}, 'Next event'), h('p', { class: 'err' }, x.message)); }
      if (current !== 'event') return;
      draw(ev, people);
    }
    function draw(ev, people, msg = '') {
      if (!ev) return page.replaceChildren(h('h2', {}, 'Next event'), h('p', {}, 'No event is planned yet. Check back soon!'));
      const votingOpen = new Date(ev.tickets_valid_until) > Date.now();
      const started = new Date(ev.happens_at) <= Date.now();
      const cap = ev.capacity > 0 ? ev.capacity : null;
      const err = h('p', { class: 'err' }, msg);
      const join = h('button', { class: 'gold small', type: 'button', disabled: ev.signed_up || ev.full || started,
        onclick: async () => {
          join.disabled = true; err.textContent = '';
          try { ev = await api.signup(ev.id); people = await api.participants(ev.id); await loadUser(); draw(ev, people); }
          catch (x) { try { ev = await api.nextEvent(); people = await api.participants(ev.id); } catch { /* keep */ } draw(ev, people, x.message); }
        } }, ev.signed_up ? 'You are signed up' : ev.full ? 'Event is full' : started ? 'Sign-ups closed' : 'Sign up');
      const vote = h('p', { class: votingOpen ? 'ok' : 'warn' });
      const tick = () => { vote.textContent = votingOpen && new Date(ev.tickets_valid_until) > Date.now()
        ? `Voting is open until ${fmt(ev.tickets_valid_until)} (${left(ev.tickets_valid_until)} left)` : 'Voting is finished'; };
      tick(); timer = setInterval(tick, 30000);
      page.replaceChildren(
        h('h2', {}, ev.title),
        h('p', {}, '📅 ' + fmt(ev.happens_at)),
        ev.description && h('p', {}, ev.description),
        vote,
        h('h3', {}, `Participants (${ev.signup_count}${cap ? ' / ' + cap : ''})`),
        people.length ? h('ul', { class: 'cg-people' }, people.map((p) =>
          h('li', {}, h('span', { class: 'pos' }, p.position), h('span', { class: p.user_id === user?.id ? 'me' : '' }, p.username))))
          : h('p', { class: 'muted' }, 'Nobody has signed up yet. Be the first!'),
        !ev.signed_up && !ev.full && !started && people.length < 3 && h('p', { class: 'muted' }, 'The first 3 to sign up get a free ticket.'),
        err,
        h('div', { class: 'cg-row' }, join),
      );
    }
  }
  const openAccountForced = () => { close(); openAccount(); };

  // ---- info page
  const infoPage = (page) => page.append(
    h('h2', {}, 'Culinary Globe'),
    h('p', {}, 'Our culinary party travels the world by train, road and ferry. Every event it sits in a city; with tickets you decide where it goes next.'),
    h('h3', {}, 'How it works'),
    h('p', {}, '• Sign up with an invite code and log in.'),
    h('p', {}, '• Join the next event. The first 3 to sign up get a free ticket.'),
    h('p', {}, '• A ticket moves the party to a connected city, as long as voting is open.'),
    h('p', {}, '• When voting is finished the party stays where it is.'),
    h('h3', {}, 'Controls'),
    h('p', {}, 'Drag to turn the globe, scroll or pinch to zoom.'),
  );

  const account = goldBtn('Account', 'account', openAccount);
  const event = goldBtn('Event', 'event', () => open('event', eventPage));
  const info = goldBtn('Info', 'info', () => open('info', infoPage));
  account.dataset.page = 'account'; event.dataset.page = 'event'; info.dataset.page = 'info';
  const buttons = [account, event, info];
  bar.append(account, event, tickets, info);

  api.onAuthChange((on) => { if (on) loadUser(); else location.reload(); });
  loadUser();
  addEventListener('focus', loadUser);
}

if (!EDIT) init();
