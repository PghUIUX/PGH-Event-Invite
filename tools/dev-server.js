// For trying the app on your computer. Serves /public and the API, and keeps all data in one JSON file.
//   npm start                      then open http://localhost:8080
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... npm start   to set the admin yourself
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { webcrypto } from 'node:crypto';
import { handle, freshDb } from '../public/js/logic.js';

globalThis.crypto ??= webcrypto;

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(root, 'dev-data.json');
const PORT = Number(process.env.PORT || 8080);
const env = { ADMIN_EMAIL: process.env.ADMIN_EMAIL, ADMIN_PASSWORD: process.env.ADMIN_PASSWORD };
if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) {
  env.ADMIN_EMAIL = 'admin@example.com';
  env.ADMIN_PASSWORD = 'admin123';
  console.log('Local admin login: admin@example.com / admin123');
}

let db = existsSync(DATA_FILE) ? { ...freshDb(), ...JSON.parse(readFileSync(DATA_FILE, 'utf8')) } : freshDb();
let last = JSON.stringify(db);
let chain = Promise.resolve();
const locked = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon' };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      let raw = '';
      for await (const c of req) { raw += c; if (raw.length > 65536) { res.writeHead(413); return res.end(); } }
      let body = {};
      try { body = raw ? JSON.parse(raw) : {}; } catch { res.writeHead(400); return res.end('{"error":"Invalid JSON"}'); }
      const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || null;
      const out = await locked(async () => {
        const r = await handle(db, { method: req.method, path: url.pathname, body, token, env });
        const s = JSON.stringify(db);
        if (s !== last) { await fs.writeFile(DATA_FILE, s); last = s; }
        return r;
      });
      res.writeHead(out.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(out.json));
    }
    let rel = decodeURIComponent(url.pathname);
    let file = path.normalize(path.join(pub, rel));
    if (!file.startsWith(pub)) { res.writeHead(403); return res.end('Forbidden'); }
    if (existsSync(file) && statSync(file).isDirectory()) { // /admin -> /admin/ -> admin/index.html
      if (!rel.endsWith('/')) { res.writeHead(301, { Location: rel + '/' + url.search }); return res.end(); }
      file = path.join(file, 'index.html');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(await fs.readFile(file));
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(PORT, () => console.log(`Open http://localhost:${PORT}   (data: ${DATA_FILE})`));
