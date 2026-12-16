"""Fetch OpenStreetMap railway lines around every city that scripts/rails.py could not connect.
Cached per city in data/osm/<id>.json (resumable). Run rails.py afterwards: it merges these lines
into the Natural Earth graph. Usage: osm_rails.py  (reads public/cities.json + public/rails.json)"""
import json, os, sys, time, urllib.parse, urllib.request

RADIUS_M = 40000
ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"]
UA = "culinary-globe/0.1 (personal project)"
Q = ('[out:json][timeout:80];way["railway"="rail"]["service"!~"."]["usage"!~"industrial|military|tourism"]'
     '(around:%d,%f,%f);out geom qt;')

def fetch(lat, lon):
    wait = 5
    for attempt in range(8):
        ep = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            req = urllib.request.Request(ep, urllib.parse.urlencode({"data": Q % (RADIUS_M, lat, lon)}).encode(), {"User-Agent": UA})
            return json.load(urllib.request.urlopen(req, timeout=120))
        except Exception as e:
            print(f"   retry in {wait}s ({type(e).__name__})", flush=True)
            time.sleep(wait); wait = min(wait * 2, 90)
    return None

def main():
    cities = json.load(open("public/cities.json"))
    routes = json.load(open("public/rails.json"))["routes"]
    linked = {r["a"] for r in routes} | {r["b"] for r in routes}
    todo = [c for c in cities if c["id"] not in linked]
    os.makedirs("data/osm", exist_ok=True)
    print(f"{len(todo)} unconnected cities", flush=True)
    for i, c in enumerate(todo):
        path = f"data/osm/{c['id']}.json"
        if os.path.exists(path): continue
        t = time.time()
        d = fetch(c["lat"], c["lon"])
        if d is None:
            print(f"[{i+1}/{len(todo)}] {c['name']}: FAILED", flush=True); continue
        ways = [[(p["lon"], p["lat"]) for p in e["geometry"]] for e in d.get("elements", []) if e.get("geometry")]
        json.dump(ways, open(path, "w"), separators=(",", ":"))
        print(f"[{i+1}/{len(todo)}] {c['name']}: {len(ways)} ways, {time.time()-t:.0f}s", flush=True)
        time.sleep(2)

main()
