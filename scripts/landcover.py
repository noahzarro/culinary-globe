"""Fetch MODIS IGBP land cover (NASA GIBS), reclassify to ~9 classes, mode-filter,
write web/public/landcover.png (equirectangular, class id in the R channel)."""
import io, sys, urllib.request
import numpy as np
from PIL import Image

W, H = 4096, 2048      # fetch resolution
OW, OH = 2048, 1024    # output resolution
URL = ("https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap"
       "&VERSION=1.1.1&LAYERS=MODIS_Combined_L3_IGBP_Land_Cover_Type_Annual&STYLES=&SRS=EPSG:4326"
       f"&BBOX=-180,-90,180,90&WIDTH={W}&HEIGHT={H}&FORMAT=image/png&TRANSPARENT=FALSE&TIME=2022-01-01")

# our classes
WATER, FOREST, SHRUB, GRASS, FARM, URBAN, WETLAND, SNOW, DESERT = range(9)
# GIBS colormap rgb -> IGBP -> our class
RGB2CLASS = {
    (33, 138, 33): FOREST, (49, 204, 49): FOREST, (152, 204, 49): FOREST,
    (150, 250, 150): FOREST, (141, 186, 141): FOREST,
    (186, 141, 141): SHRUB, (245, 222, 179): SHRUB,
    (218, 235, 157): GRASS, (255, 213, 0): GRASS, (240, 185, 103): GRASS,
    (71, 131, 181): WETLAND,
    (250, 239, 115): FARM, (153, 147, 86): FARM,
    (255, 0, 0): URBAN,
    (255, 255, 255): SNOW,
    (191, 191, 189): DESERT,
    (134, 202, 227): WATER, (100, 100, 100): WATER,
}

def mode_filter(cls, n, r):
    """Majority vote in a (2r+1)^2 window; wraps in longitude."""
    pad = np.pad(cls, ((r, r), (0, 0)), mode="edge")
    pad = np.pad(pad, ((0, 0), (r, r)), mode="wrap")
    best = np.full(cls.shape, -1, np.int32)
    out = np.zeros(cls.shape, np.uint8)
    k = 2 * r + 1
    for c in range(n):
        m = (pad == c).astype(np.int32)
        cs = np.cumsum(np.cumsum(m, 0), 1)
        cs = np.pad(cs, ((1, 0), (1, 0)))
        s = cs[k:, k:] - cs[:-k, k:] - cs[k:, :-k] + cs[:-k, :-k]
        sel = s > best
        # ties keep the earlier class; water wins ties via order
        best = np.where(sel, s, best)
        out = np.where(sel, c, out).astype(np.uint8)
    return out

def main():
    raw = Image.open(io.BytesIO(urllib.request.urlopen(URL, timeout=120).read())).convert("RGB")
    a = np.asarray(raw)
    cls = np.zeros(a.shape[:2], np.uint8)
    seen = np.zeros(a.shape[:2], bool)
    for rgb, c in RGB2CLASS.items():
        m = np.all(a == rgb, axis=2)
        cls[m] = c; seen |= m
    cls[~seen] = WATER  # antialiased / unknown pixels
    # downsample 2x by mode, then smooth to get large patches
    cls = mode_filter(cls, 9, 1)[::2, ::2]
    cls = mode_filter(cls, 9, 2)
    out = np.zeros(cls.shape + (3,), np.uint8); out[..., 0] = cls
    import os; os.makedirs("public", exist_ok=True)
    Image.fromarray(out).save("public/landcover.png", optimize=True)
    print({c: int((cls == c).sum()) for c in range(9)}, os.path.getsize("public/landcover.png"))

main()
