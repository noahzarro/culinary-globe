"""Stage 2: for every city still unconnected after rails.py (with OSM city extracts merged), fetch OSM main
rail lines in a corridor towards its nearest connected cities. Cached in data/osm/c_<id>_<target>.json
(same format as the city extracts, so rails.py merges them automatically)."""
import json, math, os, sys, time
sys.path.insert(0, os.path.dirname(__file__))
import urllib.parse, urllib.request

K = 2                 # nearest connected cities to try per unconnected city
MAX_KM = 1500
WIDTH_M = 15000
ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
UA = "culinary-globe/0.1 (personal project)"
Q = ('[out:json][timeout:120];way["railway"="rail"]["service"!~"."]["usage"~"main"](around:%d,%s);out geom qt;')

def km(a, b):
    la1, la2 = math.radians(a["lat"]), math.radians(b["lat"])
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(math.radians(b["lon"] - a["lon"]) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))

def fetch(a, b):
    line = f'{a["lat"]},{a["lon"]},{b["lat"]},{b["lon"]}'
    wait = 5
    for attempt in range(8):
        try:
            req = urllib.request.Request(ENDPOINTS[attempt % 2], urllib.parse.urlencode({"data": Q % (WIDTH_M, line)}).encode(), {"User-Agent": UA})
            return json.load(urllib.request.urlopen(req, timeout=180))
        except Exception as e:
            print(f"   retry in {wait}s ({type(e).__name__})", flush=True); time.sleep(wait); wait = min(wait * 2, 90)

def main():
    cities = json.load(open("public/cities.json"))
    routes = json.load(open("public/rails.json"))["routes"]
    linked = {r["a"] for r in routes} | {r["b"] for r in routes}
    conn = [c for c in cities if c["id"] in linked]
    todo = [c for c in cities if c["id"] not in linked and os.path.exists(f"data/osm/{c['id']}.json")
            and json.load(open(f"data/osm/{c['id']}.json"))]       # only cities with some OSM rail nearby
    print(f"{len(todo)} unconnected cities with OSM rail nearby", flush=True)
    for i, c in enumerate(todo):
        near = sorted((t for t in conn if km(c, t) <= MAX_KM), key=lambda t: km(c, t))[:K]
        if not near: print(f"[{i+1}/{len(todo)}] {c['name']}: no connected city within {MAX_KM} km", flush=True)
        for t in near:
            path = f"data/osm/c_{c['id']}_{t['id']}.json"
            if os.path.exists(path): continue
            t0 = time.time(); d = fetch(c, t)
            if d is None: print(f"[{i+1}/{len(todo)}] {c['name']}->{t['name']}: FAILED", flush=True); continue
            ways = [[(p["lon"], p["lat"]) for p in e["geometry"]] for e in d.get("elements", []) if e.get("geometry")]
            json.dump(ways, open(path, "w"), separators=(",", ":"))
            print(f"[{i+1}/{len(todo)}] {c['name']}->{t['name']} ({km(c,t):.0f} km): {len(ways)} ways, {time.time()-t0:.0f}s", flush=True)
            time.sleep(2)

main()
