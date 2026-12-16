"""Draw the ground of every city into a COPY of the land-cover class map, around the buildings of public/buildings.json.

public/landcover.png stays the original (the ferry router and the history depend on it); the renderer loads
public/landcover_cities.png, where a disc around every building (land pixels only) carries the class CITY.
The shader paints that class with the paving texture. The buildings come first (scripts/city_layout.py), the ground
follows them, so every building stands on city ground.

Run from the repo root after cities / layouts changed:  .venv/bin/python scripts/city_ground.py [--data-dir DIR]
"""
import json, math, os, sys
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import city_layout as L

CITY, WATER = 10, 0
MARGIN = 0.05          # ground around a building: its radius * GROW + MARGIN (model units)
GROW = 1.3


def circles(style, kind, x, z, rot):
    """ground circles (x, z, r) in city-relative model units for one building"""
    for lk, _, lx, lz, _, circ in L.LANDMARKS.get(style, []):
        if lk == kind:
            return [(x + L.yaw(cx, cz, rot)[0], z + L.yaw(cx, cz, rot)[1], r) for cx, cz, r in circ]
    return [(x, z, L.KINDS[style][kind][1])]


def paint(data_dir="public", cities=None, buildings=None):
    cls = np.array(Image.open(os.path.join(data_dir, "landcover.png")))
    h, w = cls.shape
    out = cls.copy()
    cities = cities or json.load(open(os.path.join(data_dir, "cities.json"), encoding="utf-8"))
    buildings = buildings or {e["id"]: e for e in json.load(open(os.path.join(data_dir, "buildings.json")))["cities"]}
    for c in cities:
        if c["id"] not in buildings: continue
        style = c["style"] if c["style"] in L.KINDS else "basic"
        k = L.footprint(c["pop"])                                   # radians per model unit
        cos = max(0.05, math.cos(math.radians(c["lat"])))
        for kind, _, x, z, rot in buildings[c["id"]]["b"]:
            for cx, cz, r in circles(style, kind, x, z, rot):
                r = r * GROW + MARGIN
                cy = (90 - (c["lat"] - math.degrees(cz * k))) / 180 * h - 0.5
                cxp = (c["lon"] + math.degrees(cx * k) / cos + 180) / 360 * w - 0.5
                ry, rx = r * k / math.pi * h, r * k / (2 * math.pi) * w / cos
                ys, xs = np.arange(math.floor(cy - ry) - 1, math.ceil(cy + ry) + 2), np.arange(math.floor(cxp - rx) - 1, math.ceil(cxp + rx) + 2)
                yy, xx = np.meshgrid(ys, xs, indexing="ij")
                sel = (((yy - cy) / ry) ** 2 + ((xx - cxp) / rx) ** 2 <= 1) & (yy >= 0) & (yy < h)
                py, px = yy[sel], xx[sel] % w
                land = out[py, px] != WATER
                out[py[land], px[land]] = CITY
    Image.fromarray(out, "L").save(os.path.join(data_dir, "landcover_cities.png"), optimize=True)
    return int((out == CITY).sum())


def main():
    data_dir = sys.argv[sys.argv.index("--data-dir") + 1] if "--data-dir" in sys.argv else "public"
    print(f"{paint(data_dir)} ground px -> {data_dir}/landcover_cities.png")


if __name__ == "__main__":
    main()
