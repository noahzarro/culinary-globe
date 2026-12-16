"""Shared helpers for the connection pipeline (rail / road / ferry)."""
import hashlib, json, math, os, time, urllib.error, urllib.request
import numpy as np

UA = {"User-Agent": "culinary-globe/0.1 (personal project)"}
CACHE = "data/conn_cache"
MISSES = []                           # uncached requests seen in offline mode
EXPORT = "scripts/legacy/connections-export.json"   # the export the data was originally built from (legacy generator input)

def load_inputs(path=EXPORT):
    cities = {c["id"]: c for c in json.load(open("public/cities.json", encoding="utf-8"))}
    d = json.load(open(path, encoding="utf-8"))
    conns = [c for c in d["connections"] if c["a"] in cities and c["b"] in cities]
    return cities, conns

def name(cities, c):
    return f'{cities[c["a"]]["name"]} - {cities[c["b"]]["name"]}'

def gc_km(lon1, lat1, lon2, lat2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))

def poly_km(pts):
    return sum(gc_km(a[0], a[1], b[0], b[1]) for a, b in zip(pts, pts[1:]))

def offset(lat, lon, km, deg):
    """point km away from (lat, lon) in compass direction deg"""
    d = km / 6371.0; b = math.radians(deg); la1 = math.radians(lat); lo1 = math.radians(lon)
    la2 = math.asin(math.sin(la1) * math.cos(d) + math.cos(la1) * math.sin(d) * math.cos(b))
    lo2 = lo1 + math.atan2(math.sin(b) * math.sin(d) * math.cos(la1), math.cos(d) - math.sin(la1) * math.sin(la2))
    return math.degrees(la2), (math.degrees(lo2) + 540) % 360 - 180

def candidates(lat, lon, radii=(2, 4, 7, 12, 20, 30), angles=8):
    """the point itself, then rings of points around it (to get around bad snapping)"""
    out = [(lat, lon)]
    for k, r in enumerate(radii):
        out += [offset(lat, lon, r, a * 360 / angles + (k % 2) * 180 / angles) for a in range(angles)]
    return out

def rdp(pts, eps):
    pts = np.asarray(pts, float)
    if len(pts) < 3: return pts
    keep = np.zeros(len(pts), bool); keep[[0, -1]] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1: continue
        p, q = pts[a], pts[b]; d = q - p; L = math.hypot(*d)
        seg = pts[a + 1:b] - p
        dist = np.hypot(*seg.T) if L == 0 else np.abs(d[0] * seg[:, 1] - d[1] * seg[:, 0]) / L
        i = int(np.argmax(dist))
        if dist[i] > eps:
            keep[a + 1 + i] = True; stack += [(a, a + 1 + i), (a + 1 + i, b)]
    return pts[keep]

def http(url, tries=5, pause=0.4):
    """GET json with an on-disk cache (also caches 4xx answers). Returns (status, body)."""
    os.makedirs(CACHE, exist_ok=True)
    path = f"{CACHE}/{hashlib.sha1(url.encode()).hexdigest()}.json"
    if os.path.exists(path):
        r = json.load(open(path)); return r["status"], r["body"]
    if os.environ.get("CONN_OFFLINE"):               # no network: only answer from the cache
        MISSES.append(url); return 0, {"message": "offline, not cached"}
    wait = 4
    for _ in range(tries):
        try:
            time.sleep(pause)
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120) as f:
                st, body = f.status, json.load(f)
        except urllib.error.HTTPError as e:
            try: body = json.load(e)
            except Exception: body = {"message": str(e)}
            st = e.code
            if str(st).startswith("5") or str(st) == "42" + "9":   # server busy / rate limited: back off and retry
                time.sleep(wait); wait *= 2; continue
        except Exception as e:
            time.sleep(wait); wait *= 2; continue
        json.dump({"status": st, "body": body}, open(path, "w"))
        return st, body
    return 0, {"message": "no response"}
