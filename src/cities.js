import * as THREE from 'three';

// City selection tool (?mode=select): markers on the globe, HTML labels, click to toggle,
// export/import of the selection as JSON. Default: every city selected.
const D2R = Math.PI / 180;

export async function createCitySelector({ globe, camera, renderer, decor, baseUrl }) {
  const cities = await (await fetch(baseUrl + 'cities.json')).json(); // sorted by population, desc
  const selected = new Set(cities.map((c) => c.id));
  const n = cities.length;

  // marker positions in globe-local space (same mapping as SphereGeometry / decor)
  const local = cities.map((c) => {
    const phi = ((c.lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - c.lat * D2R;
    const r = 1 + decor.heightAt(c.lon, c.lat) * decor.EXAG + 0.003;
    return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th)).multiplyScalar(r);
  });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(local.flatMap((v) => [v.x, v.y, v.z])), 3));
  const sel = new Float32Array(n).fill(1);
  geo.setAttribute('aSel', new THREE.BufferAttribute(sel, 1));
  const pointSize = 15 * Math.min(devicePixelRatio, 2);
  const points = new THREE.Points(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uSize: { value: pointSize } },
    vertexShader: 'attribute float aSel; varying float vSel; uniform float uSize; void main(){ vSel=aSel; gl_PointSize=uSize; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }',
    fragmentShader: `varying float vSel;
      void main(){
        vec2 p = gl_PointCoord - 0.5; float d = length(p);
        if (d > 0.5) discard;
        vec3 fill = vSel > 0.5 ? vec3(0.15, 0.8, 0.35) : vec3(0.35, 0.35, 0.38);
        if (d > 0.38) { gl_FragColor = vec4(1.0); return; }                 // white ring
        if (vSel < 0.5 && d < 0.2) { gl_FragColor = vec4(0.1, 0.1, 0.12, 1.0); return; } // hollow-ish when off
        gl_FragColor = vec4(fill, 1.0);
      }`,
  }));
  points.frustumCulled = false;
  points.renderOrder = 10;
  globe.add(points);

  // --- UI ---
  const css = document.createElement('style');
  css.textContent = `
    #cs-panel{position:fixed;top:8px;left:8px;background:rgba(10,14,22,.82);color:#fff;font:13px system-ui;padding:10px 12px;border-radius:8px;z-index:5;width:210px}
    #cs-panel button{margin:3px 3px 0 0;font:12px system-ui;padding:4px 8px;border:0;border-radius:4px;background:#2d3a52;color:#fff;cursor:pointer}
    #cs-panel button:hover{background:#3b4c6b}
    .cs-label{position:fixed;left:0;top:0;pointer-events:none;font:12px system-ui;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;z-index:2}
    .cs-label.off{color:#9aa;text-decoration:line-through}`;
  document.head.append(css);
  const panel = document.createElement('div');
  panel.id = 'cs-panel';
  panel.innerHTML = '<b>City selection</b><div id="cs-count"></div><div id="cs-hover" style="min-height:1.3em;opacity:.8"></div>' +
    '<button id="cs-exp">Export</button><button id="cs-imp">Import</button><button id="cs-all">All</button><button id="cs-none">None</button>' +
    '<input id="cs-file" type="file" accept="application/json" hidden>';
  document.body.append(panel);
  const $ = (id) => panel.querySelector('#' + id);
  const labels = cities.map((c) => {
    const el = document.createElement('div');
    el.className = 'cs-label'; el.textContent = c.name; el.style.display = 'none';
    document.body.append(el);
    return el;
  });

  function refresh() {
    cities.forEach((c, i) => { sel[i] = selected.has(c.id) ? 1 : 0; labels[i].classList.toggle('off', !selected.has(c.id)); });
    geo.attributes.aSel.needsUpdate = true;
    $('cs-count').textContent = `${selected.size} of ${n} selected`;
  }
  refresh();

  $('cs-all').onclick = () => { cities.forEach((c) => selected.add(c.id)); refresh(); };
  $('cs-none').onclick = () => { selected.clear(); refresh(); };
  $('cs-exp').onclick = () => {
    const out = { version: 1, selected: cities.filter((c) => selected.has(c.id)).map(({ id, name, country, lon, lat, pop }) => ({ id, name, country, lon, lat, pop })) };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
    a.download = 'selected-cities.json'; a.click(); URL.revokeObjectURL(a.href);
  };
  $('cs-imp').onclick = () => $('cs-file').click();
  $('cs-file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const ids = new Set((data.selected || data).map((x) => (typeof x === 'object' ? x.id : x)));
      selected.clear(); cities.forEach((c) => ids.has(c.id) && selected.add(c.id)); refresh();
    } catch { alert('Could not read that file'); }
    e.target.value = '';
  };

  // --- projection, labels, picking ---
  const v = new THREE.Vector3();
  let screen = new Float32Array(n * 3); // x, y, visible
  function project() {
    globe.updateWorldMatrix(true, false);
    const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight, z = camera.position.z;
    for (let i = 0; i < n; i++) {
      v.copy(local[i]).applyMatrix4(globe.matrixWorld);
      const facing = v.z * z > v.lengthSq(); // point is on the camera side of its horizon plane (camera at (0,0,z))
      v.project(camera);
      screen[i * 3] = (v.x * 0.5 + 0.5) * w; screen[i * 3 + 1] = (-v.y * 0.5 + 0.5) * h;
      screen[i * 3 + 2] = facing && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 ? 1 : 0;
    }
  }
  function update() {
    project();
    const z = camera.position.z;
    points.material.uniforms.uSize.value = pointSize * THREE.MathUtils.clamp(1.9 - z * 0.45, 0.5, 1);
    const cap = z > 3 ? 40 : z > 2.2 ? 110 : z > 1.6 ? 260 : n;
    const boxes = [];
    for (let i = 0; i < n; i++) {
      const el = labels[i];
      if (i >= cap || !screen[i * 3 + 2]) { el.style.display = 'none'; continue; }
      const x = screen[i * 3] + 11, y = screen[i * 3 + 1] - 8, w = cities[i].name.length * 6.5 + 4, h = 15;
      if (boxes.some((b) => x < b[0] + b[2] && x + w > b[0] && y < b[1] + b[3] && y + h > b[1])) { el.style.display = 'none'; continue; }
      boxes.push([x, y, w, h]);
      el.style.display = 'block';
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
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return; // it was a drag
    const i = pick(e.clientX, e.clientY);
    if (i < 0) return;
    const id = cities[i].id;
    selected.has(id) ? selected.delete(id) : selected.add(id);
    refresh();
  });
  dom.addEventListener('pointermove', (e) => {
    const i = e.buttons ? -1 : pick(e.clientX, e.clientY);
    $('cs-hover').textContent = i < 0 ? '' : `${cities[i].name}, ${cities[i].country} (${(cities[i].pop / 1e6).toFixed(1)}M)`;
    dom.style.cursor = i < 0 ? '' : 'pointer';
  });

  return { update, selected, cities };
}
