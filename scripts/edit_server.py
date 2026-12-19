#!/usr/bin/env python3
"""Backend of the map editor (http://localhost:5173/?mode=edit, started automatically by `npm run dev`).

The editor is the normal 3D map plus an edit panel. Every change (remove city / remove connection / add connection / add city) is applied
here to a STAGING copy of the data (data/staging, git-ignored): routes are looked up, building layouts, city ground and track textures are
rebuilt, and the page then shows the staging data (GET /api/data/<file>). Nothing in the repo changes until the editor's Commit button
(POST /api/commit) copies the staging files into public/. Every change can be undone one step at a time (snapshots in data/staging_history).

  GET  /api/data/<file>   staging data (cities.json, connections.json, buildings.json, landcover_cities.png, tiles_*.json / .bin.gz, ...)
  GET  /api/state         {changes: [...], sources: {rail: [...], road: [...]}, styles: [...]}
  GET  /api/search?q=     city name search: local Natural Earth places first, then Nominatim (OpenStreetMap geocoder, no key, no AI)
  POST /api/change        {op: remove_city|remove_connection|add_connection|add_city, ...}
  POST /api/undo | /api/discard | /api/commit
Run by hand:  .venv/bin/python scripts/edit_server.py [--port 5174]
"""
import contextlib, copy, io, json, mimetypes, os, queue, shutil, sys, threading, time, traceback, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.chdir(os.path.dirname(HERE))                         # the scripts expect the repo root as working directory
import data_tool as dt

PUBLIC, STAGING, HIST, WORK = "public", "data/staging", "data/staging_history", "data/staging_work"
DATA_FILES = ["cities.json", "connections.json", "connections-list.json", "buildings.json", "ferry-grids.json", "landcover_cities.png"] + [f"tiles_{k}.{e}" for k in ("rail", "road", "ferry") for e in ("json", "bin.gz")]
STATIC_FILES = ["landcover.png", "height.png"]          # terrain inputs of the scripts, linked into the staging folder
UA = {"User-Agent": "culinary-globe-editor/0.1 (personal project)"}


# ---------------------------------------------------------------- staging
# STAGING = the last consistent state (what the page shows). A job works on WORK (a copy) and swaps the files into STAGING when it is done,
# so the page can be loaded at any time while jobs run.
def journal_path(): return os.path.join(STAGING, "changes.json")
def journal(): return json.load(open(journal_path())) if os.path.exists(journal_path()) else []
def save_journal(j): json.dump(j, open(journal_path(), "w"), indent=1)

def reset():
    shutil.rmtree(STAGING, ignore_errors=True); shutil.rmtree(HIST, ignore_errors=True)
    os.makedirs(STAGING); os.makedirs(HIST)
    for f in DATA_FILES:
        if os.path.exists(os.path.join(PUBLIC, f)): shutil.copy(os.path.join(PUBLIC, f), os.path.join(STAGING, f))
    for f in STATIC_FILES: os.symlink(os.path.abspath(os.path.join(PUBLIC, f)), os.path.join(STAGING, f))
    save_journal([])

def ensure():
    if not os.path.exists(os.path.join(STAGING, "cities.json")): reset()
    os.makedirs(HIST, exist_ok=True)

def copy_files(src, dst, atomic=False):
    for f in DATA_FILES:
        if not os.path.exists(os.path.join(src, f)): continue
        if atomic:
            shutil.copy(os.path.join(src, f), os.path.join(dst, f + ".tmp")); os.replace(os.path.join(dst, f + ".tmp"), os.path.join(dst, f))
        else: shutil.copy(os.path.join(src, f), os.path.join(dst, f))

def snapshot(n):
    d = os.path.join(HIST, str(n)); os.makedirs(d, exist_ok=True); copy_files(STAGING, d)

def restore(n):
    d = os.path.join(HIST, str(n)); copy_files(d, STAGING, atomic=True); shutil.rmtree(d, ignore_errors=True)

def prepare_work():
    shutil.rmtree(WORK, ignore_errors=True); os.makedirs(WORK)
    copy_files(STAGING, WORK)
    for f in STATIC_FILES: os.symlink(os.path.abspath(os.path.join(PUBLIC, f)), os.path.join(WORK, f))


# ---------------------------------------------------------------- jobs
# Every change is a job: queued, processed one after the other by a worker thread, with a list of steps and the progress inside the current step.
STATE = threading.Lock()          # guards JOBS, the journal and the swap of finished work into STAGING
JOBS, QUEUE, NEXT_ID = [], queue.Queue(), [1]

class Job:
    def __init__(self, op, title, steps):
        self.id, self.op, self.title, self.steps = NEXT_ID[0], op, title, steps
        NEXT_ID[0] += 1
        self.status, self.step, self.label, self.frac, self.error, self.summary = "queued", 0, steps[0], None, "", ""
        self.created = self.finished = time.time()

    def at(self, label, step=None, frac=None):
        """now working on `label` (step = index into steps, or found by name), frac = progress inside the step or None if unknown"""
        if step is None and label in self.steps: step = self.steps.index(label)
        if step is not None: self.step = step
        self.label, self.frac = label, frac

    def public(self):
        n = len(self.steps)
        progress = 1.0 if self.status == "done" else (self.step + (self.frac or 0)) / n if self.status == "running" else 0.0
        return {"id": self.id, "op": self.op, "title": self.title, "status": self.status, "steps": self.steps, "step": self.step, "label": self.label,
                "frac": self.frac, "progress": round(progress, 3), "error": self.error, "summary": self.summary}

def plan(op):
    """(title, steps) of a change, for the job list"""
    kind = op.get("op")
    names = {c["id"]: c["name"] for c in json.load(open(os.path.join(STAGING, "cities.json"), encoding="utf-8"))}
    name = lambda i: names.get(i, str(i))
    if kind == "remove_city": return f'Remove city {name(op.get("id"))}', ["Removing", "Laying out buildings", "Painting city ground", "Rebuilding textures"]
    if kind == "remove_connection": return f'Remove {op.get("type")} {name(op.get("a"))} - {name(op.get("b"))}', ["Removing", "Rebuilding textures"]
    if kind == "add_connection":
        t = op.get("type"); src = op.get("source") or ("default source" if t != "ferry" else "sea mask")
        return f'Add {t} {name(op.get("a"))} - {name(op.get("b"))}', [f"Looking up route ({src})" if t != "ferry" else "Computing sea route", "Rebuilding textures"]
    if kind == "add_city": return f'Add city {op.get("city", {}).get("name", "?")}', ["Saving city", "Laying out buildings", "Painting city ground"]
    raise ValueError("unknown operation")

def apply_change(op, job):
    """apply one change to the work copy; returns the summary. Raises ValueError with a readable message when it cannot be done."""
    dt.DATA = WORK
    d = dt.Data(); prev = copy.deepcopy(d.conns)
    kind = op.get("op")
    tex = lambda label, frac=None: job.at(f"Rebuilding textures: {label.lower()}", job.steps.index("Rebuilding textures"), frac)
    art = lambda label, frac=None: job.at(label)
    if kind == "remove_city":
        c = d.by_id.get(op["id"])
        if not c: raise ValueError("no such city")
        gone = dt.remove_city(d, c); d.save()
        summary = f'Remove city {c["name"]}' + (f' (and {len(gone)} connection(s))' if gone else "")
        dt.refresh_art(d, art); dt.refresh_rails(d, prev, tex)
    elif kind == "remove_connection":
        hits = [x for x in d.conns if x["type"] == op["type"] and {x["a"], x["b"]} == {op["a"], op["b"]}]
        if not hits: raise ValueError("no such connection")
        summary = f'Remove {op["type"]} {dt.label(d, hits[0]).split(" (")[0]}'
        for x in hits: dt.remove_connection(d, x)
        d.save(); dt.refresh_rails(d, prev, tex)
    elif kind == "add_connection":
        ca, cb = d.by_id.get(op["a"]), d.by_id.get(op["b"])
        if not ca or not cb or ca is cb: raise ValueError("pick two different cities")
        if op["type"] not in dt.TYPES: raise ValueError("unknown connection type")
        item, r = dt.add_connection(d, ca, cb, op["type"], False, op.get("source") or None)
        if item is None: raise ValueError(f'no route found: {r.get("note", "")}')
        d.save()
        src = item.get("src") or ("sea mask" if op["type"] == "ferry" else "")
        summary = f'Add {op["type"]} {ca["name"]} - {cb["name"]}' + (f" [{src}]" if src else "") + f' ({item.get("km", "?")} km, {item["status"]})'
        job.at("Rebuilding textures", 1, None)
        dt.refresh_rails(d, prev, tex)
        if item.get("note"): summary += " - " + item["note"]
    elif kind == "add_city":
        c = {k: op["city"][k] for k in ("id", "name", "country", "iso", "lon", "lat", "pop", "cap", "style")}
        c.update(id=int(c["id"]), lon=round(float(c["lon"]), 3), lat=round(float(c["lat"]), 3), pop=int(c["pop"]), cap=bool(c["cap"]))
        dt.add_city_record(d, c)
        summary = f'Add city {c["name"]}, {c["country"]} ({c["style"]})'
        dt.refresh_art(d, art)
    else:
        raise ValueError("unknown operation")
    return summary

def run_job(job):
    job.status = "running"
    buf = io.StringIO()
    try:
        prepare_work()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            summary = apply_change(job.op, job)
        with STATE:                                                       # make the result the new consistent state
            j = journal(); n = (j[-1]["n"] + 1) if j else 1
            snapshot(n); copy_files(WORK, STAGING, atomic=True)
            j.append({"n": n, "time": time.strftime("%H:%M:%S"), "op": job.op, "summary": summary, "log": buf.getvalue().strip()})
            save_journal(j)
        job.summary, job.finished, job.status = summary, time.time(), "done"
    except (ValueError, SystemExit) as e:
        job.error = str(e) if isinstance(e, ValueError) else (buf.getvalue().strip().splitlines() or ["failed"])[-1].replace("error: ", "")
        job.status = "failed"
    except Exception as e:
        traceback.print_exc(); job.error, job.status = f"{type(e).__name__}: {e}", "failed"
    finally:
        shutil.rmtree(WORK, ignore_errors=True)

def worker():
    while True:
        run_job(QUEUE.get())

def submit(op):
    with STATE:
        ensure()
        title, steps = plan(op)
        job = Job(op, title, steps)
        JOBS.append(job); del JOBS[:-30]
    QUEUE.put(job)
    return {"ok": True, "job": job.public()}

def busy(): return any(j.status in ("queued", "running") for j in JOBS)

def undo():
    with STATE:
        if busy(): return {"ok": False, "error": "wait until the running changes are processed"}
        j = journal()
        if not j: return {"ok": False, "error": "nothing to undo"}
        restore(j[-1]["n"]); save_journal(j[:-1])
        return {"ok": True, "changes": j[:-1]}

def commit():
    with STATE:
        if busy(): return {"ok": False, "error": "wait until the running changes are processed"}
        j = journal()
        copy_files(STAGING, PUBLIC)
        reset()
        return {"ok": True, "committed": [c["summary"] for c in j]}

def discard():
    with STATE:
        if busy(): return {"ok": False, "error": "wait until the running changes are processed"}
        reset(); del JOBS[:]
        return {"ok": True, "changes": []}

def dismiss(i):
    with STATE:
        JOBS[:] = [j for j in JOBS if not (j.id == i and j.status == "failed")]
        return {"ok": True}


# ---------------------------------------------------------------- city search
_places, _nominatim, _last = None, {}, [0.0]

def places():
    global _places
    if _places is None: _places = dt.load_places()
    return _places

def norm(s): return dt.norm(s or "")

def is_latin(s):
    """only Latin letters (with accents) plus spaces, digits and punctuation"""
    import unicodedata
    return all(not ch.isalpha() or unicodedata.name(ch, "").startswith("LATIN") for ch in s)

def latin_name(*cands):
    """first candidate written in the Latin alphabet (best English name first); falls back to the ASCII transliteration of the first one"""
    import unicodedata
    for c in cands:
        if c and is_latin(c): return c.strip()
    c = next((c for c in cands if c), "")
    return "".join(ch for ch in unicodedata.normalize("NFKD", c) if not unicodedata.combining(ch) and ord(ch) < 128).strip() or c

def search(q):
    q = q.strip()
    if len(q) < 2: return []
    nq = norm(q)
    from city_styles import style_of
    existing = json.load(open(os.path.join(STAGING, "cities.json"), encoding="utf-8"))
    ids = {c["id"] for c in existing}
    def known(lon, lat, name): return any(norm(c["name"]) == norm(name) and dt.gc_km(lon, lat, c["lon"], c["lat"]) < 30 for c in existing)
    out = []
    for p in places():                                                       # the dataset the cities came from (population, capitals): best match first
        names = [norm(p["name"]), norm(p["nameascii"])] + [norm(x) for x in (p.get("namealt") or "").split(";") if x]
        if any(n.startswith(nq) for n in names) or any(nq in n for n in names[:2]):
            out.append({"id": p["ne_id"], "name": latin_name(p["name"], p["nameascii"]), "country": p["sov0name"], "iso": p["iso_a2"], "lon": round(p["longitude"], 3), "lat": round(p["latitude"], 3),
                        "pop": p["pop_max"] or 0, "cap": p["adm0cap"] == 1, "detail": f'{p["adm1name"] or ""}, {p["adm0name"]}'.strip(", "), "source": "Natural Earth",
                        "_rank": (0 if any(n.startswith(nq) for n in names) else 1, -(p["pop_max"] or 0))})
    out.sort(key=lambda r: r["_rank"]); out = out[:6]
    try:                                                                       # worldwide fallback: Nominatim, the OpenStreetMap geocoder
        for r in nominatim(q):
            if not any(abs(o["lon"] - r["lon"]) < 0.2 and abs(o["lat"] - r["lat"]) < 0.2 for o in out): out.append(r)
    except Exception as e:
        print("nominatim failed:", e, file=sys.stderr)
    for r in out:
        r.pop("_rank", None)
        r["known"] = known(r["lon"], r["lat"], r["name"]) or r["id"] in ids
        r["style"] = style_of({"name": r["name"], "iso": r["iso"]})
    return out

def nominatim(q):
    if q in _nominatim: return _nominatim[q]
    time.sleep(max(0, 1.1 - (time.time() - _last[0])))                         # usage policy: at most one request per second
    url = "https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode({"q": q, "format": "jsonv2", "addressdetails": 1, "extratags": 1, "namedetails": 1, "accept-language": "en", "limit": 8, "featuretype": "settlement"})
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=20) as f: data = json.load(f)
    _last[0] = time.time()
    res = []
    for x in data:
        a, t = x.get("address", {}), x.get("extratags") or {}
        pop = str(t.get("population", "")).replace(",", "").replace(".", "")
        res.append({"id": 10_000_000_000 + int(x["osm_id"]), "name": latin_name((x.get("namedetails") or {}).get("name:en"), x.get("name"), (x.get("namedetails") or {}).get("int_name"), x["display_name"].split(",")[0]), "country": a.get("country", ""), "iso": (a.get("country_code") or "-99").upper(),
                    "lon": round(float(x["lon"]), 3), "lat": round(float(x["lat"]), 3), "pop": int(pop) if pop.isdigit() else 0, "cap": t.get("capital") == "yes",
                    "detail": x["display_name"], "source": "OpenStreetMap (Nominatim)"})
    _nominatim[q] = res
    return res


# ---------------------------------------------------------------- http
class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args): pass

    def send(self, code, body, ctype="application/json"):
        if not isinstance(body, bytes): body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.send_header("Cache-Control", "no-store")
        self.end_headers(); self.wfile.write(body)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path); path = u.path
        try:
            if path.startswith("/api/data/"):
                name = os.path.basename(path)
                f = os.path.join(STAGING, name)
                if name not in DATA_FILES + STATIC_FILES or not os.path.exists(f): return self.send(404, {"error": "no such file"})
                ctype = "application/octet-stream" if name.endswith(".gz") else (mimetypes.guess_type(name)[0] or "application/octet-stream")
                return self.send(200, open(f, "rb").read(), ctype)
            if path == "/api/state":
                import geo_sources
                with STATE:
                    ensure(); j = journal()
                    JOBS[:] = [x for x in JOBS if not (x.status == "done" and time.time() - x.finished > 30)]       # finished jobs stay in the list for a moment
                    jobs = [x.public() for x in JOBS]
                return self.send(200, {"changes": j, "jobs": jobs, "sources": geo_sources.listing(), "styles": list(dt.STYLES)})
            if path == "/api/search":
                return self.send(200, search(urllib.parse.parse_qs(u.query).get("q", [""])[0]))
        except Exception as e:
            traceback.print_exc(); return self.send(500, {"error": str(e)})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        path = urllib.parse.urlparse(self.path).path
        try:
            res = {"/api/change": lambda: submit(body), "/api/undo": undo, "/api/commit": commit, "/api/discard": discard, "/api/dismiss": lambda: dismiss(body.get("id"))}[path]()
            self.send(200, res)
        except KeyError:
            self.send(404, {"error": "not found"})
        except Exception as e:
            traceback.print_exc(); self.send(500, {"ok": False, "error": str(e)})


def main():
    port = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else 5174
    ensure()
    threading.Thread(target=worker, daemon=True).start()
    print(f"edit server on http://127.0.0.1:{port}  (staging: {STAGING}, {len(journal())} pending change(s))", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
