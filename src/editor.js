import * as THREE from 'three';
import { sampleCurve, connectionChains } from './curve.js';

// The map editor (dev server, /?mode=edit): the normal 3D map plus one edit panel with four tools - remove city, remove connection, add connection,
// add city. Every change is sent to scripts/edit_server.py, which looks up the route, rebuilds buildings / ground / track textures in a staging copy
// of the data and lists the change; the page then reloads with the staging data (same view). Nothing in the repo changes until "Commit".
const D2R = Math.PI / 180;
const TYPES = { rail: '#c9ccd4', road: '#ffd34d', ferry: '#6fe3ff' };
const LIFT = 0.034;

export async function createEditor({ globe, camera, renderer, controls, decor, cities, connections, chains, labels, canvas }) {
  const byId = new Map(cities.map((c) => [c.id, c]));
  const api = async (path, body) => {
    const r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return r.json();
  };
  let server;
  try { server = await api('state'); } catch { server = null; }

  // ---------------------------------------------------------------- state
  let tool = null, cityA = null, cityB = null, picked = null, hoverCity = null, hoverConn = null;
  const busy = false;
  let changes = server ? server.changes : [], jobs = server ? server.jobs : [];
  const sources = server ? server.sources : { rail: [], road: [] }, styles = server ? server.styles : [];
  let search = { q: '', results: [], chosen: null, loading: false };
  const type = { value: 'rail' }, chosenSource = { rail: localStorage.getItem('cg-src-rail'), road: localStorage.getItem('cg-src-road') };
  const filter = { rail: true, road: true, ferry: true };

  // ---------------------------------------------------------------- projection helpers
  const world = new THREE.Vector3(), cam = new THREE.Vector3(), ndc = new THREE.Vector3();
  const local = (lon, lat, lift) => {
    const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - lat * D2R;
    return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th)).multiplyScalar(1 + decor.heightAt(lon, lat) * decor.EXAG + lift);
  };
  function project(lon, lat, lift = 0.002) {                       // -> [x, y] in px, or null on the far side of the globe
    world.copy(local(lon, lat, lift)).applyMatrix4(globe.matrixWorld);
    if (world.dot(camera.getWorldPosition(cam)) <= world.lengthSq() * 0.999 + 0.001) return null;
    ndc.copy(world).project(camera);
    return [(ndc.x * 0.5 + 0.5) * innerWidth, (-ndc.y * 0.5 + 0.5) * innerHeight];
  }

  // ---------------------------------------------------------------- routes for picking / highlighting
  const routes = [];
  for (const kind of Object.values(chains)) for (const { chain, c } of kind) routes.push({ c, pts: sampleCurve(chain, 0.003) });
  const nameOf = (id) => (byId.get(id) ? byId.get(id).name : id);
  const describe = (c) => `${nameOf(c.a)} – ${nameOf(c.b)} (${c.type}${c.src === 'ne' ? ', Natural Earth' : c.src ? ', ' + c.src : ''}, ${c.km || (c.variants && c.variants[c.mode] && c.variants[c.mode].km) || '?'} km)`;
  function pickRoute(px, py, maxPx = 14) {
    let best = null, bd = maxPx;
    for (const r of routes) {
      if (!filter[r.c.type]) continue;
      let prev = null;
      for (const [lo, la] of r.pts) {
        const s = project(lo, la);
        if (s && prev) {
          const vx = s[0] - prev[0], vy = s[1] - prev[1], L = vx * vx + vy * vy;
          const t = L ? Math.max(0, Math.min(1, ((px - prev[0]) * vx + (py - prev[1]) * vy) / L)) : 0;
          const d = Math.hypot(px - (prev[0] + t * vx), py - (prev[1] + t * vy));
          if (d < bd) { bd = d; best = r.c; }
        }
        prev = s;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- UI
  const css = document.createElement('style');
  css.textContent = `
    #ed-panel{position:fixed;top:8px;left:8px;bottom:8px;width:300px;overflow:auto;background:rgba(10,14,22,.9);color:#fff;font:13px system-ui;padding:10px 12px;border-radius:8px;z-index:5}
    #ed-panel h4{margin:12px 0 4px;font-size:12px;opacity:.7;text-transform:uppercase;letter-spacing:.05em}
    #ed-panel button{margin:3px 3px 0 0;font:12px system-ui;padding:5px 9px;border:0;border-radius:4px;background:#2d3a52;color:#fff;cursor:pointer}
    #ed-panel button:hover:not(:disabled){background:#3b4c6b} #ed-panel button:disabled{opacity:.35;cursor:default}
    #ed-panel button.on{background:#3d6fd6} #ed-panel button.danger{background:#6b2d33} #ed-panel button.danger:hover:not(:disabled){background:#8a3a42}
    #ed-panel button.ok{background:#2d6b3f} #ed-panel button.ok:hover:not(:disabled){background:#38854f}
    #ed-panel input[type=text],#ed-panel input[type=number],#ed-panel select{width:100%;box-sizing:border-box;margin:2px 0;padding:4px 6px;border-radius:4px;border:1px solid #3b4c6b;background:#141b29;color:#fff;font:13px system-ui}
    #ed-panel .row{padding:3px 4px;border-radius:4px;font-size:12px} #ed-panel .row.link{cursor:pointer} #ed-panel .row.link:hover,#ed-panel .row.sel{background:rgba(255,255,255,.12)}
    #ed-panel .dim{opacity:.6} #ed-panel .err{color:#ff8a8a;margin-top:6px} #ed-panel .hint{opacity:.7;font-size:12px;margin:6px 0}
    #ed-panel .scroll{max-height:200px;overflow:auto}
    #ed-overlay{position:fixed;inset:0;pointer-events:none;z-index:1}`;
  document.head.append(css);
  const overlay = document.createElement('canvas');
  overlay.id = 'ed-overlay';
  document.body.append(overlay);
  const ctx = overlay.getContext('2d');
  const resize = () => { overlay.width = innerWidth; overlay.height = innerHeight; };
  resize(); addEventListener('resize', resize);
  const panel = document.createElement('div');
  panel.id = 'ed-panel';
  document.body.append(panel);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let error = '';

  const TOOLS = [['city-remove', 'Remove city'], ['conn-remove', 'Remove connection'], ['conn-add', 'Add connection'], ['city-add', 'Add city']];
  const hints = {
    'city-remove': 'Click a city on the map.', 'conn-remove': 'Click a route (or a city, to list its connections).',
    'conn-add': 'Click the first city, then the second.', 'city-add': 'Type a name, pick a result.',
  };
  const connsOf = (id) => connections.filter((c) => c.a === id || c.b === id);

  function toolBody() {
    if (!tool) return '<div class="hint">Pick a tool. Each change is queued and processed in the background (see Processing); the map reloads when the queue is done. Nothing goes into the repo until you commit.</div>';
    let h = `<div class="hint">${hints[tool]}</div>`;
    if (tool === 'city-remove') {
      if (cityA) h += `<div><b>${esc(cityA.name)}</b> <span class="dim">${esc(cityA.country)}</span></div><div class="dim">${connsOf(cityA.id).length} connection(s) will go with it</div><button class="danger" id="ed-do">Remove city</button>`;
    } else if (tool === 'conn-remove') {
      h += ['rail', 'road', 'ferry'].map((t) => `<label style="margin-right:8px"><input type="checkbox" data-f="${t}" ${filter[t] ? 'checked' : ''}> ${t}</label>`).join('');
      if (cityA && !picked) h += `<div class="scroll">${connsOf(cityA.id).map((c, i) => `<div class="row link" data-c="${connections.indexOf(c)}">${esc(describe(c))}</div>`).join('') || '<div class="dim">no connections</div>'}</div>`;
      if (picked) h += `<div style="margin-top:6px"><b>${esc(describe(picked))}</b></div><button class="danger" id="ed-do">Remove connection</button>`;
    } else if (tool === 'conn-add') {
      h += `<div><b>A</b> ${cityA ? esc(cityA.name) : '–'} &nbsp; <b>B</b> ${cityB ? esc(cityB.name) : '–'}</div>
        <div style="margin-top:6px">${['rail', 'road', 'ferry'].map((t) => `<button data-t="${t}" class="${type.value === t ? 'on' : ''}">${t}</button>`).join('')}</div>`;
      const list = sources[type.value];
      if (list && list.length) {
        const cur = chosenSource[type.value] && list.some((s) => s.id === chosenSource[type.value]) ? chosenSource[type.value] : list.find((s) => s.default).id;
        h += `<h4>Geometry source</h4><select id="ed-src">${list.map((s) => `<option value="${s.id}" ${s.id === cur ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select>`;
      } else h += '<div class="dim" style="margin-top:6px">ferry routes are computed from the sea mask</div>';
      const dup = cityA && cityB && connections.some((c) => c.type === type.value && ((c.a === cityA.id && c.b === cityB.id) || (c.a === cityB.id && c.b === cityA.id)));
      h += `<button class="ok" id="ed-do" ${cityA && cityB && !dup ? '' : 'disabled'}>Add ${type.value}${dup ? ' (exists)' : ''}</button>`;
    } else if (tool === 'city-add') {
      h += `<input type="text" id="ed-q" placeholder="city name…" value="${esc(search.q)}" autocomplete="off">`;
      if (search.loading) h += '<div class="dim">searching…</div>';
      if (!search.chosen) h += `<div class="scroll">${search.results.map((r, i) => `<div class="row link" data-r="${i}">${esc(r.name)} <span class="dim">${esc(r.country)}${r.pop ? ' · ' + (r.pop / 1e6).toFixed(2) + 'M' : ''}${r.known ? ' · already on the map' : ''}<br>${esc(r.source)}</span></div>`).join('')}</div>`;
      else {
        const c = search.chosen;
        h += `<div class="dim">${esc(c.detail)} · ${esc(c.source)}</div>
          <label>Name</label><input type="text" id="ed-name" value="${esc(c.name)}">
          <label>Country</label><input type="text" id="ed-country" value="${esc(c.country)}">
          <label>Population</label><input type="number" id="ed-pop" value="${c.pop || 100000}" min="1000" step="10000">
          <label>Building style</label><select id="ed-style">${styles.map((s) => `<option ${s === c.style ? 'selected' : ''}>${s}</option>`).join('')}</select>
          <label><input type="checkbox" id="ed-cap" ${c.cap ? 'checked' : ''}> capital</label><br>
          <button class="ok" id="ed-do" ${c.known ? 'disabled' : ''}>Add city</button><button id="ed-back">Back to results</button>`;
      }
    }
    return h;
  }

  const jobsHtml = () => !jobs.length ? '' : `<h4>Processing</h4>` + jobs.map((j) => {
    const pct = Math.round(j.progress * 100), failed = j.status === 'failed', done = j.status === 'done';
    const color = failed ? '#c44' : done ? '#3a9a55' : '#3d6fd6';
    return `<div class="row" style="margin-bottom:4px"><div>${failed ? '✗' : done ? '✓' : j.status === 'queued' ? '⏳' : '⚙'} <b>${esc(j.title)}</b>${failed ? `<button data-dismiss="${j.id}" style="float:right;padding:0 6px">×</button>` : ''}</div>
      <div class="dim">${failed ? esc(j.error) : done ? 'done' : j.status === 'queued' ? 'waiting in the queue' : `step ${j.step + 1}/${j.steps.length}: ${esc(j.label)}${j.frac != null ? ' ' + Math.round(j.frac * 100) + '%' : ' …'}`}</div>
      <div style="height:5px;background:#26324a;border-radius:3px;margin-top:3px"><div style="height:5px;width:${failed ? 100 : pct}%;background:${color};border-radius:3px;${j.status === 'running' && j.frac == null ? 'opacity:.6' : ''}"></div></div></div>`;
  }).join('');
  const working = () => jobs.some((j) => j.status === 'queued' || j.status === 'running');

  function render() {
    const keepFocus = document.activeElement && document.activeElement.id === 'ed-q' ? document.activeElement.selectionStart : null;
    panel.innerHTML = `<b>Map editor</b> ${server ? '' : '<span class="err">edit server not reachable</span>'}
      <div style="margin-top:6px">${TOOLS.map(([k, l]) => `<button data-tool="${k}" class="${tool === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${toolBody()}${error ? `<div class="err">${esc(error)}</div>` : ''}
      ${jobsHtml()}
      <h4>Changes (${changes.length})</h4>
      <div class="scroll">${changes.map((c) => `<div class="row" title="${esc(c.log || '')}"><span class="dim">${esc(c.time)}</span> ${esc(c.summary)}</div>`).join('') || '<div class="dim">none yet</div>'}</div>
      <div style="margin-top:8px"><button id="ed-undo" ${changes.length ? '' : 'disabled'}>Undo last</button><button id="ed-discard" class="danger" ${changes.length ? '' : 'disabled'}>Discard all</button>
        <button id="ed-commit" class="ok" ${changes.length ? '' : 'disabled'}>Commit to repo</button></div>
      <div class="hint">Commit writes the changed data files into <code>public/</code> (then review and git-commit them).</div>`;
    if (keepFocus !== null) { const q = panel.querySelector('#ed-q'); if (q) { q.focus(); q.setSelectionRange(keepFocus, keepFocus); } }
  }

  const saveView = () => sessionStorage.setItem('cg-view', JSON.stringify({ lon: (controls.lon * 180) / Math.PI, lat: (controls.lat * 180) / Math.PI, z: camera.position.z }));
  // changes are queued on the server and processed one after the other; the job list below polls their progress. When the queue is empty the map reloads with the new data.
  async function send(path, body, label) {
    if (path !== 'change' && working()) { error = 'wait until the running changes are processed'; render(); return; }
    error = '';
    try {
      const res = await api(path, body);
      if (!res.ok) { error = res.error || 'failed'; render(); return; }
      if (path === 'change') { jobs.push(res.job); tool = null; cityA = cityB = picked = null; render(); poll(); }
      else { saveView(); location.reload(); }
    } catch (e) { error = String(e); render(); }
  }
  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    let sawDone = false;
    while (working()) {
      await new Promise((r) => setTimeout(r, 700));
      try { const st = await api('state'); jobs = st.jobs; changes = st.changes; } catch { /* server busy, try again */ }
      if (jobs.some((j) => j.status === 'done')) sawDone = true;
      render();
    }
    polling = false;
    if (sawDone && !jobs.some((j) => j.status === 'failed')) { saveView(); location.reload(); }   // failed jobs stay on screen until dismissed
    else if (sawDone) { saveView(); setTimeout(() => location.reload(), 4000); }
  }

  panel.addEventListener('click', (e) => {
    const t = e.target.closest('button, .row.link'); if (!t) return;
    if (t.dataset.dismiss) { api('dismiss', { id: +t.dataset.dismiss }).then(() => { jobs = jobs.filter((j) => j.id !== +t.dataset.dismiss); render(); }); return; }
    if (t.dataset.tool) { tool = t.dataset.tool; cityA = cityB = picked = null; error = ''; render(); return; }
    if (t.dataset.t) { type.value = t.dataset.t; render(); return; }
    if (t.dataset.c !== undefined) { picked = connections[+t.dataset.c]; render(); return; }
    if (t.dataset.r !== undefined) { search.chosen = search.results[+t.dataset.r]; controls.setView(search.chosen.lon, search.chosen.lat); camera.position.z = Math.min(camera.position.z, 1.4); render(); return; }
    if (t.id === 'ed-back') { search.chosen = null; render(); return; }
    if (t.id === 'ed-undo') send('undo', {}, 'Undoing the last change …');
    else if (t.id === 'ed-discard') { if (confirm('Throw away all uncommitted changes?')) send('discard', {}, 'Discarding changes …'); }
    else if (t.id === 'ed-commit') { if (confirm(`Write ${changes.length} change(s) into the repo data?\n\n` + changes.map((c) => '• ' + c.summary).join('\n'))) send('commit', {}, 'Writing the data files …'); }
    else if (t.id === 'ed-do') {
      if (tool === 'city-remove') send('change', { op: 'remove_city', id: cityA.id }, `Removing ${cityA.name} …`);
      else if (tool === 'conn-remove') send('change', { op: 'remove_connection', a: picked.a, b: picked.b, type: picked.type }, 'Removing the connection …');
      else if (tool === 'conn-add') {
        const src = panel.querySelector('#ed-src');
        if (src) localStorage.setItem('cg-src-' + type.value, src.value);
        send('change', { op: 'add_connection', a: cityA.id, b: cityB.id, type: type.value, source: src ? src.value : null }, `Adding ${type.value} ${cityA.name} – ${cityB.name} …`);
      } else if (tool === 'city-add') {
        const c = search.chosen, v = (id) => panel.querySelector('#' + id);
        send('change', { op: 'add_city', city: { id: c.id, name: v('ed-name').value.trim(), country: v('ed-country').value.trim(), iso: c.iso, lon: c.lon, lat: c.lat, pop: +v('ed-pop').value || 100000, cap: v('ed-cap').checked, style: v('ed-style').value } }, `Adding ${c.name} …`);
      }
    }
  });
  panel.addEventListener('change', (e) => {
    if (e.target.dataset.f) { filter[e.target.dataset.f] = e.target.checked; picked = null; render(); }
    if (e.target.id === 'ed-src') localStorage.setItem('cg-src-' + type.value, e.target.value);
  });
  let timer = 0;
  panel.addEventListener('input', (e) => {
    if (e.target.id !== 'ed-q') return;
    search.q = e.target.value; search.chosen = null; clearTimeout(timer);
    timer = setTimeout(async () => {
      if (search.q.trim().length < 2) { search.results = []; search.loading = false; render(); return; }
      search.loading = true; render();
      try { search.results = await api('search?q=' + encodeURIComponent(search.q)); } catch { search.results = []; }
      search.loading = false; render();
    }, 400);
  });
  render();
  if (working()) poll();

  // ---------------------------------------------------------------- map interaction
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || busy || !tool || tool === 'city-add') { down = null; return; }
    const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]); down = null;
    if (moved > 5) return;
    error = '';
    const city = labels.pick(e.clientX, e.clientY, tool === 'conn-remove' ? 14 : 26);
    if (tool === 'city-remove') cityA = city || cityA;
    else if (tool === 'conn-add') { if (city) { if (!cityA || cityB) { cityA = city; cityB = null; } else if (city !== cityA) cityB = city; } }
    else if (tool === 'conn-remove') {
      if (city) { cityA = city; picked = null; } else { picked = pickRoute(e.clientX, e.clientY); if (picked) cityA = null; }
    }
    render();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (busy || !tool || tool === 'city-add' || (e.buttons & 1)) { hoverCity = hoverConn = null; return; }
    hoverCity = labels.pick(e.clientX, e.clientY, tool === 'conn-remove' ? 14 : 26);
    hoverConn = tool === 'conn-remove' && !hoverCity ? pickRoute(e.clientX, e.clientY) : null;
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !busy) { cityA = cityB = picked = null; render(); } });

  // ---------------------------------------------------------------- overlay: selected cities, hovered / picked routes, search result pin
  function stroke(c, color, width) {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = ctx.lineCap = 'round';
    for (const r of routes) {
      if (r.c !== c) continue;
      ctx.beginPath();
      let pen = false;
      for (const [lo, la] of r.pts) {
        const s = project(lo, la, 0.004);
        if (!s) { pen = false; continue; }
        if (pen) ctx.lineTo(s[0], s[1]); else { ctx.moveTo(s[0], s[1]); pen = true; }
      }
      ctx.stroke();
    }
  }
  const ring = (lon, lat, color, r = 13) => {
    const s = project(lon, lat, LIFT);
    if (!s) return;
    ctx.strokeStyle = '#0a0d14'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(s[0], s[1], r, 0, 7); ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(s[0], s[1], r, 0, 7); ctx.stroke();
  };
  function update() {
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    if (hoverConn && hoverConn !== picked) stroke(hoverConn, 'rgba(255,255,255,.75)', 4);
    if (picked) { stroke(picked, 'rgba(10,13,20,.9)', 8); stroke(picked, '#ff5a5a', 4); }
    if (hoverCity && hoverCity !== cityA && hoverCity !== cityB) ring(hoverCity.lon, hoverCity.lat, '#fff', 11);
    if (cityA) ring(cityA.lon, cityA.lat, tool === 'city-remove' || tool === 'conn-remove' ? '#ff5a5a' : '#ffd91a');
    if (cityB) ring(cityB.lon, cityB.lat, '#6fe3ff');
    if (tool === 'city-add' && search.chosen) ring(search.chosen.lon, search.chosen.lat, '#7dff9a', 14 + 3 * Math.sin(performance.now() / 250));
  }
  return { update, panel };
}
