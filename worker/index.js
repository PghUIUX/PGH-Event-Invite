// One Cloudflare Worker serves the website (from /public) and the API (/api/*).
// All data is JSON inside one Durable Object that handles a single request at a time,
// so two people saving together can never overwrite each other.
import { handle, freshDb } from '../public/js/logic.js';

export class Hub {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.chain = Promise.resolve();
    this.snap = null; // last saved JSON per key, so only what changed is written
  }

  // Storage layout, one JSON record per thing: "meta" (counters, sessions), "e:<id>" per event, "a:<id>" per sub admin.
  async load() {
    const s = this.state.storage;
    const { events: _e, admins: _a, ...fresh } = freshDb();
    const stored = (await s.get('meta')) || fresh;
    const { admins: legacy, ...meta } = stored; // older versions kept sub admins inside "meta"
    const evs = await s.list({ prefix: 'e:' });
    const adm = await s.list({ prefix: 'a:' });
    const admins = [...adm.values()];
    for (const a of legacy || []) if (!admins.some((x) => x.id === a.id)) admins.push(a); // moved to their own records on the next save
    admins.sort((x, y) => x.id - y.id);
    this.snap = new Map([['meta', JSON.stringify(meta)], ...[...evs, ...adm].map(([k, v]) => [k, JSON.stringify(v)])]);
    return { ...meta, admins, events: [...evs.values()] };
  }

  async save(db) {
    const s = this.state.storage;
    const { events, admins = [], ...meta } = db;
    const docs = new Map([['meta', meta], ...events.map((e) => ['e:' + e.id, e]), ...admins.map((a) => ['a:' + a.id, a])]);
    const puts = {};
    const next = new Map();
    for (const [k, v] of docs) {
      const j = JSON.stringify(v);
      next.set(k, j);
      if (this.snap.get(k) !== j) puts[k] = v;
    }
    const gone = [...this.snap.keys()].filter((k) => !next.has(k));
    if (Object.keys(puts).length) await s.put(puts);
    if (gone.length) await s.delete(gone);
    this.snap = next;
  }

  fetch(request) {
    const run = async () => {
      const url = new URL(request.url);
      let body = {};
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        try { body = await request.json(); } catch { body = {}; }
      }
      const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || null;
      const env = { ADMIN_EMAIL: this.env.ADMIN_EMAIL, ADMIN_PASSWORD: this.env.ADMIN_PASSWORD, NO_SETUP: true };
      const db = await this.load();
      const out = await handle(db, { method: request.method, path: url.pathname, body, token, env });
      await this.save(db);
      return new Response(JSON.stringify(out.json), { status: out.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    };
    const p = this.chain.then(run);
    this.chain = p.catch(() => {});
    return p;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    // The website and the API share one address, so any other origin is refused.
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'Origin not allowed' }, 403);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
    return env.HUB.get(env.HUB.idFromName('main')).fetch(request);
  },
};

const json = (data, status) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
