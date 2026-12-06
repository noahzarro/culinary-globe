import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Railway lines (public/rails.json from scripts/rails.py): ballast bed + two rails as one ribbon mesh,
// instanced sleepers, and animated trains that shuttle back and forth along every route.
const D2R = Math.PI / 180;
const STEP = 0.0008;      // sampling step along the track (globe radius = 1)
const LIFT = 0.0005;      // track height above the terrain surface
const GAUGE = 0.0016, RAIL_W = 0.00035, BED_W = 0.0036;
const SLEEPER_GAP = 0.0012, SLEEPER_LEN = 0.0030;
const TRAIN_SPEED = 0.012;      // radians of arc per second
const CAR_GAP = 0.0072, CARS = 3; // loco + 2 cars

const colored = (geo, color) => {
  const g = geo.index ? geo.toNonIndexed() : geo, n = g.attributes.position.count, c = new THREE.Color(color), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.deleteAttribute('uv'); g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
};
const boxAt = (w, h, d, x, y, z, color) => colored(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color);
// model: length along +X, base at y = 0
const locoGeo = () => mergeGeometries([
  boxAt(0.0068, 0.0020, 0.0024, 0, 0.0014, 0, 0xc0392b),
  boxAt(0.0030, 0.0014, 0.0024, -0.0016, 0.0031, 0, 0x8e2b20),
  boxAt(0.0010, 0.0006, 0.0018, 0.0026, 0.0027, 0, 0xf1c40f),
]);
const carGeo = () => mergeGeometries([
  boxAt(0.0064, 0.0024, 0.0024, 0, 0.0016, 0, 0xe9e4d6),
  boxAt(0.0064, 0.0006, 0.0025, 0, 0.0020, 0, 0x3b6ea5),
]);

export async function createRails({ globe, decor, baseUrl }) {
  const { routes } = await (await fetch(baseUrl + 'rails.json')).json();
  const { heightAt, EXAG } = decor;

  const surf = (lon, lat) => {
    const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - lat * D2R;
    return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th))
      .multiplyScalar(1 + heightAt(lon, lat) * EXAG + LIFT);
  };

  // resample every route along its path, following the rendered terrain
  const tracks = routes.map((r) => {
    const P = [];
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [lo1, la1] = r.pts[i]; let [lo2, la2] = r.pts[i + 1];
      if (lo2 - lo1 > 180) lo2 -= 360; else if (lo2 - lo1 < -180) lo2 += 360;
      const ang = Math.hypot((lo2 - lo1) * Math.cos(la1 * D2R), la2 - la1) * D2R;
      const k = Math.max(1, Math.ceil(ang / STEP));
      for (let j = 0; j < k; j++) P.push(surf(lo1 + ((lo2 - lo1) * j) / k, la1 + ((la2 - la1) * j) / k));
    }
    const [lo, la] = r.pts[r.pts.length - 1]; P.push(surf(lo, la));
    const cum = new Float32Array(P.length);
    for (let i = 1; i < P.length; i++) cum[i] = cum[i - 1] + P[i].distanceTo(P[i - 1]);
    return { P, cum, len: cum[P.length - 1] };
  });

  const frame = (P, i, out) => { // out: tangent, up, side at sample i
    const t = P[Math.min(i + 1, P.length - 1)].clone().sub(P[Math.max(i - 1, 0)]).normalize();
    const u = P[i].clone().normalize();
    t.sub(u.clone().multiplyScalar(t.dot(u))).normalize();
    out.t = t; out.u = u; out.s = new THREE.Vector3().crossVectors(t, u).normalize();
  };

  // ---- ribbon mesh (bed + rails) and sleepers
  const pos = [], col = [], idx = [];
  const sleepers = [];
  const f = {}, bedC = new THREE.Color(0x9b8f80), railC = new THREE.Color(0xc9ccd4);
  const strip = (P, offs, lift, color) => { // a ribbon from lateral offsets [a, b] along every sample
    const base = pos.length / 3;
    for (let i = 0; i < P.length; i++) {
      frame(P, i, f);
      for (const o of offs) {
        const p = P[i].clone().addScaledVector(f.s, o).addScaledVector(f.u, lift);
        pos.push(p.x, p.y, p.z); col.push(color.r, color.g, color.b);
      }
      if (i > 0) { const a = base + (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
  };
  const m = new THREE.Matrix4(), q = new THREE.Quaternion();
  tracks.forEach(({ P, cum, len }) => {
    strip(P, [-BED_W / 2, BED_W / 2], 0, bedC);
    for (const side of [-1, 1]) strip(P, [side * GAUGE / 2 - RAIL_W / 2, side * GAUGE / 2 + RAIL_W / 2], 0.00018, railC);
    let next = SLEEPER_GAP / 2, i = 0;
    for (; next < len; next += SLEEPER_GAP) {
      while (i < P.length - 2 && cum[i + 1] < next) i++;
      const t = (next - cum[i]) / Math.max(1e-9, cum[i + 1] - cum[i]);
      const p = P[i].clone().lerp(P[i + 1], t);
      frame(P, i, f);
      m.makeBasis(f.t, f.u, f.s).setPosition(p.addScaledVector(f.u, 0.00006));
      sleepers.push(m.clone());
    }
  });
  const ribbon = new THREE.BufferGeometry();
  ribbon.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  ribbon.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  ribbon.setIndex(idx);
  const offset = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  const group = new THREE.Group();
  group.add(new THREE.Mesh(ribbon, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, ...offset })));
  const sl = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.00035, 0.00018, SLEEPER_LEN), new THREE.MeshBasicMaterial({ color: 0x5a4632, ...offset }), sleepers.length);
  // box long axis is Z = side; makeBasis(t, u, s) maps local Z to side, as intended
  sleepers.forEach((mm, k) => sl.setMatrixAt(k, mm));
  sl.frustumCulled = false;
  group.add(sl);

  // ---- trains
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const locos = new THREE.InstancedMesh(locoGeo(), mat, tracks.length);
  const cars = new THREE.InstancedMesh(carGeo(), mat, tracks.length * (CARS - 1));
  locos.frustumCulled = cars.frustumCulled = false;
  group.add(locos, cars);
  const phase = tracks.map(() => Math.random()), speed = tracks.map(() => 0.7 + Math.random() * 0.6);
  const p0 = new THREE.Vector3(), t0 = new THREE.Vector3(), up = new THREE.Vector3(), side = new THREE.Vector3(), mm = new THREE.Matrix4();

  function place(mesh, slot, tr, d, dir) {
    const { P, cum } = tr;
    d = THREE.MathUtils.clamp(d, 0, tr.len);
    let lo = 0, hi = P.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
    const t = (d - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]);
    p0.copy(P[lo]).lerp(P[hi], t);
    up.copy(p0).normalize();
    t0.copy(P[hi]).sub(P[lo]).multiplyScalar(dir);
    t0.addScaledVector(up, -t0.dot(up)).normalize();
    side.crossVectors(t0, up);
    mesh.setMatrixAt(slot, mm.makeBasis(t0, up, side).setPosition(p0.addScaledVector(up, 0.00025)));
  }
  function update(time) {
    tracks.forEach((tr, i) => {
      const span = Math.max(1e-6, tr.len - CAR_GAP * CARS);
      const u = (time * TRAIN_SPEED * speed[i]) / span + phase[i];
      const w = u % 2, tri = w < 1 ? w : 2 - w, dir = w < 1 ? 1 : -1; // ping-pong along the route
      const head = CAR_GAP * (CARS - 1) + tri * span;                  // head position along the route
      place(locos, i, tr, head, dir);
      for (let c = 1; c < CARS; c++) place(cars, i * (CARS - 1) + c - 1, tr, head - dir * c * CAR_GAP, dir);
    });
    locos.instanceMatrix.needsUpdate = cars.instanceMatrix.needsUpdate = true;
  }
  update(0);
  globe.add(group);
  console.log(`rails: ${tracks.length} routes, ${sleepers.length} sleepers`);
  return { update, group };
}
