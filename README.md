# Culinary Globe

## Run locally

Requirements: Node.js 18+ (the project uses Node 24).

```sh
npm install
npm run dev
```

Open http://localhost:5173/. The dev server also starts the map editor backend (port 5174, proxied via `/api`), available at http://localhost:5173/?mode=edit. The editor needs a Python virtualenv at `.venv` with the packages used in `scripts/` (numpy, scipy, Pillow); without it the globe still runs and only the editor is unavailable.

## Build

```sh
npm run build
```

The static site is written to `dist/`. To test it locally: `npx vite preview --port 4173`.

## Deploy

`dist/` is a plain static site (relative base path, no server code), so it can be hosted anywhere that serves static files, in a sub-folder or at the root:

```sh
npm run build
rsync -a --delete dist/ user@host:/var/www/culinary-globe/
```

The app loads `tiles_*.bin.gz` and works whether or not the server adds `Content-Encoding: gzip`. The editor is dev-only and is not part of the build.
