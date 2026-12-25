// Client for the culinary backend (../culinary-backend). Base URL: VITE_API_URL at build time, default is the local dev backend.
const BASE = (import.meta.env.VITE_API_URL || 'http://localhost:8000').replace(/\/$/, '');
const KEY = 'cg-auth';

let tokens = (() => { try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; } })();
const listeners = new Set();
const saveTokens = (t) => {
  tokens = t;
  if (t) localStorage.setItem(KEY, JSON.stringify(t)); else localStorage.removeItem(KEY);
  listeners.forEach((f) => f(!!t));
};

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function send(path, { method = 'GET', json, form, auth = true } = {}) {
  const headers = {};
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = new URLSearchParams(form);
  if (auth && tokens) headers.Authorization = `Bearer ${tokens.access_token}`;
  let res;
  try { res = await fetch(BASE + path, { method, headers, body }); }
  catch { throw new ApiError(0, 'Cannot reach the server'); }
  return res;
}

const detail = async (res) => {
  try {
    const d = (await res.json()).detail;
    return typeof d === 'string' ? d : Array.isArray(d) ? d.map((e) => e.msg).join(', ') : res.statusText;
  } catch { return res.statusText; }
};

let refreshing = null;
function refresh() {
  refreshing ??= (async () => {
    try {
      const res = await send('/auth/refresh', { method: 'POST', json: { refresh_token: tokens.refresh_token }, auth: false });
      if (!res.ok) { saveTokens(null); return false; }
      saveTokens(await res.json());
      return true;
    } finally { refreshing = null; }
  })();
  return refreshing;
}

async function request(path, opts) {
  let res = await send(path, opts);
  if (res.status === 401 && opts?.auth !== false && tokens && await refresh()) res = await send(path, opts);
  if (!res.ok) {
    if (res.status === 401 && opts?.auth !== false) saveTokens(null);
    throw new ApiError(res.status, await detail(res));
  }
  return res.status === 204 ? null : res.json();
}

export const api = {
  get loggedIn() { return !!tokens; },
  onAuthChange(f) { listeners.add(f); },
  async login(username, password) { saveTokens(await request('/auth/login', { method: 'POST', form: { username, password }, auth: false })); },
  async register(username, password, invite_code) { saveTokens(await request('/auth/register', { method: 'POST', json: { username, password, invite_code }, auth: false })); },
  async logout() {
    const t = tokens;
    saveTokens(null);
    if (t) await send('/auth/logout', { method: 'POST', json: { refresh_token: t.refresh_token }, auth: false }).catch(() => {});
  },
  me: () => request('/auth/me'),
  state: () => request('/state'),
  nextEvent: () => request('/events/next'),
  participants: (id) => request(`/events/${id}/signups`),
  move: (eventId, cityId) => request(`/events/${eventId}/move`, { method: 'POST', json: { city_id: cityId } }),
  signup: (id) => request(`/events/${id}/signup`, { method: 'POST' }),
};
