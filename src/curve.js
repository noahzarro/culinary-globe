// Evaluate the smooth connection curves (chains of cubic Beziers in lon/lat, see scripts/conn_curve.py) into points about `step` radians apart.
// The same maths as conn_curve.sample.
const D2R = Math.PI / 180;

export function sampleCurve(c, step) {
  const out = [];
  for (let i = 0; i + 3 < c.length; i += 3) {
    const [b0, b1, b2, b3] = [c[i], c[i + 1], c[i + 2], c[i + 3]], k = Math.cos(b0[1] * D2R);
    const len = [[b0, b1], [b1, b2], [b2, b3]].reduce((s, [p, q]) => s + Math.hypot((q[0] - p[0]) * k, q[1] - p[1]) * D2R, 0);
    const n = Math.max(4, Math.ceil(len / step));
    for (let j = 0; j < n; j++) {
      const t = j / n, m = 1 - t, w = [m * m * m, 3 * m * m * t, 3 * m * t * t, t * t * t];
      out.push([w[0] * b0[0] + w[1] * b1[0] + w[2] * b2[0] + w[3] * b3[0], w[0] * b0[1] + w[1] * b1[1] + w[2] * b2[1] + w[3] * b3[1]]);
    }
  }
  out.push(c[c.length - 1]);
  return out;
}
