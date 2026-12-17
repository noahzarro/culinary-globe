import * as THREE from 'three';
import { part, build, box, cyl, cone, ico } from './models.js';
import { makeSurface, makeTrack, placeOn, pingPong } from './track.js';

// Buses shuttling back and forth on every road connection (the road itself is part of the terrain texture, scripts/track_tiles.py).
// They are meant to look beaten up: faded and patchy paint, rust spots, a cracked window, a hanging bumper, a crooked pile of luggage on the roof,
// dented panels, a smoking exhaust, and they rock on their springs while they drive.
const STEP = 0.0008;           // sampling step along the curve (globe radius = 1)
const LIFT = 0.00012;          // height above the terrain surface
const BUS_SPEED = 0.008;       // radians of arc per second
const BUS_LEN = 0.0052;

// pseudo-random dents: every vertex moves by a hash of its position, so the faces of a part stay together
function dent(g, amp) {
  const p = g.attributes.position;
  const h = (x, y, z, k) => { const v = Math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + k * 4.581) * 43758.5453; return v - Math.floor(v) - 0.5; };
  for (let i = 0; i < p.count; i++) {
    const x = Math.round(p.getX(i) * 1e5), y = Math.round(p.getY(i) * 1e5), z = Math.round(p.getZ(i) * 1e5);
    p.setXYZ(i, p.getX(i) + h(x, y, z, 1) * amp, p.getY(i) + h(x, y, z, 2) * amp, p.getZ(i) + h(x, y, z, 3) * amp);
  }
  g.computeVertexNormals();
  return g;
}

// the body is nearly white so the per-bus tint (instance colour) becomes its paint; everything else is already dark / coloured
function busGeo() {
  const W = 0.0020, H = 0.0020, y0 = 0.0005;
  const parts = [
    dent(part(box(BUS_LEN, H, W), 0xf2ece0, { pos: [0, y0 + H / 2, 0], rot: [0.015, 0, 0.012] }), 0.00018),   // body, a little crooked
    dent(part(box(BUS_LEN * 1.01, 0.0006, W * 1.03), 0xa89c86, { pos: [0, y0 + 0.0003, 0] }), 0.00012),         // dirty lower band
    part(box(BUS_LEN * 0.86, 0.0007, W * 1.02), 0x252b31, { pos: [-0.0001, y0 + 0.0013, 0] }),                  // window strip
    part(box(0.0007, 0.0006, W * 1.03), 0x8fa3ad, { pos: [0.0012, y0 + 0.0013, 0], rot: [0, 0, 0.08] }),        // one cracked (lighter) window
    part(box(0.0006, 0.0004, W * 1.03), 0x8a4b2a, { pos: [-0.0014, y0 + 0.0009, 0] }),                         // rust patches
    part(box(0.0009, 0.0003, W * 1.05), 0x7a4a2e, { pos: [0.0007, y0 + 0.0004, 0] }),
    part(box(0.0004, 0.0004, W * 1.03), 0x8a4b2a, { pos: [-0.0021, y0 + 0.0016, 0] }),
    part(box(0.0003, 0.0007, W * 0.7), 0x1d2024, { pos: [BUS_LEN / 2 + 0.0001, y0 + 0.0009, 0] }),               // windscreen frame
    part(box(0.0003, 0.0003, W * 1.1), 0x6d6f73, { pos: [BUS_LEN / 2 + 0.0002, y0 + 0.0002, 0.00005], rot: [0, 0.05, -0.2] }),   // hanging bumper
    part(box(0.0002, 0.0002, 0.0003), 0xe3c04a, { pos: [BUS_LEN / 2 + 0.0001, y0 + 0.0006, 0.0006] }),         // only one headlight
    part(box(0.0030, 0.0001, 0.0014), 0x6a6e73, { pos: [-0.0002, y0 + H + 0.0001, 0] }),                       // roof rack
    part(box(0.0009, 0.0006, 0.0011), 0xc0392b, { pos: [-0.0013, y0 + H + 0.0005, 0.0001], rot: [0.1, 0.2, 0.05] }),   // luggage: crates, bags, a mattress
    part(box(0.0007, 0.0005, 0.0008), 0x3b6ea5, { pos: [-0.0004, y0 + H + 0.0004, -0.0002], rot: [0, -0.3, 0.12] }),
    part(box(0.0012, 0.0002, 0.0009), 0xd8cfae, { pos: [0.0006, y0 + H + 0.0003, 0.0001], rot: [0.05, 0.4, -0.25] }),
    part(box(0.0005, 0.0005, 0.0005), 0xd4b24c, { pos: [0.0011, y0 + H + 0.0004, -0.0003], rot: [0.3, 0.1, 0.2] }),
    part(cyl(0.00035, 0.00035, 0.0004, 8), 0x1d2024, { pos: [-BUS_LEN / 2 - 0.0002, y0 + 0.0011, 0], rot: [0, 0, Math.PI / 2] }),   // spare wheel on the back
    part(cyl(0.00006, 0.00006, 0.0005, 5), 0x3a3d40, { pos: [-BUS_LEN / 2 + 0.0004, y0 + 0.0002, 0.0007], rot: [0, 0, Math.PI / 2 + 0.2] }),   // exhaust
    part(ico(0.00032), 0x8d8f92, { pos: [-BUS_LEN / 2 - 0.0002, y0 + 0.0006, 0.0007] }),                       // smoke
    part(ico(0.00024), 0xa6a8aa, { pos: [-BUS_LEN / 2 - 0.0007, y0 + 0.0009, 0.0007] }),
  ];
  for (const x of [-0.0016, 0.0016]) for (const z of [-0.00095, 0.00095]) parts.push(part(cyl(0.00046, 0.00046, 0.00042, 9), 0x1b1d20, { pos: [x, 0.00046, z], rot: [Math.PI / 2, 0, 0] }));
  return build(parts);
}

// faded, patchy paints for the instance tint
const PAINTS = [0xe3c75a, 0xd9803d, 0x6fb0a8, 0xc9534a, 0x9bb58a, 0xd8d0b8, 0x7d95c2].map((c) => new THREE.Color(c));

export function createRoads({ globe, decor, chains }) {
  const surf = makeSurface(decor, LIFT), group = new THREE.Group();
  const buses = [];
  chains.road.filter((x) => x.km > 0).forEach(({ chain, km }, ri) => {
    const tr = makeTrack(chain, surf, STEP), n = THREE.MathUtils.clamp(Math.round(km / 500), 1, 6);
    for (let k = 0; k < n; k++) buses.push({ tr, phase: (k + ((ri * 0.37) % 1)) / n * 2, speed: 0.75 + ((ri * 7 + k * 13) % 10) / 20, wob: (ri * 3 + k) * 1.7, tilt: (((ri * 5 + k * 3) % 7) - 3) * 0.006 });
  });
  const mesh = new THREE.InstancedMesh(busGeo(), new THREE.MeshLambertMaterial({ vertexColors: true }), Math.max(1, buses.length));
  mesh.count = buses.length; mesh.frustumCulled = false;
  buses.forEach((b, i) => mesh.setColorAt(i, PAINTS[(i * 5 + 2) % PAINTS.length]));
  group.add(mesh);
  const X = new THREE.Vector3(1, 0, 0), qr = new THREE.Quaternion(), extra = new THREE.Matrix4();
  function update(time) {
    buses.forEach((b, i) => {
      const [d, dir] = pingPong(time, BUS_SPEED * b.speed, b.tr.len - BUS_LEN, b.phase, BUS_LEN / 2);
      const rock = Math.sin(time * 6 + b.wob) * 0.02 + b.tilt;                                   // rocking on tired springs
      extra.makeRotationFromQuaternion(qr.setFromAxisAngle(X, rock)).setPosition(0, Math.abs(Math.sin(time * 11 + b.wob)) * 0.00006, 0);
      placeOn(mesh, i, b.tr, d, dir, extra);
    });
    mesh.instanceMatrix.needsUpdate = true;
  }
  update(0);
  globe.add(group);
  console.log(`roads: ${buses.length} buses`);
  return { update, group };
}
