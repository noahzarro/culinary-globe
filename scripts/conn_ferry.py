"""Ferry connections. Sea mask = the land-cover image (class 0 = water), so it is rough on purpose.

Two modes, both computed for every ferry (the viewer can switch between them):
  city: cities do not have to be at the sea; land inside a square of EXEMPT_KM around each city is ignored
  port: the ferry starts at the nearest sea pixel (the port); a small access road leads from the city to it
Per ferry: 1. straight line city -> city; if it touches land (outside the city squares):
           2. square box around both cities, divided into 256 x 256 cells; cells touching land are blocked
              (cells inside a city square are free); shortest path through the free cells;
              no path -> enlarge the box and start over
           3. path is straightened (line of sight), converted to a bezier curve; if the curve touches land,
              go one subdivision level further (4x the squares, 512 x 512) and convert again."""
import base64, json, math, sys
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
from scipy import sparse
from scipy.sparse import csgraph
from conn_common import *

H, W = 2048, 4096
PX = 360.0 / W                      # degrees per pixel
KM_PX = 40075.0 / W                 # km per pixel (at the equator)
MIN_SEA = 1                         # water bodies smaller than this (pixels) are ignored (all water counts: bays look like lakes at this size)
EXEMPT_KM = 20.0                    # side of the square around each city in which land is ignored
ENLARGE = (1.3, 2.0, 3.2, 5.0)      # box size relative to the bounding square of the two cities
BASE_LEVEL, MAX_LEVEL = 8, 9        # 2^8 = 256 cells per side, refined once to 512
EPS_DEG = 0.03                      # output simplification

class Sea:
    def __init__(self, path="public/landcover.png"):
        cls = np.asarray(Image.open(path).convert("L"))
        water = cls == 0
        lab, n = ndi.label(water, structure=np.ones((3, 3)))            # 8-connected: narrow straits stay connected
        big = np.bincount(lab.ravel(), minlength=n + 1) >= MIN_SEA; big[0] = False
        self.sea = big[lab]
        self.land = ~self.sea
        self.clear = ~ndi.binary_dilation(self.land, iterations=1)            # sea with one pixel of margin
        self.I = np.zeros((H + 1, W + 1), np.int32)
        self.I[1:, 1:] = np.cumsum(np.cumsum(self.land, 0, dtype=np.int32), 1, dtype=np.int32)
        self._dist = None

    # --- coordinates (pixel centers)
    @staticmethod
    def px(lon, lat): return (lon + 180) / PX - 0.5, (90 - lat) / PX - 0.5
    @staticmethod
    def ll(x, y): return (x + 0.5) * PX - 180, 90 - (y + 0.5) * PX

    def half(self, y):
        """half size in pixels (x, y) of the exempt square around a city at pixel row y"""
        lat = 90 - (y + 0.5) * PX
        hy = EXEMPT_KM / 2 / KM_PX
        return hy / max(0.15, math.cos(math.radians(lat))), hy

    def candidates(self, lon, lat, k=3, sep=10, window=150):
        """nearest sea pixels to a city (ports); every next one is at least `sep` px (~100 km) from the earlier ones"""
        cx, cy = self.px(lon, lat); cx, cy = int(round(cx)), int(round(cy))
        x0, x1, y0, y1 = max(0, cx - window), min(W, cx + window), max(0, cy - window), min(H, cy + window)
        mask = self.sea[y0:y1, x0:x1].copy()
        yy, xx = np.ogrid[y0:y1, x0:x1]
        out = []
        for _ in range(k):
            if not mask.any(): break
            d, idx = ndi.distance_transform_edt(~mask, return_indices=True)
            sy, sx = int(idx[0][cy - y0, cx - x0]) + y0, int(idx[1][cy - y0, cx - x0]) + x0
            out.append({"x": sx, "y": sy})
            mask &= ((yy - sy) ** 2 + (xx - sx) ** 2) > sep ** 2
        return out

    def km_to_sea(self, lon, lat):
        if self._dist is None: self._dist = ndi.distance_transform_edt(self.land)
        x, y = self.px(lon, lat)
        return float(self._dist[min(H - 1, max(0, int(round(y)))), min(W - 1, max(0, int(round(x))))]) * KM_PX * max(0.15, math.cos(math.radians(lat)))

    # --- tests
    def line_free(self, p, q, ports):
        n = int(max(abs(q[0] - p[0]), abs(q[1] - p[1])) * 2) + 2
        t = np.linspace(0, 1, n)
        return self.pts_free(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, ports)

    def pts_free(self, x, y, ports, dilated=True):
        xi = np.clip(np.round(x).astype(int), 0, W - 1); yi = np.clip(np.round(y).astype(int), 0, H - 1)
        ok = (self.clear if dilated else self.sea)[yi, xi]
        for px_, py_ in ports:                                        # land inside the city squares is fine
            hx, hy = self.half(py_)
            ok |= (np.abs(x - px_) <= hx) & (np.abs(y - py_) <= hy)
        return bool(ok.all())

    # --- grid search
    def grid_path(self, a, b, box, level, dbg=None):
        """cell path from city a to city b in box=(x0, y0, x1, y1) divided into 2^level squares per side"""
        n = 2 ** level
        x0, y0, x1, y1 = box
        xs = np.linspace(x0, x1, n + 1); ys = np.linspace(y0, y1, n + 1)
        xa, xb = np.clip(np.floor(xs[:-1]).astype(int), 0, W), np.clip(np.ceil(xs[1:]).astype(int), 0, W)
        ya, yb = np.clip(np.floor(ys[:-1]).astype(int), 0, H), np.clip(np.ceil(ys[1:]).astype(int), 0, H)
        I = self.I
        cnt = I[yb[:, None], xb[None, :]] - I[ya[:, None], xb[None, :]] - I[yb[:, None], xa[None, :]] + I[ya[:, None], xa[None, :]]
        free = cnt == 0
        cx, cy = (x1 - x0) / n, (y1 - y0) / n
        cell = lambda p: (min(n - 1, max(0, int((p[1] - y0) / (y1 - y0) * n))), min(n - 1, max(0, int((p[0] - x0) / (x1 - x0) * n))))
        sa, sb = cell(a), cell(b)
        for p in (a, b):                                              # every cell touching a city square is free
            hx, hy = self.half(p[1])
            c0, c1 = int(math.floor((p[0] - hx - x0) / cx)), int(math.floor((p[0] + hx - x0) / cx))
            r0, r1 = int(math.floor((p[1] - hy - y0) / cy)), int(math.floor((p[1] + hy - y0) / cy))
            free[max(0, r0):max(0, r1 + 1), max(0, c0):max(0, c1 + 1)] = True
        free[sa] = free[sb] = True
        if dbg is not None: dbg.update(n=n, free=free.copy(), cells=None)
        idx = np.arange(n * n).reshape(n, n)
        rows, cols, wts = [], [], []
        for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
            ys0, ys1 = (0, n - dy); xs0, xs1 = (0, n - dx) if dx >= 0 else (-dx, n)
            A = (slice(ys0, ys1), slice(xs0, xs1)); B = (slice(ys0 + dy, ys1 + dy), slice(xs0 + dx, xs1 + dx))
            ok = free[A] & free[B]
            if dy and dx:                                           # no cutting corners
                ok &= free[ys0:ys1, xs0 + dx:xs1 + dx] & free[ys0 + dy:ys1 + dy, xs0:xs1]
            wt = math.hypot(dx * cx, dy * cy)
            r, c = idx[A][ok], idx[B][ok]
            rows += [r, c]; cols += [c, r]; wts += [np.full(len(r), wt)] * 2
        if sum(len(r) for r in rows) == 0: return None
        G = sparse.coo_matrix((np.concatenate(wts), (np.concatenate(rows), np.concatenate(cols))), shape=(n * n, n * n)).tocsr()
        s, t = idx[sa], idx[sb]
        d, pred = csgraph.dijkstra(G, directed=False, indices=int(s), return_predecessors=True)
        if not np.isfinite(d[t]): return None
        chain = [int(t)]
        while chain[-1] != s: chain.append(int(pred[chain[-1]]))
        centers = [(x0 + (c % n + 0.5) * cx, y0 + (c // n + 0.5) * cy) for c in chain[::-1]]
        if dbg is not None: dbg.update(cells=[(c // n, c % n) for c in chain[::-1]])
        return [a] + centers[1:-1] + [b]

    def straighten(self, pts, ports):
        out, i = [pts[0]], 0
        while i < len(pts) - 1:
            j = len(pts) - 1
            while j > i + 1 and not self.line_free(pts[i], pts[j], ports): j -= 1
            out.append(pts[j]); i = j
        return out

def bezier(pts, per=24):
    """Smooth curve through the waypoints as cubic bezier segments, sampled. Tangents point along the neighbours'
    chord, handle length = 1/3 of the segment itself (so a long neighbour cannot make a short segment overshoot)."""
    P = np.asarray(pts, float)
    if len(P) < 3: return P
    ext = np.vstack([P[0], P, P[-1]])
    unit = lambda v: v / (np.hypot(*v) or 1.0)
    out = []
    for i in range(len(P) - 1):
        p0, p1, p2, p3 = ext[i], ext[i + 1], ext[i + 2], ext[i + 3]
        L = np.hypot(*(p2 - p1)) / 3
        c1, c2 = p1 + unit(p2 - p0) * L, p2 - unit(p3 - p1) * L
        t = np.linspace(0, 1, per, endpoint=False)[:, None]
        out.append((1 - t) ** 3 * p1 + 3 * (1 - t) ** 2 * t * c1 + 3 * (1 - t) * t ** 2 * c2 + t ** 3 * p2)
    out.append(P[-1:])
    return np.vstack(out)

def grid_info(sea, boxes, bi, dbg, attempts):
    """what the viewer needs to draw the search: all boxes tried, the final grid (blocked cells as a bitmap), the cell path"""
    def corners(bx):
        l0, t = sea.ll(bx[0], bx[1]); l1, bm = sea.ll(bx[2], bx[3])
        return [round(l0, 3), round(bm, 3), round(l1, 3), round(t, 3)]          # lon0, lat_south, lon1, lat_north
    blocked = np.packbits((~dbg["free"]).ravel())
    return {"boxes": [{"e": e, "box": corners(bx)} for e, bx in boxes], "final": bi, "n": int(dbg["n"]),
            "blocked": base64.b64encode(blocked.tobytes()).decode(), "cells": dbg["cells"], "attempts": attempts}

def find_path(sea, a, b):
    """city pixel a -> city pixel b. Returns (pixel polyline, info) or (None, info with the last grid tried)"""
    ports = [a, b]
    if sea.line_free(a, b, ports): return np.array([a, b], float), {"how": "straight line"}
    lat_mid = sea.ll(*[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])[1]
    ck = max(0.15, math.cos(math.radians(lat_mid)))
    dx, dy = abs(a[0] - b[0]) * ck, abs(a[1] - b[1])           # in "latitude pixels"
    cxm, cym = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
    boxes, attempts, last_try = [], [], None
    for e in ENLARGE:
        hy = max(e * max(dx, dy) / 2 + 3, 8)
        box = (cxm - hy / ck, max(0, cym - hy), cxm + hy / ck, min(H, cym + hy))
        box = (max(0, box[0]), box[1], min(W, box[2]), box[3])
        boxes.append((e, box)); bi = len(boxes) - 1
        dbg = {}
        path = sea.grid_path(a, b, box, BASE_LEVEL, dbg)
        attempts.append({"b": bi, "n": 2 ** BASE_LEVEL, "ok": path is not None})
        last_try = (bi, dbg)
        if path is None: continue
        way, gd = sea.straighten(path, ports), dbg
        for lv in range(BASE_LEVEL, MAX_LEVEL + 1):                 # bezier; if it touches land: 4x the squares
            if lv > BASE_LEVEL:
                dbg = {}
                path = sea.grid_path(a, b, box, lv, dbg)
                attempts.append({"b": bi, "n": 2 ** lv, "ok": path is not None, "refine": True})
                if path is None: continue
                way, gd = sea.straighten(path, ports), dbg
            curve = bezier(way)
            if sea.pts_free(curve[:, 0], curve[:, 1], ports, dilated=False):
                return curve, {"how": f"bezier (grid {2 ** lv}x{2 ** lv}, box x{e})", "grid": grid_info(sea, boxes, bi, gd, attempts)}
        return np.array(way, float), {"how": f"polyline (bezier touched land; grid {2 ** lv}x{2 ** lv}, box x{e})",
                                      "warn": "bezier curve touches land, straightened polyline used",
                                      "grid": grid_info(sea, boxes, bi, gd, attempts)}
    return None, {"grid": grid_info(sea, boxes, last_try[0], last_try[1], attempts) if last_try else None}

def solve_city(sea, ca, cb):
    a, b = sea.px(ca["lon"], ca["lat"]), sea.px(cb["lon"], cb["lat"])
    path, info = find_path(sea, a, b)
    if path is None:
        da, db = sea.km_to_sea(ca["lon"], ca["lat"]), sea.km_to_sea(cb["lon"], cb["lat"])
        far = [f"{c['name']} is {d:.0f} km from the sea" for c, d in ((ca, da), (cb, db)) if d > EXEMPT_KM / 2]
        res = {"status": "failed", "note": "no water path found at any box size" + (f" ({'; '.join(far)})" if far else "")}
        if info.get("grid"): res["grid"] = info["grid"]
        return res
    lonlat = [sea.ll(x, y) for x, y in path]
    lonlat[0], lonlat[-1] = (ca["lon"], ca["lat"]), (cb["lon"], cb["lat"])
    return package(lonlat, info, ca, cb, [])

def solve_port(sea, ca, cb):
    A, B = sea.candidates(ca["lon"], ca["lat"]), sea.candidates(cb["lon"], cb["lat"])
    first_grid, notes = None, []
    for i, j in [(0, 0), (1, 0), (0, 1), (1, 1), (2, 0), (0, 2), (2, 2)]:
        if i >= len(A) or j >= len(B): continue
        pa, pb = (A[i]["x"], A[i]["y"]), (B[j]["x"], B[j]["y"])
        path, info = find_path(sea, pa, pb)
        if path is None:
            first_grid = first_grid or info.get("grid"); continue
        lonlat = [sea.ll(x, y) for x, y in path]
        access = {}
        for key, c, cand in (("a", ca, A[i]), ("b", cb, B[j])):
            port = sea.ll(cand["x"], cand["y"])
            access[key] = [[c["lon"], c["lat"]], [round(port[0], 3), round(port[1], 3)]]
            d = gc_km(c["lon"], c["lat"], *port)
            if d > 40: notes.append(f"port for {c['name']} is {d:.0f} km from the city")
        if i or j: notes.append("first-choice port gave no path; used an alternative coast")
        return package(lonlat, info, ca, cb, notes, access)
    res = {"status": "failed", "note": "no water path found from any port candidate"}
    if first_grid: res["grid"] = first_grid
    return res

def package(lonlat, info, ca, cb, notes, access=None):
    km = poly_km(lonlat)
    res = {"pts": np.round(rdp(lonlat, EPS_DEG), 3).tolist(), "km": round(km), "method": info["how"]}
    if access: res["access"] = access
    if info.get("grid"): res["grid"] = info["grid"]
    straight = gc_km(ca["lon"], ca["lat"], cb["lon"], cb["lat"])
    if info.get("warn"): notes.append(info["warn"])
    if km / max(straight, 1) > 1.6: notes.append(f"indirect: {km:.0f} km of sea for {straight:.0f} km straight line (x{km / straight:.1f})")
    res["status"] = "warn" if notes else "ok"; res["note"] = "; ".join(notes)
    return res

def solve(sea, ca, cb):
    """both modes; the default ('auto') is city mode, or port mode if city mode found nothing"""
    variants = {"city": solve_city(sea, ca, cb), "port": solve_port(sea, ca, cb)}
    mode = "city" if variants["city"]["status"] != "failed" else "port"
    res = dict(variants[mode]); res["mode"] = mode; res["variants"] = variants
    return res

def run(cities, conns):
    sea, out = Sea(), {}
    for c in conns:
        if c["type"] != "ferry": continue
        res = solve(sea, cities[c["a"]], cities[c["b"]])
        out[(c["a"], c["b"])] = res
        v = res["variants"]
        print(f'ferry {name(cities, c):34s} city: {v["city"]["status"]:6s} {v["city"].get("km", ""):5} | port: {v["port"]["status"]:6s} {v["port"].get("km", ""):5} | default: {res["mode"]}', flush=True)
    return out

if __name__ == "__main__":
    cities, conns = load_inputs(*sys.argv[1:2])
    run(cities, conns)
