"""Pick the starting city selection from Natural Earth and write public/cities.json.
Rule: per sovereign state, n = max(1, round(population / 20M)) of its largest cities (pop_max)."""

import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))      # the helper modules live in scripts/
if "--force-regenerate" not in sys.argv:
    sys.exit("LEGACY GENERATOR - not needed any more. public/cities.json and public/connections.json are the hand-curated ground truth\n"
             "and this script would overwrite them. To add/remove cities or connections use scripts/data_tool.py (see NOTES.md).\n"
             "Run with --force-regenerate only if you really want to rebuild from scratch (git checkout restores the data).")
sys.argv.remove("--force-regenerate")

import json, os, urllib.request

BASE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/"
PER = 20_000_000
MICRO = 1_000_000      # sovereign states below this population are ignored
MIN_KM = 400           # min distance between selected cities of the same country
FORCED = {"Zürich": None, "Zurich": None, "Istanbul": None, "Munich": None, "München": None, "Sydney": "AU"}   # always included (name -> ISO country, None = any)
REMOVE = {"Bern", "Bratislava", "Pristina", "Skopje", "Stuttgart",     # never included
          "Haikou", "Nicosia", "Dublin", "Tripoli", "Amman", "Damascus", "Port-au-Prince", "Padang", "Palembang",
          "Canberra"}   # Sydney is used instead

def fetch(name):
    path = f"data/{name}.geojson"
    if not os.path.exists(path):
        os.makedirs("data", exist_ok=True)
        open(path, "wb").write(urllib.request.urlopen(BASE + name + ".geojson", timeout=300).read())
    return json.load(open(path, encoding="utf-8"))["features"]

pop, sov_of, main_adm, main_pop = {}, {}, {}, {}
for f in fetch("ne_10m_admin_0_countries"):
    p = f["properties"]
    sov_of[p["ADM0_A3"]] = p["SOVEREIGNT"]
    if (p["POP_EST"] or 0) >= main_pop.get(p["SOVEREIGNT"], -1):
        main_pop[p["SOVEREIGNT"]] = p["POP_EST"] or 0; main_adm[p["SOVEREIGNT"]] = p["ADM0_A3"]
    pop[p["SOVEREIGNT"]] = pop.get(p["SOVEREIGNT"], 0) + (p["POP_EST"] or 0)

by = {}
for f in fetch("ne_10m_populated_places_simple"):
    p = f["properties"]
    by.setdefault(sov_of.get(p["adm0_a3"], p["sov0name"]), []).append(p)

import math
def km(a, b):
    la1, la2 = math.radians(a["latitude"]), math.radians(b["latitude"])
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(math.radians(b["longitude"] - a["longitude"]) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))

out = []
for sov, places in by.items():
    if pop.get(sov, 0) < MICRO: continue
    places = sorted(places, key=lambda p: -(p["pop_max"] or 0))
    n = max(1, round(pop[sov] / PER))
    # 1. population rule
    chosen, seen = [], set()
    for p in places:
        if p["nameascii"] in seen: continue
        seen.add(p["nameascii"]); chosen.append(p)
        if len(chosen) >= n: break
    # 2. forced: the capital of the sovereign's main territory, and Zurich
    forced = [p for p in places if (p["adm0cap"] == 1 and p["adm0_a3"] == main_adm.get(sov)) or any(k in FORCED and FORCED[k] in (None, p["iso_a2"]) for k in (p["name"], p["nameascii"]))]
    forced = list({p["ne_id"]: p for p in forced}.values())
    ids = {p["ne_id"] for p in forced}
    # 3. distance filter: forced first, then by population; same-country cities must be >= MIN_KM apart
    kept = list(forced)
    for p in chosen:
        if p["ne_id"] not in ids and all(km(p, q) >= MIN_KM for q in kept):
            kept.append(p)
    kept = [p for p in kept if p["nameascii"] not in REMOVE and p["name"] not in REMOVE]
    for p in kept:
        out.append({"id": p["ne_id"], "name": p["name"], "country": p["sov0name"], "iso": p["iso_a2"],
                    "lon": round(p["longitude"], 3), "lat": round(p["latitude"], 3), "pop": p["pop_max"], "cap": p["adm0cap"] == 1})

out.sort(key=lambda c: -c["pop"])
from city_styles import assign      # which 3D city model fits each city
assign(out)
os.makedirs("public", exist_ok=True)
json.dump(out, open("public/cities.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(len(out), "cities,", len(by), "countries;", os.path.getsize("public/cities.json"), "bytes")
print([c["name"] for c in out[:15]])

