"""Fetch AWS Terrarium elevation tiles (z4, Web Mercator), resample to an equirectangular grid,
write data/height.npy (float32 meters) and public/height.png (RGB: v=(e+11000)/QUANT, R=v>>8, G=v&255)."""
import io, os, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from PIL import Image

Z = 4; N = 2 ** Z; T = 256
W, H = 4096, 2048
QUANT_LAND, QUANT_SEA = 12.0, 128.0   # meters; coarser sea depth compresses much better
URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"

def tile(xy):
    x, y = xy
    path = f"data/terrarium/{Z}_{x}_{y}.png"
    if not os.path.exists(path):
        open(path, "wb").write(urllib.request.urlopen(URL.format(z=Z, x=x, y=y), timeout=60).read())
    return np.asarray(Image.open(path).convert("RGB"))

def main():
    os.makedirs("data/terrarium", exist_ok=True); os.makedirs("public", exist_ok=True)
    with ThreadPoolExecutor(16) as ex:
        tiles = list(ex.map(tile, [(x, y) for y in range(N) for x in range(N)]))
    mosaic = np.zeros((N * T, N * T), np.float32)
    for i, t in enumerate(tiles):
        x, y = i % N, i // N
        t = t.astype(np.float32)
        mosaic[y * T:(y + 1) * T, x * T:(x + 1) * T] = t[..., 0] * 256 + t[..., 1] + t[..., 2] / 256 - 32768
    S = N * T
    lat = (0.5 - (np.arange(H) + 0.5) / H) * np.pi
    lat = np.clip(lat, -1.48, 1.48)
    m = 0.5 - np.log(np.tan(np.pi / 4 + lat / 2)) / (2 * np.pi)
    sy = np.clip((m * S).astype(int), 0, S - 1)
    sx = np.clip(((np.arange(W) / W) * S).astype(int), 0, S - 1)
    e = np.clip(mosaic[sy][:, sx], -11000, 9000)
    np.save("data/height.npy", e)
    q = np.where(e >= 0, np.round(e / QUANT_LAND) * QUANT_LAND, np.round(e / QUANT_SEA) * QUANT_SEA)
    # keep exact sign/zero crossing: land stays >= 0, sea < 0
    q = np.where((e < 0) & (q >= 0), -QUANT_SEA, q)
    v = np.round((q + 11000) / 4.0).astype(np.uint16)  # 4 m units, fits 16 bit
    rgb = np.stack([v >> 8, v & 255, np.zeros_like(v)], -1).astype(np.uint8)
    Image.fromarray(rgb).save("public/height.png", optimize=True)
    print(e.min(), e.max(), os.path.getsize("public/height.png"))

main()
