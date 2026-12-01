// No server. The same rules (logic.js) run right here in the browser, and all data is one JSON
// document kept in this browser's localStorage. Export it to back it up, import it to restore it.
import { handle, freshDb } from './logic.js';

export const STORAGE_KEY = 'gx-db-v1';

export class ApiError extends Error {
  constructor(message, status, data) { super(message); this.status = status; this.data = data || {}; }
}

function read() {
  let raw;
  try { raw = localStorage.getItem(STORAGE_KEY); } catch { throw new ApiError('This browser is blocking storage, so the app cannot save anything. Turn off private mode or allow site data.', 0); }
  if (!raw) return freshDb();
  try {
    const d = JSON.parse(raw);
    if (d && Array.isArray(d.events)) return { ...freshDb(), ...d };
  } catch { /* fall through */ }
  throw new ApiError('The saved data is damaged. Import a backup, or clear this site\'s data to start over.', 0);
}
function write(db) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); }
  catch { throw new ApiError('Could not save. The browser storage is full or blocked.', 0); }
}

// Two tabs must not change the data at the same moment.
const locked = (fn) => (navigator.locks ? navigator.locks.request('gx-db', fn) : fn());

export function api(path, { method = 'GET', body, token } = {}) {
  return locked(async () => {
    const db = read();
    const r = await handle(db, { method, path, body: body ? JSON.parse(JSON.stringify(body)) : {}, token, env: {} });
    write(db); // saved even when the request fails, e.g. wrong-passcode counters
    if (r.status >= 400) throw new ApiError(r.json.error || 'Something went wrong.', r.status, r.json);
    return r.json;
  });
}

/* ---------- backup ---------- */
export function exportJson() {
  const db = read();
  db.sessions = {}; // log-in tokens are not part of a backup
  return JSON.stringify(db, null, 2);
}
export function importJson(text) {
  let d;
  try { d = JSON.parse(text); } catch { throw new ApiError('That file is not valid JSON.', 400); }
  const okShape = d && d.v === 1 && Array.isArray(d.events) && d.events.every((e) => e && typeof e.name === 'string' && typeof e.code === 'string' && Array.isArray(e.members));
  if (!okShape) throw new ApiError('That file is not a gift exchange backup.', 400);
  write({ ...freshDb(), ...d, sessions: {} });
}
export function eraseAll() {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* nothing to erase */ }
}
