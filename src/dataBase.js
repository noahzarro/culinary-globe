// Where the data files (cities.json, connections.json, buildings.json, landcover_cities.png, tiles_*) are loaded from: the repo's public folder,
// or - in the map editor (dev server, ?mode=edit) - the staging copy served by scripts/edit_server.py, which holds the not yet committed changes.
export const EDIT = import.meta.env.DEV && new URLSearchParams(location.search).get('mode') === 'edit';
export const DATA = EDIT ? '/api/data/' : import.meta.env.BASE_URL;
