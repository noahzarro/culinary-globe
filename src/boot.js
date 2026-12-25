// Entry point: nothing of the globe is loaded before the user is logged in.
import { EDIT } from './dataBase.js';

if (!EDIT) await (await import('./gate.js')).requireLogin();
if (!EDIT) await (await import('./game.js')).game.refresh().catch(() => {});   // so the map can open on the party's city
await import('./main.js');
