"""Build public/connections.json (+ public/ferry-grids.json): detailed polylines for every rail / road / ferry
connection of the export (default: connections (1).json) and a problem report in data/connections_report.md.
Routing answers come from the cache (data/conn_cache); CONN_OFFLINE=1 forbids any network request.

  connections.py                    everything
  connections.py --only Sydney,...  only connections that touch these cities (plus any not yet in the output);
                                    the rest of the existing output is kept as it is"""

import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # the helper modules live in scripts/
if "--force-regenerate" not in sys.argv:
    sys.exit("LEGACY GENERATOR - not needed any more. public/cities.json and public/connections.json are the hand-curated ground truth\n"
             "and this script would overwrite them. To add/remove cities or connections use scripts/data_tool.py (see NOTES.md).\n"
             "Run with --force-regenerate only if you really want to rebuild from scratch (git checkout restores the data).")
sys.argv.remove("--force-regenerate")

import json, sys, os
import conn_common
from conn_common import *
import conn_rail, conn_road, conn_ferry

KEYS = ("status", "note", "km", "pts", "gaps", "access", "method")
OUT, GRIDS = "public/connections.json", "public/ferry-grids.json"

def item_from(c, r, grids):
    item = {"a": c["a"], "b": c["b"], "type": c["type"], "status": r["status"]}
    for k in KEYS[1:]:
        if r.get(k): item[k] = r[k]
    if c["type"] == "ferry":                       # both ferry modes; the grids go to their own file
        v = r["variants"]
        grids[f'{c["a"]}-{c["b"]}'] = {m: v[m].pop("grid") for m in v if v[m].get("grid")}
        item["mode"] = r["mode"]
        item["variants"] = {m: {k: v[m][k] for k in KEYS if v[m].get(k)} for m in v}
    return item

def report(cities, out):
    nm = lambda c: f'{cities[c["a"]]["name"]} - {cities[c["b"]]["name"]}'
    n = {t: [x for x in out if x["type"] == t] for t in ("rail", "road", "ferry")}
    rows = []
    for x in out:
        note = x.get("note", "")
        bad = x["status"] != "ok"
        if x["type"] == "ferry":
            v = x["variants"]; bad = bad or any(m["status"] != "ok" for m in v.values())
            note = f'default mode: {x["mode"]}. ' + " | ".join(f'{m}: {v[m]["status"]}' + (f' ({v[m]["note"]})' if v[m].get("note") else "") for m in v)
        if bad: rows.append((x["status"] if x["status"] != "ok" else "warn", x["type"], nm(x), x.get("km"), note))
    cnt = lambda t, s: sum(1 for x in n[t] if x["status"] == s)
    lines = ["# Connection report", "", f"{len(out)} connections: " + ", ".join(f"{t} {cnt(t, 'ok')}/{len(n[t])} clean, {cnt(t, 'warn')} with warnings, {cnt(t, 'failed')} failed" for t in n), ""]
    for status, title in (("failed", "Failed (no geometry)"), ("warn", "Warnings")):
        r = [p for p in rows if p[0] == status]
        if r: lines += [f"## {title}", ""] + [f"- **{t}** {name_}" + (f" ({km} km)" if km else "") + f": {note}" for _, t, name_, km, note in sorted(r, key=lambda r: (r[1], r[2]))] + [""]
    open("data/connections_report.md", "w", encoding="utf-8").write("\n".join(lines))
    return lines

def main():
    argv, args, only_names = sys.argv[1:], [], None
    i = 0
    while i < len(argv):
        if argv[i] == "--only": only_names = argv[i + 1].split(","); i += 2
        elif argv[i].startswith("--only="): only_names = argv[i].split("=", 1)[1].split(","); i += 1
        else: args.append(argv[i]); i += 1
    cities, conns = load_inputs(*args[:1])
    old, grids = {}, {}
    if only_names and os.path.exists(OUT):
        old = {(x["a"], x["b"], x["type"]): x for x in json.load(open(OUT))["connections"]}
        grids = json.load(open(GRIDS)) if os.path.exists(GRIDS) else {}
    only_ids = {c["id"] for c in cities.values() if c["name"] in (only_names or [])}
    todo = [c for c in conns if not only_names or c["a"] in only_ids or c["b"] in only_ids or (c["a"], c["b"], c["type"]) not in old]
    print(f"computing {len(todo)} of {len(conns)} connections")
    results = {}
    for mod in (conn_road, conn_rail, conn_ferry):
        results.update(mod.run(cities, todo))
    redo = {(c["a"], c["b"], c["type"]) for c in todo}
    out = []
    for c in conns:
        key = (c["a"], c["b"], c["type"])
        out.append(item_from(c, results[(c["a"], c["b"])], grids) if key in redo else old[key])
    live = {f'{c["a"]}-{c["b"]}' for c in conns}
    grids = {k: v for k, v in grids.items() if k in live}              # drop the grids of connections that no longer exist
    os.makedirs("public", exist_ok=True)
    json.dump({"version": 1, "connections": out}, open(OUT, "w"), separators=(",", ":"))
    json.dump(grids, open(GRIDS, "w"), separators=(",", ":"))
    lines = report(cities, out)
    print("\n" + "\n".join(lines))
    print(OUT + ":", os.path.getsize(OUT), "bytes")
    print(f"{len(conn_common.MISSES)} requests would have been needed" if conn_common.MISSES else "no network requests needed")

main()
