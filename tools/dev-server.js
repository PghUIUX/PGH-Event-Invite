// For trying the app on your computer. Serves /public and the API, and keeps all data in one JSON file.
//   npm start                      then open http://localhost:8080
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... npm start   to set the admin yourself
// For editing with automatic refresh, use `npm run dev` instead (see the README).
import http from 'node:http';
import fs from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as logic from '../public/js/logic.js';
import { makeApi, devEnv } from './dev-api.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(root, 'dev-data.json');
const PORT = Number(process.env.PORT || 8080);
const api = makeApi({ loadLogic: async () => logic, dataFile: DATA_FILE, env: devEnv() });

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon' };

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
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
