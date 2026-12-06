"""Road connections via OSRM (OpenStreetMap routing, public demo server).
Tries a ferry-free route first (exclude=ferry); if there is none it takes the best route and flags the ferry."""
import json, sys
from conn_common import *

URL = "https://router.project-osrm.org/route/v1/driving/{a};{b}?overview=full&geometries=geojson&steps=true{ex}"
EPS = 0.002       # polyline simplification in degrees (~200 m)

def one(ca, cb, ex):
    url = URL.format(a=f'{ca["lon"]},{ca["lat"]}', b=f'{cb["lon"]},{cb["lat"]}', ex="&exclude=ferry" if ex else "")
    st, d = http(url)
    if st == 200 and d.get("code") == "Ok":
        r = d["routes"][0]
        ferry = any(s["mode"] == "ferry" for l in r["legs"] for s in l["steps"])
        snap = [round(w["distance"] / 1000, 1) for w in d["waypoints"]]
        return {"pts": r["geometry"]["coordinates"], "km": r["distance"] / 1000, "ferry": ferry, "snap": snap}, None
    return None, d.get("message") or d.get("code") or f"HTTP {st}"

def solve(ca, cb):
    notes = []
    r, err = one(ca, cb, True)
    if r is None:
        r2, err2 = one(ca, cb, False)
        if r2 is None:
            return {"status": "failed", "note": f"no road route found ({err2})"}
        r = r2; notes.append("only reachable via a ferry on the road network" if r2["ferry"] else "")
    straight = gc_km(ca["lon"], ca["lat"], cb["lon"], cb["lat"])
    ratio = r["km"] / max(straight, 1)
    if ratio > 1.8: notes.append(f"long detour: {r['km']:.0f} km road for {straight:.0f} km straight line (x{ratio:.1f})")
    if max(r["snap"]) > 10: notes.append(f"city is {max(r['snap']):.0f} km from the nearest road")
    pts = [[ca["lon"], ca["lat"]]] + [list(p) for p in r["pts"]] + [[cb["lon"], cb["lat"]]]
    pts = np.round(rdp(pts, EPS), 4).tolist()
    notes = [x for x in notes if x]
    return {"status": "warn" if notes else "ok", "note": "; ".join(notes), "km": round(r["km"]), "pts": pts, "ferry_on_route": r["ferry"]}

def run(cities, conns):
    out = {}
    for c in conns:
        if c["type"] != "road": continue
        res = solve(cities[c["a"]], cities[c["b"]])
        out[(c["a"], c["b"])] = res
        print(f'road  {name(cities, c):34s} {res["status"]:6s} {res.get("km", "")} {res.get("note", "")}', flush=True)
    return out

if __name__ == "__main__":
    cities, conns = load_inputs(*sys.argv[1:2])
    run(cities, conns)
