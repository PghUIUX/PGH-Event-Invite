// Runs the Cloudflare Worker against an in-memory stand-in for its storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { Hub } from '../worker/index.js';

class FakeStorage {
  constructor() { this.m = new Map(); this.writes = 0; }
  async get(k) { const v = this.m.get(k); return v === undefined ? undefined : structuredClone(v); }
  async put(obj) { for (const [k, v] of Object.entries(obj)) { this.m.set(k, structuredClone(v)); this.writes++; } }
  async delete(keys) { for (const k of keys) this.m.delete(k); }
  async list({ prefix }) { return new Map([...this.m].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])); }
}

const env = { ADMIN_EMAIL: 'boss@pgh.test', ADMIN_PASSWORD: 'correct horse' };
const req = (hub, method, path, { body, token } = {}) =>
  hub.fetch(new Request('https://app.test' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })).then(async (r) => ({ status: r.status, json: await r.json() }));
const login = async (hub) => (await req(hub, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } })).json.token;

test('data survives a restart of the Durable Object and reads do not write', async () => {
  const storage = new FakeStorage();
  let hub = new Hub({ storage }, env);
  const token = await login(hub);
  const e1 = (await req(hub, 'POST', '/api/admin/events', { token, body: { name: 'One', max: 5, budget: 50, wishMax: 2, wishMin: 1 } })).json;
  await req(hub, 'POST', '/api/admin/events', { token, body: { name: 'Two', max: 5, budget: 50, wishMax: 2, wishMin: 1 } });
  await req(hub, 'POST', `/api/join/${e1.code}/register`, { body: { name: 'Mei', passcode: '1234' } });
  const before = storage.writes;
  await req(hub, 'GET', '/api/admin/events', { token });
  assert.equal(storage.writes, before, 'a read must not write anything');
  hub = new Hub({ storage }, env); // restart
  assert.equal((await req(hub, 'GET', '/api/admin/events', { token })).json.events.length, 2);
  assert.equal((await req(hub, 'GET', `/api/admin/events/${e1.id}`, { token })).json.members.length, 1);
  assert.equal((await req(hub, 'POST', `/api/join/${e1.code}/login`, { body: { name: 'Mei', passcode: '1234' } })).status, 200);
});

test('sub admin accounts and their events are kept after a restart', async () => {
  const storage = new FakeStorage();
  let hub = new Hub({ storage }, env);
  const token = await login(hub);
  assert.equal((await req(hub, 'POST', '/api/admin/admins', { token, body: { email: 'helper@pgh.test', password: 'helper-pass' } })).status, 200);
  const sub = (await req(hub, 'POST', '/api/admin/login', { body: { email: 'helper@pgh.test', password: 'helper-pass' } })).json.token;
  await req(hub, 'POST', '/api/admin/events', { token: sub, body: { name: 'Mine', max: 5, budget: 50, wishMax: 2, wishMin: 1 } });
  // each sub admin is its own saved record, like each event, and the shared record no longer holds them
  const keys = [...storage.m.keys()];
  assert.ok(keys.includes('a:1') && keys.some((k) => k.startsWith('e:')));
  assert.equal(storage.m.get('a:1').email, 'helper@pgh.test');
  assert.equal(storage.m.get('meta').admins, undefined);
  hub = new Hub({ storage }, env); // restart
  assert.equal((await req(hub, 'GET', '/api/admin/admins', { token })).json.admins[0].password, 'helper-pass');
  assert.equal((await req(hub, 'GET', '/api/admin/events', { token: sub })).json.events.length, 1); // still logged in
  const again = await req(hub, 'POST', '/api/admin/login', { body: { email: 'helper@pgh.test', password: 'helper-pass' } });
  assert.equal(again.status, 200);
});

test('many people registering at once: nobody is lost', async () => {
  const storage = new FakeStorage();
  const hub = new Hub({ storage }, env);
  const token = await login(hub);
  const e = (await req(hub, 'POST', '/api/admin/events', { token, body: { name: 'Crowd', max: 50, budget: 50, wishMax: 2, wishMin: 1 } })).json;
  const rs = await Promise.all(Array.from({ length: 25 }, (_, i) => req(hub, 'POST', `/api/join/${e.code}/register`, { body: { name: 'P' + i, passcode: '1234' } })));
  assert.ok(rs.every((r) => r.status === 200));
  assert.equal((await req(new Hub({ storage }, env), 'GET', `/api/admin/events/${e.id}`, { token })).json.members.length, 25);
});

test('deleted events disappear from storage after 3 days', async () => {
  const storage = new FakeStorage();
  const hub = new Hub({ storage }, env);
  const token = await login(hub);
  const e = (await req(hub, 'POST', '/api/admin/events', { token, body: { name: 'Gone', max: 5, budget: 50, wishMax: 2, wishMin: 1 } })).json;
  await req(hub, 'DELETE', `/api/admin/events/${e.id}`, { token });
  const doc = await storage.get('e:' + e.id);
  doc.deletedAt = Date.now() - 4 * 864e5;
  await storage.put({ ['e:' + e.id]: doc });
  await login(new Hub({ storage }, env));
  assert.equal(await storage.get('e:' + e.id), undefined);
});

test('live server: admin setup is off, and with no secrets nobody can log in', async () => {
  const hub = new Hub({ storage: new FakeStorage() }, {}); // secrets missing
  const st = await req(hub, 'GET', '/api/admin/status');
  assert.deepEqual(st.json, { configured: false, canSetup: false });
  assert.equal((await req(hub, 'POST', '/api/admin/setup', { body: { email: 'evil@x.co', password: 'long enough pass' } })).status, 403);
  assert.equal((await req(hub, 'POST', '/api/admin/login', { body: { email: 'evil@x.co', password: 'x' } })).status, 503);
});

test('routing: files come from assets, /api goes to the data store, other origins are refused', async () => {
  const calls = [];
  const stub = { fetch: async (r) => { calls.push('hub'); return new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }); } };
  const e = { ASSETS: { fetch: async () => { calls.push('assets'); return new Response('<html>'); } }, HUB: { get: () => stub, idFromName: () => 'x' } };
  await worker.fetch(new Request('https://app.test/'), e);
  await worker.fetch(new Request('https://app.test/js/main.js'), e);
  await worker.fetch(new Request('https://app.test/api/join/x'), e);
  assert.deepEqual(calls, ['assets', 'assets', 'hub']);
  const same = await worker.fetch(new Request('https://app.test/api/join/x', { headers: { Origin: 'https://app.test' } }), e);
  assert.equal(same.status, 200);
  const other = await worker.fetch(new Request('https://app.test/api/join/x', { headers: { Origin: 'https://evil.example' } }), e);
  assert.equal(other.status, 403);
});

test('sub admins saved inside the old shared record are moved to their own records', async () => {
  const storage = new FakeStorage();
  let hub = new Hub({ storage }, env);
  const token = await login(hub);
  await req(hub, 'POST', '/api/admin/admins', { token, body: { email: 'old@pgh.test', password: 'old-password' } });
  // put it back the way the earlier version saved it
  const meta = storage.m.get('meta'); const rec = storage.m.get('a:1');
  storage.m.delete('a:1'); storage.m.set('meta', { ...meta, admins: [rec] });
  hub = new Hub({ storage }, env);
  assert.equal((await req(hub, 'POST', '/api/admin/login', { body: { email: 'old@pgh.test', password: 'old-password' } })).status, 200);
  assert.equal(storage.m.get('a:1').email, 'old@pgh.test');
  assert.equal(storage.m.get('meta').admins, undefined);
  // removing the account deletes its record
  const id = (await req(hub, 'GET', '/api/admin/admins', { token })).json.admins[0].id;
  await req(hub, 'DELETE', '/api/admin/admins/' + id, { token });
  assert.equal(storage.m.has('a:1'), false);
});

test('invitations and notifications are kept after a restart', async () => {
  const storage = new FakeStorage();
  let hub = new Hub({ storage }, env);
  const boss = await login(hub);
  for (const email of ['a@pgh.test', 'b@pgh.test']) await req(hub, 'POST', '/api/admin/admins', { token: boss, body: { email, password: 'sub-password' } });
  const A = (await req(hub, 'POST', '/api/admin/login', { body: { email: 'a@pgh.test', password: 'sub-password' } })).json.token;
  const B = (await req(hub, 'POST', '/api/admin/login', { body: { email: 'b@pgh.test', password: 'sub-password' } })).json.token;
  const ev = (await req(hub, 'POST', '/api/admin/events', { token: A, body: { name: 'Team', max: 5, budget: 50, wishMax: 2, wishMin: 1 } })).json;
  assert.equal((await req(hub, 'POST', `/api/admin/events/${ev.id}/collaborators`, { token: A, body: { email: 'b@pgh.test' } })).status, 200);
  hub = new Hub({ storage }, env); // restart
  const inbox = (await req(hub, 'GET', '/api/admin/notifications', { token: B })).json;
  assert.equal(inbox.unread, 1); assert.equal(inbox.items[0].type, 'invite'); assert.equal(inbox.items[0].open, true);
  assert.equal((await req(hub, 'POST', `/api/admin/invites/${ev.id}/accept`, { token: B })).status, 200);
  hub = new Hub({ storage }, env); // restart again
  assert.equal((await req(hub, 'GET', `/api/admin/events/${ev.id}`, { token: B })).json.role, 'collab');
  assert.equal((await req(hub, 'GET', '/api/admin/notifications', { token: A })).json.items[0].type, 'accepted');
});
