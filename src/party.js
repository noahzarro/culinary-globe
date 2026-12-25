import * as THREE from 'three';
import { makeSurface, makeTrack } from './track.js';
import { game } from './game.js';
import { FOOTPRINT } from './cityModels.js';

// Where the party is (a floating golden ring), which cities it can travel to (glowing silver balls, only in ticket mode), the glowing route to a hovered / clicked
// city, the "use a ticket?" prompt and the ring's trip along the route after a move. A city is clicked by its ground: a disc reaching the farthest house.
const D2R = Math.PI / 180;
const RING_LIFT = 0.034;                                   // the ring floats this high above the party's city (globe radius = 1)
const BALL_LIFT = 0.03;
const GLOW_LIFT = 0.0008, GLOW_STEP = 0.0012, RAIL_WIDTH = 0.0036;   // the route glow is as wide as the rail bed (KINDS in scripts/track_tiles.py)
const KIND_ORDER = ['rail', 'road', 'ferry'];

const Y = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const basis = (pos) => {                                   // quaternion: local +Y = away from the globe centre, local +X = east
  const n = pos.clone().normalize();
  const east = new THREE.Vector3().crossVectors(Y, n);
  if (east.lengthSq() < 1e-8) east.set(1, 0, 0);
  east.normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(east, n, new THREE.Vector3().crossVectors(east, n)));
};

// hammered gold with a row of engraved marks around the band
function goldTexture() {
  const W = 1024, H = 128, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#c99512'); grad.addColorStop(0.5, '#ffd84a'); grad.addColorStop(1, '#b8860b');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 5000; i++) { g.fillStyle = rnd() < 0.5 ? 'rgba(255,240,150,.08)' : 'rgba(90,50,0,.1)'; g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 5, 1 + rnd() * 3); }
  g.strokeStyle = '#6a3f00'; g.lineWidth = 3; g.lineCap = 'round';
  for (let i = 0; i < 48; i++) {                             // runes: a stem with a few random strokes
    const x = (i + 0.5) * (W / 48), y0 = H * 0.2, y1 = H * 0.8;
    g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1);
    for (let k = 0; k < 3; k++) { const y = y0 + rnd() * (y1 - y0), d = (rnd() < 0.5 ? -1 : 1) * (5 + rnd() * 7); g.moveTo(x, y); g.lineTo(x + d, y + (rnd() - 0.5) * 18); }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

// the party: a golden band like the One Ring, floating, tilted and spinning around the vertical, with a pulsing glow
function ringModel() {
  const band = (rIn, rOut, h) => new THREE.LatheGeometry([[rIn, -h / 2], [rOut, -h / 2], [rOut, h / 2], [rIn, h / 2], [rIn, -h / 2]].map(([x, y]) => new THREE.Vector2(x, y)), 48);
  const g = new THREE.Group(), pivot = new THREE.Group(), tilt = new THREE.Group();
  const gold = new THREE.Mesh(band(0.0085, 0.0122, 0.0055), new THREE.MeshLambertMaterial({ map: goldTexture(), emissive: 0x6a4400, side: THREE.DoubleSide }));
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xffa31a, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const glow = new THREE.Mesh(band(0.0072, 0.0138, 0.0085), glowMat);
  tilt.add(gold, glow);
  pivot.add(tilt);
  pivot.position.y = RING_LIFT;
  g.add(pivot);
  g.userData.animate = (t, speed) => {
    pivot.rotation.y = t * 1.1 * speed;                    // the ring lies flat and turns around the axis perpendicular to the ground
    pivot.position.y = RING_LIFT + Math.sin(t * 1.8) * 0.002;
    glowMat.opacity = 0.14 + 0.1 * Math.sin(t * 3);
  };
  return g;
}

// a small glowing silver ball
const ballGeo = new THREE.SphereGeometry(0.0042, 16, 12), haloGeo = new THREE.SphereGeometry(0.0072, 16, 12);
const ballMat = new THREE.MeshLambertMaterial({ color: 0xe4eaf2, emissive: 0x9aa8bb });
const haloMats = [0, 1].map(() => new THREE.MeshBasicMaterial({ color: 0xcfe0ff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
const ballModel = (halo) => { const g = new THREE.Group(); g.add(new THREE.Mesh(ballGeo, ballMat), new THREE.Mesh(haloGeo, halo)); return g; };

export function createParty({ globe, camera, decor, cities, buildings, chains, controls, canvas }) {
  const byId = new Map(cities.map((c) => [c.id, c]));
  const surf0 = makeSurface(decor, 0), surfGlow = makeSurface(decor, GLOW_LIFT), surfRing = makeSurface(decor, 0.0006);
  const pos = (c, lift = 0) => makeSurface(decor, lift)(c.lon, c.lat);

  // ---- the ground of a city: a disc around its centre reaching the farthest house (that is the touch target)
  const reach = new Map();                                 // id -> { r: model units, k: globe units per model unit }
  for (const e of buildings.cities) {
    const c = byId.get(e.id);
    if (c) reach.set(c.id, { r: Math.max(0.3, ...e.b.map((b) => Math.hypot(b[2], b[3]))), k: FOOTPRINT(c.pop) });
  }
  const groundRadius = (c) => { const g = reach.get(c.id); return g ? g.r * g.k : 0.01; };
  const groundRing = (c) => {                              // the outline of that disc, lying on the terrain
    const g = reach.get(c.id) || { r: 0.5, k: 0.02 }, kDeg = g.k / D2R, cos = Math.max(0.05, Math.cos(c.lat * D2R));
    const P = [];
    for (let i = 0; i <= 64; i++) { const a = (i / 64) * Math.PI * 2; P.push(surfRing(c.lon + (Math.cos(a) * g.r * kDeg) / cos, c.lat - Math.sin(a) * g.r * kDeg)); }
    return P;
  };

  // ---- routes between two cities: first rail, then road, then ferry
  const pathCache = new Map();
  function route(aId, bId) {
    const key = `${aId}-${bId}`;
    if (pathCache.has(key)) return pathCache.get(key);
    const a = byId.get(aId), b = byId.get(bId);
    let best = null;
    for (const kind of KIND_ORDER) {
      const hit = chains[kind].find(({ c }) => (c.a === aId && c.b === bId) || (c.a === bId && c.b === aId));
      if (hit && hit.c.type === kind) { best = hit; break; }
    }
    let chain = best?.chain;
    if (chain) {
      const d = (p, c) => Math.hypot(p[0] - c.lon, p[1] - c.lat);
      if (d(chain[0], a) > d(chain[0], b)) chain = [...chain].reverse();
    }
    const out = { chain, type: best?.c.type, km: best?.c.km };
    pathCache.set(key, out);
    return out;
  }

  // ---- the party marker
  const flag = ringModel();
  flag.visible = false;
  globe.add(flag);
  let shown = null;                                        // id of the city the ring floats over
  let anim = null;                                         // { track, t0, dur, to }
  const flagPos = new THREE.Vector3();
  const setFlag = (p) => { flagPos.copy(p); flag.position.copy(p); flag.quaternion.copy(basis(p)); flag.visible = true; };

  // ---- silver balls over the reachable cities (only while the ticket mode is on)
  const ballRoot = new THREE.Group();
  globe.add(ballRoot);
  let balls = [];                                          // { city, obj, halo, ring, base, phase }
  let ballKey = '';
  const ringMat = () => new THREE.MeshBasicMaterial({ color: 0xcfe0ff, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  function syncBalls() {
    const st = game.state;
    const ids = game.ticketMode && !anim && st && shown === st.current_city?.id ? st.reachable_cities.map((c) => c.id) : [];
    const key = ids.join(',');
    if (key === ballKey) return;
    ballKey = key;
    ballRoot.clear();
    balls = ids.filter((id) => byId.has(id)).map((id, i) => {
      const city = byId.get(id), halo = haloMats[0].clone(), obj = ballModel(halo), mat = ringMat();
      obj.position.copy(pos(city, BALL_LIFT));
      ballRoot.add(obj, ribbon(groundRing(city), 0.0011, mat));
      return { city, obj, halo, mat, base: obj.position.clone(), phase: i * 1.7 };
    });
  }

  // ---- glowing route
  const glowRoot = new THREE.Group();
  globe.add(glowRoot);
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xffd860, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  function ribbon(P, w, mat) {
    const pts = [], idx = [], n = P.length, s = new THREE.Vector3(), t = new THREE.Vector3(), u = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      t.copy(P[Math.min(n - 1, i + 1)]).sub(P[Math.max(0, i - 1)]);
      u.copy(P[i]).normalize();
      s.crossVectors(t, u).normalize().multiplyScalar(w);
      pts.push(P[i].x + s.x, P[i].y + s.y, P[i].z + s.z, P[i].x - s.x, P[i].y - s.y, P[i].z - s.z);
      if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, mat);
    m.frustumCulled = false; m.renderOrder = 5;
    return m;
  }
  const glows = new Map();                                 // target city id -> mesh
  let glowFor = null;
  function showGlow(id) {
    if (id === glowFor) return;
    if (glowFor != null && glows.has(glowFor)) glows.get(glowFor).visible = false;
    glowFor = id;
    if (id == null) return;
    if (!glows.has(id)) {
      const { chain } = route(game.state.current_city.id, id), m = chain ? ribbon(makeTrack(chain, surfGlow, GLOW_STEP).P, RAIL_WIDTH / 2, glowMat) : new THREE.Group();
      glowRoot.add(m); glows.set(id, m);
    }
    glows.get(id).visible = true;
  }

  // ---- state changes
  let first = true;
  function onState() {
    const st = game.state, cur = st?.current_city && byId.get(st.current_city.id);
    if (!cur) { if (!anim) flag.visible = false; return; }
    if (first) {
      first = false; shown = cur.id; setFlag(pos(cur));
      if (!new URLSearchParams(location.search).has('lon')) controls.setView(cur.lon, cur.lat);
    }
    if (cur.id !== shown && !anim) startMove(cur);
  }
  function startMove(to) {
    const { chain } = route(shown, to.id);
    for (const g of glows.values()) glowRoot.remove(g);
    glows.clear(); glowFor = null; hover = null;
    if (!chain) { shown = to.id; setFlag(pos(to)); return; }
    const track = makeTrack(chain, surf0, 0.001);
    anim = { track, t0: performance.now() / 1000, dur: Math.min(7, 2.2 + track.len * 6), to: to.id };
  }
  game.onChange(onState);

  const lerpV = new THREE.Vector3();
  function atDistance(tr, d) {
    const { P, cum } = tr;
    let lo = 0, hi = P.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
    return lerpV.copy(P[lo]).lerp(P[hi], (d - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]));
  }
  const wrapPi = (a) => THREE.MathUtils.euclideanModulo(a + Math.PI, 2 * Math.PI) - Math.PI;

  let hover = null, busy = false;
  function update(time) {
    onState();
    if (!game.ticketMode && hover != null) { hover = null; showGlow(null); canvas.style.cursor = ''; }
    syncBalls();
    const now = performance.now() / 1000;
    let spin = 1;
    if (anim) {
      const k = Math.min(1, (now - anim.t0) / anim.dur), e = k * k * (3 - 2 * k);
      setFlag(atDistance(anim.track, e * anim.track.len));
      spin = 2.5;
      if (!controls.pointers.size) {                       // the view follows the ring
        const r = flagPos.length(), lat = Math.asin(flagPos.y / r) / D2R, lon = Math.atan2(flagPos.z, -flagPos.x) / (2 * Math.PI) * 360 - 180;
        controls.setView((controls.lon + wrapPi(lon * D2R - controls.lon) * 0.1) / D2R, controls.lat / D2R + (lat - controls.lat / D2R) * 0.1);
      }
      if (k >= 1) { shown = anim.to; setFlag(pos(byId.get(shown))); anim = null; }
    }
    if (flag.visible) flag.userData.animate(time, spin);
    for (const b of balls) {
      const hot = hover === b.city.id;
      b.obj.position.copy(b.base).multiplyScalar(1 + Math.sin(time * 2 + b.phase) * 0.003);
      b.obj.scale.setScalar(hot ? 1.5 : 1);
      b.halo.opacity = (hot ? 0.38 : 0.13) + 0.07 * Math.sin(time * 3 + b.phase);
      b.mat.opacity = hot ? 0.7 : 0.22;
    }
    glowMat.opacity = 0.55 + 0.4 * Math.sin(time * 4);
  }

  // ---- hover / click: the touch target is the city's ground disc
  const ray = new THREE.Raycaster(), sphere = new THREE.Sphere(new THREE.Vector3(), 1.003), hit = new THREE.Vector3(), nd = new THREE.Vector2();
  function groundHit(x, y) {                               // point on the globe under the screen point, in globe space (unit length), or null
    nd.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
    ray.setFromCamera(nd, camera);
    if (!ray.ray.intersectSphere(sphere, hit)) return null;
    return globe.worldToLocal(hit).normalize();
  }
  const reachableAt = (x, y) => {
    const p = groundHit(x, y);
    if (!p || !game.ticketMode) return null;
    let best = null, bd = Infinity;
    for (const b of balls) {
      const d = p.distanceTo(pos(b.city).normalize());
      if (d <= groundRadius(b.city) && d < bd) { bd = d; best = b.city; }
    }
    return best;
  };
  const onPartyCity = (x, y) => {                          // the ground of the city the party is in
    const cur = shown != null && !anim ? byId.get(shown) : null, p = cur && groundHit(x, y);
    return !!p && p.distanceTo(pos(cur).normalize()) <= groundRadius(cur);
  };
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons || busy) return;
    const c = game.ticketMode ? reachableAt(e.clientX, e.clientY) : null;
    hover = c ? c.id : null;
    canvas.style.cursor = c || onPartyCity(e.clientX, e.clientY) ? 'pointer' : '';
    showGlow(hover);
  });
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || busy || anim || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6 || performance.now() - down.t > 600) return;
    const c = reachableAt(e.clientX, e.clientY);
    if (c) { hover = c.id; showGlow(c.id); ask(c); }
    else if (onPartyCity(e.clientX, e.clientY)) game.setTicketMode(!game.ticketMode);   // clicking the party's own city is the same as the ticket button
  });

  // ---- "use a ticket?" prompt
  function ask(city) {
    busy = true;
    const st = game.state, info = route(st.current_city.id, city.id);
    const el = (t, a = {}, ...k) => { const n = document.createElement(t); Object.assign(n, a); n.append(...k); return n; };
    const overlay = el('div', { className: 'cg-overlay' });
    const err = el('p', { className: 'err' });
    const close = () => { overlay.remove(); busy = false; hover = null; showGlow(null); canvas.style.cursor = ''; };
    const noTickets = st.tickets < 1;
    const go = el('button', { className: 'gold small', type: 'button', disabled: noTickets, onclick: async () => {
      go.disabled = cancel.disabled = true; err.textContent = '';
      try { await game.move(city.id); game.setTicketMode(false); close(); }
      catch (x) { err.textContent = x.message; go.disabled = noTickets; cancel.disabled = false; }
    } }, 'Use 1 ticket');
    const cancel = el('button', { className: 'gold small', type: 'button', onclick: close }, 'Cancel');
    overlay.append(el('div', { className: 'cg-frame' }, el('div', { className: 'cg-page wood' },
      el('h2', {}, `Travel to ${city.name}?`),
      el('p', {}, `The party moves from ${st.current_city.name} to ${city.name}${info.type ? ` by ${info.type}${info.km ? ` (${Math.round(info.km)} km)` : ''}` : ''}.`),
      el('p', { className: noTickets ? 'warn' : 'muted' }, noTickets ? 'You have no tickets left.' : `This costs 1 ticket. You have ${st.tickets}.`),
      err, el('div', { className: 'cg-row' }, go, cancel)),
      el('button', { className: 'gold cg-close', type: 'button', title: 'Close', onclick: close }, '✕')));
    overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
    document.body.append(overlay);
  }

  return { update, flag };
}
