import * as THREE from 'three';
import { part, build, box, cyl, cone, ico } from './models.js';

// Five procedural low-poly city models (footprint about 1 x 1, ground plate top at y = Y0, vertex colors):
//   skyscraper: modern skyline with ten towers      western: old town with a church
//   oriental:   old town with a mosque and minarets  asian:   traditional town with a pagoda and halls
//   basic:      plain town of small houses
// Every model sits on a round ground plate that reaches below the surface, so it stays closed on slopes.
const Y0 = 0.03;

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, a) => a[Math.floor(r() * a.length) % a.length];

const bx = (w, h, d, x, z, color, y = Y0) => part(box(w, h, d), color, { pos: [x, y + h / 2, z] });
const plate = (color, r = 0.56) => part(cyl(r, r * 1.08, 0.9, 14), color, { pos: [0, Y0 - 0.45, 0] });
const gable = (w, h, d, x, y, z, color, rotY = 0) => {            // triangular prism, ridge along z (before rotY)
  const sh = new THREE.Shape(); sh.moveTo(-w / 2, 0); sh.lineTo(w / 2, 0); sh.lineTo(0, h); sh.lineTo(-w / 2, 0);
  const g = new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: false }).translate(0, 0, -d / 2);
  return part(g, color, { pos: [x, y, z], rot: [0, rotY, 0] });
};
const hip = (half, h, x, y, z, color) => part(cone(half * Math.SQRT2, h, 4), color, { pos: [x, y + h / 2, z], rot: [0, Math.PI / 4, 0] });
const dome = (r, x, y, z, color) => part(new THREE.SphereGeometry(r, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), color, { pos: [x, y, z] });
const tree = (x, z, s = 1) => [part(cyl(0.012 * s, 0.014 * s, 0.05 * s, 5), 0x6b4a2b, { pos: [x, Y0 + 0.025 * s, z] }), part(ico(0.05 * s), 0x4f8f3f, { pos: [x, Y0 + 0.075 * s, z] })];

// scatter boxes by rejection sampling inside the plate, outside the 'keep' rectangles
function scatter(r, n, { rad = 0.5, gap = 0.19, keep = [] } = {}) {
  const out = [];
  for (let i = 0; i < 400 && out.length < n; i++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * rad, x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (keep.some(([x0, z0, x1, z1]) => x > x0 && x < x1 && z > z0 && z < z1)) continue;
    if (out.some(([ox, oz]) => Math.hypot(ox - x, oz - z) < gap)) continue;
    out.push([x, z]);
  }
  return out;
}

function skyscraper() {
  const glass = [0x4f86b0, 0x6ea8c9, 0x3f6f91, 0x7fb6d4], steel = [0xa9b3be, 0x8b97a5], dark = 0x2f4054;
  const p = [plate(0x9aa1ab)];
  // x, z, w, d, h, type
  const towers = [
    [0.00, 0.00, 0.17, 0.17, 1.15, 'spire'], [-0.27, 0.10, 0.15, 0.15, 0.86, 'stepped'], [0.25, -0.08, 0.16, 0.16, 0.96, 'tapered'],
    [0.10, 0.28, 0.14, 0.14, 0.70, 'box'], [-0.12, -0.27, 0.15, 0.13, 0.78, 'box'], [0.35, 0.22, 0.13, 0.13, 0.52, 'round'],
    [-0.37, -0.17, 0.13, 0.13, 0.58, 'box'], [-0.28, 0.38, 0.12, 0.12, 0.40, 'box'], [0.30, -0.36, 0.12, 0.12, 0.46, 'round'],
    [-0.02, 0.44, 0.11, 0.11, 0.34, 'box'],
  ];
  towers.forEach(([x, z, w, d, h, type], i) => {
    const c = i % 3 === 2 ? steel[i % 2] : glass[i % glass.length];
    if (type === 'box') { p.push(bx(w, h, d, x, z, c), bx(w * 0.7, 0.03, d * 0.7, x, z, dark, Y0 + h)); }
    else if (type === 'spire') { p.push(bx(w, h * 0.78, d, x, z, c), bx(w * 0.55, h * 0.22, d * 0.55, x, z, steel[0], Y0 + h * 0.78), part(cone(0.012, 0.22, 4), 0xdfe5ea, { pos: [x, Y0 + h + 0.11, z] })); }
    else if (type === 'stepped') { p.push(bx(w, h * 0.5, d, x, z, c), bx(w * 0.78, h * 0.3, d * 0.78, x, z, c, Y0 + h * 0.5), bx(w * 0.52, h * 0.2, d * 0.52, x, z, steel[1], Y0 + h * 0.8)); }
    else if (type === 'tapered') { p.push(part(cyl(w * 0.32, w * 0.78, h, 4), c, { pos: [x, Y0 + h / 2, z], rot: [0, Math.PI / 4, 0] })); }
    else if (type === 'round') { p.push(part(cyl(w * 0.55, w * 0.55, h, 10), c, { pos: [x, Y0 + h / 2, z] }), part(cyl(w * 0.3, w * 0.3, 0.06, 8), dark, { pos: [x, Y0 + h + 0.03, z] })); }
  });
  p.push(bx(0.34, 0.07, 0.14, 0.0, -0.40, steel[1]), bx(0.2, 0.06, 0.3, -0.45, 0.02, steel[0]), bx(0.16, 0.05, 0.2, 0.46, -0.02, steel[1]));
  return build(p);
}

function western() {
  const r = rng(11), walls = [0xe9dcc0, 0xd9b98a, 0xe8c9b0, 0xf0ebe1, 0xcfa98a, 0xdfd3b8], roofs = [0xb5523b, 0xa44a36, 0x5e6672, 0xc0653f];
  const p = [plate(0xb9ab92)];
  // church: nave with gable roof, west tower with a spire, small transept
  p.push(bx(0.28, 0.17, 0.46, 0, -0.04, 0xd9d2c2), gable(0.31, 0.13, 0.48, 0, Y0 + 0.17, -0.04, 0x5e6672),
    bx(0.44, 0.13, 0.14, 0, -0.06, 0xd9d2c2), gable(0.15, 0.08, 0.46, 0, Y0 + 0.13, -0.06, 0x5e6672, Math.PI / 2),
    bx(0.15, 0.46, 0.15, 0, 0.26, 0xd9d2c2), part(cone(0.115, 0.34, 4), 0x4e5663, { pos: [0, Y0 + 0.46 + 0.17, 0.26], rot: [0, Math.PI / 4, 0] }),
    bx(0.012, 0.06, 0.012, 0, 0.26, 0xe8c76a, Y0 + 0.8), bx(0.04, 0.012, 0.012, 0, 0.26, 0xe8c76a, Y0 + 0.83));
  p.push(bx(0.5, 0.012, 0.22, 0, 0.45, 0xcfc6b4, Y0));                               // plaza
  const keep = [[-0.31, -0.36, 0.31, 0.57]];
  for (const [x, z] of scatter(r, 18, { rad: 0.5, gap: 0.17, keep })) {
    const w = 0.13 + r() * 0.06, d = 0.14 + r() * 0.06, h = 0.09 + r() * 0.08, rot = r() < 0.5 ? 0 : Math.PI / 2;
    const [ww, dd] = rot ? [d, w] : [w, d];
    p.push(bx(ww, h, dd, x, z, pick(r, walls)), gable(rot ? d + 0.015 : w + 0.015, 0.07 + r() * 0.03, rot ? w + 0.015 : d + 0.015, x, Y0 + h, z, pick(r, roofs), rot ? Math.PI / 2 : 0));
  }
  return build(p);
}

function oriental() {
  const r = rng(23), sand = [0xe4cfa6, 0xd9bf8e, 0xefe0bd, 0xdcc49a], white = 0xf1ece0, teal = 0x3aa6a0, tealD = 0x2d8a86, gold = 0xe0b94a;
  const p = [plate(0xd8c394)];
  // mosque: prayer hall, big dome on a drum, four small corner domes, two minarets, forecourt
  p.push(bx(0.36, 0.14, 0.36, 0, -0.04, white), part(cyl(0.12, 0.12, 0.05, 12), white, { pos: [0, Y0 + 0.165, -0.04] }),
    dome(0.15, 0, Y0 + 0.19, -0.04, teal), part(cone(0.014, 0.08, 6), gold, { pos: [0, Y0 + 0.19 + 0.15 + 0.03, -0.04] }));
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) p.push(dome(0.055, dx * 0.135, Y0 + 0.14, -0.04 + dz * 0.135, tealD));
  for (const sx of [-1, 1]) {
    const x = sx * 0.27, z = 0.16;
    p.push(part(cyl(0.022, 0.03, 0.66, 8), white, { pos: [x, Y0 + 0.33, z] }), part(cyl(0.048, 0.048, 0.025, 8), white, { pos: [x, Y0 + 0.46, z] }),
      part(cyl(0.03, 0.03, 0.08, 8), white, { pos: [x, Y0 + 0.7, z] }), part(cone(0.04, 0.12, 8), teal, { pos: [x, Y0 + 0.8, z] }), part(cone(0.008, 0.05, 4), gold, { pos: [x, Y0 + 0.885, z] }));
  }
  p.push(bx(0.56, 0.012, 0.22, 0, 0.30, 0xe9e1cc, Y0));
  const keep = [[-0.34, -0.26, 0.34, 0.43]];
  for (const [x, z] of scatter(r, 22, { rad: 0.5, gap: 0.15, keep })) {
    const w = 0.12 + r() * 0.07, d = 0.12 + r() * 0.07, h = 0.07 + r() * 0.08, c = pick(r, sand);
    p.push(bx(w, h, d, x, z, c), bx(w * 0.86, 0.018, d * 0.86, x, z, 0xcdb27f, Y0 + h));
    if (r() < 0.2) p.push(dome(Math.min(w, d) * 0.34, x, Y0 + h + 0.018, z, r() < 0.5 ? white : tealD));
    else if (r() < 0.3) p.push(bx(w * 0.45, 0.05, d * 0.45, x, z, c, Y0 + h + 0.018));
  }
  return build(p);
}

function asian() {
  const r = rng(37), wall = 0xf0ebdf, red = 0xa8362b, roof = 0x464c55, stone = 0xb7b2a6, gold = 0xe0b94a;
  const p = [plate(0x8fa07a)];
  // five-tier pagoda on a stone base
  p.push(bx(0.36, 0.04, 0.36, 0, 0, stone), bx(0.3, 0.03, 0.3, 0, 0, stone, Y0 + 0.04));
  let y = Y0 + 0.07;
  for (let t = 0; t < 5; t++) {
    const s = 0.095 - t * 0.012;
    p.push(part(box(s * 2, 0.062, s * 2), t % 2 ? red : wall, { pos: [0, y + 0.031, 0] }), hip(s * 1.75, 0.055, 0, y + 0.062, 0, roof));
    y += 0.108;
  }
  p.push(part(cyl(0.008, 0.008, 0.16, 6), gold, { pos: [0, y + 0.06, 0] }), part(ico(0.02), gold, { pos: [0, y + 0.1, 0] }));
  // entrance gate and courtyard halls
  p.push(bx(0.026, 0.14, 0.026, -0.09, 0.42, red), bx(0.026, 0.14, 0.026, 0.09, 0.42, red), bx(0.26, 0.03, 0.04, 0, 0.42, red, Y0 + 0.12), gable(0.3, 0.06, 0.1, 0, Y0 + 0.15, 0.42, roof, Math.PI / 2));
  const halls = [[-0.38, -0.2, 0], [0.38, -0.2, 0], [-0.38, 0.14, 0], [0.38, 0.14, 0], [-0.17, -0.4, 1], [0.17, -0.4, 1], [-0.3, 0.38, 1], [0.3, 0.38, 1]];
  for (const [x, z, o] of halls) {
    const w = 0.2, d = 0.14, [ww, dd] = o ? [w, d] : [d, w];
    p.push(bx(ww, 0.075, dd, x, z, wall), bx(ww + 0.012, 0.012, dd + 0.012, x, z, red, Y0 + 0.075), gable(o ? w + 0.07 : d + 0.07, 0.07, o ? d + 0.07 : w + 0.07, x, Y0 + 0.087, z, roof, o ? Math.PI / 2 : 0));
  }
  for (const [x, z] of [[-0.18, 0.28], [0.2, 0.26], [-0.45, 0.4], [0.46, 0.38]]) p.push(...tree(x, z, 1.1));
  return build(p);
}

function basic() {
  const r = rng(41), walls = [0xf0ece4, 0xf3deaa, 0xb8d3e8, 0xd89a8a, 0xe6d3b8], roofs = [0xa4503a, 0x6b4a3a, 0x7b8088, 0xb5523b];
  const p = [plate(0x9bb36d)];
  p.push(bx(1.02, 0.012, 0.075, 0, 0, 0x8d9097), bx(0.075, 0.012, 1.02, 0, 0, 0x8d9097));
  for (const z of [-0.34, -0.17, 0.17, 0.34]) for (let x = -0.4; x <= 0.41; x += 0.2) {
    if (r() < 0.2 || (Math.abs(x) < 0.07)) continue;
    const w = 0.1 + r() * 0.05, d = 0.1 + r() * 0.04, h = 0.07 + r() * 0.06, xx = x + (r() - 0.5) * 0.03;
    if (Math.hypot(xx, z) > 0.52) continue;
    p.push(bx(w, h, d, xx, z, pick(r, walls)), gable(w + 0.012, 0.06 + r() * 0.02, d + 0.012, xx, Y0 + h, z, pick(r, roofs), 0));
  }
  // water tower and a few trees
  for (const [x, z] of [[0.17, 0.0], [-0.17, 0.0]]) p.push(...tree(x, z + 0.0));
  p.push(part(cyl(0.05, 0.05, 0.06, 8), 0x9aa1ab, { pos: [0.3, Y0 + 0.2, 0.0] }), part(cone(0.055, 0.04, 8), 0x7b8088, { pos: [0.3, Y0 + 0.25, 0.0] }));
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) p.push(bx(0.01, 0.17, 0.01, 0.3 + dx * 0.03, dz * 0.03, 0x6b6f78));
  return build(p);
}

export const MODELS = { skyscraper, western, oriental, asian, basic };

// ---- placement on the globe
const D2R = Math.PI / 180;
export const FOOTPRINT = (pop) => THREE.MathUtils.clamp(0.02 + 0.004 * Math.log10(Math.max(pop, 1e5) / 1e6), 0.017, 0.03);   // globe radius = 1

export function createCityModels({ globe, decor, cities }) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const root = new THREE.Group();
  const up = new THREE.Vector3(0, 1, 0), pos = new THREE.Vector3(), qUp = new THREE.Quaternion(), qYaw = new THREE.Quaternion(), m = new THREE.Matrix4(), s = new THREE.Vector3();
  const byStyle = {};
  cities.forEach((c) => (byStyle[MODELS[c.style] ? c.style : 'basic'] ||= []).push(c));
  for (const [style, list] of Object.entries(byStyle)) {
    const mesh = new THREE.InstancedMesh(MODELS[style](), material, list.length);
    list.forEach((c, i) => {
      const phi = ((c.lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - c.lat * D2R;
      pos.set(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th));
      qUp.setFromUnitVectors(up, pos);
      qYaw.setFromAxisAngle(up, ((c.id * 37) % 360) * D2R);
      pos.multiplyScalar(1 + decor.heightAt(c.lon, c.lat) * decor.EXAG - 0.0002);
      const k = FOOTPRINT(c.pop);
      mesh.setMatrixAt(i, m.compose(pos, qUp.clone().multiply(qYaw), s.set(k, k, k)));
    });
    mesh.frustumCulled = false;
    mesh.userData.style = style;
    root.add(mesh);
  }
  globe.add(root);
  return { root };
}
