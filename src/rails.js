import * as THREE from 'three';
import { sampleCurve } from './curve.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// Trains on the smooth rail curves (rail connections of public/connections.json, `curve` = chain of cubic Beziers in lon/lat,
// see scripts/conn_curve.py). The track itself is part of the terrain texture (scripts/rail_tiles.py, shader in main.js);
// here only the animated trains shuttle back and forth along every rail connection.
const D2R = Math.PI / 180;
const STEP = 0.0008;      // sampling step along the curve (globe radius = 1)
const LIFT = 0.0002;      // train height above the terrain surface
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
  const { connections } = await (await fetch(baseUrl + 'connections.json')).json();
  const curves = connections.filter((c) => c.type === 'rail' && c.curve).map((c) => c.curve);
  const { heightAt, EXAG } = decor;

  const surf = (lon, lat) => {
    const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - lat * D2R;
    return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th))
      .multiplyScalar(1 + heightAt(lon, lat) * EXAG + LIFT);
  };

  // sample every Bezier chain and follow the rendered terrain
  const tracks = curves.map((c) => {
    const P = sampleCurve(c, STEP).map(([lo, la]) => surf(lo, la));
    const cum = new Float32Array(P.length);
    for (let i = 1; i < P.length; i++) cum[i] = cum[i - 1] + P[i].distanceTo(P[i - 1]);
    return { P, cum, len: cum[P.length - 1] };
  });

  const group = new THREE.Group();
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
    mesh.setMatrixAt(slot, mm.makeBasis(t0, up, side).setPosition(p0));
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
  console.log(`rails: ${tracks.length} routes with trains`);
  return { update, group };
}
