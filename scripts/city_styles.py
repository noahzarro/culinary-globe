"""Default 3D city model style for NEW cities (used by data_tool.py city-add). The stored style in public/cities.json is the ground truth.
Styles: skyscraper (modern skyline), western (old town with a church), oriental (old town with a mosque),
        asian (traditional East / South-East Asian town with a pagoda), basic (simple houses).
Rule: country default by ISO code, then MODERN_SKYLINES, then per-city OVERRIDES (edit these to adjust)."""
import json, sys
from collections import Counter, defaultdict

def isos(s): return dict.fromkeys(s.split())

COUNTRY = {
    # Europe, Russia, Caucasus: old towns with churches
    **{k: "western" for k in isos("AL AM AT BE BG BY CH CZ DE DK EE ES FI FR GB GE GR HR HU IT LT LV MD NL NO PL PT RO RS RU SE SI UA")},
    # North America, Latin America (colonial towns with churches)
    **{k: "western" for k in isos("CA US AR BO CL CO CU DO EC GT HN MX PE PY SV UY VE BR")},
    # a few African cities with a church-town character
    **{k: "western" for k in isos("ER NA")},
    # Middle East, North Africa, Sahel, Central & South Asia (Muslim world): mosque towns
    **{k: "oriental" for k in isos("AE AF AZ BA BD DZ EG IQ IR IL KW LB MA MR ML NE OM PK QA SA SD SN SO TD TJ TM TN TR UZ YE BH IN") },
    "-99": "oriental",                                                  # Somaliland
    # East & South-East Asia: pagoda towns
    **{k: "asian" for k in isos("CN JP KP KR VN TH KH LA MM NP")},
}

MODERN_SKYLINES = {
    "Tokyo", "Ōsaka", "Seoul", "Taipei", "Shanghai", "Guangzhou", "Wuhan", "Chongqing", "Qingdao",
    "Singapore", "Kuala Lumpur", "Bangkok", "Jakarta", "Manila", "Ho Chi Minh City", "Mumbai",
    "Sydney", "São Paulo", "Belo Horizonte", "Mexico City", "Monterrey", "Panama City", "Caracas", "Santiago", "Buenos Aires",
    "Los Angeles", "Chicago", "Miami", "Dallas", "Atlanta", "San Francisco", "Seattle", "Minneapolis",
    "London", "Warsaw", "Milan", "Riyadh", "Kuwait City", "Doha", "Abu Dhabi", "Manama", "Nur-Sultan",
    "Luanda", "Lagos", "Abidjan", "Nairobi",
}

OVERRIDES = {
    # western -> basic (modern / plain, no old-town character)
    "Minsk": "basic", "Chișinău": "basic", "Samara": "basic", "Yekaterinburg": "basic", "Novosibirsk": "basic", "Omsk": "basic",
    "Kharkiv": "basic", "Brasília": "basic", "Phoenix": "basic", "Tijuana": "basic", "San José": "basic", "Managua": "basic",
    "Tirana": "basic",
    # oriental exceptions
    "Sarajevo": "oriental", "Jerusalem": "oriental",
    "Jeddah": "oriental", "Hyderabad": "oriental",
    # India: Mumbai skyscraper; temples in the south and east
    "Chennai": "asian", "Coimbatore": "asian", "Guwahati": "asian", "Kolkata": "western",
    "Vishakhapatnam": "basic", "Hubballi": "basic",
    # China
    "Ürümqi": "oriental", "Harbin": "western",
    # other asia
    "Ulaanbaatar": "basic", "Colombo": "basic", "Almaty": "basic", "Bishkek": "basic",
    "Medan": "oriental", "Surabaya": "basic", "Makassar": "basic", "Davao": "basic",
    # Africa
    "Cape Town": "western", "Yamoussoukro": "western", "Windhoek": "western", "Mombasa": "oriental",
    "Pretoria": "basic", "Bloemfontein": "basic", "Conakry": "basic", "Bissau": "basic", "Banjul": "basic",
    "Ouagadougou": "basic",
}

def style_of(c):
    if c["name"] in OVERRIDES: return OVERRIDES[c["name"]]
    if c["name"] in MODERN_SKYLINES: return "skyscraper"
    return COUNTRY.get(c["iso"], "basic")

def assign(cities):
    for c in cities: c["style"] = style_of(c)
    return cities

if __name__ == "__main__":
    # The style stored in public/cities.json is the ground truth (change one with `data_tool.py city-style`).
    # These rules only give the DEFAULT for newly added cities. Run this to see where the stored data differs from the rules;
    # `--apply` overwrites the stored styles with the rules (this undoes manual choices!).
    path = "public/cities.json"
    cities = json.load(open(path, encoding="utf-8"))
    diff = [(c["name"], c["style"], style_of(c)) for c in cities if c["style"] != style_of(c)]
    print(dict(Counter(c["style"] for c in cities)))
    print(f"{len(diff)} cities differ from the rules:", ", ".join(f"{n} ({a} -> rule {b})" for n, a, b in diff) or "-")
    if "--apply" in sys.argv:
        for c in cities: c["style"] = style_of(c)
        open(path, "w", encoding="utf-8", newline="\n").write("[\n" + ",\n".join(json.dumps(c, ensure_ascii=False, separators=(",", ":")) for c in cities) + "\n]\n")
        print("applied")
