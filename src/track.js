import * as THREE from 'three';
import { sampleCurve } from './curve.js';

// A route (Bezier chain) as a 3D polyline on the globe, plus the placing of vehicles on it. `surf(lon, lat)` gives the surface point (terrain or sea).
const D2R = Math.PI / 180;

export function makeSurface(decor, lift) {
  const { heightAt, EXAG } = decor;
  return (lon, lat) => {
    const phi = ((lon + 180) / 360) * 2 * Math.PI, th = Math.PI / 2 - lat * D2R;
    return new THREE.Vector3(-Math.cos(phi) * Math.sin(th), Math.cos(th), Math.sin(phi) * Math.sin(th)).multiplyScalar(1 + heightAt(lon, lat) * EXAG + lift);
  };
}

export function makeTrack(chain, surf, step) {
  const P = sampleCurve(chain, step).map(([lo, la]) => surf(lo, la));
  const cum = new Float32Array(P.length);
  for (let i = 1; i < P.length; i++) cum[i] = cum[i - 1] + P[i].distanceTo(P[i - 1]);
  return { P, cum, len: cum[P.length - 1] };
}

const p0 = new THREE.Vector3(), t0 = new THREE.Vector3(), up = new THREE.Vector3(), side = new THREE.Vector3(), mm = new THREE.Matrix4();
// writes the matrix for a vehicle at distance d along the track, heading in direction dir (+1 / -1), into mesh slot; `extra` (optional Matrix4) is applied in the vehicle's frame
export function placeOn(mesh, slot, tr, d, dir, extra) {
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
  mm.makeBasis(t0, up, side).setPosition(p0);
  if (extra) mm.multiply(extra);
  mesh.setMatrixAt(slot, mm);
}

// ping-pong position of vehicle k: u runs 0..2 (there and back), returns [distance along the track, direction]
export function pingPong(time, speed, span, phase, margin) {
  const u = (time * speed) / Math.max(1e-6, span) + phase, w = u % 2;
  return [margin + (w < 1 ? w : 2 - w) * span, w < 1 ? 1 : -1];
}
