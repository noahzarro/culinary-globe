# Culinary Globe – project notes

Read this first when starting a new session. It records how the project works, where the data lives, the decisions made
with the owner, and the traps already hit. Check `git log` / `git status` for what changed since.

## What it is
A stylized 3D globe in the browser (three.js + Vite, fully static, meant for GitHub Pages). Terrain with height, land-cover
textures, scenery models (trees, sheep, camels ...), 240 hand-curated cities with 3D city models, and rail / road / ferry
connections between them. Goal of the final product: cities connected by train and ship, trains animated.

## The data is the ground truth (important)
The data files are hand-curated and **committed**; nothing regenerates them. Scripts exist only to *edit* them consistently.
| File | Content | Format |
|---|---|---|
| `public/cities.json` | the 240 cities | JSON array, one city per line, sorted by population |
| `public/connections.json` | all connections **with their route polylines** | `{"version":1,"connections":[ ...one per line... ]}` |
| `public/connections-list.json` | **derived mirror** of `connections.json` without any geodata (a, b, names, type, status, km, note, src, ferry mode), one connection per line, for other services to fetch; rewritten by every `Data.save()` (so by `data_tool.py`, the editor and its commit), checked by `validate` | `data_tool.save_connection_list` |
| `public/ferry-grids.json` | ferry search squares (route inspector only) | one ferry per line, key `"idA-idB"` |
| `public/tiles_rail.*`, `tiles_road.*`, `tiles_ferry.*` (`.json` + `.bin.gz`) | **derived**: distance-field tiles of all rails / roads / ferry routes for the terrain shader (see "Tracks" below), 3.8 MB gz together | made by `scripts/track_tiles.py` |
| `public/buildings.json` | **derived**: building layout of every city (`[kind,variant,x,z,rot]` in model units, one city per line) | made by `scripts/city_layout.py` |
| `public/landcover_cities.png` | **derived**: copy of `landcover.png` with class 10 (`city`) painted around every building | made by `scripts/city_ground.py` |
| `public/height.png`, `landcover.png`, `tex/*.jpg` | terrain, land-cover class map, textures (one-time products of `scripts/elevation.py`, `landcover.py`, `textures.py`) | images |

**City** `{id, name, country, iso, lon, lat, pop, cap, style}`: `id` is the Natural Earth `ne_id`; everything refers to cities by it. `style` is the 3D
model (skyscraper, western, oriental, asian, basic).
**Connection** `{a, b, type: rail|road|ferry, status: ok|warn|failed, note, km, pts: [[lon,lat]...]}` (`pts` = the fine route from the routing servers); rail adds `gaps` (index pairs bridged by straight lines)
and `curve` (the smooth coarse path, see "Rails"); the automatic rails have `"src":"ne"` (`src` says where the geometry of a rail / road came from, see `scripts/geo_sources.py`);
ferry adds `mode` (default variant) and `variants: {city, port}` each with `status/note/km/pts/method` (`port` also has `access` = city->port roads).
Currently 358 connections: 318 rail (7 hand-made + 311 automatic Natural Earth rails, marked `"src":"ne"`, formerly `rails.json`), 20 road, 20 ferry (Bogota–Panama City was dropped on purpose: Darién gap).

Not versioned (`data/` is git-ignored; all of it can be re-downloaded or recomputed and is not ground truth): raw downloads (`ne_*.geojson`,
Terrarium tiles, `height.npy`) and `data/conn_cache/` (routing answers of the OSRM / OpenRailRouting servers, 24 MB). The cache only matters when a
connection is **added or recomputed**; with it, adding is offline and instant, without it the public servers are asked again.

## Editing the data – `scripts/data_tool.py` (instructions for humans and agents)
Run from the repo root: `.venv/bin/python scripts/data_tool.py <command>` (see the file header for all options).
| Command | What |
|---|---|
| `validate` | integrity check (ids, duplicates, routes start/end at their cities, grids, rails). Exit 1 on errors. Run after every change. |
| `report` | list every connection that is not clean (the problem report to give the owner) |
| `list cities` / `list connections [-v]` | print the data |
| `city-add NAME [--iso XX] [--id N] [--style S]` | add a city from Natural Earth places; style defaults to the rules in `scripts/city_styles.py` |
| `city-remove NAME...` | remove cities and everything attached (connections, grids, auto rail routes) |
| `city-style NAME STYLE` | change the 3D model of a city |
| `conn-add A B rail\|road\|ferry [--replace] [--offline]` | compute the route and add it. Prints status and problems; exit 2 if no route was found (nothing changes) |
| `conn-remove A B [TYPE]` | remove connection(s) between two cities |
| `format` | rewrite the files in the canonical one-entry-per-line format (idempotent) |
City arguments: name (case/accent-insensitive, `zurich` finds Zürich), `Name@ISO` to disambiguate, or the numeric id.
`--data-dir DIR` (before the command) works on a copy, e.g. to experiment: `cp -r public /tmp/pub`, then `--data-dir /tmp/pub`.

Typical workflow with the owner: they edit in the **map editor** (`/?mode=edit`, see below), which uses the same functions as this tool and writes the data back with its Commit button; by hand use the commands above.
Adding by hand: `conn-add Lisbon Madrid rail`. New rail/road pairs need network access once; ferries are computed locally. Routes are deterministic:
removing a connection and adding it again gives an identical entry (tested), so `--replace` is safe for recomputing one connection.
After adding a city, give it connections with `conn-add` (the editor's "Add connection").
Cities were originally chosen by: per country `max(1, round(population/20M))` largest, capital always, same-country cities >= 400 km apart, states < 1M ignored;
Zürich, Istanbul, Munich, Sydney forced in. Keep this in mind when adding, but the data - not the rules - decides.

## Cities = single buildings (`city_layout.py` -> `city_ground.py` -> `src/cityModels.js`)
A city is no longer one model: every building is its own instance, placed at its own terrain height (mean of 5 samples) with its base sunk
`SKIRT` below ground, so it touches the terrain on slopes. Order matters: **1. layout** (`scripts/city_layout.py`, seeded with the city id, so
identical on every run/reload; landmark per style in the centre, the rest scattered by circle packing, never in the sea = water class or
elevation < 0), **2. ground** (`scripts/city_ground.py` paints class 10 around every building into `landcover_cities.png`; `landcover.png` stays
the original and is still what the ferry router reads), **3.** the renderer loads both. Houses are tried inside radius `R0` = 0.5 model units
first and the radius grows to `R1` = 0.75 when the sea is in the way (coastal towns stay as big as inland ones); a landmark in the sea moves the
whole town to the nearest land. `data_tool.py` `city-add/city-remove/city-style/apply-export` rebuild both files; run the two scripts by hand
after changing `KINDS/PLAN` in `city_layout.py`. `KINDS` (kind -> variants, radius) must match `BUILDINGS` in `cityModels.js`. The model gallery
(`/models.html`) shows every kind/variant. Roads and plazas of the old single models are gone (flat slabs do not follow terrain).
Ground resolution is the class map (about 10 km/pixel, a house is 2 px): the ground is a soft blob around the buildings, not exact.

## Tracks: rails, roads, ferries (`conn_curve.py` -> `track_tiles.py` -> shader in `main.js`; vehicles in `rails.js`, `roads.js`, `ferries.js`)
Every rail **and road** connection has its fine route `pts` and a coarse smooth `curve`: a chain of cubic Beziers in lon/lat, `[P0,C1,C2,P1,C1,C2,P2,...]` (3n+1 points,
C1-continuous, starts/ends exactly at the cities). It is made in `scripts/conn_curve.py` by (1) sampling the fine route at equal distances (`SPACING_KM` = 33 km, so
Paris-Zürich gets about 15 points; Istanbul-Ankara 17 pieces), (2) two light smoothing passes over those points (ends fixed), (3) a Catmull-Rom spline through them,
written as Beziers. Spurs and zig-zags smaller than the spacing vanish; the curve stays about 3-6 km (max ~25 km) from the fine route, `validate` warns above 30 km.
The automatic rails' `pts` are traced by `scripts/ne_rails.py` (`data_tool.py ne-routes [--apply]`) along the **raw** Natural Earth lines
(`data/ne_10m_railroads.geojson`, all 1.4 M original vertices kept; the first version used a graph snapped to a 2 km grid, which made the routes jagged):
shortest path from city to city through the raw lines (line ends joined within 2.5 km), thinned to 0.25 km. (An earlier Schneider fit of the
curve was also too edgy and was dropped.) `data_tool.py conn-add ... rail|road` fits it automatically;
`data_tool.py curves [--spacing KM]` refits all rails and roads and rebuilds the tiles (every add / remove rebuilds the tiles). The old `rails.json` was merged into `connections.json` (as `src: "ne"` rails) and
deleted; 
The tracks are **part of the terrain texture**, as analytic distance fields (`scripts/track_tiles.py`, one atlas per kind): equirectangular grid of 16384 x 8192 px (2.4 km/px), cut into
32 px tiles, **only tiles within 16 km of a track are stored** (about 3900 tiles in one 4080 x 1122 RGBA atlas with a 1 px border, no mipmaps, bilinear). Per texel:
R = distance to the nearest track centre line (unsigned! a sign flips between neighbouring tracks and draws false hairlines), G/B = cos/sin of the sleeper phase.
`loadTrackTiles(kind)` in `main.js` builds the atlas + a 512x256 lookup texture; the terrain shader rebuilds the rails (ballast bed, sleepers, two rails), roads (gravel shoulder, asphalt, dashed centre line) and ferry routes (white foam dashes, only on the sea) from distance and
phase (`band()` = exact pixel coverage of a strip), so edges are crisp at the closest zoom and still anti-aliased far away; blended over the ground before the
hillshade. Dimensions are in `tiles_<kind>.json` (`KINDS` in `track_tiles.py`). Rails are drawn over roads over ground, ferry dashes last (and masked to the sea). Off in the tool modes (`uTrackOn`). Ferries are **not smoothed**: their default-variant polyline is used as is (`conn_curve.polyline_chain`), and the city->port access roads of port-mode ferries are drawn as roads. Rails and roads are a blocking zone for scenery (`blockers` in `createDecor`, half width 11.5 / 9.5 km): `decor.js` samples the curves (`src/curve.js`, shared with `rails.js`) into a lon/lat grid and drops every tree/rock/grass/herd whose model comes within the bed half-width (11.5 km) plus its own radius of a track (roaming sheep/camels may still cross). Vehicles follow the same chains (`src/curve.js` = Bezier maths of `conn_curve.sample`, `src/track.js` = placing/ping-pong): `rails.js` trains (one on every 4th rail connection, `TRAIN_EVERY`), `roads.js` beat-up buses (faded paint, rust, cracked window, hanging bumper, crooked luggage on the roof, dents, rocking; about one per 500 km of road), `ferries.js` ferries (one per 400 km of route, rolling and pitching).

## Where connection geometry comes from (`scripts/conn_*.py`, used by data_tool)
* **Road** `conn_road.py`: OSRM public demo (`router.project-osrm.org`), driving profile, ferry-free first, ferry as flagged fallback.
* **Rail** `conn_rail.py`: OpenRailRouting public demo (`routing.openrailrouting.org`, profile `all_tracks`, OpenStreetMap data). City centers often snap to
  disconnected track, so start/end are moved in rings (`conn_common.candidates`); `STATION` holds station coordinates (Istanbul, Ankara); `VIA` holds manual
  hints for broken lines (Tehran–Karachi via Zahedan/Quetta, Pyongyang–Seoul with a forced DMZ gap). Add entries there when a new rail pair fails.
* **Ferry** `conn_ferry.py`: no API. Sea mask = the land-cover image. Straight line; else a square box around both cities split into 256x256 cells, shortest path
  through water cells, line-of-sight straightening, Catmull-Rom/Bezier curve; curve touches land -> refine to 512x512; no path -> enlarge box (x1.3, 2, 3.2, 5).
  Two variants are computed: **city** (land inside a square of `EXEMPT_KM` = 20 km side around each city is ignored) and **port** (start at the nearest sea pixel + access road).
  Default `auto` = city, port where city fails. All water counts as sea (`MIN_SEA=1`, 8-connected) so straits like Malacca stay open.
* Public servers are fair-use; everything is cached in `data/conn_cache`. Overpass was at capacity and is not used.

## Legacy generators – do not run
`scripts/legacy/` holds the one-time scripts that built the data (`cities.py`, `rails.py`, `connections.py`, the abandoned `osm_*.py`) and the export they used
(`connections-export.json`). They are kept as documentation of how the data came to be. They **refuse to run** without `--force-regenerate` because they would
overwrite the curated data (`git checkout public/` restores it). The terrain scripts `elevation.py`, `landcover.py`, `textures.py` are likewise one-time; their outputs are committed.

## Run it
```
export PATH="$HOME/.nvm/versions/node/v24.21.0/bin:$PATH"   # npx is not on the agent shell's PATH by default
npm run dev            # http://localhost:5173/        (npm install first if node_modules is missing)
npx vite build         # -> dist/ ;  npx vite preview --port 4173  serves the build
```
Python: system python3 has **no pip/venv**. The env is `.venv` (created with `virtualenv .venv`; numpy pillow scipy; shapely is installed but unused).
Recreate: `virtualenv .venv && .venv/bin/pip install numpy pillow scipy`. **Run all scripts from the repo root** (relative paths).
Never `pkill -f <pattern>` (it kills your own shell); stop servers with `kill $(lsof -ti :4173)`.

## URL modes and debug parameters
| URL | What |
|---|---|
| `/` | normal view: globe, scenery, city buildings, rails in the terrain texture + animated trains (from the rail connections of `connections.json`) |
| `/?mode=edit` (dev server only) | the **map editor**: the normal 3D map + one edit panel (remove city / remove connection / add connection / add city), see "Map editor" |
| `/models.html` (dev server) | gallery of the 5 city models; `?el=30&az=0` camera |
| any | `?z=1.35&lon=12&lat=47` camera; `&free=1` removes the zoom clamp (to look at the glow) |

## Map editor (`/?mode=edit`, dev server only: `npm run dev`)
`npm run dev` (vite) also starts `scripts/edit_server.py` (port 5174, `/api` is proxied; needs `.venv`). The editor is the normal 3D map plus one panel
(`src/editor.js`) with four tools: **remove city** (click), **remove connection** (click a route, or a city to list its connections; type filter),
**add connection** (click two cities, type rail/road/ferry, geometry source), **add city** (search box). Every change is POSTed to the server as a **job** (queue + one worker thread, `/api/change` returns at once; the panel's *Processing* list polls `/api/state`: steps such as
looking up the route / laying out buildings / painting ground / rendering rail|road|ferry tiles, with a progress bar where the progress is known; failures stay listed until dismissed;
finished jobs reload the map when the queue is empty; undo / discard / commit wait for the queue). The worker applies it to a copy (`data/staging_work`) of the
**staging copy** of the data (`data/staging`, git-ignored; the static terrain files are symlinked): routes are looked up, `buildings.json` / city ground / track
tiles are rebuilt (tiles incrementally: only tiles near the changed tracks, `track_tiles.build(prev_conns=...)`), the change is added to the **change list** and the
page reloads with the staging data (`src/dataBase.js`: `DATA` = `/api/data/` in the editor) at the same view (sessionStorage `cg-view`). **Undo last** restores
the snapshot of the step before (`data/staging_history`), **Discard all** resets the staging copy, **Commit to repo** copies the staging data files into `public/`
(it does not run git: review and commit them yourself). Closing the page keeps pending changes (the journal is `data/staging/changes.json`).
*Geometry sources* (`scripts/geo_sources.py`, a registry `SOURCES[type][name]`, first = default; the editor's drop-down is filled from it, the choice is stored in the
connection as `src`; `data_tool.py conn-add --source S` too): rail = `openrail` (OpenRailRouting on OSM, online) or `naturalearth` (raw Natural Earth lines, offline, coarse);
the `naturalearth` rail source also takes waypoints (`data_tool.py conn-add A B rail --source naturalearth --via "lat,lon;lat,lon;gap;lat,lon"`: the track passes them in order, `gap` = a straight bridge without track, e.g. the Strait of Messina; used for Novosibirsk-Vladivostok over the Trans-Siberian line and Rome-Palermo); road = `osrm` or `valhalla` (both OSM, online); ferry has none (sea mask). Candidates to add: GraphHopper / OpenRouteService (free key), a self-hosted OSRM, GPX/GeoJSON upload.
*City search* (`/api/search?q=`, no AI): first the local Natural Earth populated places (the dataset the cities came from, with population and capital flag), then
Nominatim (OpenStreetMap geocoder, free, no key, max 1 request/s, shows population when OSM has it; ids = 10^10 + OSM id). The default building style comes from
`city_styles.style_of`; name, country, population, style and capital flag are editable before adding. API: `scripts/edit_server.py` docstring.

## Source map (`src/`)
`main.js` scene, terrain material (class texture + texture array + hillshade shader), atmosphere glow quad, stars, lighting, edit-mode hook.
`globeControls.js` fixed-orientation (lon/lat) controls, +/-80 deg visible latitude limit that depends on zoom.
`decor.js` scenery scatter (seeded), roaming sheep/camels, `heightAt()` = rendered-mesh height (triangle interpolation; used by everything that stands on the terrain), keeps clear of cities.
`models.js` low-poly scenery models + the `part/build` helpers. `cityModels.js` the building models per style + `createCityModels` (places `buildings.json`).
`labels.js` city name labels of the normal view (HTML overlay above each city, hidden on the far side, thinned by population so none overlap, every name in the same bold style; `pick()` / `screenOf()` are used by the editor). `rails.js` animated trains on the smooth rail curves (the track itself is texture). `cities.js` select tool. `network.js` network tool. `routes.js` inspector. `modelsDebug.js` + `models.html` model gallery.
Shared constant: vertical exaggeration `0.000016` is in the terrain vertex shader (`main.js`) **and** `EXAG` in `decor.js`; keep equal.
Mesh segments `SEG_W/SEG_H` (512x256) are shared between `main.js` and `decor.js` so models sit on the rendered surface.

## Decisions made with the owner (keep)
* Terrain is **unlit** with a strong hillshade; models use a soft Lambert light. Do not add scene lighting to the terrain.
* Scenery: pine/broadleaf/palm trees, grass, bushes, boulders (shrub + mountain rock), sheep, a *very few* camels. **No** ships, mountain peaks, snow meshes,
  tumbleweed, windmills, cacti, other desert meshes. Sheep/camels roam, avoid water, follow terrain height, animate at every visible zoom.
* Zoom: farthest zoom is `SHOW_BELOW - 0.01` (1.64) in the normal view so the scenery is always visible; tool modes allow 4. Closest 1.05.
* Style: stylized/low-poly; textures from freestylized.com; terrain exaggeration was cut to one third once and is final.
* City models: 5 styles by country with overrides (`scripts/city_styles.py` = defaults for new cities; the stored style wins). Scenery keeps a clear disc around each city.
* Ferries: the owner liked the 256x256 grid approach; city/port auto mode is "almost perfect". The owner wants problems reported at the end of every data change.

## Known problems (`data_tool.py report` shows the current list)
* Rail: Pyongyang–Seoul has a 32 km gap (DMZ, bridged); Istanbul–Ankara starts 13 km from the city; Hanoi/HCMC–Da Nang, Tehran–Karachi, Phoenix–Dallas moved start/end 2–7 km.
* Road: Dhaka–Naypyidaw only reachable with a ferry on the road network (1.9x detour); Chiang Mai–Naypyidaw 2.1x detour.
* Ferry: city mode fails for 6 (Shanghai–Taipei, Shanghai–Fukuoka, Singapore–Medan, Da Nang–Manila, Davao–Manila, Port-of-Spain–Belém) -> auto uses port mode;
  several ports are 60-120 km from their city; some curves touch land and fall back to a polyline (Colombo–Chennai, Makassar–Davao, Port-of-Spain–Caracas, Kingston–Miami ...).
* Performance not tested on a phone (about 74k scenery instances, 512x256 mesh, per-frame sheep animation on the CPU).
* Rail curves cut corners of the fine route (spacing 33 km). Where several routes share a corridor their tracks merge (nearest curve wins).

## Legal / attribution before publishing
FreeStylized textures: custom CC0 but redistributing the texture files themselves is prohibited; `public/tex/` (resized copies) is committed -> check before a public repo.
OpenStreetMap geometry (roads, rails): ODbL, needs an attribution line. Natural Earth: public domain. NASA GIBS/MODIS and AWS Terrarium: attribute.
OSRM and OpenRailRouting demo servers are fair-use only.

## Testing without a GPU: `dev-tools/shot.mjs`
Headless Chrome screenshot with software WebGL; waits until the app is loaded; can click things via `--eval`. See the header of the file.
```
npx vite build && (npx vite preview --port 4173 &)
node dev-tools/shot.mjs 'http://localhost:4173/?z=1.35&lon=12&lat=47' /tmp/europe.png
```
Editor: `npx vite --port 5173` then `shot.mjs 'http://localhost:5173/?mode=edit' out.png --wait '#ed-panel' --eval "(async()=>{...})()"` (the editor panel is `#ed-panel`; buttons have `data-tool`, search box `#ed-q`; synthetic pointer events on the canvas fail because of `setPointerCapture`, test picking by calling `labels.pick`). Plain headless screenshots without this helper often fire before the data is loaded.

## Possible next steps (not agreed, just candidates)
Render `connections.json` in the normal view (rails are done; roads, ships on ferry routes still to do), 
clickable 3D cities with info; deeper zoom with tiling/LOD; mobile performance pass; GitHub Pages deploy (`base: './'` is already set) with the legal items above;
remove leftovers (`data/osm`, `data/ne_10m_land.geojson`, shapely).
