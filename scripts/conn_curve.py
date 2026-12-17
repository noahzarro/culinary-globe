"""Coarse, smooth paths for connections: a Bezier chain through points sampled at equal distances along the fine route.

A connection keeps its fine-grained route `pts` (from the routing servers, hundreds of jittery points) and gets a
`curve`: the control points of a chain of cubic Beziers [P0, C1, C2, P1, C1, C2, P2, ...] in [lon, lat]
(3 * pieces + 1 points). It is built in three steps:
  1. walk along the fine route and take a point every SPACING_KM (equal distance, the last piece is stretched to land on the end),
     so spurs and zig-zags smaller than the spacing disappear,
  2. SMOOTH_PASSES rounds of light smoothing of those points (the end points stay), which takes out the remaining sharp corners,
  3. a Catmull-Rom spline through the points, written as cubic Beziers (C1-continuous, passes through every point).
The curve starts and ends at the route's end points (the cities). The renderer (src/rails.js) and the texture script
(scripts/track_tiles.py) both evaluate it in lon/lat space, see `sample`.
"""
import math
import numpy as np

KM = 111.195            # km per degree of latitude (sphere of radius 6371 km)
SPACING_KM = 33.0       # distance between the points (Paris - Zuerich, 490 km, gets about 15)
SMOOTH_PASSES = 2       # light smoothing of the sampled points: p = 0.5 p + 0.25 (prev + next)


def _plane(pts):
    """lon/lat -> km on a local sinusoidal plane; returns (xy, back-projection)"""
    p = np.array(pts, float)
    lon = np.unwrap(np.radians(p[:, 0])) * 180 / math.pi
    lon0, lat0 = lon[0], p[0, 1]
    xy = np.c_[(lon - lon0) * KM * np.cos(np.radians(p[:, 1])), (p[:, 1] - lat0) * KM]

    def back(q):
        q = np.asarray(q, float)
        lat = q[..., 1] / KM + lat0
        return np.stack([q[..., 0] / (KM * np.cos(np.radians(lat))) + lon0, lat], -1)
    return xy, back


def _bez(c, t):
    t = np.asarray(t, float)[:, None]; m = 1 - t
    return m ** 3 * c[0] + 3 * m ** 2 * t * c[1] + 3 * m * t ** 2 * c[2] + t ** 3 * c[3]


def _walk(xy, n):
    """n + 1 points at equal distances along the polyline xy (first and last point included)"""
    seg = np.linalg.norm(np.diff(xy, axis=0), axis=1)
    cum = np.r_[0, np.cumsum(seg)]
    t = np.linspace(0, cum[-1], n + 1)
    return np.c_[np.interp(t, cum, xy[:, 0]), np.interp(t, cum, xy[:, 1])]


def fit(pts, spacing=SPACING_KM, passes=SMOOTH_PASSES):
    """pts: [[lon, lat], ...] fine route -> curve control points [[lon, lat], ...] (3 * pieces + 1)"""
    xy, back = _plane(pts)
    keep = np.r_[True, np.linalg.norm(np.diff(xy, axis=0), axis=1) > 1e-6]
    xy = xy[keep]
    if len(xy) < 2: return [list(map(float, p)) for p in pts[:1]] * 4
    length = np.sum(np.linalg.norm(np.diff(xy, axis=0), axis=1))
    P = _walk(xy, max(1, int(round(length / spacing))))
    for _ in range(passes if len(P) > 2 else 0):
        P[1:-1] = 0.5 * P[1:-1] + 0.25 * (P[:-2] + P[2:])
    Q = np.vstack([2 * P[0] - P[1], P, 2 * P[-1] - P[-2]])             # mirrored ends for the end tangents
    ctrl = [P[0]]
    for i in range(len(P) - 1):
        ctrl += [P[i] + (Q[i + 2] - Q[i]) / 6, P[i + 1] - (Q[i + 3] - Q[i + 1]) / 6, P[i + 1]]
    ll = back(np.array(ctrl))
    ll[0], ll[-1] = np.array(pts[0], float), np.array(pts[-1], float)
    return [[round(float(a), 4), round(float(b), 4)] for a, b in ll]


def polyline_chain(pts):
    """a polyline as a (straight) Bezier chain, so it can be drawn and sampled like a curve (used where no smoothing is wanted: ferries)"""
    p = np.array(pts, float)
    out = [p[0]]
    for a, b in zip(p[:-1], p[1:]): out += [a + (b - a) / 3, a + 2 * (b - a) / 3, b]
    return [[float(x), float(y)] for x, y in out]


def sample(curve, step_km=1.0):
    """points along the curve about step_km apart: returns an (n, 2) lon/lat array (the same maths as src/rails.js)"""
    c = np.array(curve, float)
    pts = []
    for i in range(0, len(c) - 1, 3):
        b = c[i:i + 4]
        approx = sum(np.linalg.norm((b[j + 1] - b[j]) * [math.cos(math.radians(b[0, 1])), 1]) for j in range(3)) * KM
        n = max(4, int(math.ceil(approx / step_km)))
        t = np.arange(n) / n
        pts.append(_bez(b, t))
    pts.append(c[-1:])
    return np.vstack(pts)


def deviation_km(curve, pts):
    """largest distance (km) of the fine route's points from the curve (sampled every 0.5 km)"""
    s = sample(curve, 0.5)
    from scipy.spatial import cKDTree
    both = np.vstack([s, np.array(pts, float)])
    lon0 = both[:, 0].mean(); lat0 = both[:, 1].mean(); k = math.cos(math.radians(lat0))
    f = lambda a: np.c_[(a[:, 0] - lon0) * k, a[:, 1]] * KM
    d, _ = cKDTree(f(s)).query(f(np.array(pts, float)))
    return float(d.max()), float(d.mean())
