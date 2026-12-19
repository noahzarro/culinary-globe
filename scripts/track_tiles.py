"""Rasterise rails, roads and ferry routes into tiled distance-field textures that the terrain shader turns into track.

Input: public/connections.json. Rails and roads use their smooth `curve` (conn_curve.py); ferries use the polyline of their default
variant, unsmoothed (and the city -> port access roads of port-mode ferries are drawn as roads).
Output per kind (rail, road, ferry): public/tiles_<kind>.json + public/tiles_<kind>.bin.gz

The world is an equirectangular grid of RES_X x RES_Y px (about 2.4 km per px at the equator), cut into TILE x TILE px tiles.
Only tiles with track within `range` km are stored. Each tile is a CELL x CELL cell (TILE + 1 px border on every side, so bilinear
filtering never sees a seam) of an atlas of COLS cells per row. Per texel (RGBA8, linear data, bilinearly filtered, no mipmaps):
  R  distance to the nearest centre line, 0..range km mapped to 0..255 (unsigned: a sign would flip between neighbouring
     tracks and draw false lines there)
  G  cos(phase)   B  sin(phase)   phase = 2 pi * (km along the track) / dims.gap, i.e. the sleeper / dash position
  A  255
The shader (main.js) reconstructs the track analytically from these (bed, sleepers and rails / asphalt and dashes / foam dashes) and
anti-aliases it for the current zoom, so it stays crisp from the closest zoom and still looks right far away, with a small texture.
Track ends are rounded (distance to the end point). Dimensions in km (globe radius 1 = 6371 km), see KINDS.

  json: {"res":[RES_X,RES_Y], "tile":TILE, "pad":PAD, "cell":CELL, "cols":COLS, "rows":ROWS, "range":RANGE, "dims":{...km...},
         "tiles":[[tx, ty], ...]}   tile i sits in cell (i % COLS, i // COLS); ty counts from the north
  bin.gz: gzip of the raw atlas bytes (COLS*CELL x ROWS*CELL x RGBA, row 0 = north)

Run (repo root):  .venv/bin/python scripts/track_tiles.py [--data-dir DIR]
"""
import gzip, json, os, sys
import numpy as np
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import conn_curve as cv

R = 6371.0
RES_X, RES_Y, TILE, PAD = 16384, 8192, 32, 1
CELL, COLS = TILE + 2 * PAD, 120
PHASE_LEVELS = 32                                   # phase is stored coarsely (compresses much better, the error is a few degrees)
KINDS = {                     # dimensions in km; `gap` is the period of the pattern along the track
    "rail": {"range": 16.0, "dims": {"bed": 0.0036 * R, "gauge": 0.0016 * R, "rail": 0.00035 * R, "gap": 0.0012 * R, "sleeperLen": 0.0030 * R, "sleeper": 0.00035 * R}},
    "road": {"range": 16.0, "dims": {"shoulder": 0.0030 * R, "asphalt": 0.0022 * R, "line": 0.00030 * R, "dash": 0.0008 * R, "gap": 0.0018 * R}},
    "ferry": {"range": 8.0, "dims": {"line": 0.0006 * R, "dash": 0.0022 * R, "gap": 0.0036 * R}},
}
STEP_KM = 1.0


def unit(lon, lat):
    lo, la = np.radians(lon), np.radians(lat)
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], -1)


def lonlat(v):
    return np.degrees(np.arctan2(v[:, 1], v[:, 0])), np.degrees(np.arcsin(np.clip(v[:, 2], -1, 1)))


def track_samples(curves):
    """points along all curves: unit vectors S, tangents T, sides N (all (n,3)), km along the curve, first/last-sample flags"""
    S, T, cum, first, last = [], [], [], [], []
    for c in curves:
        ll = cv.sample(c, STEP_KM)
        v = unit(ll[:, 0], ll[:, 1])
        t = np.gradient(v, axis=0)
        t -= v * np.sum(t * v, 1, keepdims=True)
        t /= np.maximum(np.linalg.norm(t, axis=1, keepdims=True), 1e-12)
        S.append(v); T.append(t)
        cum.append(np.r_[0, np.cumsum(np.arccos(np.clip(np.sum(v[1:] * v[:-1], 1), -1, 1)))] * R)
        f = np.zeros(len(v), bool); f[0] = True
        l = np.zeros(len(v), bool); l[-1] = True
        first.append(f); last.append(l)
    S, T = np.vstack(S), np.vstack(T)
    N = np.cross(S, T)
    N /= np.maximum(np.linalg.norm(N, axis=1, keepdims=True), 1e-12)
    return S, T, N, np.concatenate(cum), np.concatenate(first), np.concatenate(last)


def needed_tiles(S, rng):
    lon, lat = lonlat(S)
    px, py = (lon + 180) / 360 * RES_X, (90 - lat) / 180 * RES_Y
    m = np.ceil(rng / (2 * np.pi * R / RES_X)) + 2                      # px
    mx = np.minimum(m / np.maximum(np.cos(np.radians(lat)), 0.05), 3 * TILE)
    tiles = set()
    for fx in (-1, -0.5, 0.5, 1):
        for fy in (-1, 0, 1):
            tx = ((px + fx * mx) // TILE).astype(int) % (RES_X // TILE)
            ty = np.clip(((py + fy * m) // TILE).astype(int), 0, RES_Y // TILE - 1)
            tiles.update(zip(tx.tolist(), ty.tolist()))
    return sorted(tiles, key=lambda t: (t[1], t[0]))


def render_tile(tx, ty, tree, S, T, N, cum, first, last, rng, gap):
    xs = (tx * TILE - PAD + np.arange(CELL) + 0.5) % RES_X
    ys = ty * TILE - PAD + np.arange(CELL) + 0.5
    LON, LAT = np.meshgrid(xs / RES_X * 360 - 180, np.clip(90 - ys / RES_Y * 180, -89.99, 89.99))
    p = unit(LON.ravel(), LAT.ravel())
    _, i = tree.query(p, workers=-1)
    diff = (p - S[i]) * R
    side, along = np.sum(diff * N[i], 1), np.sum(diff * T[i], 1)
    beyond = np.where(first[i] & (along < 0), along, np.where(last[i] & (along > 0), along, 0.0))   # past the end of a track: round cap
    d = np.hypot(side, beyond)
    phase = 2 * np.pi * (cum[i] + along) / gap
    out = np.empty((CELL * CELL, 4), np.uint8)
    out[:, 0] = np.round(np.clip(d, 0, rng) / rng * 255)
    q = lambda v: np.round((v * 0.5 + 0.5) * (PHASE_LEVELS - 1)) * (255 / (PHASE_LEVELS - 1))
    near = d < rng
    out[:, 1] = np.where(near, np.round(q(np.cos(phase))), 128)
    out[:, 2] = np.where(near, np.round(q(np.sin(phase))), 128)
    out[:, 3] = 255
    return out.reshape(CELL, CELL, 4)


def chains_of(conns):
    """the Bezier chains of every kind: rail / road -> smooth curves, ferry -> unsmoothed polylines, port access -> road"""
    out = {"rail": [], "road": [], "ferry": []}
    for c in conns:
        if c["type"] in ("rail", "road") and c.get("curve"): out[c["type"]].append(c["curve"])
        elif c["type"] == "ferry":
            v = c["variants"].get(c["mode"]) or {}
            if v.get("pts") and len(v["pts"]) > 1: out["ferry"].append(cv.polyline_chain(v["pts"]))
            for pts in (v.get("access") or {}).values():
                if len(pts) > 1: out["road"].append(cv.polyline_chain(pts))
    return out


def _old_atlas(kind, data_dir, dims, rng):
    """(tile -> cell index, atlas array) of the existing files if they were made with the same parameters, else None"""
    try:
        meta = json.load(open(os.path.join(data_dir, f"tiles_{kind}.json")))
        if (meta["res"], meta["tile"], meta["pad"], meta["cols"], meta["range"]) != ([RES_X, RES_Y], TILE, PAD, COLS, rng) or meta["dims"] != {k: round(v, 4) for k, v in dims.items()}: return None
        with gzip.open(os.path.join(data_dir, f"tiles_{kind}.bin.gz")) as f: raw = f.read()
        if not meta["tiles"]: return None
        return {tuple(t): i for i, t in enumerate(meta["tiles"])}, np.frombuffer(raw, np.uint8).reshape(meta["rows"] * CELL, COLS * CELL, 4)
    except (OSError, ValueError, KeyError): return None


def build_kind(kind, chains, data_dir="public", verbose=True, changed=None, progress=None):
    """changed = the chains that were added or removed since the files were written: only tiles near them are redrawn (None = all)"""
    rng, dims = KINDS[kind]["range"], KINDS[kind]["dims"]
    tiles, redrawn = [], 0
    atlas = np.zeros((CELL, COLS * CELL, 4), np.uint8)
    if chains:
        old = _old_atlas(kind, data_dir, dims, rng) if changed is not None else None
        dirty = set(needed_tiles(track_samples(changed)[0], rng)) if old and changed else set()
        S, T, N, cum, first, last = track_samples(chains)
        tree, tiles = cKDTree(S), needed_tiles(S, rng)
        rows = -(-len(tiles) // COLS)
        if rows * CELL > 8192: raise SystemExit(f"{len(tiles)} {kind} tiles do not fit the atlas (raise COLS or lower RES)")
        atlas = np.zeros((rows * CELL, COLS * CELL, 4), np.uint8)
        for k, (tx, ty) in enumerate(tiles):
            r, c = divmod(k, COLS)
            if progress and k % 25 == 0: progress(k / len(tiles))
            if old and (tx, ty) in old[0] and (tx, ty) not in dirty:
                ro, co = divmod(old[0][(tx, ty)], COLS)
                atlas[r * CELL:(r + 1) * CELL, c * CELL:(c + 1) * CELL] = old[1][ro * CELL:(ro + 1) * CELL, co * CELL:(co + 1) * CELL]
            else:
                atlas[r * CELL:(r + 1) * CELL, c * CELL:(c + 1) * CELL] = render_tile(tx, ty, tree, S, T, N, cum, first, last, rng, dims["gap"]); redrawn += 1
    rows = atlas.shape[0] // CELL
    path = os.path.join(data_dir, f"tiles_{kind}.bin.gz")
    with gzip.GzipFile(path, "wb", compresslevel=9, mtime=0) as f: f.write(atlas.tobytes())
    json.dump({"res": [RES_X, RES_Y], "tile": TILE, "pad": PAD, "cell": CELL, "cols": COLS, "rows": rows, "range": rng,
               "dims": {k: round(v, 4) for k, v in dims.items()}, "tiles": [list(t) for t in tiles]},
              open(os.path.join(data_dir, f"tiles_{kind}.json"), "w"), separators=(",", ":"))
    if verbose:
        print(f"{kind}: {len(chains)} chains -> {len(tiles)} tiles ({redrawn} redrawn), atlas {atlas.shape[1]}x{atlas.shape[0]} ({atlas.nbytes / 1e6:.1f} MB raw, {os.path.getsize(path) / 1e3:.0f} KB gz)")
    return len(tiles)


def build(conns, data_dir="public", verbose=True, kinds=None, prev_conns=None, progress=None):
    """progress(label, fraction): fraction runs 0..1 over all kinds"""
    chains = chains_of(conns)
    before = chains_of(prev_conns) if prev_conns is not None else None
    todo = list(kinds or KINDS)
    for ki, kind in enumerate(todo):
        changed = None
        if before is not None:                                              # chains that exist only before or only now
            key = lambda c: json.dumps(c, separators=(",", ":"))
            a, b = {key(c): c for c in before[kind]}, {key(c): c for c in chains[kind]}
            changed = [c for k, c in a.items() if k not in b] + [c for k, c in b.items() if k not in a]
        build_kind(kind, chains[kind], data_dir, verbose, changed,
                   (lambda f, kind=kind, ki=ki: progress(f"Rendering {kind} tiles", (ki + f) / len(todo))) if progress else None)


def main():
    data_dir = sys.argv[sys.argv.index("--data-dir") + 1] if "--data-dir" in sys.argv else "public"
    build(json.load(open(os.path.join(data_dir, "connections.json"), encoding="utf-8"))["connections"], data_dir)


if __name__ == "__main__":
    main()
