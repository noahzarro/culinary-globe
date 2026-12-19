"""Re-trace the automatic rails (connections with "src":"ne") along the RAW Natural Earth railroad lines.

The first version of these routes came from a graph whose vertices were snapped to a ~2 km grid and then simplified,
which made them jagged. Here the graph keeps every original vertex of data/ne_10m_railroads.geojson (1.4 M, about 0.6 km apart):
  * vertices with the same coordinates are one node, line ends are joined to nodes of other lines closer than JOIN_KM,
  * a city is attached to the nearest node (at most SNAP_KM away), the route is the shortest path through the graph,
  * the result is thinned a little (RDP, SIMPLIFY_KM) so connections.json stays small, and starts/ends at the cities.
A route is only replaced if the new path is about as long as the old one (LEN_RATIO), otherwise the old route stays and is reported.
The smooth curve is then fitted to this detailed path by conn_curve.py (data_tool.py ne-routes does both).
"""
import json, math, os, sys, urllib.request
import numpy as np
from scipy import sparse
from scipy.sparse import csgraph
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import conn_curve as cv
from conn_common import poly_km

PATH = "data/ne_10m_railroads.geojson"
URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_railroads.geojson"
JOIN_KM, SNAP_KM, SIMPLIFY_KM = 2.5, 40.0, 0.25
LEN_RATIO = (0.8, 1.25)
R = 6371.0


def xyz(lon, lat):
    lo, la = np.radians(lon), np.radians(lat)
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1)


def load_graph():
    if not os.path.exists(PATH):
        os.makedirs("data", exist_ok=True); open(PATH, "wb").write(urllib.request.urlopen(URL, timeout=600).read())
    lines = [np.asarray(f["geometry"]["coordinates"], float)[:, :2] for f in json.load(open(PATH))["features"]]
    allp = np.concatenate(lines)
    key = np.round(allp * 1e5).astype(np.int64)
    uniq, first, inv = np.unique(key[:, 0] * 100_000_000 + key[:, 1], return_index=True, return_inverse=True)
    coord = allp[first]
    off = np.cumsum([0] + [len(l) for l in lines])
    ends = np.unique(inv[np.r_[off[:-1], off[1:] - 1]])                      # nodes at the end of a line
    ia = np.concatenate([inv[off[i]:off[i + 1] - 1] for i in range(len(lines))])
    ib = np.concatenate([inv[off[i] + 1:off[i + 1]] for i in range(len(lines))])
    V = xyz(coord[:, 0], coord[:, 1])
    tree = cKDTree(V)
    near = tree.query_ball_point(V[ends], JOIN_KM / R)                        # line ends -> any node closer than JOIN_KM
    ja = np.concatenate([np.full(len(n), e) for e, n in zip(ends, near)]); jb = np.concatenate([np.array(n, int) for n in near])
    ia, ib = np.r_[ia, ja], np.r_[ib, jb]
    ok = ia != ib
    ia, ib = ia[ok], ib[ok]
    n = len(coord)
    pair = np.unique(np.minimum(ia, ib).astype(np.int64) * n + np.maximum(ia, ib))      # each edge once (summing duplicates would double weights)
    ia, ib = pair // n, pair % n
    w = np.linalg.norm(V[ia] - V[ib], axis=1) * R
    return coord, tree, sparse.coo_matrix((w, (ia, ib)), shape=(n, n)).tocsr()


def trace(conns, cities, log=print):
    """returns {index in conns: new pts} for the automatic rails"""
    coord, tree, g = load_graph()
    todo = [(i, c) for i, c in enumerate(conns) if c.get("src") == "ne"]
    node = {}
    for cid in {x for _, c in todo for x in (c["a"], c["b"])}:
        d, k = tree.query(xyz(cities[cid]["lon"], cities[cid]["lat"]))
        node[cid] = (int(k), d * R)
    out, bad = {}, []
    by_src = {}
    for i, c in todo: by_src.setdefault(c["a"], []).append((i, c))
    for a, items in by_src.items():
        lim = max(c["km"] for _, c in items) * LEN_RATIO[1] + 2 * SNAP_KM
        dist, pred = csgraph.dijkstra(g, directed=False, indices=node[a][0], return_predecessors=True, limit=lim)
        for i, c in items:
            name = f'{cities[c["a"]]["name"]} - {cities[c["b"]]["name"]}'
            b = node[c["b"]][0]
            if node[a][1] > SNAP_KM or node[c["b"]][1] > SNAP_KM or not np.isfinite(dist[b]): bad.append(f"{name}: no path in the raw lines"); continue
            path = [b]
            while path[-1] != node[a][0]: path.append(int(pred[path[-1]]))
            xy = coord[path[::-1]]
            pts = np.vstack([[cities[a]["lon"], cities[a]["lat"]], xy, [cities[c["b"]]["lon"], cities[c["b"]]["lat"]]])
            pts = thin(pts)
            km = poly_km(pts.tolist())
            if not LEN_RATIO[0] <= km / c["km"] <= LEN_RATIO[1]: bad.append(f'{name}: new path {km:.0f} km vs old {c["km"]} km - kept the old route'); continue
            out[i] = [[round(float(x), 4), round(float(y), 4)] for x, y in pts]
    return out, bad


def thin(pts):
    """Ramer-Douglas-Peucker in km on a local plane"""
    xy, _ = cv._plane(pts.tolist())
    keep = np.zeros(len(xy), bool); keep[[0, -1]] = True
    stack = [(0, len(xy) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1: continue
        d = xy[b] - xy[a]; L = np.hypot(*d); seg = xy[a + 1:b] - xy[a]
        dist = np.hypot(*seg.T) if L == 0 else np.abs(d[0] * seg[:, 1] - d[1] * seg[:, 0]) / L
        k = int(np.argmax(dist))
        if dist[k] > SIMPLIFY_KM: keep[a + 1 + k] = True; stack += [(a, a + 1 + k), (a + 1 + k, b)]
    return pts[keep]


_graph = None


def _leg(coord, tree, g, a, b, limit):
    """shortest path between two (lat, lon) points along the raw lines -> list of [lon, lat] or an error string"""
    na, nb = tree.query(xyz(a[1], a[0])), tree.query(xyz(b[1], b[0]))
    if max(na[0], nb[0]) * R > SNAP_KM: return f"({a[0]:.2f}, {a[1]:.2f}) or ({b[0]:.2f}, {b[1]:.2f}) is more than {SNAP_KM:.0f} km from any Natural Earth rail line"
    dist, pred = csgraph.dijkstra(g, directed=False, indices=int(na[1]), return_predecessors=True, limit=limit)
    if not np.isfinite(dist[int(nb[1])]): return "the Natural Earth rail lines do not connect these points"
    path = [int(nb[1])]
    while path[-1] != int(na[1]): path.append(int(pred[path[-1]]))
    return coord[path[::-1]].tolist()


def trace_pair(ca, cb, via=None):
    """route between two cities along the raw Natural Earth lines (same method as trace); result like conn_rail.solve.
    via = intermediate waypoints [(lat, lon) | None, ...] the track must pass in order (None = a straight gap, no track, between the points around it)"""
    global _graph
    _graph = _graph or load_graph()
    coord, tree, g = _graph
    anchors = [(ca["lat"], ca["lon"])] + list(via or []) + [(cb["lat"], cb["lon"])]
    straight = poly_km([[ca["lon"], ca["lat"]], [cb["lon"], cb["lat"]]])
    pts, gaps, forced, prev = [], [], False, None
    for x in anchors:
        if x is None: forced = True; continue
        if prev is not None:
            if forced:
                if not pts: pts = [[prev[1], prev[0]]]
                gaps.append([len(pts) - 1, len(pts)]); pts.append([x[1], x[0]])
            else:
                seg = _leg(coord, tree, g, prev, x, max(300.0, poly_km([[prev[1], prev[0]], [x[1], x[0]]]) * 3))
                if isinstance(seg, str): return {"status": "failed", "note": seg}
                pts += seg if not pts else seg[1:]
        prev, forced = x, False
    pts = [[ca["lon"], ca["lat"]]] + pts + [[cb["lon"], cb["lat"]]]
    gaps = [[i + 1, j + 1] for i, j in gaps]
    arr = np.array(pts)
    keep = np.ones(len(arr), bool)                                          # thin only the real track, a gap keeps its two end points
    bounds = sorted({0, len(arr) - 1} | {i for gp in gaps for i in gp}); out, new_gaps = [], []
    for a, b in zip(bounds, bounds[1:]):
        seg = arr[[a, b]] if [a, b] in gaps else thin(arr[a:b + 1])
        ia = len(out) - 1 if out else 0
        out += (seg if not out else seg[1:]).tolist()
        if [a, b] in gaps: new_gaps.append([ia, len(out) - 1])
    pts, gaps = out, new_gaps
    km = poly_km(pts)
    notes = []
    if gaps: notes.append(f"{len(gaps)} straight bridge(s) without track, {sum(poly_km([pts[i], pts[j]]) for i, j in gaps):.0f} km")
    if km / max(straight, 1) > 1.8: notes.append(f"long detour: {km:.0f} km of track for {straight:.0f} km straight line (x{km / straight:.1f})")
    res = {"status": "warn" if notes else "ok", "note": "; ".join(notes), "km": round(km), "pts": [[round(float(x), 4), round(float(y), 4)] for x, y in pts]}
    if gaps: res["gaps"] = gaps
    return res
