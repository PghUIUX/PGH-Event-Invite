// The local servers (`npm start` and `npm run dev`) share one piece of code for the API and the data file.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import * as logic from '../public/js/logic.js';
import { makeApi } from '../tools/dev-api.js';

const env = { ADMIN_EMAIL: 'boss@pgh.test', ADMIN_PASSWORD: 'correct horse' };

async function serve(dataFile, loadLogic = async () => logic) {
  const api = makeApi({ loadLogic, dataFile, env });
  const server = http.createServer((req, res) => api(req, res, new URL(req.url, 'http://x')).catch(() => { res.writeHead(500); res.end(); }));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, { body, token } = {}) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return { call, close: () => new Promise((ok) => server.close(ok)) };
}

test('local API: runs the rules, keeps the data in one JSON file, and picks it up again after a restart', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pgh-')), 'data.json');
  let s = await serve(file);
  assert.equal((await s.call('POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'nope' } })).status, 401);
  const { token } = (await s.call('POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } })).json;
  const ev = (await s.call('POST', '/api/admin/events', { token, body: { name: 'Kept', max: 4, budget: 50, wishMax: 2, wishMin: 1 } })).json;
  assert.equal(ev.name, 'Kept');
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).events.some((e) => e.name === 'Kept'), 'written to the data file');
  await s.close();
  // a new server (a restart) reads the same file: the event and the login are still there
  s = await serve(file);
  assert.equal((await s.call('GET', `/api/admin/events/${ev.id}`, { token })).json.name, 'Kept');
  await s.close();
});

test('local API: asks for the rules on every request, so a changed rule takes effect without a restart', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pgh-')), 'data.json');
  let loads = 0, current = logic;
  const s = await serve(file, async () => { loads++; return current; });
  await s.call('GET', '/api/admin/status');
  await s.call('GET', '/api/admin/status');
  assert.equal(loads, 2);
  // swap in different rules: the next request uses them
  current = { ...logic, handle: async () => ({ status: 200, json: { changed: true } }) };
  assert.deepEqual((await s.call('GET', '/api/admin/status')).json, { changed: true });
  await s.close();
});

test('local API: refuses a request body that is too big', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pgh-')), 'data.json');
  const s = await serve(file);
  assert.equal((await s.call('POST', '/api/admin/login', { body: { email: 'x'.repeat(70000), password: 'y' } })).status, 413);
  await s.close();
});
