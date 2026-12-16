"""Rail connections between the selected cities, from Natural Earth railroads.
1. build a graph from the rail lines (vertices snapped to a ~2 km grid)
2. snap each city to the nearest rail node (<= SNAP_KM)
3. start at Zurich: only cities in Zurich's connected rail network are used
4. connect every city to its NEAR nearest neighbours by rail distance, follow the real rails
Writes public/rails.json: routes with simplified [lon, lat] polylines."""

import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # the helper modules live in scripts/
if "--force-regenerate" not in sys.argv:
    sys.exit("LEGACY GENERATOR - not needed any more. public/cities.json and public/connections.json are the hand-curated ground truth\n"
             "and this script would overwrite them. To add/remove cities or connections use scripts/data_tool.py (see NOTES.md).\n"
             "Run with --force-regenerate only if you really want to rebuild from scratch (git checkout restores the data).")
sys.argv.remove("--force-regenerate")

import glob, json, math, os, sys, urllib.request
import numpy as np
from scipy import sparse
from scipy.sparse import csgraph
from scipy.spatial import cKDTree

NEAR = 3
SNAP_KM = 40
GRID = 50            # grid cells per degree used to merge nearby rail vertices
SIMPLIFY_DEG = 0.01
BRIDGE_KM = 30       # an OSM-only rail fragment is joined to a network if one is this close
URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_railroads.geojson"

def xyz(lon, lat):
    lo, la = np.radians(lon), np.radians(lat)
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1)

def haversine_km(lon1, lat1, lon2, lat2):
    p1, p2 = np.radians(lat1), np.radians(lat2)
    h = np.sin((p2 - p1) / 2) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(np.radians(lon2 - lon1) / 2) ** 2
    return 12742 * np.arcsin(np.sqrt(h))

def rdp(pts, eps):
    keep = np.zeros(len(pts), bool); keep[[0, -1]] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1: continue
        p, q = pts[a], pts[b]; d = q - p; L = np.hypot(*d)
        seg = pts[a + 1:b] - p
        dist = np.hypot(*seg.T) if L == 0 else np.abs(d[0] * seg[:, 1] - d[1] * seg[:, 0]) / L
        i = int(np.argmax(dist))
        if dist[i] > eps:
            keep[a + 1 + i] = True; stack += [(a, a + 1 + i), (a + 1 + i, b)]
    return pts[keep]

def main():
    os.makedirs("data", exist_ok=True)
    path = "data/ne_10m_railroads.geojson"
    if not os.path.exists(path):
        open(path, "wb").write(urllib.request.urlopen(URL, timeout=600).read())
    feats = json.load(open(path))["features"]
    a_pts, b_pts = [], []
    for f in feats:
        c = np.asarray(f["geometry"]["coordinates"], float)[:, :2]
        a_pts.append(c[:-1]); b_pts.append(c[1:])
    n_ne = sum(len(x) for x in a_pts)
    osm_files = sorted(glob.glob("data/osm/*.json")) if "--osm" in sys.argv else []   # opt-in: written by osm_rails.py
    for fp in osm_files:
        for way in json.load(open(fp)):
            c = np.asarray(way, float)
            if len(c) > 1: a_pts.append(c[:-1]); b_pts.append(c[1:])
    A, B = np.concatenate(a_pts), np.concatenate(b_pts)
    allp = np.concatenate([A, B])
    q = np.round(allp * GRID).astype(np.int64)
    key = (q[:, 0] + 180 * GRID) * 1_000_000 + (q[:, 1] + 90 * GRID)
    uniq, inv = np.unique(key, return_inverse=True)
    n = len(uniq)
    coord = np.zeros((n, 2)); cnt = np.bincount(inv, minlength=n)
    np.add.at(coord, inv, allp); coord /= cnt[:, None]
    ia, ib = inv[:len(A)], inv[len(A):]
    ne_node = np.zeros(n, bool); ne_node[ia[:n_ne]] = True; ne_node[ib[:n_ne]] = True   # node touched by a Natural Earth line
    ok = ia != ib
    ia, ib = ia[ok], ib[ok]
    w = haversine_km(coord[ia, 0], coord[ia, 1], coord[ib, 0], coord[ib, 1])
    lo, hi = np.minimum(ia, ib), np.maximum(ia, ib)
    pair = lo.astype(np.int64) * n + hi
    order = np.argsort(pair); pair, w, lo, hi = pair[order], w[order], lo[order], hi[order]
    first = np.r_[True, pair[1:] != pair[:-1]]
    w = np.minimum.reduceat(w, np.flatnonzero(first)); lo, hi = lo[first], hi[first]
    G = sparse.coo_matrix((np.r_[w, w], (np.r_[lo, hi], np.r_[hi, lo])), shape=(n, n)).tocsr()
    print(f"graph: {n} nodes, {len(w)} edges ({len(osm_files)} OSM city extracts merged)")

    cities = json.load(open("public/cities.json"))
    tree = cKDTree(xyz(coord[:, 0], coord[:, 1]))
    cxyz = xyz(np.array([c["lon"] for c in cities]), np.array([c["lat"] for c in cities]))
    dist, node = tree.query(cxyz)
    snap_km = dist * 6371
    ncomp, comp = csgraph.connected_components(G, directed=False)
    if osm_files:
        # join OSM-only fragments (that hold a city) to the nearest Natural Earth network that holds a city
        for _ in range(3):
            has_city = np.zeros(ncomp, bool); has_city[comp[node[snap_km <= SNAP_KM]]] = True
            has_ne = np.zeros(ncomp, bool); has_ne[comp[ne_node]] = True
            frag = np.flatnonzero(has_city & ~has_ne)
            pool = np.flatnonzero(has_city[comp] & has_ne[comp])
            if not len(frag) or not len(pool): break
            ptree = cKDTree(xyz(coord[pool, 0], coord[pool, 1]))
            ex_a, ex_b, ex_w = [], [], []
            for fc in frag:
                mem = np.flatnonzero(comp == fc)
                d, j = ptree.query(xyz(coord[mem, 0], coord[mem, 1]))
                k = int(np.argmin(d))
                if d[k] * 6371 <= BRIDGE_KM:
                    ex_a.append(mem[k]); ex_b.append(pool[j[k]]); ex_w.append(d[k] * 6371)
            if not ex_a: break
            G = (G + sparse.coo_matrix((np.r_[ex_w, ex_w], (np.r_[ex_a, ex_b], np.r_[ex_b, ex_a])), shape=(n, n)).tocsr())
            print(f"bridged {len(ex_a)} OSM fragments to networks")
            ncomp, comp = csgraph.connected_components(G, directed=False)
    zur = next(i for i, c in enumerate(cities) if c["name"] == "Zürich")
    ncomp, comp = csgraph.connected_components(G, directed=False)
    order = [zur] + [i for i in range(len(cities)) if i != zur]   # Zurich first, then largest population
    done = set()                       # cities already connected or tried
    routes = {}
    nets = 0
    net_of, net_seed = {}, []          # city id -> network index; seed city name per network
    for seed in order:
        if seed in done: continue
        done.add(seed)
        if snap_km[seed] > SNAP_KM:    # no rail near this city: mark as used, pick the next one
            continue
        zc = comp[node[seed]]
        use = [i for i in range(len(cities)) if snap_km[i] <= SNAP_KM and comp[node[i]] == zc]
        done.update(use)
        if len(use) < 2:               # alone on its rail network: nothing to connect
            continue
        net_of.update({cities[i]["id"]: nets for i in use})
        net_seed.append(cities[seed]["name"])
        nets += 1
        print(f"network {nets}: seed {cities[seed]['name']}, {len(use)} cities")
        cn = node[use]
        for k, ci in enumerate(use):
            d, pred = csgraph.dijkstra(G, directed=False, indices=int(cn[k]), return_predecessors=True)
            dd = d[cn].copy(); dd[k] = np.inf
            dd[cn == cn[k]] = np.inf            # cities snapped onto the same node
            for j in np.argsort(dd)[:NEAR]:
                if not np.isfinite(dd[j]): continue
                a, b = sorted((use[k], use[j]))
                if (a, b) in routes: continue
                chain = [int(cn[j])]
                while chain[-1] != cn[k]: chain.append(int(pred[chain[-1]]))
                pts = coord[chain[::-1]]
                if use[k] != a: pts = pts[::-1]
                ca, cb = cities[a], cities[b]
                pts = np.vstack([[ca["lon"], ca["lat"]], pts, [cb["lon"], cb["lat"]]])
                pts = rdp(pts, SIMPLIFY_DEG)
                routes[(a, b)] = {"a": ca["id"], "b": cb["id"], "net": nets - 1, "km": round(float(dd[j])),
                                  "pts": np.round(pts, 3).tolist()}
    linked = {r["a"] for r in routes.values()} | {r["b"] for r in routes.values()}
    print(f"{len(linked)} of {len(cities)} cities connected in {nets} networks; unconnected:",
          ", ".join(c["name"] for c in cities if c["id"] not in linked))
    out = {"routes": list(routes.values()), "networks": net_seed, "cityNet": {str(k): v for k, v in net_of.items()}}
    json.dump(out, open("public/rails.json", "w"), separators=(",", ":"))
    tot = sum(r["km"] for r in out["routes"])
    print(len(out["routes"]), "routes,", tot, "km,", sum(len(r["pts"]) for r in out["routes"]), "points,",
          os.path.getsize("public/rails.json"), "bytes")
    long = sorted(out["routes"], key=lambda r: -r["km"])[:5]
    nm = {c["id"]: c["name"] for c in cities}
    print("longest:", [(nm[r["a"]], nm[r["b"]], r["km"]) for r in long])

main()
