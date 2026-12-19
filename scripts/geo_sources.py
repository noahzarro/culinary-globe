"""Where the geometry of a new rail / road connection comes from.

SOURCES[type][name] = (label, solve function). A solve function takes two city dicts and returns what conn_road.solve / conn_rail.solve return:
{"status": ok|warn|failed, "note", "km", "pts": [[lon, lat], ...], optional "gaps"}. The first entry of every type is the default.
The chosen source is stored in the connection as "src" (the automatic Natural Earth rails have "src": "ne").
To add a source: write a solve function, add one line to SOURCES (the editor's drop-down is filled from here).

  rail  openrail      OpenRailRouting on OpenStreetMap data (public demo server, online, detailed, can fail on broken lines)
        naturalearth  the raw Natural Earth railroad lines (offline, coarse, covers less of the world; same data as the automatic rails)
  road  osrm          OSRM on OpenStreetMap data (public demo server, online)
        valhalla      Valhalla on OpenStreetMap data (public server of the OSM Germany community, online)
  ferry is computed locally from the sea mask and has no choice.
Other candidates: GraphHopper / OpenRouteService (free key needed), a self-hosted OSRM / Valhalla, your own GPX or GeoJSON file.
"""
import json, urllib.parse
import numpy as np
from conn_common import http, gc_km, rdp, poly_km

VALHALLA = "https://valhalla1.openstreetmap.de/route?json="


def _polyline6(s):
    out, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        for k in (0, 1):
            shift = result = 0
            while True:
                b = ord(s[i]) - 63; i += 1
                result |= (b & 31) << shift; shift += 5
                if b < 32: break
            v = ~(result >> 1) if result & 1 else result >> 1
            if k == 0: lat += v
            else: lon += v
        out.append([lon / 1e6, lat / 1e6])
    return out


def valhalla(ca, cb):
    notes = []
    for ferry in (0, 0.5):                                                  # first without ferries, then the best route
        q = {"locations": [{"lat": ca["lat"], "lon": ca["lon"]}, {"lat": cb["lat"], "lon": cb["lon"]}], "costing": "auto",
             "costing_options": {"auto": {"use_ferry": ferry}}, "directions_options": {"units": "kilometers"}}
        st, d = http(VALHALLA + urllib.parse.quote(json.dumps(q, separators=(",", ":"))))
        if st == 200 and d.get("trip", {}).get("status") == 0:
            leg = d["trip"]["legs"][0]
            pts = [[ca["lon"], ca["lat"]]] + _polyline6(leg["shape"]) + [[cb["lon"], cb["lat"]]]
            km = d["trip"]["summary"]["length"]
            if ferry: notes.append("only reachable via a ferry on the road network")
            straight = gc_km(ca["lon"], ca["lat"], cb["lon"], cb["lat"])
            if km / max(straight, 1) > 1.8: notes.append(f"long detour: {km:.0f} km road for {straight:.0f} km straight line (x{km / straight:.1f})")
            pts = np.round(rdp(pts, 0.002), 4).tolist()
            return {"status": "warn" if notes else "ok", "note": "; ".join(notes), "km": round(km), "pts": pts}
        err = d.get("error") or d.get("message") or f"HTTP {st}"
    return {"status": "failed", "note": f"no road route found ({err})"}


def _sources():
    import conn_rail, conn_road, ne_rails
    return {
        "rail": {"openrail": ("OpenRailRouting (OSM, online, detailed)", conn_rail.solve),
                 "naturalearth": ("Natural Earth rail lines (offline, coarse)", ne_rails.trace_pair)},
        "road": {"osrm": ("OSRM (OSM, online)", conn_road.solve),
                 "valhalla": ("Valhalla (OSM, online)", valhalla)},
    }


def listing():
    """{type: [{"id", "label", "default"}]} for the editor"""
    return {t: [{"id": k, "label": v[0], "default": i == 0} for i, (k, v) in enumerate(s.items())] for t, s in _sources().items()}


def solve(typ, source, ca, cb, via=None):
    """via = waypoints [(lat, lon) | None, ...] the route has to pass (None = straight gap); only the naturalearth rail source supports it"""
    s = _sources()[typ]
    source = source or next(iter(s))
    if source not in s: raise ValueError(f"unknown {typ} source '{source}' (choose from {', '.join(s)})")
    if via and source != "naturalearth": raise ValueError("waypoints (--via) are only supported by the naturalearth rail source")
    r = s[source][1](ca, cb, via) if via else s[source][1](ca, cb)
    r["src"] = "ne" if source == "naturalearth" else source
    return r
