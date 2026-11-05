"""Download FreeStylized.com textures (custom CC0, https://freestylized.com/disclaimer/),
convert the color maps to 512px JPEGs in public/tex/. Raw zips are cached in data/tex/."""
import io, os, urllib.request, zipfile
from PIL import Image

BASE = "https://pub-a67cbe8efa4c4ce3b56e525e91e4c311.r2.dev/Textures/1k/{n}_1k.zip"
# layer name -> source texture
TEXTURES = {
    "forest": "grass_01", "shrub": "ground_with_roots_01", "grass": "grass_03",
    "farm": "grass_03", "urban": "ground_01", "wetland": "grass_01",
    "snow": "snow_01", "desert": "sand_01", "rock": "rock_01", "water": "sand_01",
}
SIZE = 512

os.makedirs("public/tex", exist_ok=True); os.makedirs("data/tex", exist_ok=True)
cache = {}
for layer, src in TEXTURES.items():
    if src not in cache:
        path = f"data/tex/{src}.zip"
        if not os.path.exists(path):
            req = urllib.request.Request(BASE.format(n=src), headers={"User-Agent": "Mozilla/5.0"})
            open(path, "wb").write(urllib.request.urlopen(req, timeout=120).read())
        with zipfile.ZipFile(path) as z:
            name = next(n for n in z.namelist() if n.endswith(f"{src}_color_1k.png"))
            cache[src] = Image.open(io.BytesIO(z.read(name))).convert("RGB")
    cache[src].resize((SIZE, SIZE), Image.LANCZOS).save(f"public/tex/{layer}.jpg", quality=85)
    print(layer, "<-", src)
