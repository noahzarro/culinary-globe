import * as THREE from 'three';
import { part, build, box, cyl } from './models.js';
import { makeSurface, makeTrack, placeOn, pingPong } from './track.js';

// Ferries shuttling back and forth on every ferry route (the route itself is a dashed line in the terrain texture, scripts/track_tiles.py).
const STEP = 0.0008;           // sampling step along the route (globe radius = 1)
const LIFT = 0.0001;           // height above the sea
const SHIP_SPEED = 0.007;      // radians of arc per second
const LEN = 0.0100;

const W = 0.0034;
const BOW = (() => {            // triangle in the deck plane (point forward, +x), 0.0016 high like the hull
  const sh = new THREE.Shape(); sh.moveTo(0, -W / 2); sh.lineTo(0, W / 2); sh.lineTo(LEN * 0.2, 0); sh.closePath();
  return new THREE.ExtrudeGeometry(sh, { depth: 0.0016, bevelEnabled: false }).rotateX(-Math.PI / 2);
})();

function ferryGeo() {
  const y0 = 0.0001;
  return build([
    // hull = three stacked, non-overlapping layers (overlapping boxes with shared planes z-fight): red waterline, dark side, white sheer strake
    part(box(LEN * 0.8, 0.0004, W * 0.99), 0xc0392b, { pos: [-LEN * 0.1, y0 + 0.0002, 0] }),
    part(box(LEN * 0.8, 0.0008, W), 0x2c4a6b, { pos: [-LEN * 0.1, y0 + 0.0008, 0] }),
    part(box(LEN * 0.8, 0.0004, W * 1.01), 0xf1f1ec, { pos: [-LEN * 0.1, y0 + 0.0014, 0] }),
    part(BOW, 0x2c4a6b, { pos: [LEN * 0.3, y0, 0] }),                                                           // bow: a pointed deck plate
    part(box(LEN * 0.5, 0.0012, W * 0.8), 0xf5f3ea, { pos: [-LEN * 0.12, y0 + 0.0022, 0] }),                  // main deck house
    part(box(LEN * 0.5 + 0.0001, 0.0003, W * 0.82), 0x36465a, { pos: [-LEN * 0.12, y0 + 0.0024, 0] }),         // window band
    part(box(LEN * 0.22, 0.0010, W * 0.6), 0xf5f3ea, { pos: [-LEN * 0.02, y0 + 0.0033, 0] }),                  // bridge
    part(box(LEN * 0.22 + 0.0001, 0.0003, W * 0.62), 0x36465a, { pos: [-LEN * 0.02, y0 + 0.0034, 0] }),
    part(cyl(0.0004, 0.00048, 0.0016, 8), 0xc0392b, { pos: [-LEN * 0.22, y0 + 0.0036, 0] }),                  // funnel
    part(cyl(0.00042, 0.00042, 0.0003, 8), 0x1d2024, { pos: [-LEN * 0.22, y0 + 0.0046, 0] }),
    part(box(0.0012, 0.0004, 0.0004), 0xe8892a, { pos: [-LEN * 0.12, y0 + 0.0030, W * 0.42] }),                // lifeboats
    part(box(0.0012, 0.0004, 0.0004), 0xe8892a, { pos: [-LEN * 0.12, y0 + 0.0030, -W * 0.42] }),
    part(cyl(0.00006, 0.00006, 0.0012, 5), 0x6b6f78, { pos: [LEN * 0.16, y0 + 0.0042, 0] }),                   // mast
  ]);
}

export function createFerries({ globe, decor, chains }) {
  const surf = makeSurface(decor, LIFT), group = new THREE.Group();
  const ships = [];
  chains.ferry.forEach(({ chain, km }, ri) => {
    const tr = makeTrack(chain, surf, STEP), n = THREE.MathUtils.clamp(Math.round(km / 400), 1, 4);
    for (let k = 0; k < n; k++) ships.push({ tr, phase: (k + ((ri * 0.29) % 1)) / n * 2, speed: 0.8 + ((ri * 7 + k * 11) % 10) / 25, wob: (ri * 5 + k) * 2.1 });
  });
  const mesh = new THREE.InstancedMesh(ferryGeo(), new THREE.MeshLambertMaterial({ vertexColors: true }), Math.max(1, ships.length));
  mesh.count = ships.length; mesh.frustumCulled = false;
  group.add(mesh);
  const X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), extra = new THREE.Matrix4();
  function update(time) {
    ships.forEach((s, i) => {
      const [d, dir] = pingPong(time, SHIP_SPEED * s.speed, s.tr.len - LEN, s.phase, LEN / 2);
      qa.setFromAxisAngle(X, Math.sin(time * 0.9 + s.wob) * 0.03).multiply(qb.setFromAxisAngle(Z, Math.sin(time * 0.7 + s.wob * 1.3) * 0.02));   // rolling and pitching
      extra.makeRotationFromQuaternion(qa).setPosition(0, Math.sin(time * 1.1 + s.wob) * 0.00005, 0);
      placeOn(mesh, i, s.tr, d, dir, extra);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }
  update(0);
  globe.add(group);
  console.log(`ferries: ${ships.length} ships`);
  return { update, group };
}
