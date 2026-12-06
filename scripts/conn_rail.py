"""Rail connections via OpenRailRouting (OpenStreetMap railway routing, public demo server).
For every rail connection: route between the two cities, retrying with start/end points moved around in rings
(the nearest track to a city is often an isolated piece of track or a tram line). If there is no through route,
VIA hints (known intermediate stations) are tried leg by leg; a leg that still fails becomes a straight 'gap'."""
import json, sys
from conn_common import *

URL = "https://routing.openrailrouting.org/route?{pts}&profile=all_tracks&points_encoded=false&instructions=false"
EPS = 0.002

# main-station coordinates, used instead of the city center when the city center snaps to disconnected track
STATION = {"Istanbul": (40.99, 29.03), "Ankara": (39.93, 32.85)}

# intermediate (lat, lon) hints, only used if the direct search fails. None = force a straight gap here.
VIA = {
    ("Tehran", "Karachi"): [(29.49, 60.86), (30.18, 66.99)],     # Zahedan, Quetta
    ("Pyongyang", "Seoul"): [(37.97, 126.55), None, (37.75, 126.78)],  # Kaesong | DMZ | Paju
}

def url(*pts):
    return URL.format(pts="&".join(f"point={a:.5f},{b:.5f}" for a, b in pts))

def leg(a, b, max_tries=400):
    """route a -> b; endpoints are moved in rings if snapping fails, smallest total move first."""
    ca, cb = candidates(*a), candidates(*b)
    ring = lambda i: 0 if i == 0 else 1 + (i - 1) // 8          # ring index of a candidate (0 = the point itself)
    order = sorted(((i, j) for i in range(len(ca)) for j in range(len(cb))), key=lambda t: (ring(t[0]) + ring(t[1]), t))
    for i, j in order[:max_tries]:
        st, d = http(url(ca[i], cb[j]))
        if st == 200 and d.get("paths"):
            p = d["paths"][0]
            return {"pts": p["points"]["coordinates"], "km": p["distance"] / 1000,
                    "moved": max(gc_km(a[1], a[0], ca[i][1], ca[i][0]), gc_km(b[1], b[0], cb[j][1], cb[j][0]))}
    return None

def chain(anchors):
    """Route through consecutive anchors (lat, lon). None = forced gap. Legs that fail become straight gaps.
    Returns polyline [[lon, lat]], gaps [[i, i+1]] (indices of straight bridges) and total km."""
    pts, gaps, km, prev, forced = [], [], 0.0, None, False
    for x in anchors:
        if x is None:
            forced = True; continue
        if prev is not None:
            seg = None if forced else leg(prev, x)
            if seg is None:
                seg = {"pts": [[x[1], x[0]]], "km": gc_km(prev[1], prev[0], x[1], x[0]), "gap": True}
                if not pts: pts = [[prev[1], prev[0]]]
                gaps.append([len(pts) - 1, len(pts)])
            pts += seg["pts"]; km += seg["km"]
        prev, forced = x, False
    return pts, gaps, km

def simplify(pts, gaps):
    """Douglas-Peucker on the real track only; gap bridges stay exactly as they are."""
    arr = np.asarray(pts, float); gapset = {tuple(g) for g in gaps}
    bounds = sorted({0, len(arr) - 1} | {i for g in gaps for i in g})
    out, new_gaps = [], []
    for a, b in zip(bounds, bounds[1:]):
        s = arr[[a, b]] if (a, b) in gapset else rdp(arr[a:b + 1], EPS)
        ia = len(out) - 1 if out else 0
        out += [tuple(p) for p in (s if not out else s[1:])]
        if (a, b) in gapset: new_gaps.append([ia, len(out) - 1])
    return np.round(np.asarray(out), 4).tolist(), new_gaps

def solve(ca, cb):
    A = STATION.get(ca["name"], (ca["lat"], ca["lon"])); B = STATION.get(cb["name"], (cb["lat"], cb["lon"]))
    straight = gc_km(ca["lon"], ca["lat"], cb["lon"], cb["lat"])
    notes = []
    r = leg(A, B)
    if r:
        pts, gaps, km = r["pts"], [], r["km"]
        if r["moved"] > 0.5: notes.append(f"start/end moved up to {r['moved']:.0f} km to find a connected track")
    else:
        via = VIA.get((ca["name"], cb["name"]))
        if via is None and (cb["name"], ca["name"]) in VIA: via = VIA[(cb["name"], ca["name"])][::-1]
        if not via:
            return {"status": "failed", "note": "no connected rail route in OpenStreetMap between these cities"}
        pts, gaps, km = chain([A] + via + [B])
        if not pts: return {"status": "failed", "note": "no rail route found"}
    ends = [[ca["lon"], ca["lat"]]], [[cb["lon"], cb["lat"]]]
    pts = ends[0] + [list(p) for p in pts] + ends[1]
    gaps = [[g[0] + 1, g[1] + 1] for g in gaps]
    if gaps:
        glen = sum(gc_km(*pts[i], *pts[j]) for i, j in gaps)
        notes.append(f"{len(gaps)} gap(s) with no track in OpenStreetMap ({glen:.0f} km) bridged by straight lines")
    s0, s1 = gc_km(*pts[0], *pts[1]), gc_km(*pts[-1], *pts[-2])
    if max(s0, s1) > 10: notes.append(f"city is {max(s0, s1):.0f} km from the nearest track")
    if km / max(straight, 1) > 1.8: notes.append(f"long detour: {km:.0f} km of track for {straight:.0f} km straight line (x{km / straight:.1f})")
    pts, gaps = simplify(pts, gaps)
    res = {"status": "warn" if notes else "ok", "note": "; ".join(notes), "km": round(km), "pts": pts}
    if gaps: res["gaps"] = gaps
    return res

def run(cities, conns):
    out = {}
    for c in conns:
        if c["type"] != "rail": continue
        res = solve(cities[c["a"]], cities[c["b"]])
        out[(c["a"], c["b"])] = res
        print(f'rail  {name(cities, c):34s} {res["status"]:6s} {res.get("km", "")} {res.get("note", "")}', flush=True)
    return out

if __name__ == "__main__":
    cities, conns = load_inputs(*sys.argv[1:2])
    run(cities, conns)
