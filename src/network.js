import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

// Network tool (?mode=network): rail networks as straight lines (one color per network), all cities as
// markers, and manual connections (rail / road / ferry) between two picked cities, with export / import.
const D2R = Math.PI / 180;
const LIFT = 0.008;            // line height above the terrain
const ARC_STEP = 0.008;        // radians between line samples
const STORE_PREFIX = 'culinary-globe.';
const TYPES = {
  rail: { color: 0xffffff, label: 'Rail', width: 3.5, dashed: false },
  road: { color: 0xff9f1c, label: 'Road', width: 3.5, dashed: false },
  ferry: { color: 0x2ee6e6, label: 'Ferry', width: 3.5, dashed: true },
};
const NO_NET = new THREE.Color(0x77797f);

export async function createNetworkTool({ globe, camera, renderer, decor, controls, baseUrl }) {
  const cities = await (await fetch(baseUrl + 'cities.json')).json();
  const allConnections = (await (await fetch(baseUrl + 'connections.json')).json()).connections;
  // the automatic rails (src 'ne', from Natural Earth) are the base networks: not editable here, they only connect and colour the cities;
  // everything else is the hand-made set this tool edits and exports
  const rails = { routes: allConnections.filter((c) => c.src === 'ne'), networks: [] };
  const committedRaw = allConnections.filter((c) => c.src !== 'ne');
  const n = cities.length, byId = new Map(cities.map((c, i) => [c.id, i]));
  const cityNet = new Map();                                              // city id -> index in rails.networks (networks named after Zürich's, else the biggest city)
  {
    const parent = new Map(), find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
    for (const r of rails.routes) for (const id of [r.a, r.b]) if (!parent.has(id)) parent.set(id, id);
    for (const r of rails.routes) parent.set(find(r.a), find(r.b));
    const groups = new Map();
    for (const id of parent.keys()) { const g = find(id); (groups.get(g) || groups.set(g, []).get(g)).push(id); }
    const pop = (id) => cities[byId.get(id)].pop;
    for (const mem of groups.values()) {
      const zr = mem.find((id) => cities[byId.get(id)].name === 'Zürich');
      rails.networks.push(cities[byId.get(zr ?? mem.reduce((a, b) => (pop(a) >= pop(b) ? a : b)))].name);
      mem.forEach((id) => cityNet.set(id, rails.networks.length - 1));
    }
  }

  // ---- network colors: biggest network first, golden-angle hues
  const sizes = rails.networks.map((_, k) => [...cityNet.values()].filter((v) => v === k).length);
  const rank = [...sizes.keys()].sort((a, b) => sizes[b] - sizes[a]);
  const netColor = rails.networks.map((_, k) => new THREE.Color().setHSL(((rank.indexOf(k) * 0.381966) % 1), 0.85, 0.58));
  const zurich = cities.findIndex((c) => c.name === 'Zürich');

  // ---- geometry helpers
  const unit = (lon, lat) => {
    const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - lat * D2R;
    return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th));
  };
  const lonLat = (v) => [(THREE.MathUtils.euclideanModulo(Math.atan2(v.z, -v.x), 2 * Math.PI) / (2 * Math.PI)) * 360 - 180,
    90 - Math.acos(THREE.MathUtils.clamp(v.y, -1, 1)) / D2R];
  const lift = (v) => { const [lo, la] = lonLat(v); return v.clone().multiplyScalar(1 + decor.heightAt(lo, la) * decor.EXAG + LIFT); };
  const U = cities.map((c) => unit(c.lon, c.lat));
  const arcCache = new Map(); // "i-j" -> flat segment positions
  function arc(i, j) { // great-circle arc i -> j as line-segment pairs, following the terrain height
    const key = i < j ? `${i}-${j}` : `${j}-${i}`;
    let out = arcCache.get(key);
    if (!out) {
      const [a, b] = i < j ? [i, j] : [j, i], ang = U[a].angleTo(U[b]), k = Math.max(2, Math.ceil(ang / ARC_STEP));
      const pts = [];
      for (let s = 0; s <= k; s++) {
        const t = s / k, sa = Math.sin((1 - t) * ang), sb = Math.sin(t * ang), so = Math.sin(ang) || 1;
        pts.push(lift(U[a].clone().multiplyScalar(sa / so).addScaledVector(U[b], sb / so).normalize()));
      }
      out = [];
      for (let s = 0; s < k; s++) out.push(pts[s].x, pts[s].y, pts[s].z, pts[s + 1].x, pts[s + 1].y, pts[s + 1].z);
      arcCache.set(key, out);
    }
    return out;
  }

  // ---- line layers
  const res = new THREE.Vector2();
  const mats = [];
  function layer(width, dashed, vertexColors, color) {
    const m = new LineMaterial({ color: color ?? 0xffffff, linewidth: width, vertexColors, dashed, dashSize: 0.012, gapSize: 0.01, resolution: res });
    if (dashed) m.dashed = true;
    mats.push(m);
    const l = new LineSegments2(new LineSegmentsGeometry(), m);
    l.frustumCulled = false;
    globe.add(l);
    return l;
  }
  function setLines(l, positions, colors) {
    l.geometry.dispose();
    l.geometry = new LineSegmentsGeometry();
    if (!positions.length) return;
    l.geometry.setPositions(positions);
    if (colors) l.geometry.setColors(colors);
    if (l.material.dashed) l.computeLineDistances();
  }

  const netLines = layer(2, false, true);
  const manualLines = Object.fromEntries(Object.entries(TYPES).map(([t, s]) => [t, layer(s.width, s.dashed, false, s.color)]));

  // ---- state
  // The data in public/connections.json is the ground truth: the tool always starts from it. Edits made in the tool are kept in the
  // browser only until the committed data changes (the storage key contains a fingerprint of it), so stale state can never win.
  const committed = committedRaw.filter((c) => byId.has(c.a) && byId.has(c.b)).map(({ a, b, type }) => ({ a, b, type }));
  const fingerprint = (() => {
    const text = committed.map((c) => `${Math.min(c.a, c.b)}-${Math.max(c.a, c.b)}-${c.type}`).sort().join('|');
    let h = 0; for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    return `${(h >>> 0).toString(36)}.${committed.length}`;
  })();
  const STORE = `${STORE_PREFIX}connections.${fingerprint}`, STORE_DEL = `${STORE_PREFIX}deleted.${fingerprint}`;
  try { Object.keys(localStorage).filter((k) => k.startsWith(STORE_PREFIX) && k !== STORE && k !== STORE_DEL).forEach((k) => localStorage.removeItem(k)); } catch { /* ignore */ }
  let connections = committed.map((c) => ({ ...c }));   // { a, b, type } with a, b = city ids
  try { const saved = localStorage.getItem(STORE); if (saved) connections = JSON.parse(saved).filter((c) => byId.has(c.a) && byId.has(c.b) && TYPES[c.type]); } catch { /* ignore */ }
  let deleted = new Set();
  try { deleted = new Set(JSON.parse(localStorage.getItem(STORE_DEL) || '[]').filter((id) => byId.has(id) && byId.get(id) !== zurich)); } catch { /* ignore */ }
  connections = connections.filter((c) => !deleted.has(c.a) && !deleted.has(c.b));
  let pickA = -1, pickB = -1; // city indices
  let showOutside = false;    // highlight cities that are not in Zurich's network

  // ---- markers
  const geo = new THREE.BufferGeometry();
  const posAttr = new Float32Array(n * 3);
  U.forEach((u, i) => { const v = lift(u).setLength(1 + decor.heightAt(cities[i].lon, cities[i].lat) * decor.EXAG + 0.004); posAttr.set([v.x, v.y, v.z], i * 3); });
  geo.setAttribute('position', new THREE.BufferAttribute(posAttr, 3));
  const colAttr = new Float32Array(n * 3), stateAttr = new Float32Array(n);
  geo.setAttribute('aColor', new THREE.BufferAttribute(colAttr, 3));
  geo.setAttribute('aState', new THREE.BufferAttribute(stateAttr, 1));
  const baseSize = 13 * Math.min(devicePixelRatio, 2);
  const points = new THREE.Points(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uSize: { value: baseSize } },
    vertexShader: `attribute vec3 aColor; attribute float aState; varying vec3 vC; varying float vS; uniform float uSize;
      void main(){ vC=aColor; vS=aState; gl_PointSize=uSize*(aState>1.5?1.5:aState>0.5?1.8:1.0); gl_Position=aState<-0.5?vec4(2.,2.,2.,1.):projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec3 vC; varying float vS;
      void main(){
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        if (vS > 1.5) {                                   // outside Zurich's network: red double ring
          if (d > 0.42) { gl_FragColor = vec4(1.0, 0.2, 0.2, 1.0); return; }
          if (d > 0.34) { gl_FragColor = vec4(0.05, 0.05, 0.08, 1.0); return; }
          if (d > 0.26) { gl_FragColor = vec4(1.0, 0.2, 0.2, 1.0); return; }
        } else if (vS > 0.5) {                            // picked: yellow double ring
          if (d > 0.42) { gl_FragColor = vec4(1.0, 0.85, 0.1, 1.0); return; }
          if (d > 0.34) { gl_FragColor = vec4(0.05, 0.05, 0.08, 1.0); return; }
          if (d > 0.26) { gl_FragColor = vec4(1.0, 0.85, 0.1, 1.0); return; }
        } else if (d > 0.36) { gl_FragColor = vec4(0.05, 0.05, 0.08, 1.0); return; }
        gl_FragColor = vec4(vC, 1.0);
      }`,
  }));
  points.frustumCulled = false; points.renderOrder = 10;
  globe.add(points);

  // ---- UI
  const css = document.createElement('style');
  css.textContent = `
    #nt-panel{position:fixed;top:8px;left:8px;bottom:8px;width:260px;overflow:auto;background:rgba(10,14,22,.86);color:#fff;font:13px system-ui;padding:10px 12px;border-radius:8px;z-index:5}
    #nt-panel h4{margin:12px 0 4px;font-size:12px;opacity:.7;text-transform:uppercase;letter-spacing:.05em}
    #nt-panel button{margin:3px 3px 0 0;font:12px system-ui;padding:4px 8px;border:0;border-radius:4px;background:#2d3a52;color:#fff;cursor:pointer}
    #nt-panel button:hover:not(:disabled){background:#3b4c6b} #nt-panel button:disabled{opacity:.35;cursor:default}
    #nt-panel button.danger{background:#6b2d33} #nt-panel button.danger:hover:not(:disabled){background:#8a3a42}
    #nt-panel .row{display:flex;align-items:center;gap:6px;padding:1px 0;font-size:12px}
    #nt-panel .row.link{cursor:pointer} #nt-panel .row.link:hover{background:rgba(255,255,255,.1)}
    #nt-panel .sw{width:12px;height:12px;border-radius:50%;flex:none;border:1px solid #000}
    #nt-panel .x{margin:0 0 0 auto;padding:0 6px;background:transparent;opacity:.6}
    #nt-panel .scroll{max-height:170px;overflow:auto}
    #nt-pick b{color:#ffd91a}
    .nt-label{position:fixed;left:0;top:0;pointer-events:none;font:12px system-ui;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;z-index:2}`;
  document.head.append(css);
  const panel = document.createElement('div');
  panel.id = 'nt-panel';
  panel.innerHTML = `<b>Network tool</b>
    <div id="nt-pick" style="margin-top:6px"></div>
    <div id="nt-btns"></div>
    <div><button id="nt-delA" class="danger">Delete A</button><button id="nt-delB" class="danger">Delete B</button></div>
    <div id="nt-hover" style="min-height:2.6em;opacity:.8;margin-top:6px"></div>
    <h4>Networks</h4><div id="nt-legend"></div>
    <label class="row"><input type="checkbox" id="nt-show" checked> show network lines</label>
    <h4>Not in Zurich's network (<span id="nt-outc">0</span>)</h4>
    <button id="nt-find">Find unconnected</button>
    <div id="nt-out" class="scroll"></div>
    <h4>Added connections (<span id="nt-count">0</span>)</h4><div id="nt-list" class="scroll"></div>
    <h4>Deleted cities (<span id="nt-delc">0</span>)</h4><div id="nt-dellist" class="scroll"></div>
    <div style="margin-top:10px"><button id="nt-exp">Export</button><button id="nt-imp">Import</button><button id="nt-clear">Clear connections</button></div>
    <input id="nt-file" type="file" accept="application/json" hidden>`;
  document.body.append(panel);
  const $ = (id) => panel.querySelector('#' + id);
  $('nt-btns').innerHTML = Object.entries(TYPES).map(([t, s]) => `<button data-t="${t}">+ ${s.label}</button>`).join('');
  $('nt-show').onchange = (e) => { netLines.visible = e.target.checked; };

  const labels = cities.map((c) => {
    const el = document.createElement('div');
    el.className = 'nt-label'; el.textContent = c.name; el.style.display = 'none';
    document.body.append(el);
    return el;
  });

  // ---- networks: cities of one rail network + manual connections (any type) merge into one group, one color
  const hex = (c) => '#' + c.getHexString();
  let groupOf = new Int32Array(n), groupColor = new Map(), outside = [];
  function computeGroups() {
    const parent = Array.from({ length: n }, (_, i) => i);
    const find = (x) => { while (parent[x] !== x) x = parent[x] = parent[parent[x]]; return x; };
    const union = (a, b) => { parent[find(a)] = find(b); };
    const first = new Map();
    cities.forEach((c, i) => {
      if (deleted.has(c.id) || !cityNet.has(c.id)) return;
      const k = cityNet.get(c.id);
      first.has(k) ? union(i, first.get(k)) : first.set(k, i);
    });
    connections.forEach((c) => union(byId.get(c.a), byId.get(c.b)));
    const groups = new Map();
    cities.forEach((c, i) => { if (deleted.has(c.id)) return; const r = find(i); groupOf[i] = r; (groups.get(r) || groups.set(r, []).get(r)).push(i); });
    groupColor = new Map();
    const info = [];
    for (const [r, mem] of groups) {
      if (mem.length < 2) continue;
      const nets = new Map();                                   // base networks inside this group
      mem.forEach((i) => cityNet.has(cities[i].id) && nets.set(cityNet.get(cities[i].id), true));
      let name, color;
      if (nets.size) {
        const big = [...nets.keys()].sort((x, y) => sizes[y] - sizes[x])[0];
        color = netColor[big]; name = rails.networks[big] + (nets.size > 1 ? ` +${nets.size - 1}` : '');
      } else {                                                  // only unconnected cities joined by hand: new stable color
        const key = Math.min(...mem.map((i) => cities[i].id));
        color = new THREE.Color().setHSL((key * 0.6180339887) % 1, 0.95, 0.72);
        name = cities[mem.reduce((a, b) => (cities[a].pop >= cities[b].pop ? a : b))].name;
      }
      groupColor.set(r, color);
      info.push({ name, color, size: mem.length });
    }
    info.sort((a, b) => b.size - a.size);
    const zr = deleted.has(cities[zurich].id) ? -1 : groupOf[zurich];
    outside = cities.map((_, i) => i).filter((i) => !deleted.has(cities[i].id) && groupOf[i] !== zr).sort((a, b) => cities[b].pop - cities[a].pop);
    return info;
  }
  const colorOfCity = (i) => groupColor.get(groupOf[i]) || NO_NET;

  function render() {
    const info = computeGroups();
    // markers
    cities.forEach((c, i) => { const col = colorOfCity(i); colAttr.set([col.r, col.g, col.b], i * 3); });
    geo.attributes.aColor.needsUpdate = true;
    stateAttr.fill(0);
    cities.forEach((c, i) => { if (deleted.has(c.id)) stateAttr[i] = -1; });
    if (showOutside) outside.forEach((i) => { stateAttr[i] = 2; });
    if (pickA >= 0) stateAttr[pickA] = 1;
    if (pickB >= 0) stateAttr[pickB] = 1;
    geo.attributes.aState.needsUpdate = true;
    // network lines, colored by the group their route belongs to
    const pos = [], col = [];
    for (const r of rails.routes) {
      const a = byId.get(r.a), b = byId.get(r.b);
      if (deleted.has(r.a) || deleted.has(r.b)) continue;
      const seg = arc(a, b), c = colorOfCity(a);
      pos.push(...seg);
      for (let k = 0; k < seg.length / 3; k++) col.push(c.r, c.g, c.b);
    }
    setLines(netLines, pos, col);
    // manual connections
    for (const [t, l] of Object.entries(manualLines)) {
      const p = [];
      connections.filter((c) => c.type === t).forEach((c) => p.push(...arc(byId.get(c.a), byId.get(c.b))));
      setLines(l, p);
    }
    // panel
    const nm = (i) => (i >= 0 ? cities[i].name : '–');
    $('nt-pick').innerHTML = `<b>A</b> ${nm(pickA)} &nbsp; <b>B</b> ${nm(pickB)}`;
    const both = pickA >= 0 && pickB >= 0;
    $('nt-btns').querySelectorAll('button').forEach((b) => {
      const dup = both && connections.some((c) => c.type === b.dataset.t && ((c.a === cities[pickA].id && c.b === cities[pickB].id) || (c.b === cities[pickA].id && c.a === cities[pickB].id)));
      b.disabled = !both || dup;
    });
    $('nt-delA').disabled = pickA < 0 || pickA === zurich;
    $('nt-delB').disabled = pickB < 0 || pickB === zurich;
    $('nt-legend').innerHTML = info.map((g) => `<div class="row"><span class="sw" style="background:${hex(g.color)}"></span>${g.name} <span style="opacity:.6">(${g.size})</span></div>`).join('') +
      `<div class="row"><span class="sw" style="background:${hex(NO_NET)}"></span>alone <span style="opacity:.6">(${cities.filter((c, i) => !deleted.has(c.id) && !groupColor.has(groupOf[i])).length})</span></div>`;
    $('nt-outc').textContent = outside.length;
    $('nt-find').textContent = showOutside ? 'Hide highlight' : 'Find unconnected';
    $('nt-out').innerHTML = showOutside ? outside.map((i) => `<div class="row link" data-i="${i}"><span class="sw" style="background:${hex(colorOfCity(i))}"></span>${cities[i].name} <span style="opacity:.6">${cities[i].country}</span></div>`).join('') : '';
    $('nt-count').textContent = connections.length;
    $('nt-list').innerHTML = connections.map((c, k) => `<div class="row"><span class="sw" style="background:${hex(new THREE.Color(TYPES[c.type].color))}"></span>${cities[byId.get(c.a)].name} – ${cities[byId.get(c.b)].name} <span style="opacity:.6">${c.type}</span><button class="x" data-k="${k}">✕</button></div>`).join('');
    $('nt-delc').textContent = deleted.size;
    $('nt-dellist').innerHTML = [...deleted].map((id) => `<div class="row">${cities[byId.get(id)].name}<button class="x" data-id="${id}" title="restore">↺</button></div>`).join('') +
      (deleted.size ? '<button id="nt-restore">Restore all</button>' : '');
    try { localStorage.setItem(STORE, JSON.stringify(connections)); localStorage.setItem(STORE_DEL, JSON.stringify([...deleted])); } catch { /* ignore */ }
  }

  $('nt-btns').onclick = (e) => {
    const t = e.target.dataset?.t;
    if (!t || pickA < 0 || pickB < 0) return;
    connections.push({ a: cities[pickA].id, b: cities[pickB].id, type: t });
    render();
  };
  $('nt-list').onclick = (e) => { const k = e.target.dataset?.k; if (k !== undefined) { connections.splice(+k, 1); render(); } };
  function removeCity(i) {
    const id = cities[i].id;
    deleted.add(id);
    connections = connections.filter((c) => c.a !== id && c.b !== id);
    if (pickA === i) pickA = -1;
    if (pickB === i) pickB = -1;
    render();
  }
  $('nt-delA').onclick = () => pickA >= 0 && removeCity(pickA);
  $('nt-delB').onclick = () => pickB >= 0 && removeCity(pickB);
  $('nt-dellist').onclick = (e) => {
    if (e.target.id === 'nt-restore') deleted.clear();
    else if (e.target.dataset?.id) deleted.delete(+e.target.dataset.id);
    else return;
    render();
  };
  $('nt-find').onclick = () => { showOutside = !showOutside; render(); };
  $('nt-out').onclick = (e) => {                      // jump to a city and make it A, ready to be connected
    const row = e.target.closest('[data-i]'); if (!row) return;
    const i = +row.dataset.i;
    camera.position.z = Math.min(camera.position.z, 2.2);
    controls.setView(cities[i].lon, cities[i].lat);
    pickA = i; if (pickB === i) pickB = -1;
    render();
  };
  $('nt-clear').onclick = () => { if (!connections.length || confirm('Remove all added connections?')) { connections = []; render(); } };
  $('nt-exp').onclick = () => {
    const nm = (id) => cities[byId.get(id)].name;
    const out = { version: 2, connections: connections.map((c) => ({ ...c, aName: nm(c.a), bName: nm(c.b) })), deleted: [...deleted].map((id) => ({ id, name: nm(id) })) };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
    a.download = 'connections.json'; a.click(); URL.revokeObjectURL(a.href);
  };
  $('nt-imp').onclick = () => $('nt-file').click();
  $('nt-file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (d.deleted) deleted = new Set(d.deleted.map((x) => (typeof x === 'object' ? x.id : x)).filter((id) => byId.has(id) && byId.get(id) !== zurich));
      connections = (d.connections || d).filter((c) => byId.has(c.a) && byId.has(c.b) && TYPES[c.type] && !deleted.has(c.a) && !deleted.has(c.b)).map(({ a, b, type }) => ({ a, b, type }));
      pickA = pickB = -1;
      render();
    } catch { alert('Could not read that file'); }
    e.target.value = '';
  };
  render();

  // ---- projection, labels, picking
  const v = new THREE.Vector3(), screen = new Float32Array(n * 3);
  function project() {
    globe.updateWorldMatrix(true, false);
    const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight, z = camera.position.z;
    for (let i = 0; i < n; i++) {
      v.fromArray(posAttr, i * 3).applyMatrix4(globe.matrixWorld);
      const facing = v.z * z > v.lengthSq();
      v.project(camera);
      screen[i * 3] = (v.x * 0.5 + 0.5) * w; screen[i * 3 + 1] = (-v.y * 0.5 + 0.5) * h;
      screen[i * 3 + 2] = !deleted.has(cities[i].id) && facing && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 ? 1 : 0;
    }
  }
  function update() {
    renderer.getSize(res);
    res.multiplyScalar(renderer.getPixelRatio());
    mats.forEach((m) => m.resolution.copy(res));
    project();
    const z = camera.position.z;
    points.material.uniforms.uSize.value = baseSize * THREE.MathUtils.clamp(1.9 - z * 0.45, 0.55, 1);
    const cap = z > 3 ? 45 : z > 2.2 ? 120 : z > 1.6 ? 260 : n;
    const order = [pickA, pickB].filter((i) => i >= 0).concat(cities.map((_, i) => i).filter((i) => i !== pickA && i !== pickB));
    const boxes = [];
    for (const i of order) {
      const el = labels[i], picked = i === pickA || i === pickB;
      if ((i >= cap && !picked) || !screen[i * 3 + 2]) { el.style.display = 'none'; continue; }
      const x = screen[i * 3] + 11, y = screen[i * 3 + 1] - 8, w = cities[i].name.length * 6.5 + 4, h = 15;
      if (!picked && boxes.some((b) => x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1])) { el.style.display = 'none'; continue; }
      boxes.push([x, y, w, h]);
      el.style.display = 'block'; el.style.fontWeight = picked ? '700' : '400'; el.style.color = picked ? '#ffd91a' : '#fff';
      el.style.transform = `translate(${x}px,${y}px)`;
    }
  }
  function pick(px, py) {
    let best = -1, bd = 16 * 16;
    for (let i = 0; i < n; i++) {
      if (!screen[i * 3 + 2]) continue;
      const d = (screen[i * 3] - px) ** 2 + (screen[i * 3 + 1] - py) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  const dom = renderer.domElement;
  let down = null;
  dom.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  dom.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; // drag, not a click
    const i = pick(e.clientX, e.clientY);
    if (i < 0) return;
    if (i === pickA) pickA = -1;
    else if (i === pickB) pickB = -1;
    else if (pickA < 0) pickA = i;
    else if (pickB < 0) pickB = i;
    else { pickA = i; pickB = -1; }          // a third city starts a new pair
    render();
  });
  dom.addEventListener('pointermove', (e) => {
    const i = e.buttons ? -1 : pick(e.clientX, e.clientY);
    const c = cities[i];
    $('nt-hover').innerHTML = i < 0 ? '' : `${c.name}, ${c.country} (${(c.pop / 1e6).toFixed(1)}M)<br><span style="opacity:.7">${groupColor.has(groupOf[i]) ? (groupOf[i] === groupOf[zurich] ? "in Zurich's network" : 'in another network') : 'alone'}</span>`;
    dom.style.cursor = i < 0 ? '' : 'pointer';
  });

  return { update };
}
