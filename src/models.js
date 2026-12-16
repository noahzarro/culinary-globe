import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Procedural low-poly models, unit size, base at y = 0, facing +X, vertex-colored, flat-shaded.
const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eul = new THREE.Euler(0, 0, 0, 'YXZ');
const v3 = new THREE.Vector3(), s3 = new THREE.Vector3();

function part(geo, color, { pos = [0, 0, 0], rot = [0, 0, 0], scl = [1, 1, 1] } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  g.deleteAttribute('uv');
  m4.compose(v3.set(...pos), q.setFromEuler(eul.set(...rot)), s3.set(...scl));
  g.applyMatrix4(m4);
  g.computeVertexNormals(); // non-indexed => flat shading
  const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
// merge + fake ambient occlusion: darken vertex colors toward the ground
const build = (parts) => {
  const g = mergeGeometries(parts), p = g.attributes.position, c = g.attributes.color;
  let top = 0;
  for (let i = 0; i < p.count; i++) top = Math.max(top, p.getY(i));
  for (let i = 0; i < p.count; i++) {
    const k = 0.82 + 0.18 * Math.min(1, Math.max(0, p.getY(i)) / (top * 0.7 || 1));
    c.setXYZ(i, c.getX(i) * k, c.getY(i) * k, c.getZ(i) * k);
  }
  return g;
};
const cyl = (r0, r1, h, seg = 6) => new THREE.CylinderGeometry(r0, r1, h, seg);
const cone = (r, h, seg = 6) => new THREE.ConeGeometry(r, h, seg);
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
const ico = (r, d = 0) => new THREE.IcosahedronGeometry(r, d);

function pine() {
  return build([
    part(cyl(0.05, 0.07, 0.25, 5), 0x6b4a2b, { pos: [0, 0.125, 0] }),
    part(cone(0.32, 0.5), 0x2f6b3a, { pos: [0, 0.5, 0] }),
    part(cone(0.25, 0.45), 0x37783f, { pos: [0, 0.8, 0] }),
    part(cone(0.17, 0.4), 0x3f8446, { pos: [0, 1.1, 0] }),
  ]);
}
function broadleaf() {
  return build([
    part(cyl(0.06, 0.08, 0.45, 5), 0x6b4a2b, { pos: [0, 0.22, 0] }),
    part(ico(0.4), 0x4f8f3f, { pos: [0, 0.7, 0], scl: [1, 0.9, 1] }),
    part(ico(0.25), 0x62a048, { pos: [0.18, 0.95, 0.08] }),
  ]);
}
function palm() {
  const p = [part(cyl(0.04, 0.07, 0.95, 5), 0x8a6a45, { pos: [0, 0.47, 0] })];
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    p.push(part(cone(0.07, 0.6, 3), i % 2 ? 0x3f9a45 : 0x4fae52, {
      pos: [Math.sin(a) * 0.25, 0.96, Math.cos(a) * 0.25], rot: [1.15, a, 0] }));
  }
  return build(p);
}
function grass() {
  const p = [];
  for (let i = 0; i < 5; i++) {
    const a = i * 1.26;
    p.push(part(cone(0.04, 0.5, 3), i % 2 ? 0x7fb446 : 0x9ccc54, {
      pos: [Math.sin(a) * 0.06, 0.24, Math.cos(a) * 0.06], rot: [0.28, a, 0] }));
  }
  return build(p);
}
function bush() {
  return build([
    part(ico(0.4), 0x6b8f3a, { pos: [0, 0.25, 0], scl: [1, 0.7, 1] }),
    part(ico(0.26), 0x7aa044, { pos: [0.22, 0.2, 0.1] }),
  ]);
}
function camel() {
  const body = 0xc49a5a, dark = 0xa87d44, hump = 0xb88a4a, legs = [];
  for (const x of [-0.3, 0.3]) for (const z of [-0.11, 0.11]) legs.push(part(box(0.08, 0.5, 0.08), dark, { pos: [x, 0.25, z] }));
  return build([
    part(box(0.8, 0.34, 0.34), body, { pos: [0, 0.62, 0] }),
    part(ico(0.16), hump, { pos: [-0.14, 0.88, 0], scl: [1, 1.15, 1] }),
    part(ico(0.16), hump, { pos: [0.16, 0.88, 0], scl: [1, 1.15, 1] }),
    part(box(0.12, 0.5, 0.14), body, { pos: [0.44, 0.88, 0], rot: [0, 0, -0.45] }),
    part(box(0.26, 0.12, 0.12), hump, { pos: [0.6, 1.14, 0] }),
    part(box(0.06, 0.2, 0.05), dark, { pos: [-0.42, 0.55, 0], rot: [0, 0, 0.3] }),
    ...legs,
  ]);
}
function sheep() {
  const legs = [];
  for (const x of [-0.17, 0.17]) for (const z of [-0.08, 0.08]) legs.push(part(box(0.05, 0.2, 0.05), 0x3a3530, { pos: [x, 0.1, z] }));
  return build([
    part(ico(0.28, 1), 0xf1eee4, { pos: [0, 0.34, 0], scl: [1.25, 0.9, 0.95] }),
    part(box(0.14, 0.14, 0.13), 0x3a3530, { pos: [0.34, 0.42, 0] }),
    ...legs,
  ]);
}

function boulder() {
  return build([
    part(ico(0.4), 0x8a8179, { pos: [0, 0.14, 0], scl: [1.2, 0.7, 1] }),
    part(ico(0.24), 0x9a9189, { pos: [0.34, 0.08, 0.12], scl: [1, 0.7, 1] }),
    part(ico(0.16), 0x777069, { pos: [-0.28, 0.06, -0.2] }),
  ]);
}

// scale = world size of one model unit (globe radius = 1). Rules for placement live in decor.js.
export const TYPES = {
  pine: { geo: pine, scale: 0.012 }, broadleaf: { geo: broadleaf, scale: 0.011 }, palm: { geo: palm, scale: 0.012 },
  grass: { geo: grass, scale: 0.008 }, bush: { geo: bush, scale: 0.006 },
  sheep: { geo: sheep, scale: 0.005 }, camel: { geo: camel, scale: 0.010 }, boulder: { geo: boulder, scale: 0.007 },
};

export { part, build, box, cyl, cone, ico };
