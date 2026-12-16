# Agent instructions – Culinary Globe

Read `NOTES.md` first; it explains the project, the data and the tools.

Rules that matter most:
* **The data is the ground truth, not the scripts.** `public/cities.json` (the cities) and `public/connections.json` (the connections with
  their route polylines) are hand-curated, committed, and never regenerated. Do **not** run anything in `scripts/legacy/` (the generators
  refuse to run without `--force-regenerate`, and would overwrite the curated data).
* Change cities and connections only through `scripts/data_tool.py` (add/remove cities and connections, apply a network-tool export,
  validate, report). Run it from the repo root with `.venv/bin/python scripts/data_tool.py ...`; finish every data change with
  `validate` and report the problems (`report`) to the owner. Commit data changes together with the code, as small readable diffs
  (the JSON files are one entry per line on purpose).
* Do not add scene lighting to the terrain, and keep the scenery decisions listed in `NOTES.md` ("Decisions made with the owner").
* For screenshots without a GPU use `dev-tools/shot.mjs`.
