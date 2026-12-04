// The API half of the two local servers (`npm start` and `npm run dev`).
// It keeps all data in one JSON file and runs the same rules (public/js/logic.js) that the live Worker runs.
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

globalThis.crypto ??= webcrypto;

// The admin login for local use: your own if ADMIN_EMAIL and ADMIN_PASSWORD are set, otherwise a test one.
export function devEnv() {
  const env = { ADMIN_EMAIL: process.env.ADMIN_EMAIL, ADMIN_PASSWORD: process.env.ADMIN_PASSWORD };
  if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) {
    env.ADMIN_EMAIL = 'admin@example.com';
    env.ADMIN_PASSWORD = 'admin123';
    console.log('Local admin login: admin@example.com / admin123');
  }
  return env;
}

// `loadLogic()` returns the rules module. `npm start` hands back the same module every time; `npm run dev` asks Vite for it,
// so a change to logic.js takes effect on the next request without restarting anything.
export function makeApi({ loadLogic, dataFile, env }) {
  let db = null;
  let last = '';
  let chain = Promise.resolve();
  const locked = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; }; // one request at a time, like the live server

  async function logicWithData() {
    const logic = await loadLogic();
    if (!db) {
      db = existsSync(dataFile) ? { ...logic.freshDb(), ...JSON.parse(readFileSync(dataFile, 'utf8')) } : logic.freshDb();
      last = JSON.stringify(db);
    }
    return logic;
  }

  // Answers one /api/... request.
  return async function api(req, res, url) {
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 65536) { res.writeHead(413); return res.end(); } }
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { res.writeHead(400); return res.end('{"error":"Invalid JSON"}'); }
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;
    const out = await locked(async () => {
      const { handle } = await logicWithData();
      const r = await handle(db, { method: req.method, path: url.pathname, body, token, env });
      const s = JSON.stringify(db);
      if (s !== last) { await fs.writeFile(dataFile, s); last = s; }
      return r;
    });
    res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(out.json));
  };
}
