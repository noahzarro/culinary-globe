import * as THREE from 'three';
import { TYPES } from './models.js';
import { sampleCurve } from './curve.js';

// Scatters the procedural models over the globe by land-cover class + elevation, as InstancedMesh
// objects grouped in lon/lat cells so only cells near the camera are drawn.
const WATER = 0, FOREST = 1, SHRUB = 2, GRASS = 3, FARM = 4, DESERT = 8;
const CELL = 12;                 // degrees
const CANDIDATES = 900000;       // random surface samples; density = acceptance prob per type
export const SHOW_BELOW = 1.65;         // camera distance below which decor is drawn
const EXAG = 0.000016;           // must match the vertex shader
const D2R = Math.PI / 180;
export const SEG_W = 512, SEG_H = 256; // globe mesh segments, shared with main.js

function rngFrom(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createDecor(parent, { cls, cw, ch, hgt, hw, hh, avoid = [], blockers = [] }) {
  const rnd = rngFrom(1234);
  const cols = 360 / CELL, rows = 180 / CELL;
  const cells = new Map(); // cell index -> { type -> matrices[] }

  const sample = (lon, lat) => {
    const u = (lon + 180) / 360, v = lat / 180 + 0.5;
    const c = cls[Math.min(ch - 1, Math.max(0, (v * ch) | 0)) * cw + (((u * cw) | 0) % cw)];
    const e = THREE.DataUtils.fromHalfFloat(hgt[Math.min(hh - 1, Math.max(0, (v * hh) | 0)) * hw + (((u * hw) | 0) % hw)]);
    return [c, e];
  };

  // Height of the rendered mesh: the vertex shader samples the (linearly filtered) heightmap only at
  // mesh vertices, so place models on the bilinear interpolation of those vertex heights.
  const half = (x, y) => THREE.DataUtils.fromHalfFloat(hgt[Math.min(hh - 1, Math.max(0, y)) * hw + ((x % hw) + hw) % hw]);
  const vertexH = (i, j) => { // i: 0..SEG_W, j: 0..SEG_H from south
    const x = (i / SEG_W) * hw - 0.5, y = (j / SEG_H) * hh - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const e = (half(x0, y0) * (1 - fx) + half(x0 + 1, y0) * fx) * (1 - fy) + (half(x0, y0 + 1) * (1 - fx) + half(x0 + 1, y0 + 1) * fx) * fy;
    return Math.max(e, 0);
  };
  // Rendered surface = flat triangles of SphereGeometry. Each quad is split along the NW-SE diagonal
  // (triangles SW,NW,SE and NW,NE,SE), so interpolate per triangle, not bilinearly.
  const meshHeight = (lon, lat) => {
    const x = ((lon + 180) / 360) * SEG_W, y = ((lat + 90) / 180) * SEG_H;
    const i = Math.floor(x), j = Math.min(SEG_H - 1, Math.floor(y)), fx = x - i, fy = y - j;
    const sw = vertexH(i, j), se = vertexH(i + 1, j), nw = vertexH(i, j + 1), ne = vertexH(i + 1, j + 1);
    return fx + fy <= 1 ? sw + fx * (se - sw) + fy * (nw - sw) : ne + (1 - fx) * (nw - ne) + (1 - fy) * (se - ne);
  };

  // keep scenery (trees, grass, sheep ...) off the cities: a disc of AVOID_R radians around every city
  const AVOID_R = 0.026, cosR = Math.cos(AVOID_R);
  const avoidDirs = avoid.map((c) => { const phi = ((c.lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - c.lat * D2R; return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th)); });
  const nearCity = (v, len) => avoidDirs.some((a) => v.dot(a) > cosR * len);

  // rails and roads are blocking zones too: `blockers` = [{ chains, halfKm }] (curves of a kind and the half width of its bed). A model is rejected if
  // a track point is closer than halfKm plus the radius of the model. The curves are sampled into a lon/lat grid (cells of 0.5 degrees).
  const GRID = 0.5, railGrid = [];
  for (const { chains, halfKm } of blockers) {
    const grid = new Map();
    for (const c of chains) for (const [lo, la] of sampleCurve(c, 0.0006)) {
      const key = Math.floor((la + 90) / GRID) * 1000 + Math.floor((((lo + 180) % 360) + 360) % 360 / GRID);
      (grid.get(key) || grid.set(key, []).get(key)).push(lo, la);
    }
    railGrid.push({ grid, halfKm });
  }
  const nearRail = (lon, lat, radiusKm) => {
    const k = Math.max(0.1, Math.cos(lat * D2R)), ci = Math.floor(la2i(lat)), cj = Math.floor((((lon + 180) % 360) + 360) % 360 / GRID);
    for (const { grid, halfKm } of railGrid) {
      const clear = (halfKm + radiusKm) / 111.195;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const pts = grid.get((ci + di) * 1000 + ((cj + dj + 360 / GRID) % (360 / GRID)));
        if (!pts) continue;
        for (let n = 0; n < pts.length; n += 2) {
          let dl = Math.abs(pts[n] - lon); if (dl > 180) dl = 360 - dl;
          if (dl * k < clear && Math.abs(pts[n + 1] - lat) < clear && Math.hypot(dl * k, pts[n + 1] - lat) < clear) return true;
        }
      }
    }
    return false;
  };
  const la2i = (lat) => (lat + 90) / GRID;

  const qUp = new THREE.Quaternion(), qYaw = new THREE.Quaternion(), pos = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0), mat = new THREE.Matrix4(), scl = new THREE.Vector3();
  function place(type, lon, lat, e, size = 1, sink = 0.0003) {
    const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - lat * D2R;
    const r = 1 + meshHeight(lon, lat) * EXAG - sink;
    pos.set(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th)); // same as SphereGeometry
    qUp.setFromUnitVectors(up, pos);
    qYaw.setFromAxisAngle(up, rnd() * Math.PI * 2);
    pos.multiplyScalar(r);
    const s = TYPES[type].scale * size * (0.75 + 0.5 * rnd());
    mat.compose(pos, qUp.multiply(qYaw), scl.set(s, s, s));
    if (nearCity(pos, r) || nearRail(lon, lat, 0.3 * s * 6371)) return;                          // after all random draws, so the rest of the world stays the same
    const key = Math.floor((lat + 90) / CELL) * cols + Math.floor((lon + 180) / CELL);
    let cell = cells.get(key);
    if (!cell) cells.set(key, (cell = {}));
    (cell[type] ||= []).push(mat.clone());
  }
  function herd(type, lon, lat, n, spread = 0.5) {
    for (let i = 0; i < n; i++) {
      const lo = lon + (rnd() - 0.5) * spread * 2 / Math.max(0.2, Math.cos(lat * D2R)), la = lat + (rnd() - 0.5) * spread * 2;
      const [c, e] = sample(lo, la);
      if (c !== WATER && e >= 0) place(type, lo, la, e, 1, 0.0003);
    }
  }

  for (let i = 0; i < CANDIDATES; i++) {
    const lon = rnd() * 360 - 180, lat = Math.asin(2 * rnd() - 1) / D2R;
    if (Math.abs(lat) > 84) continue;
    const [c, e] = sample(lon, lat), a = Math.abs(lat), p = rnd();
    if (e < 0 || c === WATER) continue;
    if (e > 1800 && c !== 7 && p < 0.03) { place('boulder', lon, lat, e); continue; } // mountain rock
    switch (c) {
      case FOREST:
        if (e > 2200 || (a > 55 && e > 1200) || p > 0.7) break;
        if (a < 23) place(rnd() < 0.5 ? 'palm' : 'broadleaf', lon, lat, e);
        else if (a > 50) place(rnd() < 0.85 ? 'pine' : 'broadleaf', lon, lat, e);
        else place(rnd() < 0.5 ? 'pine' : 'broadleaf', lon, lat, e);
        break;
      case SHRUB:
        if (p < 0.07) place('bush', lon, lat, e); else if (p < 0.12) place('grass', lon, lat, e);
        else if (p < 0.15) place('boulder', lon, lat, e, 0.4 + rnd() * 0.7);
        break;
      case GRASS:
        if (p < 0.3) place('grass', lon, lat, e);
        else if (p < 0.31) place('broadleaf', lon, lat, e);
        else if (p < 0.3125) herd('sheep', lon, lat, 3 + ((rnd() * 4) | 0));
        break;
      case FARM:
        if (p < 0.04) place('grass', lon, lat, e);
        else if (p < 0.0425) herd('sheep', lon, lat, 3 + ((rnd() * 5) | 0));
        break;
      case DESERT: // very few camel herds
        if (e < 3000 && a < 48 && p < 0.00015) herd('camel', lon, lat, 2 + ((rnd() * 3) | 0), 0.4);
        break;
    }
  }

  // Sheep wander on slow lissajous paths in their local tangent plane, facing their direction of travel.
  const ROAM = 0.007;
  const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _o = new THREE.Vector3();
  const _yaw = new THREE.Quaternion(), _m = new THREE.Matrix4(), _Y = new THREE.Vector3(0, 1, 0);
  function makeRoamer(mesh, mats) {
    const n = mats.length, home = new Float32Array(n * 11), ph = new Float32Array(n * 6);
    mats.forEach((m, i) => {
      m.decompose(_p, _q, _s);
      home.set([_p.x, _p.y, _p.z, _q.x, _q.y, _q.z, _q.w, _s.x, _p.length(), 0, 0], i * 11);
      for (let k = 0; k < 6; k++) ph[i * 6 + k] = rnd();
    });
    mesh.frustumCulled = false; // instances move; cells are already culled by direction
    return { mesh, n, home, ph, last: new Float32Array(n * 2) };
  }
  // Position at tangent offset (ox, oz) from home; returns false if that spot is water.
  function ground(h, home, q, ox, oz) {
    _o.set(ox, 0, oz).applyQuaternion(q);
    _p.set(home[h], home[h + 1], home[h + 2]).add(_o).normalize();
    const lon = (THREE.MathUtils.euclideanModulo(Math.atan2(_p.z, -_p.x), 2 * Math.PI) / (2 * Math.PI)) * 360 - 180, lat = 90 - Math.acos(Math.max(-1, Math.min(1, _p.y))) / D2R;
    const [c, e] = sample(lon, lat);
    if (c === WATER || e < 0) return false;
    _p.multiplyScalar(1 + meshHeight(lon, lat) * EXAG - 0.0003); // follow the rendered terrain
    return true;
  }
  function roam(r, t) {
    const { mesh, n, home, ph, last } = r;
    for (let i = 0; i < n; i++) {
      const h = i * 11, f = i * 6;
      const w1 = 0.25 + ph[f] * 0.3, w2 = 0.2 + ph[f + 1] * 0.3, p1 = ph[f + 2] * 6.28, p2 = ph[f + 3] * 6.28;
      const a1 = t * w1 + p1, a2 = t * w2 + p2, amp = ROAM * (0.4 + ph[f + 4]);
      let ox = amp * Math.sin(a1), oz = amp * Math.sin(a2);
      const vx = amp * w1 * Math.cos(a1), vz = amp * w2 * Math.cos(a2);
      _q.set(home[h + 3], home[h + 4], home[h + 5], home[h + 6]);
      if (ground(h, home, _q, ox, oz)) { last[i * 2] = ox; last[i * 2 + 1] = oz; }
      else { ground(h, home, _q, last[i * 2], last[i * 2 + 1]); } // stand still at the shore
      _yaw.setFromAxisAngle(_Y, Math.atan2(-vz, vx));
      _q.multiply(_yaw);
      const sc = home[h + 7];
      mesh.setMatrixAt(i, _m.compose(_p, _q, _s.set(sc, sc, sc)));
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // Build one InstancedMesh per cell and type
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const geos = {};
  const root = new THREE.Group();
  root.visible = false;
  parent.add(root);
  const list = [];
  const col = new THREE.Color();
  let total = 0;
  for (const [key, cell] of cells) {
    const g = new THREE.Group();
    const anim = [];
    for (const [type, mats] of Object.entries(cell)) {
      const mesh = new THREE.InstancedMesh((geos[type] ||= TYPES[type].geo()), material, mats.length);
      mats.forEach((m, i) => {
        mesh.setMatrixAt(i, m);
        const b = 0.82 + rnd() * 0.3; // per-instance brightness variation
        mesh.setColorAt(i, col.setRGB(b, b, b));
      });
      if (type === 'sheep' || type === 'camel') anim.push(makeRoamer(mesh, mats));
      else mesh.computeBoundingSphere();
      g.add(mesh);
      total += mats.length;
    }
    root.add(g);
    const lat = ((Math.floor(key / cols) + 0.5) * CELL - 90) * D2R, lon = (((key % cols) + 0.5) * CELL - 180) * D2R;
    const phi = lon + Math.PI, th = Math.PI / 2 - lat;
    list.push({ g, anim, dir: new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th)) });
  }
  console.log(`decor: ${total} instances in ${list.length} cells`);

  const d = new THREE.Vector3(), margin = CELL * D2R * 0.9;
  return {
    total, heightAt: meshHeight, EXAG,
    update(camera) {
      const z = camera.position.z, on = z < SHOW_BELOW, now = performance.now() / 1000;
      root.visible = on;
      if (!on) return;
      parent.updateWorldMatrix(true, false);
      const maxAngle = Math.acos(Math.min(1, 1 / z)) + margin;
      for (const { g, dir, anim } of list) {
        d.copy(dir).transformDirection(parent.matrixWorld);
        g.visible = Math.acos(Math.min(1, d.z)) < maxAngle; // camera looks down -Z from +Z
        if (g.visible) for (const r of anim) roam(r, now);
      }
    },
  };
}
