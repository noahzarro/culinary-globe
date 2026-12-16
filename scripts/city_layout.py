"""Lay out the buildings of every city -> public/buildings.json  (run city_ground.py afterwards for the ground texture).

Every city is a set of single buildings (src/cityModels.js builds one small model per kind/variant). The layout is
randomised but seeded with the city id, so it is identical on every run. Rules:
  * a landmark per style (church, mosque, pagoda, spire tower ...) sits in the centre; everything else is scattered
    around it without overlapping (circle packing, radius per kind),
  * buildings are never placed in the sea (land-cover class water or elevation < 0, checked at the building and
    around its edge). Houses are first tried inside the normal town radius R0; when that is not enough (coast) the
    radius grows towards R1 (+50%), so coastal towns end up as big as landlocked ones,
  * if the landmark itself would stand in the sea, the whole town moves to the nearest land.
Positions are in model units (1 unit = FOOTPRINT(pop) globe radii, see cityModels.js) relative to the city point:
x = east, z = south, rot = yaw in radians (rotation about the up axis, as in three.js).

Output: {"version":1,"cities":[{"id":N,"b":[[kind,variant,x,z,rot], ...]}, ...]}   one city per line
Usage (repo root):  .venv/bin/python scripts/city_layout.py [--data-dir DIR]
"""
import json, math, os, random, sys
import numpy as np
from PIL import Image

R0, R1 = 0.5, 0.75            # town radius, and the radius allowed when the sea gets in the way
GAP = 0.02

# style -> kind -> (variants, radius). The kinds/variants must exist in src/cityModels.js.
KINDS = {
    "skyscraper": {"spire": (1, 0.14), "stepped": (2, 0.11), "tapered": (2, 0.11), "box": (4, 0.09), "round": (3, 0.08), "low": (3, 0.11)},
    "western": {"church": (1, 0.3), "house": (8, 0.09)},
    "oriental": {"mosque": (1, 0.3), "house": (8, 0.085)},
    "asian": {"pagoda": (1, 0.2), "gate": (1, 0.16), "hall": (4, 0.12), "tree": (1, 0.05)},
    "basic": {"house": (8, 0.085), "tower": (1, 0.07), "tree": (1, 0.05)},
}
# landmarks: (kind, variant, x, z, rot, blocked circles (x, z, r) in the landmark's own frame)
LANDMARKS = {
    "skyscraper": [("spire", 0, 0.0, 0.0, 0.0, [(0, 0, 0.14)])],
    "western": [("church", 0, 0.0, 0.0, 0.0, [(0, -0.04, 0.27), (0, 0.26, 0.15), (0, 0.5, 0.1)])],
    "oriental": [("mosque", 0, 0.0, 0.0, 0.0, [(0, -0.04, 0.26), (-0.27, 0.16, 0.08), (0.27, 0.16, 0.08), (0, 0.32, 0.12)])],
    "asian": [("pagoda", 0, 0.0, 0.0, 0.0, [(0, 0, 0.22)]), ("gate", 0, 0.0, 0.42, 0.0, [(0, 0, 0.14)])],
    "basic": [],
}
# plan: (kind, count, fraction of R0 inside which it is placed first)
PLAN = {
    "skyscraper": [("stepped", 2, 0.55), ("tapered", 2, 0.55), ("box", 5, 0.85), ("round", 3, 0.85), ("low", 4, 1.0)],
    "western": [("house", 18, 1.0)],
    "oriental": [("house", 22, 1.0)],
    "asian": [("hall", 10, 1.0), ("tree", 6, 1.0)],
    "basic": [("tower", 1, 0.5), ("house", 20, 1.0), ("tree", 4, 1.0)],
}


def footprint(pop):       # same as FOOTPRINT in src/cityModels.js: model unit in globe radii
    return min(0.03, max(0.017, 0.02 + 0.004 * math.log10(max(pop, 1e5) / 1e6)))


class Land:
    def __init__(self, data_dir):
        self.cls = np.array(Image.open(os.path.join(data_dir, "landcover.png")))
        h = np.array(Image.open(os.path.join(data_dir, "height.png")).convert("RGB")).astype(np.int32)
        self.elev = (((h[..., 0] << 8) | h[..., 1]) * 4 - 11000)
        self.h, self.w = self.cls.shape

    def at(self, lon, lat):
        x = int(((lon + 180) / 360 * self.w) % self.w)
        y = min(self.h - 1, max(0, int((90 - lat) / 180 * self.h)))
        return self.cls[y, x] != 0 and self.elev[y, x] >= 0


def yaw(x, z, a):         # three.js rotation about +Y
    c, s = math.cos(a), math.sin(a)
    return x * c + z * s, -x * s + z * c


def layout_city(c, land):
    rng = random.Random(c["id"])
    style = c["style"] if c["style"] in KINDS else "basic"
    k = footprint(c["pop"]) * 180 / math.pi              # degrees of latitude per model unit
    cos = max(0.05, math.cos(math.radians(c["lat"])))
    ok = lambda x, z, r=0.0: all(land.at(c["lon"] + (x + dx) * k / cos, max(-89.9, min(89.9, c["lat"] - (z + dz) * k)))
                                 for dx, dz in [(0, 0)] + ([(r, 0), (-r, 0), (0, r), (0, -r)] if r else []))
    theta = rng.random() * 2 * math.pi
    marks = [(kind, v, *yaw(x, z, theta), (rot + theta) % (2 * math.pi), [(yaw(x, z, theta)[0] + yaw(cx, cz, rot + theta)[0], yaw(x, z, theta)[1] + yaw(cx, cz, rot + theta)[1], r) for cx, cz, r in circ]) for kind, v, x, z, rot, circ in LANDMARKS[style]]
    # shift the whole town to the nearest land if a landmark would stand in the sea
    ax = az = 0.0
    def fits(sx, sz): return all(ok(sx + cx, sz + cz, r * 0.5) for *_, circ in marks for cx, cz, r in circ) if marks else ok(sx, sz, 0.15)
    shifted = False
    if not fits(0, 0):
        cand = sorted(((math.hypot(i, j) * 0.05, i * 0.05, j * 0.05) for i in range(-24, 25) for j in range(-24, 25)))
        for _, sx, sz in cand:
            if fits(sx, sz): ax, az, shifted = sx, sz, True; break
        else: return None
    out, placed = [], []
    for kind, v, x, z, rot, circ in marks:
        out.append([kind, v, ax + x, az + z, rot])
        placed += [(ax + cx, az + cz, r) for cx, cz, r in circ]
    for kind, count, frac in PLAN[style]:
        nv, rad = KINDS[style][kind]
        for _ in range(count):
            for attempt in range(900):
                lim = R0 * frac if attempt < 350 else R0 * frac + (R1 - R0 * frac) * (attempt - 350) / 550
                a, d = rng.random() * 2 * math.pi, math.sqrt(rng.random()) * lim
                x, z = ax + math.cos(a) * d, az + math.sin(a) * d
                if any(math.hypot(x - ox, z - oz) < rad + r + GAP for ox, oz, r in placed): continue
                if not ok(x, z, rad * 0.8): continue
                rot = rng.choice((0, math.pi / 2, math.pi, 3 * math.pi / 2)) + (rng.random() - 0.5) * 0.3 if kind in ("house", "hall", "low") else rng.random() * 2 * math.pi
                out.append([kind, rng.randrange(nv), x, z, rot % (2 * math.pi)])
                placed.append((x, z, rad))
                break
    return {"id": c["id"], "b": [[k_, v, round(x, 3), round(z, 3), round(r, 2)] for k_, v, x, z, r in out], "shifted": shifted}


def build_all(cities, data_dir="public"):
    land = Land(data_dir)
    res, stats = {}, {"missing": [], "shifted": [], "short": []}
    for c in cities:
        r = layout_city(c, land)
        if r is None: stats["missing"].append(c["name"]); continue
        if r.pop("shifted"): stats["shifted"].append(c["name"])
        want = sum(n for _, n, _ in PLAN[c["style"] if c["style"] in KINDS else "basic"]) + len(LANDMARKS[c["style"] if c["style"] in KINDS else "basic"])
        if len(r["b"]) < want: stats["short"].append(f'{c["name"]} ({len(r["b"])}/{want})')
        res[c["id"]] = r
    return res, stats


def save(res, cities, data_dir="public"):
    lines = [json.dumps(res[c["id"]], separators=(",", ":")) for c in cities if c["id"] in res]
    open(os.path.join(data_dir, "buildings.json"), "w", newline="\n").write('{"version":1,"cities":[\n' + ",\n".join(lines) + "\n]}\n")


def main():
    data_dir = sys.argv[sys.argv.index("--data-dir") + 1] if "--data-dir" in sys.argv else "public"
    cities = json.load(open(os.path.join(data_dir, "cities.json"), encoding="utf-8"))
    res, stats = build_all(cities, data_dir)
    save(res, cities, data_dir)
    print(f"{len(res)} cities, {sum(len(r['b']) for r in res.values())} buildings -> {data_dir}/buildings.json")
    for key, text in (("shifted", "moved to land"), ("short", "fewer buildings than planned (no room on land)"), ("missing", "NOT laid out (no land nearby)")):
        if stats[key]: print(f"{text}: {', '.join(stats[key])}")


if __name__ == "__main__":
    main()
