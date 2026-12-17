#!/usr/bin/env python3
"""Editing tool for the ground-truth data. Run from the repo root:  .venv/bin/python scripts/data_tool.py <command> ...

The data files are the source of truth (hand-curated, in version control, never regenerated):
  public/cities.json        the cities                    one city per line
  public/connections.json   the connections + route data  one connection per line
  public/ferry-grids.json   ferry search debug data (route inspector only)
  (connections.json: rail connections with "src":"ne" are the automatic Natural Earth rails (the 'networks' of the network tool: not
   editable there, apply-export leaves them alone); all others are the hand-made ones. `pts` = fine route from the routing servers, `curve` = smooth coarse Bezier path fitted to it, see conn_curve.py;
   rail and road connections get their curve automatically, the rail / road / ferry texture tiles public/tiles_*.* are rebuilt by scripts/track_tiles.py)
  public/buildings.json     derived: the building layout of every city (scripts/city_layout.py), with public/landcover_cities.png
                            (scripts/city_ground.py) = the land-cover map plus the city ground. city-add / city-remove / city-style
                            rebuild both (deterministic, seeded with the city id, so the other cities do not change).
This tool is the supported way to change them, so ids, routes and grids stay consistent.

Commands
  validate                         check integrity (exit code 1 on errors)
  report                           list every connection that is not clean (the "problem report")
  list cities|connections [-v]     print the data
  curves [--spacing KM]            (re)fit the smooth `curve` of all rail and road connections and rebuild the track texture tiles
  ne-routes [--apply]              re-trace the automatic (Natural Earth) rails along the raw railroad lines, refit their curves (dry run unless --apply)
  format                           rewrite all files in the canonical one-entry-per-line format (idempotent)

  city-add NAME [--iso XX|--id N] [--style S]   add a city from Natural Earth places (data/ne_10m_populated_places_simple.geojson)
  city-remove NAME...              remove cities and everything attached to them (connections, grids)
  city-style NAME STYLE            change the 3D model style: skyscraper western oriental asian basic

  conn-add A B rail|road|ferry [--replace] [--offline]   compute the route and add it
  conn-remove A B [TYPE]           remove connection(s) between two cities
  apply-export FILE [--apply]      bring the data in line with a network-tool export (dry run unless --apply)

City arguments are names (case/accent-insensitive: 'zurich' finds Zürich), 'Name@ISO' to disambiguate, or the numeric id.
--data-dir DIR (before the command) uses another folder than public/, e.g. for experiments on a copy.
New rail/road routes need network access once (OpenRailRouting / OSRM public servers); ferries are computed locally.
Routing answers are cached in data/conn_cache; --offline (or CONN_OFFLINE=1) forbids network access."""
import argparse, json, math, os, sys, unicodedata, urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import conn_common as cc
from conn_common import gc_km

DATA = "public"
STYLES = ("skyscraper", "western", "oriental", "asian", "basic")
TYPES = ("rail", "road", "ferry")
KEYS = ("status", "note", "km", "pts", "gaps", "access", "method")   # `curve` (rail) is derived from pts, see add_curve
NE_PLACES = "data/ne_10m_populated_places_simple.geojson"
NE_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places_simple.geojson"

# ---------------------------------------------------------------- files
def P(name): return os.path.join(DATA, name)
def load(name, default=None):
    if not os.path.exists(P(name)): return default
    return json.load(open(P(name), encoding="utf-8"))
def dumps(o): return json.dumps(o, ensure_ascii=False, separators=(",", ":"))
def write(name, text): open(P(name), "w", encoding="utf-8", newline="\n").write(text)

def save_cities(cities):
    write("cities.json", "[\n" + ",\n".join(dumps(c) for c in cities) + "\n]\n")
def save_connections(conns):
    write("connections.json", '{"version":1,"connections":[\n' + ",\n".join(dumps(c) for c in conns) + "\n]}\n")
def save_grids(grids):
    write("ferry-grids.json", "{\n" + ",\n".join(f"{dumps(k)}:{dumps(v)}" for k, v in grids.items()) + "\n}\n")

class Data:
    def __init__(self):
        self.cities = load("cities.json", [])
        self.conns = (load("connections.json") or {"connections": []})["connections"]
        self.grids = load("ferry-grids.json", {})
        self.by_id = {c["id"]: c for c in self.cities}
    def save(self):
        self.cities.sort(key=lambda c: -c["pop"])
        save_cities(self.cities); save_connections(self.conns); save_grids(self.grids)

def norm(s): return "".join(ch for ch in unicodedata.normalize("NFKD", s) if not unicodedata.combining(ch)).casefold().strip()
def die(msg, code=1): print("error:", msg, file=sys.stderr); sys.exit(code)

def find_city(d, token):
    t = token.strip()
    if t.isdigit() and int(t) in d.by_id: return d.by_id[int(t)]
    iso = None
    if "@" in t: t, iso = t.rsplit("@", 1); iso = iso.upper()
    hits = [c for c in d.cities if norm(c["name"]) == norm(t) and (iso is None or c["iso"] == iso)]
    if not hits: die(f"no city '{token}' in cities.json (names are case/accent-insensitive)")
    if len(hits) > 1: die(f"'{token}' is ambiguous: " + ", ".join(f"{c['name']}@{c['iso']}" for c in hits))
    return hits[0]

def pair_key(a, b, t): return (frozenset((a, b)), t)
def label(d, c): return f'{d.by_id[c["a"]]["name"]} - {d.by_id[c["b"]]["name"]} ({c["type"]})'

# ---------------------------------------------------------------- editing primitives
def remove_connection(d, c):
    d.conns.remove(c)
    d.grids.pop(f'{c["a"]}-{c["b"]}', None); d.grids.pop(f'{c["b"]}-{c["a"]}', None)

def remove_city(d, c):
    gone = [label(d, x) for x in d.conns if c["id"] in (x["a"], x["b"])]            # labels first: they need the city to still exist
    for x in [x for x in d.conns if c["id"] in (x["a"], x["b"])]: remove_connection(d, x)
    d.cities.remove(c); d.by_id.pop(c["id"])
    return gone

def add_curve(item, spacing=None):
    import conn_curve
    item["curve"] = conn_curve.fit(item["pts"], spacing or conn_curve.SPACING_KM)

def make_item(a, b, typ, r, grids):
    item = {"a": a, "b": b, "type": typ, "status": r["status"]}
    for k in KEYS[1:]:
        if r.get(k): item[k] = r[k]
    if typ in ("rail", "road"): add_curve(item)
    if typ == "ferry":                                     # both ferry modes; search grids go to their own file
        v = r["variants"]
        grids[f"{a}-{b}"] = {m: v[m].pop("grid") for m in v if v[m].get("grid")}
        item["mode"] = r["mode"]
        item["variants"] = {m: {k: v[m][k] for k in KEYS if v[m].get(k)} for m in v}
    return item

_sea = None
def compute(d, ca, cb, typ):
    """route between two cities with the same code that produced the original data"""
    global _sea
    if typ == "road":
        import conn_road; return conn_road.solve(ca, cb)
    if typ == "rail":
        import conn_rail; return conn_rail.solve(ca, cb)
    import conn_ferry
    _sea = _sea or conn_ferry.Sea()
    return conn_ferry.solve(_sea, ca, cb)

def add_connection(d, ca, cb, typ, replace=False):
    """returns the new item, or None if no route was found (nothing is changed then)"""
    old = [x for x in d.conns if pair_key(x["a"], x["b"], x["type"]) == pair_key(ca["id"], cb["id"], typ)]
    if old and not replace: die(f"{label(d, old[0])} already exists (use --replace to recompute it)")
    r = compute(d, ca, cb, typ)
    if r["status"] == "failed" or (typ != "ferry" and not r.get("pts")):
        if cc.MISSES: r = {"note": "offline mode and this routing request is not in the cache - run again without --offline"}
        return None, r
    for x in old: remove_connection(d, x)
    item = make_item(ca["id"], cb["id"], typ, r, d.grids)
    d.conns.append(item)
    return item, r

def describe(d, item):
    extra = ""
    if item["type"] == "ferry":
        v = item["variants"]; extra = f' [default {item["mode"]}; ' + ", ".join(f'{m}: {x["status"]}' for m, x in v.items()) + "]"
    return f'{label(d, item)}: {item["status"]}, {item.get("km", "?")} km{extra}' + (f' - {item["note"]}' if item.get("note") else "")

# ---------------------------------------------------------------- commands
def refresh_art(d):
    """rebuild the building layouts and the city ground texture after the set of cities (or a style) changed"""
    import city_layout, city_ground
    res, stats = city_layout.build_all(d.cities, DATA)
    city_layout.save(res, d.cities, DATA)
    px = city_ground.paint(DATA, d.cities, res)
    print(f"rebuilt buildings.json ({sum(len(r['b']) for r in res.values())} buildings) and landcover_cities.png ({px} ground px)")
    for key, text in (("missing", "NOT laid out (no land nearby)"), ("short", "fewer buildings than planned")):
        if stats[key]: print(f"note: {text}: {', '.join(stats[key])}")

def refresh_rails(d):
    """rebuild the rail / road / ferry texture tiles"""
    import track_tiles
    track_tiles.build(d.conns, DATA)

def cmd_curves(d, args):
    import conn_curve
    for c in d.conns:
        if c["type"] not in ("rail", "road") or not c.get("pts"): continue
        add_curve(c, args.spacing)
        dev = conn_curve.deviation_km(c["curve"], c["pts"])
        print(f'{label(d, c):<45} {c["km"]:>6} km  {(len(c["curve"]) - 1) // 3:>3} pieces  deviation max {dev[0]:.1f} km, mean {dev[1]:.1f} km')
    d.save(); refresh_rails(d); return 0

def cmd_ne_routes(d, args):
    import ne_rails
    new, bad = ne_rails.trace(d.conns, d.by_id)
    for m in bad: print("kept old route:", m)
    print(f"{len(new)} of {sum(1 for c in d.conns if c.get('src') == 'ne')} automatic rails re-traced from the raw lines")
    if not args.apply: print("dry run; add --apply to store them"); return 0
    for i, pts in new.items():
        c = d.conns[i]; c["pts"] = pts; c["km"] = round(cc.poly_km(pts))
        c["note"] = "Natural Earth (raw lines)"; add_curve(c)
    d.save(); refresh_rails(d); return 0

def cmd_validate(d, args):
    errs, warns = [], []
    ids = set()
    for c in d.cities:
        for k in ("id", "name", "country", "iso", "lon", "lat", "pop", "cap", "style"):
            if k not in c: errs.append(f"city {c.get('name', c)} lacks '{k}'")
        if c["id"] in ids: errs.append(f"duplicate city id {c['id']} ({c['name']})")
        ids.add(c["id"])
        if c.get("style") not in STYLES: errs.append(f"{c['name']}: unknown style '{c.get('style')}'")
        if not (-180 <= c["lon"] <= 180 and -90 <= c["lat"] <= 90): errs.append(f"{c['name']}: coordinates out of range")
    if [c["pop"] for c in d.cities] != sorted((c["pop"] for c in d.cities), reverse=True): warns.append("cities are not sorted by population (run 'format')")
    seen = set()
    for c in d.conns:
        nm = f'{c.get("a")}-{c.get("b")} {c.get("type")}'
        if c["a"] not in ids or c["b"] not in ids: errs.append(f"connection {nm}: city id missing from cities.json"); continue
        if c["type"] not in TYPES: errs.append(f"connection {nm}: unknown type")
        k = pair_key(c["a"], c["b"], c["type"])
        if k in seen: errs.append(f"duplicate connection {label(d, c)}")
        seen.add(k)
        if c["a"] == c["b"]: errs.append(f"connection {nm}: from a city to itself")
        if c.get("status") not in ("ok", "warn", "failed"): errs.append(f"{label(d, c)}: bad status")
        A, B = d.by_id[c["a"]], d.by_id[c["b"]]
        def bad(pts): return not pts or len(pts) < 2 or any(not all(math.isfinite(v) for v in p) or not (-180 <= p[0] <= 180 and -90 <= p[1] <= 90) for p in pts)
        if c["type"] == "ferry":
            for m in ("city", "port"):
                v = (c.get("variants") or {}).get(m)
                if not v: errs.append(f"{label(d, c)}: missing {m} variant"); continue
                if v["status"] != "failed" and bad(v.get("pts")): errs.append(f"{label(d, c)}: {m} variant has no valid route")
            if f"{c['a']}-{c['b']}" not in d.grids: warns.append(f"{label(d, c)}: no search grid (route inspector shows no squares)")
            v = (c.get("variants") or {}).get("city", {})
            if v.get("pts") and (gc_km(*v["pts"][0], A["lon"], A["lat"]) > 2 or gc_km(*v["pts"][-1], B["lon"], B["lat"]) > 2): errs.append(f"{label(d, c)}: city-mode route does not start/end at the cities")
        else:
            if bad(c.get("pts")): errs.append(f"{label(d, c)}: no valid route"); continue
            if gc_km(*c["pts"][0], A["lon"], A["lat"]) > 2 or gc_km(*c["pts"][-1], B["lon"], B["lat"]) > 2: errs.append(f"{label(d, c)}: route does not start/end at the cities")
            for i, j in c.get("gaps", []):
                if not (0 <= i < j < len(c["pts"])): errs.append(f"{label(d, c)}: bad gap indices")
            if c["type"] in ("rail", "road"):
                cu = c.get("curve")
                if not cu or len(cu) % 3 != 1 or len(cu) < 4: errs.append(f"{label(d, c)}: {c['type']} without a valid smooth curve (run 'curves')"); continue
                if gc_km(*cu[0], A["lon"], A["lat"]) > 2 or gc_km(*cu[-1], B["lon"], B["lat"]) > 2: errs.append(f"{label(d, c)}: curve does not start/end at the cities")
                import conn_curve
                dev = conn_curve.deviation_km(cu, c["pts"])[0]
                if dev > 30: warns.append(f"{label(d, c)}: smooth curve strays {dev:.0f} km from the fine route")
    for k in d.grids:
        a, b = (int(x) for x in k.split("-"))
        if not any(c["type"] == "ferry" and {c["a"], c["b"]} == {a, b} for c in d.conns): warns.append(f"orphan ferry grid {k}")
    import city_layout
    bl = {e["id"]: e for e in (load("buildings.json") or {"cities": []})["cities"]}
    for c in d.cities:
        e, kinds = bl.get(c["id"]), city_layout.KINDS.get(c["style"], city_layout.KINDS["basic"])
        if e is None: warns.append(f"{c['name']}: no buildings in buildings.json (run scripts/city_layout.py and city_ground.py)")
        elif any(b[0] not in kinds for b in e["b"]): warns.append(f"{c['name']}: buildings do not match style {c['style']} (run scripts/city_layout.py and city_ground.py)")
    for i in bl:
        if i not in ids: errs.append(f"buildings.json: unknown city {i}")
    cnt = {t: sum(1 for c in d.conns if c["type"] == t) for t in TYPES}
    for m in errs: print("ERROR  ", m)
    for m in warns: print("warning", m)
    print(f"{len(d.cities)} cities, {len(d.conns)} connections {cnt}, {sum(1 for c in d.conns if c.get('src') == 'ne')} of the rails are automatic (Natural Earth) - {len(errs)} errors, {len(warns)} warnings")
    return 1 if errs else 0

def cmd_report(d, args):
    rows = []
    for c in d.conns:
        bad = c["status"] != "ok" or (c["type"] == "ferry" and any(v["status"] != "ok" for v in c["variants"].values()))
        if bad: rows.append(c)
    if not rows: print("all connections are clean"); return 0
    for st in ("failed", "warn"):
        part = [c for c in rows if c["status"] == st]
        if part: print(f"\n## {'Failed' if st == 'failed' else 'Warnings'}")
        for c in sorted(part, key=lambda c: (c["type"], label(d, c))): print("-", describe(d, c))
    return 0

def cmd_list(d, args):
    if args.what == "cities":
        for c in d.cities: print(f'{c["id"]:>11} {c["name"]:<22} {c["iso"]:<3} {c["pop"] / 1e6:6.2f}M {c["style"]:<10} {"capital" if c["cap"] else ""}')
    else:
        for c in d.conns:
            print(describe(d, c) if args.v else f'{label(d, c):<45} {c["status"]:<6} {c.get("km", "")}')
    return 0

def cmd_format(d, args): d.save(); print("formatted"); return 0

def load_places():
    if not os.path.exists(NE_PLACES):
        os.makedirs("data", exist_ok=True); print("downloading Natural Earth populated places ...")
        open(NE_PLACES, "wb").write(urllib.request.urlopen(NE_URL, timeout=300).read())
    return [f["properties"] for f in json.load(open(NE_PLACES, encoding="utf-8"))["features"]]

def cmd_city_add(d, args):
    places = load_places()
    t = norm(args.name)
    hits = [p for p in places if (norm(p["name"]) == t or norm(p["nameascii"]) == t) and (not args.iso or p["iso_a2"] == args.iso.upper()) and (not args.id or p["ne_id"] == args.id)]
    if not hits: die(f"'{args.name}' not found in Natural Earth places")
    if len(hits) > 1:
        for p in sorted(hits, key=lambda p: -(p["pop_max"] or 0)): print(f'  --id {p["ne_id"]}  {p["name"]}, {p["adm0name"]} ({p["iso_a2"]})  {p["pop_max"] / 1e6:.2f}M')
        die("several matches; pick one with --iso or --id")
    p = hits[0]
    if p["ne_id"] in d.by_id: die(f'{p["name"]} is already in cities.json')
    from city_styles import style_of
    c = {"id": p["ne_id"], "name": p["name"], "country": p["sov0name"], "iso": p["iso_a2"], "lon": round(p["longitude"], 3), "lat": round(p["latitude"], 3),
         "pop": p["pop_max"], "cap": p["adm0cap"] == 1}
    c["style"] = args.style or style_of(c)
    if c["style"] not in STYLES: die(f"style must be one of {STYLES}")
    near = [(gc_km(c["lon"], c["lat"], o["lon"], o["lat"]), o["name"]) for o in d.cities if o["iso"] == c["iso"]]
    d.cities.append(c); d.by_id[c["id"]] = c; d.save()
    print(f'added {c["name"]} ({c["country"]}, {c["pop"] / 1e6:.2f}M, style {c["style"]}, id {c["id"]})')
    if near and min(near)[0] < 400: print(f"note: {min(near)[1]} in the same country is only {min(near)[0]:.0f} km away (the original selection kept cities 400 km apart)")
    print("note: the city has no connections yet; add them with conn-add")
    refresh_art(d)
    return 0

def cmd_city_remove(d, args):
    for tok in args.names:
        c = find_city(d, tok); gone = remove_city(d, c)
        print(f'removed {c["name"]}: {len(gone)} connection(s)' + (" (" + ", ".join(gone) + ")" if gone else "") )
    d.save(); refresh_art(d); refresh_rails(d); return 0

def cmd_city_style(d, args):
    if args.style not in STYLES: die(f"style must be one of {STYLES}")
    c = find_city(d, args.name); c["style"] = args.style; d.save(); print(f'{c["name"]}: style {args.style}'); refresh_art(d); return 0

def cmd_conn_add(d, args):
    if args.type not in TYPES: die(f"type must be one of {TYPES}")
    ca, cb = find_city(d, args.a), find_city(d, args.b)
    item, r = add_connection(d, ca, cb, args.type, args.replace)
    if item is None: print(f'NO ROUTE: {ca["name"]} - {cb["name"]} ({args.type}): {r.get("note")}'); return 2
    d.save(); print("added", describe(d, item))
    refresh_rails(d)
    return 0

def cmd_conn_remove(d, args):
    ca, cb = find_city(d, args.a), find_city(d, args.b)
    hits = [x for x in d.conns if {x["a"], x["b"]} == {ca["id"], cb["id"]} and (not args.type or x["type"] == args.type)]
    if not hits: die("no such connection")
    for x in hits: print("removed", label(d, x)); remove_connection(d, x)
    d.save()
    refresh_rails(d)
    return 0

def cmd_apply_export(d, args):
    e = json.load(open(args.file, encoding="utf-8"))
    want = {}
    for c in e.get("connections", e):
        if c["a"] in d.by_id and c["b"] in d.by_id: want[pair_key(c["a"], c["b"], c["type"])] = c
        else: print(f'skipped: {c.get("aName", c["a"])} - {c.get("bName", c["b"])} refers to a city that is not in cities.json')
    have = {pair_key(x["a"], x["b"], x["type"]): x for x in d.conns if x.get("src") != "ne"}      # the automatic rails are not part of the export
    auto = {pair_key(x["a"], x["b"], x["type"]) for x in d.conns if x.get("src") == "ne"}
    drop_cities = [d.by_id[x["id"] if isinstance(x, dict) else x] for x in e.get("deleted", []) if (x["id"] if isinstance(x, dict) else x) in d.by_id]
    drop_ids = {c["id"] for c in drop_cities}
    adds = [c for k, c in want.items() if k not in have and k not in auto and c["a"] not in drop_ids and c["b"] not in drop_ids]
    rems = [x for k, x in have.items() if k not in want and x["a"] not in drop_ids and x["b"] not in drop_ids]
    print("plan:")
    for c in drop_cities: print("  remove city      ", c["name"], "(and its connections)")
    for x in rems: print("  remove connection", label(d, x))
    for c in adds: print("  add connection   ", f'{d.by_id[c["a"]]["name"]} - {d.by_id[c["b"]]["name"]} ({c["type"]})')
    if not (drop_cities or rems or adds): print("  nothing to do - the data already matches the export"); return 0
    if not args.apply: print("\ndry run; add --apply to execute"); return 0
    for c in drop_cities: remove_city(d, c)
    for x in rems: remove_connection(d, x)
    problems = []
    for c in adds:
        ca, cb = d.by_id[c["a"]], d.by_id[c["b"]]
        item, r = add_connection(d, ca, cb, c["type"])
        if item is None: problems.append(f'{ca["name"]} - {cb["name"]} ({c["type"]}): {r.get("note")}'); continue
        print("added", describe(d, item))
    d.save()
    if drop_cities: refresh_art(d)
    refresh_rails(d)
    if problems:
        print("\nPROBLEMS (not added):"); [print(" -", p) for p in problems]; return 2
    return 0

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", default="public")
    sp = ap.add_subparsers(dest="cmd", required=True)
    sp.add_parser("validate"); sp.add_parser("report"); sp.add_parser("format")
    p = sp.add_parser("ne-routes"); p.add_argument("--apply", action="store_true")
    p = sp.add_parser("curves"); p.add_argument("--spacing", type=float)
    p = sp.add_parser("list"); p.add_argument("what", choices=["cities", "connections"]); p.add_argument("-v", action="store_true")
    p = sp.add_parser("city-add"); p.add_argument("name"); p.add_argument("--iso"); p.add_argument("--id", type=int); p.add_argument("--style")
    p = sp.add_parser("city-remove"); p.add_argument("names", nargs="+")
    p = sp.add_parser("city-style"); p.add_argument("name"); p.add_argument("style")
    p = sp.add_parser("conn-add"); p.add_argument("a"); p.add_argument("b"); p.add_argument("type"); p.add_argument("--replace", action="store_true"); p.add_argument("--offline", action="store_true")
    p = sp.add_parser("conn-remove"); p.add_argument("a"); p.add_argument("b"); p.add_argument("type", nargs="?")
    p = sp.add_parser("apply-export"); p.add_argument("file"); p.add_argument("--apply", action="store_true"); p.add_argument("--offline", action="store_true")
    args = ap.parse_args()
    global DATA; DATA = args.data_dir
    if getattr(args, "offline", False): os.environ["CONN_OFFLINE"] = "1"
    d = Data()
    code = {"validate": cmd_validate, "report": cmd_report, "list": cmd_list, "format": cmd_format, "curves": cmd_curves, "ne-routes": cmd_ne_routes, "city-add": cmd_city_add, "city-remove": cmd_city_remove,
            "city-style": cmd_city_style, "conn-add": cmd_conn_add, "conn-remove": cmd_conn_remove, "apply-export": cmd_apply_export}[args.cmd](d, args)
    sys.exit(code or 0)

if __name__ == "__main__": main()
