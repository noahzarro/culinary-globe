import * as THREE from 'three';
import { part, build, box, cyl, cone, ico } from './models.js';

// Procedural low-poly buildings, one small model per building (unit size, ground level at y = Y0, vertex colors).
// A city is a set of single buildings laid out by scripts/city_layout.py (public/buildings.json), each one standing
// at its own terrain height. The ground under them is painted into the terrain texture (scripts/city_ground.py).
// Buildings that stand on the ground reach SKIRT below it (see sink), so they touch the terrain even on slopes.
// BUILDINGS[style][kind] is the list of variants; city_layout.py KINDS must list the same kinds and variant counts.
const Y0 = 0.03, SKIRT = 0.5;

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, a) => a[Math.floor(r() * a.length) % a.length];

// move everything that sits on the ground level (y = Y0, e.g. the bottom face of a building) down by SKIRT
const sink = (g) => {
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) < Y0 + 1e-4) p.setY(i, Y0 - SKIRT);
  return g;
};
const bx = (w, h, d, x, z, color, y = Y0) => {      // everything standing on the ground is sunk
  const g = part(box(w, h, d), color, { pos: [x, y + h / 2, z] });
  return y === Y0 ? sink(g) : g;
};
const gable = (w, h, d, x, y, z, color, rotY = 0) => {            // triangular prism, ridge along z (before rotY)
  const sh = new THREE.Shape(); sh.moveTo(-w / 2, 0); sh.lineTo(w / 2, 0); sh.lineTo(0, h); sh.lineTo(-w / 2, 0);
  const g = new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2);
  return part(g, color, { pos: [x, y, z], rot: [0, rotY, 0] });
};
const hip = (half, h, x, y, z, color) => part(cone(half * Math.SQRT2, h, 4), color, { pos: [x, y + h / 2, z], rot: [0, Math.PI / 4, 0] });
const dome = (r, x, y, z, color) => part(new THREE.SphereGeometry(r, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), color, { pos: [x, y, z] });
const treeParts = (x, z, s = 1) => [sink(part(cyl(0.012 * s, 0.014 * s, 0.05 * s, 5), 0x6b4a2b, { pos: [x, Y0 + 0.025 * s, z] })), part(ico(0.05 * s), 0x4f8f3f, { pos: [x, Y0 + 0.075 * s, z] })];
const tree = () => build(treeParts(0, 0, 1.4));

// ---- skyscraper style: towers of different shape and height
const glass = [0x4f86b0, 0x6ea8c9, 0x3f6f91, 0x7fb6d4], steel = [0xa9b3be, 0x8b97a5], dark = 0x2f4054;
function tower(type, w, h, c) {
  const p = [];
  if (type === 'box') p.push(bx(w, h, w, 0, 0, c), bx(w * 0.7, 0.03, w * 0.7, 0, 0, dark, Y0 + h));
  else if (type === 'spire') p.push(bx(w, h * 0.78, w, 0, 0, c), bx(w * 0.55, h * 0.22, w * 0.55, 0, 0, steel[0], Y0 + h * 0.78), part(cone(0.012, 0.22, 4), 0xdfe5ea, { pos: [0, Y0 + h + 0.11, 0] }));
  else if (type === 'stepped') p.push(bx(w, h * 0.5, w, 0, 0, c), bx(w * 0.78, h * 0.3, w * 0.78, 0, 0, c, Y0 + h * 0.5), bx(w * 0.52, h * 0.2, w * 0.52, 0, 0, steel[1], Y0 + h * 0.8));
  else if (type === 'tapered') p.push(sink(part(cyl(w * 0.32, w * 0.78, h, 4), c, { pos: [0, Y0 + h / 2, 0], rot: [0, Math.PI / 4, 0] })));
  else if (type === 'round') p.push(sink(part(cyl(w * 0.55, w * 0.55, h, 10), c, { pos: [0, Y0 + h / 2, 0] })), part(cyl(w * 0.3, w * 0.3, 0.06, 8), dark, { pos: [0, Y0 + h + 0.03, 0] }));
  return build(p);
}
const skyscraper = {
  spire: [() => tower('spire', 0.17, 1.15, glass[0])],
  stepped: [() => tower('stepped', 0.15, 0.86, glass[1]), () => tower('stepped', 0.13, 0.6, glass[3])],
  tapered: [() => tower('tapered', 0.16, 0.96, glass[2]), () => tower('tapered', 0.13, 0.6, steel[0])],
  box: [() => tower('box', 0.15, 0.7, glass[0]), () => tower('box', 0.14, 0.58, steel[1]), () => tower('box', 0.13, 0.46, glass[1]), () => tower('box', 0.12, 0.34, glass[3])],
  round: [() => tower('round', 0.13, 0.52, glass[1]), () => tower('round', 0.12, 0.46, glass[2]), () => tower('round', 0.11, 0.38, steel[0])],
  low: [() => build([bx(0.34, 0.07, 0.14, 0, 0, steel[1])]), () => build([bx(0.2, 0.06, 0.3, 0, 0, steel[0])]), () => build([bx(0.16, 0.05, 0.2, 0, 0, steel[1])])],
};

// ---- western style: old town with a church
const wWalls = [0xe9dcc0, 0xd9b98a, 0xe8c9b0, 0xf0ebe1, 0xcfa98a, 0xdfd3b8], wRoofs = [0xb5523b, 0xa44a36, 0x5e6672, 0xc0653f];
function church() {
  return build([
    bx(0.28, 0.17, 0.46, 0, -0.04, 0xd9d2c2), gable(0.31, 0.13, 0.48, 0, Y0 + 0.17, -0.04, 0x5e6672),
    bx(0.44, 0.13, 0.14, 0, -0.06, 0xd9d2c2), gable(0.15, 0.08, 0.46, 0, Y0 + 0.13, -0.06, 0x5e6672, Math.PI / 2),
    bx(0.15, 0.46, 0.15, 0, 0.26, 0xd9d2c2), part(cone(0.115, 0.34, 4), 0x4e5663, { pos: [0, Y0 + 0.46 + 0.17, 0.26], rot: [0, Math.PI / 4, 0] }),
    bx(0.012, 0.06, 0.012, 0, 0.26, 0xe8c76a, Y0 + 0.8), bx(0.04, 0.012, 0.012, 0, 0.26, 0xe8c76a, Y0 + 0.83),
  ]);
}
function westernHouse(v) {
  const r = rng(100 + v * 7), w = 0.13 + r() * 0.06, d = 0.14 + r() * 0.06, h = 0.09 + r() * 0.08;
  return build([bx(w, h, d, 0, 0, pick(r, wWalls)), gable(w + 0.015, 0.07 + r() * 0.03, d + 0.015, 0, Y0 + h, 0, pick(r, wRoofs))]);
}
const western = { church: [church], house: Array.from({ length: 8 }, (_, v) => () => westernHouse(v)) };

// ---- oriental style: old town with a mosque and minarets
const sand = [0xe4cfa6, 0xd9bf8e, 0xefe0bd, 0xdcc49a], white = 0xf1ece0, teal = 0x3aa6a0, tealD = 0x2d8a86, gold = 0xe0b94a;
function mosque() {
  const p = [bx(0.36, 0.14, 0.36, 0, -0.04, white), part(cyl(0.12, 0.12, 0.05, 12), white, { pos: [0, Y0 + 0.165, -0.04] }),
    dome(0.15, 0, Y0 + 0.19, -0.04, teal), part(cone(0.014, 0.08, 6), gold, { pos: [0, Y0 + 0.19 + 0.15 + 0.03, -0.04] })];
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) p.push(dome(0.055, dx * 0.135, Y0 + 0.14, -0.04 + dz * 0.135, tealD));
  for (const sx of [-1, 1]) {
    const x = sx * 0.27, z = 0.16;
    p.push(sink(part(cyl(0.022, 0.03, 0.66, 8), white, { pos: [x, Y0 + 0.33, z] })), part(cyl(0.048, 0.048, 0.025, 8), white, { pos: [x, Y0 + 0.46, z] }),
      part(cyl(0.03, 0.03, 0.08, 8), white, { pos: [x, Y0 + 0.7, z] }), part(cone(0.04, 0.12, 8), teal, { pos: [x, Y0 + 0.8, z] }), part(cone(0.008, 0.05, 4), gold, { pos: [x, Y0 + 0.885, z] }));
  }
  return build(p);
}
function orientalHouse(v) {
  const r = rng(200 + v * 13), w = 0.12 + r() * 0.07, d = 0.12 + r() * 0.07, h = 0.07 + r() * 0.08, c = pick(r, sand);
  const p = [bx(w, h, d, 0, 0, c), bx(w * 0.86, 0.018, d * 0.86, 0, 0, 0xcdb27f, Y0 + h)];
  if (v % 4 === 1) p.push(dome(Math.min(w, d) * 0.34, 0, Y0 + h + 0.018, 0, r() < 0.5 ? white : tealD));
  else if (v % 4 === 3) p.push(bx(w * 0.45, 0.05, d * 0.45, 0, 0, c, Y0 + h + 0.018));
  return build(p);
}
const oriental = { mosque: [mosque], house: Array.from({ length: 8 }, (_, v) => () => orientalHouse(v)) };

// ---- asian style: traditional town with a pagoda, a gate, halls and trees
const aWall = 0xf0ebdf, red = 0xa8362b, roof = 0x464c55, stone = 0xb7b2a6;
function pagoda() {
  const p = [bx(0.36, 0.04, 0.36, 0, 0, stone), bx(0.3, 0.03, 0.3, 0, 0, stone, Y0 + 0.04)];
  let y = Y0 + 0.07;
  for (let t = 0; t < 5; t++) {
    const s = 0.095 - t * 0.012;
    p.push(part(box(s * 2, 0.062, s * 2), t % 2 ? red : aWall, { pos: [0, y + 0.031, 0] }), hip(s * 1.75, 0.055, 0, y + 0.062, 0, roof));
    y += 0.108;
  }
  p.push(part(cyl(0.008, 0.008, 0.16, 6), gold, { pos: [0, y + 0.06, 0] }), part(ico(0.02), gold, { pos: [0, y + 0.1, 0] }));
  return build(p);
}
function gate() {
  return build([bx(0.026, 0.14, 0.026, -0.09, 0, red), bx(0.026, 0.14, 0.026, 0.09, 0, red), bx(0.26, 0.03, 0.04, 0, 0, red, Y0 + 0.12), gable(0.3, 0.06, 0.1, 0, Y0 + 0.15, 0, roof, Math.PI / 2)]);
}
function hall(v) {
  const r = rng(300 + v * 11), w = 0.17 + r() * 0.07, d = 0.12 + r() * 0.04, h = 0.065 + r() * 0.03;
  return build([bx(d, h, w, 0, 0, aWall), bx(d + 0.012, 0.012, w + 0.012, 0, 0, red, Y0 + h), gable(d + 0.07, 0.07, w + 0.07, 0, Y0 + h + 0.012, 0, roof)]);
}
const asian = { pagoda: [pagoda], gate: [gate], hall: Array.from({ length: 4 }, (_, v) => () => hall(v)), tree: [tree] };

// ---- basic style: plain town of small houses
const bWalls = [0xf0ece4, 0xf3deaa, 0xb8d3e8, 0xd89a8a, 0xe6d3b8], bRoofs = [0xa4503a, 0x6b4a3a, 0x7b8088, 0xb5523b];
function basicHouse(v) {
  const r = rng(400 + v * 17), w = 0.1 + r() * 0.05, d = 0.1 + r() * 0.04, h = 0.07 + r() * 0.06;
  return build([bx(w, h, d, 0, 0, pick(r, bWalls)), gable(w + 0.012, 0.06 + r() * 0.02, d + 0.012, 0, Y0 + h, 0, pick(r, bRoofs))]);
}
function waterTower() {
  const p = [part(cyl(0.05, 0.05, 0.06, 8), 0x9aa1ab, { pos: [0, Y0 + 0.2, 0] }), part(cone(0.055, 0.04, 8), 0x7b8088, { pos: [0, Y0 + 0.25, 0] })];
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) p.push(bx(0.01, 0.17, 0.01, dx * 0.03, dz * 0.03, 0x6b6f78));
  return build(p);
}
const basic = { house: Array.from({ length: 8 }, (_, v) => () => basicHouse(v)), tower: [waterTower], tree: [tree] };

export const BUILDINGS = { skyscraper, western, oriental, asian, basic };

// ---- placement on the globe
const D2R = Math.PI / 180;
export const FOOTPRINT = (pop) => THREE.MathUtils.clamp(0.02 + 0.004 * Math.log10(Math.max(pop, 1e5) / 1e6), 0.017, 0.03);   // globe radius = 1

// unit vector of lon/lat in globe space (same as THREE.SphereGeometry), plus the local east / up / south axes
function frame(lon, lat, up, east, south) {
  const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - THREE.MathUtils.clamp(lat, -89.9, 89.9) * D2R;
  up.set(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th));
  east.set(Math.sin(phi), 0, Math.cos(phi));
  south.crossVectors(east, up);
}

export function createCityModels({ globe, decor, cities, buildings }) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const root = new THREE.Group();
  const up = new THREE.Vector3(), east = new THREE.Vector3(), south = new THREE.Vector3(), s = new THREE.Vector3();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), qYaw = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
  const groups = new Map();        // 'style/kind/variant' -> matrices
  const byId = new Map(cities.map((c) => [c.id, c]));
  let count = 0;
  for (const entry of buildings.cities) {
    const c = byId.get(entry.id);
    if (!c) continue;
    const style = BUILDINGS[c.style] ? c.style : 'basic';
    const k = FOOTPRINT(c.pop), kDeg = k / D2R, cos = Math.max(0.05, Math.cos(c.lat * D2R));
    for (const [kind, variant, x, z, rot] of entry.b) {
      const variants = BUILDINGS[style][kind];
      if (!variants) continue;
      const lon = c.lon + (x * kDeg) / cos, lat = c.lat - z * kDeg;
      // terrain height under the building: mean of the centre and four points around it
      const e = 0.08 * kDeg;
      const h = (decor.heightAt(lon, lat) + decor.heightAt(lon + e / cos, lat) + decor.heightAt(lon - e / cos, lat) + decor.heightAt(lon, lat + e) + decor.heightAt(lon, lat - e)) / 5;
      frame(lon, lat, up, east, south);
      q.setFromRotationMatrix(m.makeBasis(east, up, south)).multiply(qYaw.setFromAxisAngle(Y, rot));
      m.compose(up.clone().multiplyScalar(1 + h * decor.EXAG), q, s.set(k, k, k));
      const key = `${style}/${kind}/${variant % variants.length}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(m.clone());
      count++;
    }
  }
  for (const [key, mats] of groups) {
    const [style, kind, v] = key.split('/');
    const mesh = new THREE.InstancedMesh(BUILDINGS[style][kind][+v](), material, mats.length);
    mats.forEach((mm, i) => mesh.setMatrixAt(i, mm));
    mesh.frustumCulled = false;
    root.add(mesh);
  }
  globe.add(root);
  return { root, count };
}
