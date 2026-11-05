"""Fetch MODIS IGBP land cover (NASA GIBS), reclassify to 9 classes, remove small
details, write public/landcover.png (equirectangular, class id as grayscale)."""
import io, sys, urllib.request
import numpy as np
from scipy import ndimage as ndi
from PIL import Image

W, H = 8192, 4096      # fetch resolution (output is W/2 x H/2)
URL = ("https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap"
       "&VERSION=1.1.1&LAYERS=MODIS_Combined_L3_IGBP_Land_Cover_Type_Annual&STYLES=&SRS=EPSG:4326"
       f"&BBOX=-180,-90,180,90&WIDTH={W}&HEIGHT={H}&FORMAT=image/png&TRANSPARENT=FALSE&TIME=2022-01-01")

OPEN_R = 1        # thin features (< 2*OPEN_R+1 px wide) are removed
MIN_LAKE = 120    # inland water bodies smaller than this are dropped
MIN_AREA = 40     # blobs smaller than this many output px are merged into neighbours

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
        cs = np.pad(np.cumsum(np.cumsum(m, 0), 1), ((1, 0), (1, 0)))
        s = cs[k:, k:] - cs[:-k, k:] - cs[k:, :-k] + cs[:-k, :-k]
        sel = s > best
        best = np.where(sel, s, best)
        out = np.where(sel, c, out).astype(np.uint8)
    return out

def downsample_mode(cls, n, f=2):
    h, w = cls.shape
    blocks = cls.reshape(h // f, f, w // f, f).transpose(0, 2, 1, 3).reshape(h // f, w // f, f * f)
    counts = np.stack([(blocks == c).sum(-1) for c in range(n)], -1)
    return counts.argmax(-1).astype(np.uint8)

def remove_small_details(cls, n, open_r, min_area, sea):
    """Drop features that vanish when the map is simplified, then refill the gaps
    from the nearest surviving class:
      1. thin lines/specks: pixels of a class that do not survive a morphological opening
      2. small blobs: connected components smaller than min_area
    The freed pixels take the class of the nearest kept pixel."""
    keep = np.zeros(cls.shape, bool)
    cls = cls.copy()
    st = ndi.generate_binary_structure(2, 1)
    ball = ndi.iterate_structure(st, open_r)
    for c in range(n):
        m = cls == c
        opened = ndi.binary_opening(m, structure=ball)
        lab, cnt = ndi.label(opened)
        if cnt:
            sizes = np.bincount(lab.ravel())
            big = sizes >= min_area
            big[0] = False
            opened = big[lab]
        keep |= opened
    keep &= ~sea                     # the sea is decided by elevation, never a fill source
    fill = ~keep & ~sea
    idx = ndi.distance_transform_edt(~keep, return_distances=False, return_indices=True)
    out = cls.copy()
    out[fill] = cls[idx[0], idx[1]][fill]
    out[sea] = WATER
    return out

def reconcile_with_elevation(cls, e, min_lake):
    """Make the class map agree with elevation: sea (e<0) is water; 'water' on dry land is
    kept only if it forms a lake large enough, otherwise it is refilled from the nearest land class."""
    sea = e < 0
    dry_water = (cls == WATER) & ~sea
    lab, cnt = ndi.label(dry_water)
    big = np.bincount(lab.ravel(), minlength=cnt + 1) >= min_lake
    big[0] = False
    lake = big[lab]
    cls = cls.copy()
    cls[sea] = WATER
    unknown = dry_water & ~lake
    valid = ~unknown & (cls != WATER)          # land pixels with a trusted land class
    idx = ndi.distance_transform_edt(~valid, return_distances=False, return_indices=True)
    cls[unknown] = cls[idx[0], idx[1]][unknown]
    return cls, sea

def main():
    raw = Image.open(io.BytesIO(urllib.request.urlopen(URL, timeout=300).read())).convert("RGB")
    a = np.asarray(raw)
    cls = np.zeros(a.shape[:2], np.uint8)
    seen = np.zeros(a.shape[:2], bool)
    for rgb, c in RGB2CLASS.items():
        m = np.all(a == rgb, axis=2)
        cls[m] = c; seen |= m
    cls[~seen] = WATER  # antialiased / unknown pixels
    before = cls.copy()
    cls = downsample_mode(cls, 9, 2)
    ds = cls
    e = np.load("data/height.npy")            # run elevation.py first
    cls, sea = reconcile_with_elevation(cls, e, MIN_LAKE)
    cls = remove_small_details(cls, 9, OPEN_R, MIN_AREA, sea)
    cls = mode_filter(cls, 9, 1)          # tidy jagged borders
    removed = (np.repeat(np.repeat(cls, 2, 0), 2, 1) != before).mean()
    import os; os.makedirs("public", exist_ok=True)
    Image.fromarray(cls, "L").save("public/landcover.png", optimize=True)
    # debug preview
    pal = np.array([[30,70,140],[40,110,50],[150,140,80],[140,180,70],[220,200,90],
                    [120,120,120],[70,150,130],[245,245,250],[225,190,120]], np.uint8)
    Image.fromarray(pal[cls]).save("data/landcover_preview.png")
    Image.fromarray(pal[ds]).save("data/landcover_preview_unfiltered.png")
    print({c: int((cls == c).sum()) for c in range(9)}, os.path.getsize("public/landcover.png"))

main()
