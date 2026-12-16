import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

// Route inspector (?mode=routes): every connection of public/connections.json drawn with its detailed
// polyline (rail white, road orange, ferry dashed cyan), ferry access roads, rail gaps (dashed red).
// A list on the left shows status and notes; clicking an entry zooms to it and highlights it.
const D2R = Math.PI / 180;
const LIFT = 0.008, STEP = 0.004;       // line height above terrain, sampling step in radians
const TYPES = {
  rail: { label: 'Rail', color: 0xffffff, width: 2.5 },
  road: { label: 'Road', color: 0xff9f1c, width: 2.5 },
  ferry: { label: 'Ferry', color: 0x2ee6e6, width: 2.5, dashed: true },
};
const GAP = 0xff4d4d, AUTO = 0x8a93a6;
const STATUS = { ok: ['✓', '#58d68d'], warn: ['⚠', '#f5b041'], failed: ['✕', '#ec7063'] };

export async function createRoutesViewer({ globe, camera, renderer, decor, controls, baseUrl }) {
  const get = (f) => fetch(baseUrl + f).then((r) => r.json());
  const [cities, { connections: all }, grids] = await Promise.all([get('cities.json'), get('connections.json'), get('ferry-grids.json').catch(() => ({}))]);
  const rails = { routes: all.filter((c) => c.src === 'ne') };                // automatic Natural Earth rails: shown as their own layer
  const connections = all.filter((c) => c.src !== 'ne');
  const n = cities.length, byId = new Map(cities.map((c, i) => [c.id, i]));

  const unit = (lon, lat) => {
    const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - lat * D2R;
    return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th));
  };
  const lonLat = (v) => [(THREE.MathUtils.euclideanModulo(Math.atan2(v.z, -v.x), 2 * Math.PI) / (2 * Math.PI)) * 360 - 180, 90 - Math.acos(THREE.MathUtils.clamp(v.y, -1, 1)) / D2R];
  const lift = (v, extra = 0) => { const [lo, la] = lonLat(v); return v.clone().multiplyScalar(1 + decor.heightAt(lo, la) * decor.EXAG + LIFT + extra); };

  // polyline [[lon, lat]...] (from index i0 to i1) -> flat segment pairs along great circles, following the terrain
  function segs(pts, i0 = 0, i1 = pts.length - 1, extra = 0) {
    const out = [];
    let prev = lift(unit(...pts[i0]), extra), u0 = unit(...pts[i0]);
    for (let i = i0 + 1; i <= i1; i++) {
      const u1 = unit(...pts[i]), ang = u0.angleTo(u1), k = Math.max(1, Math.ceil(ang / STEP)), so = Math.sin(ang) || 1;
      for (let s = 1; s <= k; s++) {
        const t = s / k, v = k === 1 ? u1 : u0.clone().multiplyScalar(Math.sin((1 - t) * ang) / so).addScaledVector(u1, Math.sin(t * ang) / so).normalize();
        const p = lift(v, extra);
        out.push(prev.x, prev.y, prev.z, p.x, p.y, p.z); prev = p;
      }
      u0 = u1;
    }
    return out;
  }

  // ---- line layers
  const res = new THREE.Vector2(), mats = [];
  function layer(width, color, dashed = false, order = 0) {
    const m = new LineMaterial({ color, linewidth: width, dashed, dashSize: 0.012, gapSize: 0.01, resolution: res });
    if (dashed) m.dashed = true;
    mats.push(m);
    const l = new LineSegments2(new LineSegmentsGeometry(), m);
    l.frustumCulled = false; l.renderOrder = order;
    globe.add(l);
    return l;
  }
  function setLines(l, pos) {
    l.geometry.dispose(); l.geometry = new LineSegmentsGeometry();
    if (pos.length) { l.geometry.setPositions(pos); if (l.material.dashed) l.computeLineDistances(); }
  }
  const lines = Object.fromEntries(Object.entries(TYPES).map(([t, s]) => [t, layer(s.width, s.color, !!s.dashed, 2)]));
  const access = layer(1.8, TYPES.road.color, false, 2);           // ferry access roads (city -> port)
  const gaps = layer(2.5, GAP, true, 3);                           // rail gaps bridged by a straight line
  const auto = layer(1.2, AUTO, false, 1);                         // automatic rail routes (Natural Earth)
  const hl = layer(7, 0xffe14d, false, 0);                         // highlight of the selected connection (drawn under the line)

  const gBox = layer(3.5, 0xff4dff, false, 4);                     // final search box of the selected ferry
  const gBoxOld = layer(2, 0xff9f40, false, 4);                    // boxes tried before the final one
  const gBoxAll = layer(1.5, 0xff4dff, false, 1);                  // final search box of every ferry
  const gGrid = layer(1, 0xffffff, false, 1); gGrid.material.transparent = true; gGrid.material.opacity = 0.4;
  const gPath = layer(3.5, 0x4dff88, false, 5);                    // cell path before straightening
  let cellMeshes = [];

  const sample = (a, b, extra) => {                                // straight line in lon/lat space, lifted to the terrain
    const k = Math.max(1, Math.ceil((Math.hypot((b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * D2R), b[1] - a[1]) * D2R) / STEP)), out = [];
    let prev = lift(unit(...a), extra);
    for (let s = 1; s <= k; s++) { const t = s / k, p = lift(unit(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), extra); out.push(prev.x, prev.y, prev.z, p.x, p.y, p.z); prev = p; }
    return out;
  };
  const outline = ([l0, s0, l1, n1], extra) => [...sample([l0, s0], [l1, s0], extra), ...sample([l1, s0], [l1, n1], extra), ...sample([l1, n1], [l0, n1], extra), ...sample([l0, n1], [l0, s0], extra)];
  const E_GRID = -0.0045, fbox = (g) => g.boxes[g.final].box;
  function gridLines(g) {
    const [l0, s0, l1, n1] = fbox(g), out = [];
    for (let i = 0; i <= g.n; i++) {
      const lat = n1 - ((n1 - s0) * i) / g.n, lon = l0 + ((l1 - l0) * i) / g.n;
      out.push(...sample([l0, lat], [l1, lat], E_GRID), ...sample([lon, s0], [lon, n1], E_GRID));
    }
    return out;
  }
  function cellMesh(g, color, opacity) {                           // shaded quads for the blocked (land-touching) cells
    const n = g.n, [l0, s0, l1, n1] = fbox(g), bits = Uint8Array.from(atob(g.blocked), (ch) => ch.charCodeAt(0));
    const pos = new Float32Array((n + 1) * (n + 1) * 3);
    for (let r = 0; r <= n; r++) for (let c = 0; c <= n; c++) {
      const v = lift(unit(l0 + ((l1 - l0) * c) / n, n1 - ((n1 - s0) * r) / n), E_GRID); pos.set([v.x, v.y, v.z], (r * (n + 1) + c) * 3);
    }
    const idx = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      const bit = r * n + c;
      if (bits[bit >> 3] & (128 >> (bit & 7))) { const a = r * (n + 1) + c, d = a + n + 1; idx.push(a, d, a + 1, a + 1, d, d + 1); }
    }
    if (!idx.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    m.frustumCulled = false; m.renderOrder = 3;
    globe.add(m);
    return m;
  }
  const cellCenters = (g) => { const b = fbox(g); return g.cells.map(([r, c]) => [b[0] + ((b[2] - b[0]) * (c + 0.5)) / g.n, b[3] - ((b[3] - b[1]) * (r + 0.5)) / g.n]); };

  const gridOf = (c) => (c && c.type === 'ferry' && grids[`${c.a}-${c.b}`] ? grids[`${c.a}-${c.b}`][c.vname] || null : null);

  const base = connections.map((c) => ({ ...c, ia: byId.get(c.a), ib: byId.get(c.b) }));
  let ferryMode = 'auto';                                             // auto = city mode, port mode where city mode found nothing
  const eff = (c) => {                                                // the connection as shown in the current ferry mode
    if (c.type !== 'ferry') return c;
    const vname = ferryMode === 'auto' ? c.mode : ferryMode, v = c.variants[vname] || {};
    const out = { ...c, vname, status: v.status, note: v.note, km: v.km, pts: v.pts, access: v.access, method: v.method };
    return out;
  };
  let data = base.map(eff);
  const visible = { rail: true, road: true, ferry: true };
  let showAuto = false, selected = -1, showBoxAll = true, showGrid = true;
  const used = new Set(data.flatMap((c) => [c.ia, c.ib]));

  function rebuild() {
    for (const t of Object.keys(TYPES)) setLines(lines[t], visible[t] ? data.filter((c) => c.type === t && c.pts).flatMap((c) => segs(c.pts)) : []);
    setLines(access, visible.ferry ? data.filter((c) => c.type === 'ferry' && c.access).flatMap((c) => [...segs(c.access.a), ...segs(c.access.b)]) : []);
    setLines(gaps, visible.rail ? data.filter((c) => c.gaps).flatMap((c) => c.gaps.flatMap(([i, j]) => segs(c.pts, i, j, 0.0005))) : []);
    setLines(auto, showAuto ? rails.routes.flatMap((r) => segs(r.pts)) : []);
    const s = data[selected];
    setLines(hl, s && s.pts ? segs(s.pts, 0, s.pts.length - 1, -0.002) : []);
    // ferry search: final box of every ferry, and the detail of the selected one
    setLines(gBoxAll, showBoxAll && visible.ferry ? data.flatMap((c) => { const g = gridOf(c); return g && g.boxes ? outline(g.boxes[g.final].box, -0.003) : []; }) : []);
    cellMeshes.forEach((m) => { globe.remove(m); m.geometry.dispose(); m.material.dispose(); }); cellMeshes = [];
    const g = gridOf(s);
    if (g && g.boxes && showGrid) {
      setLines(gBox, outline(g.boxes[g.final].box, -0.002));
      setLines(gBoxOld, g.boxes.flatMap((b, i) => (i === g.final ? [] : outline(b.box, -0.0025))));
      setLines(gGrid, gridLines(g));
      setLines(gPath, g.cells ? segs(cellCenters(g), 0, g.cells.length - 1, -0.001) : []);
      const m = cellMesh(g, 0xff3b30, 0.4); if (m) cellMeshes.push(m);
    } else { [gBox, gBoxOld, gGrid, gPath].forEach((l) => setLines(l, [])); }

  }

  // ---- markers
  const geo = new THREE.BufferGeometry();
  const posAttr = new Float32Array(n * 3), stateAttr = new Float32Array(n);
  cities.forEach((c, i) => { const v = lift(unit(c.lon, c.lat), -0.004); posAttr.set([v.x, v.y, v.z], i * 3); stateAttr[i] = used.has(i) ? 0 : -1; });
  geo.setAttribute('position', new THREE.BufferAttribute(posAttr, 3));
  geo.setAttribute('aState', new THREE.BufferAttribute(stateAttr, 1));
  const baseSize = 12 * Math.min(devicePixelRatio, 2);
  const points = new THREE.Points(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uSize: { value: baseSize } },
    vertexShader: 'attribute float aState; varying float vS; uniform float uSize; void main(){ vS=aState; gl_PointSize=uSize*(aState>0.5?1.7:1.0); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying float vS;
      void main(){
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        if (vS > 0.5) { gl_FragColor = d > 0.38 ? vec4(1.0, 0.88, 0.3, 1.0) : vec4(1.0, 0.95, 0.6, 1.0); return; }
        if (d > 0.36) { gl_FragColor = vec4(0.05, 0.05, 0.08, 1.0); return; }
        gl_FragColor = vS < -0.5 ? vec4(0.5, 0.52, 0.58, 1.0) : vec4(0.96, 0.96, 0.98, 1.0);   // grey = city without connection
      }`,
  }));
  points.frustumCulled = false; points.renderOrder = 10;
  globe.add(points);

  // ---- UI
  const css = document.createElement('style');
  css.textContent = `
    #rv-panel{position:fixed;top:8px;left:8px;bottom:8px;width:300px;overflow:auto;background:rgba(10,14,22,.88);color:#fff;font:13px system-ui;padding:10px 12px;border-radius:8px;z-index:5}
    #rv-panel h4{margin:12px 0 4px;font-size:12px;opacity:.7;text-transform:uppercase;letter-spacing:.05em}
    #rv-panel .row{display:flex;align-items:center;gap:6px;padding:2px 3px;font-size:12px;border-radius:3px}
    #rv-panel .link{cursor:pointer} #rv-panel .link:hover{background:rgba(255,255,255,.1)} #rv-panel .sel{background:rgba(255,225,77,.22)}
    #rv-panel .sw{width:18px;height:0;border-top:3px solid;flex:none} #rv-panel .st{width:14px;flex:none;text-align:center}
    #rv-panel button{font:12px system-ui;padding:4px 8px;border:0;border-radius:4px;background:#2d3a52;color:#fff;cursor:pointer;margin-top:6px}
    #rv-detail{margin-top:8px;padding:6px 8px;background:rgba(255,255,255,.07);border-radius:5px;font-size:12px;line-height:1.4;min-height:3.2em}
    .rv-label{position:fixed;left:0;top:0;pointer-events:none;font:12px system-ui;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;z-index:2}`;
  document.head.append(css);
  const panel = document.createElement('div');
  panel.id = 'rv-panel';
  const cnt = (t) => data.filter((c) => c.type === t).length;
  panel.innerHTML = `<b>Route inspector</b> <span style="opacity:.6">${data.length} connections</span>
    <h4>Show</h4>
    ${Object.entries(TYPES).map(([t, s]) => `<label class="row"><input type="checkbox" data-t="${t}" checked><span class="sw" style="border-color:#${new THREE.Color(s.color).getHexString()};${s.dashed ? 'border-top-style:dashed' : ''}"></span>${s.label} (${cnt(t)})</label>`).join('')}
    <label class="row"><span style="width:13px"></span><span class="sw" style="border-color:#${new THREE.Color(GAP).getHexString()};border-top-style:dashed"></span>rail gaps (bridged)</label>
    <label class="row"><input type="checkbox" id="rv-auto"><span class="sw" style="border-color:#${new THREE.Color(AUTO).getHexString()}"></span>auto rail (Natural Earth)</label>
    <h4>Ferry search</h4>
    <div class="row" id="rv-mode" style="gap:10px">mode:
      <label><input type="radio" name="rv-m" value="auto" checked> auto</label>
      <label title="the ferry starts at the city; land within 20 km is ignored"><input type="radio" name="rv-m" value="city"> city</label>
      <label title="the ferry starts at the nearest sea point; a short road leads from the city"><input type="radio" name="rv-m" value="port"> port</label>
    </div>
    <label class="row"><input type="checkbox" id="rv-boxall" checked>final search box of every ferry</label>
    <label class="row"><input type="checkbox" id="rv-grid" checked>grid detail of the selected ferry</label>
    <div style="font-size:11px;opacity:.75;line-height:1.5;margin:2px 0 0 3px">
      <span style="color:#ff4dff">■</span> final box &nbsp; <span style="color:#ff9f40">■</span> earlier boxes &nbsp; <span style="color:#ff3b30">■</span> cells touching land<br>
      <span style="color:#4dff88">■</span> path through the cells
    </div>
    <h4>Connections</h4><div id="rv-list"></div>
    <div id="rv-detail">Click a connection to zoom to it.</div>
    <button id="rv-clear">Clear selection</button>
    <div id="rv-hover" style="min-height:1.4em;margin-top:8px;opacity:.8"></div>`;
  document.body.append(panel);
  const $ = (id) => panel.querySelector('#' + id);
  const kmFmt = (k) => (k ? `${k} km` : '');
  function renderList() {
    $('rv-list').innerHTML = ['rail', 'road', 'ferry'].map((t) => `<div style="opacity:.6;margin-top:6px">${TYPES[t].label}</div>` + data.map((c, k) => [c, k]).filter(([c]) => c.type === t).map(([c, k]) => {
      const [ic, col] = STATUS[c.status] || STATUS.warn;
      return `<div class="row link${k === selected ? ' sel' : ''}" data-k="${k}"><span class="st" style="color:${col}">${ic}</span>${cities[c.ia].name} – ${cities[c.ib].name}<span style="margin-left:auto;opacity:.55">${kmFmt(c.km)}</span></div>`;
    }).join('')).join('');
  }
  renderList();
  panel.querySelectorAll('input[name=rv-m]').forEach((el) => {
    el.onchange = () => { if (!el.checked) return; ferryMode = el.value; data = base.map(eff); renderList(); select(selected, false); };
  });
  panel.querySelectorAll('input[data-t]').forEach((el) => { el.onchange = () => { visible[el.dataset.t] = el.checked; rebuild(); }; });
  $('rv-auto').onchange = (e) => { showAuto = e.target.checked; rebuild(); };
  $('rv-boxall').onchange = (e) => { showBoxAll = e.target.checked; rebuild(); };
  $('rv-grid').onchange = (e) => { showGrid = e.target.checked; rebuild(); };

  const labels = cities.map((c) => {
    const el = document.createElement('div');
    el.className = 'rv-label'; el.textContent = c.name; el.style.display = 'none';
    document.body.append(el);
    return el;
  });

  function select(k, zoom = true) {
    selected = k;
    panel.querySelectorAll('#rv-list .row').forEach((r) => r.classList.toggle('sel', +r.dataset.k === k));
    stateAttr.forEach((_, i) => { stateAttr[i] = used.has(i) ? 0 : -1; });
    const c = data[k];
    if (!c) { $('rv-detail').textContent = 'Click a connection to zoom to it.'; geo.attributes.aState.needsUpdate = true; rebuild(); return; }
    stateAttr[c.ia] = stateAttr[c.ib] = 1;
    geo.attributes.aState.needsUpdate = true;
    const [ic, col] = STATUS[c.status] || STATUS.warn;
    const g = gridOf(c);
    let search = '';
    if (c.type === 'ferry') {
      if (g && g.boxes) {
        const rows = g.boxes.map((b, i) => `box ×${b.e}${i === g.final ? ' (final)' : ''}: ` + g.attempts.filter((a) => a.b === i).map((a) => `${a.n}×${a.n}${a.ok ? (a.refine ? '↻' : '✓') : '✗'}`).join(' ')).join('<br>');
        search = `<br><span style="opacity:.8">Search (✓ path, ✗ none, ↻ finer after bezier touched land):<br>${rows}</span>`;
      } else if (c.method) search = '<br><span style="opacity:.8">straight line was free, no grid needed</span>';
    }
    $('rv-detail').innerHTML = `<b>${cities[c.ia].name} – ${cities[c.ib].name}</b> · ${TYPES[c.type].label}${c.type === 'ferry' ? ' (' + c.vname + ' mode)' : ''}${c.km ? ' · ' + c.km + ' km' : ''}<br><span style="color:${col}">${ic} ${c.status}</span>${c.method ? ' · ' + c.method : ''}${c.note ? '<br>' + c.note : ''}${search}`;
    rebuild();
    if (!zoom) return;
    // zoom so that the whole route is in view
    const fb = g && g.boxes ? g.boxes[g.final].box : null;
    const pts = fb ? [[fb[0], fb[1]], [fb[2], fb[1]], [fb[2], fb[3]], [fb[0], fb[3]], [(fb[0] + fb[2]) / 2, (fb[1] + fb[3]) / 2]] : (c.pts || [[cities[c.ia].lon, cities[c.ia].lat], [cities[c.ib].lon, cities[c.ib].lat]]);
    const us = pts.map((p) => unit(...p)), mid = us.reduce((a, u) => a.add(u), new THREE.Vector3()).normalize();
    const ext = Math.max(...us.map((u) => u.angleTo(mid)));
    const a = (camera.fov * D2R) / 2, d = THREE.MathUtils.clamp(Math.sin(Math.min(1.4, ext * 1.5 + a)) / Math.sin(a), controls.min, controls.max);
    camera.position.z = d;
    controls.setView(...lonLat(mid));
  }
  $('rv-list').onclick = (e) => { const r = e.target.closest('[data-k]'); if (r) select(+r.dataset.k === selected ? -1 : +r.dataset.k); };
  $('rv-clear').onclick = () => select(-1);
  rebuild();

  // ---- projection, labels, hover
  const v = new THREE.Vector3(), screen = new Float32Array(n * 3);
  function project() {
    globe.updateWorldMatrix(true, false);
    const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight, z = camera.position.z;
    for (let i = 0; i < n; i++) {
      v.fromArray(posAttr, i * 3).applyMatrix4(globe.matrixWorld);
      const facing = v.z * z > v.lengthSq();
      v.project(camera);
      screen[i * 3] = (v.x * 0.5 + 0.5) * w; screen[i * 3 + 1] = (-v.y * 0.5 + 0.5) * h;
      screen[i * 3 + 2] = facing && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 ? 1 : 0;
    }
  }
  function update() {
    renderer.getSize(res); res.multiplyScalar(renderer.getPixelRatio());
    mats.forEach((m) => m.resolution.copy(res));
    project();
    const z = camera.position.z;
    points.material.uniforms.uSize.value = baseSize * THREE.MathUtils.clamp(1.9 - z * 0.45, 0.55, 1);
    const cap = z > 3 ? 45 : z > 2.2 ? 120 : z > 1.6 ? 260 : n;
    const sel = data[selected], ends = sel ? [sel.ia, sel.ib] : [];
    const order = ends.concat(cities.map((_, i) => i).filter((i) => !ends.includes(i)));
    const boxes = [];
    for (const i of order) {
      const el = labels[i], isEnd = ends.includes(i);
      if ((i >= cap && !isEnd) || !screen[i * 3 + 2]) { el.style.display = 'none'; continue; }
      const x = screen[i * 3] + 11, y = screen[i * 3 + 1] - 8, w = cities[i].name.length * 6.5 + 4, h = 15;
      if (!isEnd && boxes.some((b) => x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1])) { el.style.display = 'none'; continue; }
      boxes.push([x, y, w, h]);
      el.style.display = 'block'; el.style.fontWeight = isEnd ? '700' : '400'; el.style.color = isEnd ? '#ffe14d' : '#fff';
      el.style.transform = `translate(${x}px,${y}px)`;
    }
  }
  const dom = renderer.domElement;
  dom.addEventListener('pointermove', (e) => {
    if (e.buttons) return;
    let best = -1, bd = 14 * 14;
    for (let i = 0; i < n; i++) { if (!screen[i * 3 + 2]) continue; const d = (screen[i * 3] - e.clientX) ** 2 + (screen[i * 3 + 1] - e.clientY) ** 2; if (d < bd) { bd = d; best = i; } }
    $('rv-hover').textContent = best < 0 ? '' : `${cities[best].name}, ${cities[best].country}${used.has(best) ? '' : ' (no connection)'}`;
  });
  return { update };
}
