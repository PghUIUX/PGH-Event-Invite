import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, freshDb } from '../public/js/logic.js';

const env = { ADMIN_EMAIL: 'boss@pgh.test', ADMIN_PASSWORD: 'correct horse' };
let clock = 1_700_000_000_000;
const setup = () => ({ db: freshDb() });
const call = async (db, method, path, { body, token } = {}) => handle(db, { method, path, body, token, env, now: clock });
const ok = async (db, method, path, opts) => {
  const r = await call(db, method, path, opts);
  assert.equal(r.status, 200, `${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};
const fail = async (db, method, path, status, opts) => {
  const r = await call(db, method, path, opts);
  assert.equal(r.status, status, `${method} ${path} expected ${status}, got ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
};

async function adminAndEvent(db, extra = {}) {
  const { token } = await ok(db, 'POST', '/api/admin/login', { body: { email: 'BOSS@pgh.test', password: 'correct horse' } });
  const e = await ok(db, 'POST', '/api/admin/events', { token, body: { name: 'Year-End 2026', max: 8, budget: 100, wishMax: 3, wishMin: 2, ...extra } });
  return { token, e };
}
async function join(db, code, name, pin = '1234') {
  const { token } = await ok(db, 'POST', `/api/join/${code}/register`, { body: { name, passcode: pin } });
  return token;
}

test('admin login: wrong password, lockout, and right password', async () => {
  const { db } = setup();
  await fail(db, 'POST', '/api/admin/login', 401, { body: { email: 'boss@pgh.test', password: 'nope' } });
  for (let i = 0; i < 9; i++) await call(db, 'POST', '/api/admin/login', { body: { email: 'x', password: 'x' } });
  await fail(db, 'POST', '/api/admin/login', 429, { body: { email: 'boss@pgh.test', password: 'correct horse' } });
  clock += 11 * 60_000;
  await ok(db, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } });
});

test('admin routes need a login; participants cannot use them', async () => {
  const { db } = setup();
  await fail(db, 'GET', '/api/admin/events', 401);
  const { e } = await adminAndEvent(db);
  const pt = await join(db, e.code, 'Mei Ling');
  await fail(db, 'GET', '/api/admin/events', 401, { token: pt });
  await fail(db, 'POST', `/api/admin/events/${e.id}/draw`, 401, { token: pt });
});

test('event settings are validated', async () => {
  const { db } = setup();
  const { token } = await ok(db, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } });
  await fail(db, 'POST', '/api/admin/events', 400, { token, body: { name: '', max: 8, budget: 100, wishMax: 3, wishMin: 2 } });
  await fail(db, 'POST', '/api/admin/events', 400, { token, body: { name: 'A', max: 1, budget: 100, wishMax: 3, wishMin: 2 } });
  await fail(db, 'POST', '/api/admin/events', 400, { token, body: { name: 'A', max: 5, budget: 100, wishMax: 2, wishMin: 3 } });
  await fail(db, 'POST', '/api/admin/events', 400, { token, body: { name: 'A', max: 5, budget: -5, wishMax: 3, wishMin: 2 } });
});

test('registration: passcode rules, duplicate names, capacity', async () => {
  const { db } = setup();
  const { e } = await adminAndEvent(db, { max: 2 });
  await fail(db, 'POST', `/api/join/${e.code}/register`, 400, { body: { name: 'A', passcode: '12' } });
  await fail(db, 'POST', `/api/join/${e.code}/register`, 400, { body: { name: 'A', passcode: 'abcd' } });
  await join(db, e.code, 'Mei Ling');
  await fail(db, 'POST', `/api/join/${e.code}/register`, 409, { body: { name: '  mei   LING ', passcode: '1234' } });
  await join(db, e.code, 'Ahmad');
  await fail(db, 'POST', `/api/join/${e.code}/register`, 409, { body: { name: 'Third', passcode: '1234' } });
  await fail(db, 'GET', '/api/join/nope-0000', 404);
});

test('passcodes are not stored in plain text and never sent to the admin', async () => {
  const { db } = setup();
  const { token, e } = await adminAndEvent(db);
  await join(db, e.code, 'Mei Ling', '4821');
  assert.ok(!JSON.stringify(db).includes('4821'));
  const view = await ok(db, 'GET', `/api/admin/events/${e.id}`, { token });
  assert.ok(!JSON.stringify(view).includes('hash'));
  assert.ok(!JSON.stringify(view).includes('salt'));
});

test('login lockout after 5 wrong passcodes', async () => {
  const { db } = setup();
  const { e } = await adminAndEvent(db);
  await join(db, e.code, 'Mei Ling', '1111');
  for (let i = 0; i < 5; i++) await fail(db, 'POST', `/api/join/${e.code}/login`, 401, { body: { name: 'Mei Ling', passcode: '0000' } });
  await fail(db, 'POST', `/api/join/${e.code}/login`, 429, { body: { name: 'Mei Ling', passcode: '1111' } });
  clock += 16 * 60_000;
  await ok(db, 'POST', `/api/join/${e.code}/login`, { body: { name: 'Mei Ling', passcode: '1111' } });
});

test('pending people cannot save a wishlist until approved; approval gives a number', async () => {
  const { db } = setup();
  const { token, e } = await adminAndEvent(db);
  const pt = await join(db, e.code, 'Mei Ling');
  const wish = [{ url: 'https://shop.test/Mug', desc: 'Mug' }, { url: 'https://shop.test/Book', desc: 'Book' }];
  await fail(db, 'PUT', '/api/me/wishlist', 409, { token: pt, body: { wish } });
  const id = (await ok(db, 'GET', `/api/admin/events/${e.id}`, { token })).members[0].id;
  const after = await ok(db, 'POST', `/api/admin/events/${e.id}/members/${id}/approve`, { token });
  assert.equal(after.members[0].no, 1);
  await ok(db, 'PUT', '/api/me/wishlist', { token: pt, body: { wish } });
});

test('wishlist rules: minimum, maximum, link and description', async () => {
  const { db } = setup();
  const { token, e } = await adminAndEvent(db);
  const pt = await join(db, e.code, 'Mei Ling');
  const id = (await ok(db, 'GET', `/api/admin/events/${e.id}`, { token })).members[0].id;
  await ok(db, 'POST', `/api/admin/events/${e.id}/members/${id}/approve`, { token });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [{ url: 'https://shop.test/One', desc: 'One' }] } });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [1, 2, 3, 4].map((n) => ({ url: 'https://shop.test/g' + n, desc: 'G' + n })) } });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [{ url: 'javascript:alert(1)', desc: 'XSS' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [{ url: 'ftp://x.com/a', desc: 'ftp' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [{ url: 'not a link', desc: 'spaces' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [{ url: 'https://shop.test/a', desc: '' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [{ url: 'https://shop.test/a', desc: 'x'.repeat(121) }, { url: 'https://shop.test/B', desc: 'B' }] } });
  await fail(db, 'PUT', '/api/me/wishlist', 400, { token: pt, body: { wish: [{ url: 'https://shop.test/' + 'a'.repeat(500), desc: 'long' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  const r = await ok(db, 'PUT', '/api/me/wishlist', { token: pt, body: { wish: [{ url: 'https://shop.test/A', desc: 'A' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  assert.equal(r.me.submitted, true);
  // the link is optional
  const r3 = await ok(db, 'PUT', '/api/me/wishlist', { token: pt, body: { wish: [{ desc: 'Surprise me' }, { url: '', desc: 'Any book' }] } });
  assert.deepEqual(r3.me.wish, [{ desc: 'Surprise me' }, { desc: 'Any book' }]);
  // a link without https:// is accepted and tidied; items keep only url and description
  const r2 = await ok(db, 'PUT', '/api/me/wishlist', { token: pt, body: { wish: [{ url: ' shop.test/mug ', desc: ' A   mug ', price: 5 }, { url: 'https://shop.test/B', desc: 'B' }] } });
  assert.deepEqual(r2.me.wish[0], { url: 'https://shop.test/mug', desc: 'A mug' });
});

async function fullEvent(db, n = 4) {
  const { token, e } = await adminAndEvent(db);
  const tokens = [];
  for (let i = 1; i <= n; i++) tokens.push(await join(db, e.code, 'P' + i));
  const members = (await ok(db, 'GET', `/api/admin/events/${e.id}`, { token })).members;
  for (const m of members) await ok(db, 'POST', `/api/admin/events/${e.id}/members/${m.id}/approve`, { token });
  return { token, e, tokens, members };
}

test('draw does not need everyone to save; nobody draws themselves', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 5);
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[0], body: { wish: [{ url: 'https://shop.test/A', desc: 'A' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  const d = await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  const ids = d.members.map((m) => m.id);
  const targets = d.members.map((m) => m.target);
  assert.equal(new Set(targets).size, ids.length);
  d.members.forEach((m) => assert.notEqual(m.target, m.id));
  await fail(db, 'POST', `/api/admin/events/${e.id}/draw`, 409, { token });
});

test('draw needs 2 approved participants', async () => {
  const { db } = setup();
  const { token, e } = await adminAndEvent(db);
  await fail(db, 'POST', `/api/admin/events/${e.id}/draw`, 409, { token });
});

test('participants only learn their recipient after opening the envelope', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 3);
  await fail(db, 'POST', '/api/me/envelope', 409, { token: tokens[0] });
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  const before = await ok(db, 'GET', '/api/me', { token: tokens[0] });
  assert.equal(before.recipient, null);
  assert.ok(!JSON.stringify(before).includes('target'));
  const opened = await ok(db, 'POST', '/api/me/envelope', { token: tokens[0] });
  assert.ok(opened.recipient && opened.recipient.name);
  assert.notEqual(opened.recipient.name, 'P1');
});

test('after the draw, saving a wishlist notifies the giver (not the recipient)', async () => {
  const { db } = setup();
  const { token, e, tokens, members } = await fullEvent(db, 3);
  const d = await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  const byId = Object.fromEntries(d.members.map((m) => [m.id, m]));
  const idx = 0;
  const me = members[idx].id;
  const giver = d.members.find((m) => m.target === me);
  const giverTok = tokens[members.findIndex((m) => m.id === giver.id)];
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[idx], body: { wish: [{ url: 'https://shop.test/A', desc: 'A' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  const g = await ok(db, 'GET', '/api/me', { token: giverTok });
  assert.equal(g.me.notices.length, 1);
  assert.match(g.me.notices[0].text, /added their wishlist/);
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[idx], body: { wish: [{ url: 'https://shop.test/A', desc: 'A' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  const g2 = await ok(db, 'GET', '/api/me', { token: giverTok });
  assert.equal(g2.me.notices.length, 2);
  assert.match(g2.me.notices[1].text, /updated their wishlist/);
  const own = await ok(db, 'GET', '/api/me', { token: tokens[idx] });
  assert.equal(own.me.notices.length, 0);
  await ok(db, 'POST', '/api/me/notices/seen', { token: giverTok });
  assert.equal((await ok(db, 'GET', '/api/me', { token: giverTok })).me.notices.length, 0);
  assert.ok(byId[me]);
});

test('closing wishlist editing blocks every save until reopened', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 3);
  const wish = [{ url: 'https://shop.test/A', desc: 'A' }, { url: 'https://shop.test/B', desc: 'B' }];
  await ok(db, 'POST', `/api/admin/events/${e.id}/lock`, { token, body: { locked: true } });
  await fail(db, 'PUT', '/api/me/wishlist', 409, { token: tokens[0], body: { wish } });
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  await fail(db, 'PUT', '/api/me/wishlist', 409, { token: tokens[0], body: { wish } });
  await ok(db, 'POST', `/api/admin/events/${e.id}/lock`, { token, body: { locked: false } });
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[0], body: { wish } });
});

test('changing settings: sent back to "not saved" when minimum is raised; max cannot go below saved', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 3);
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[0], body: { wish: [{ url: 'https://shop.test/A', desc: 'A' }, { url: 'https://shop.test/B', desc: 'B' }] } });
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[1], body: { wish: [{ url: 'https://shop.test/A', desc: 'A' }, { url: 'https://shop.test/B', desc: 'B' }, { url: 'https://shop.test/C', desc: 'C' }] } });
  await fail(db, 'PATCH', `/api/admin/events/${e.id}/settings`, 400, { token, body: { wishMax: 2, wishMin: 1 } });
  const r = await ok(db, 'PATCH', `/api/admin/events/${e.id}/settings`, { token, body: { wishMax: 3, wishMin: 3 } });
  assert.equal(r.sentBack, 1);
  assert.equal(r.members.filter((m) => m.submitted).length, 1);
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  await fail(db, 'PATCH', `/api/admin/events/${e.id}/settings`, 409, { token, body: { wishMax: 3, wishMin: 2 } });
});

test('restart undoes the draw, keeps wishlists, and lets new people join', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 3);
  await fail(db, 'POST', `/api/admin/events/${e.id}/restart`, 409, { token }); // nothing to restart yet
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[0], body: { wish: [{ url: 'https://shop.test/a', desc: 'A' }, { url: 'https://shop.test/b', desc: 'B' }] } });
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  await ok(db, 'POST', '/api/me/envelope', { token: tokens[0] });
  await fail(db, 'POST', `/api/join/${e.code}/register`, 409, { body: { name: 'Late', passcode: '1234' } });
  await fail(db, 'POST', `/api/admin/events/${e.id}/restart`, 400, { token, body: { max: 2 } }); // cannot go below current people
  const r = await ok(db, 'POST', `/api/admin/events/${e.id}/restart`, { token, body: { max: 5 } });
  assert.equal(r.drawn, false);
  assert.equal(r.max, 5);
  assert.equal(r.restarts, 1);
  r.members.forEach((m) => { assert.equal(m.target, null); assert.equal(m.opened, false); });
  const me = await ok(db, 'GET', '/api/me', { token: tokens[0] });
  assert.equal(me.recipient, null);
  assert.equal(me.event.drawn, false);
  assert.equal(me.me.submitted, true); // wishlist kept
  assert.equal(me.me.notices.length, 1);
  // new people can join and be approved, then a new draw includes them
  const late = await join(db, e.code, 'Late One');
  const view = await ok(db, 'GET', `/api/admin/events/${e.id}`, { token });
  const lateId = view.members.find((m) => m.name === 'Late One').id;
  await ok(db, 'POST', `/api/admin/events/${e.id}/members/${lateId}/approve`, { token });
  const d = await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  assert.equal(d.drawn, true);
  assert.equal(d.members.filter((m) => m.status === 'approved' && m.target).length, 4);
  d.members.forEach((m) => assert.notEqual(m.target, m.id));
});

test('removing people is blocked after the draw; registration closes at the draw', async () => {
  const { db } = setup();
  const { token, e, members } = await fullEvent(db, 3);
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  await fail(db, 'DELETE', `/api/admin/events/${e.id}/members/${members[0].id}`, 409, { token });
  await fail(db, 'POST', `/api/join/${e.code}/register`, 409, { body: { name: 'Late', passcode: '1234' } });
});

test('removing a participant deletes their session', async () => {
  const { db } = setup();
  const { token, e, tokens, members } = await fullEvent(db, 3);
  await ok(db, 'DELETE', `/api/admin/events/${e.id}/members/${members[0].id}`, { token });
  await fail(db, 'GET', '/api/me', 401, { token: tokens[0] });
});

test('forgot passcode: needs admin approval and the requester token', async () => {
  const { db } = setup();
  const { token, e, members } = await fullEvent(db, 3);
  const { resetToken } = await ok(db, 'POST', `/api/join/${e.code}/forgot`, { body: { name: 'P1' } });
  const stranger = await ok(db, 'POST', `/api/join/${e.code}/forgot`, { body: { name: 'Nobody' } });
  assert.ok(stranger.resetToken); // same reply for unknown names
  await fail(db, 'POST', `/api/join/${e.code}/forgot/complete`, 403, { body: { name: 'P1', resetToken, passcode: '9999' } });
  assert.equal((await ok(db, 'POST', `/api/join/${e.code}/forgot/status`, { body: { name: 'P1', resetToken } })).state, 'waiting');
  await ok(db, 'POST', `/api/admin/events/${e.id}/members/${members[0].id}/reset`, { token, body: { approve: true } });
  await fail(db, 'POST', `/api/join/${e.code}/forgot/complete`, 403, { body: { name: 'P1', resetToken: 'x'.repeat(32), passcode: '9999' } });
  assert.equal((await ok(db, 'POST', `/api/join/${e.code}/forgot/status`, { body: { name: 'P1', resetToken } })).state, 'approved');
  await ok(db, 'POST', `/api/join/${e.code}/forgot/complete`, { body: { name: 'P1', resetToken, passcode: '9999' } });
  await fail(db, 'POST', `/api/join/${e.code}/login`, 401, { body: { name: 'P1', passcode: '1234' } });
  await ok(db, 'POST', `/api/join/${e.code}/login`, { body: { name: 'P1', passcode: '9999' } });
  await fail(db, 'POST', `/api/join/${e.code}/forgot/complete`, 403, { body: { name: 'P1', resetToken, passcode: '5555' } });
});

test('end event closes accounts; the link then says the event ended', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 3);
  await fail(db, 'POST', `/api/admin/events/${e.id}/end`, 409, { token });
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  await ok(db, 'POST', `/api/admin/events/${e.id}/end`, { token });
  await fail(db, 'GET', '/api/me', 401, { token: tokens[0] });
  const r = await fail(db, 'POST', `/api/join/${e.code}/login`, 410, { body: { name: 'P1', passcode: '1234' } });
  assert.equal(r.state, 'ended');
  await fail(db, 'POST', `/api/admin/events/${e.id}/restart`, 409, { token });
});

test('delete keeps data for 3 days with undo, then removes it for good', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 3);
  await ok(db, 'DELETE', `/api/admin/events/${e.id}`, { token });
  let list = await ok(db, 'GET', '/api/admin/events', { token });
  assert.equal(list.events.length, 0);
  assert.equal(list.trash.length, 1);
  const r = await fail(db, 'GET', `/api/join/${e.code}`, 410);
  assert.equal(r.state, 'removed');
  await fail(db, 'GET', '/api/me', 401, { token: tokens[0] });
  await ok(db, 'POST', `/api/admin/events/${e.id}/undo`, { token });
  assert.equal((await ok(db, 'GET', '/api/admin/events', { token })).events.length, 1);
  await ok(db, 'POST', '/api/admin/events/' + e.id + '/undo', { token }).catch(() => {});
  await ok(db, 'DELETE', `/api/admin/events/${e.id}`, { token });
  clock += 3 * 864e5 + 1000;
  const { token: t2 } = await ok(db, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } });
  list = await ok(db, 'GET', '/api/admin/events', { token: t2 });
  assert.equal(list.trash.length, 0);
  assert.equal(db.events.length, 0);
});

test('participant logins on one event cannot be used on another', async () => {
  const { db } = setup();
  const { token, e } = await adminAndEvent(db);
  const e2 = await ok(db, 'POST', '/api/admin/events', { token, body: { name: 'Other', max: 5, budget: 50, wishMax: 2, wishMin: 1 } });
  await join(db, e.code, 'Mei Ling');
  await fail(db, 'POST', `/api/join/${e2.code}/login`, 401, { body: { name: 'Mei Ling', passcode: '1234' } });
});

test('names are treated as text (no markup is interpreted by the API)', async () => {
  const { db } = setup();
  const { token, e } = await adminAndEvent(db);
  await join(db, e.code, '<img src=x onerror=alert(1)>');
  const v = await ok(db, 'GET', `/api/admin/events/${e.id}`, { token });
  assert.equal(v.members[0].name, '<img src=x onerror=alert(1)>'); // stored as-is; the UI escapes it
});

test('first-time admin setup: create once, then log in with it (no server secrets)', async () => {
  const db = freshDb();
  const noEnv = (method, path, body, token) => handle(db, { method, path, body, token, env: {}, now: clock });
  assert.equal((await noEnv('GET', '/api/admin/status')).json.configured, false);
  assert.equal((await noEnv('POST', '/api/admin/login', { email: 'a@b.co', password: 'whatever1' })).status, 503);
  assert.equal((await noEnv('POST', '/api/admin/setup', { email: 'nope', password: 'longenough' })).status, 400);
  assert.equal((await noEnv('POST', '/api/admin/setup', { email: 'boss@pgh.test', password: 'short' })).status, 400);
  const made = await noEnv('POST', '/api/admin/setup', { email: 'Boss@PGH.test', password: 'a good password' });
  assert.equal(made.status, 200);
  assert.equal((await noEnv('GET', '/api/admin/events', null, made.json.token)).status, 200);
  assert.equal((await noEnv('GET', '/api/admin/status')).json.configured, true);
  assert.equal((await noEnv('POST', '/api/admin/setup', { email: 'x@y.zz', password: 'another password' })).status, 409);
  assert.ok(!JSON.stringify(db).includes('a good password'));
  assert.equal((await noEnv('POST', '/api/admin/login', { email: 'boss@pgh.test', password: 'wrong password' })).status, 401);
  assert.equal((await noEnv('POST', '/api/admin/login', { email: 'BOSS@pgh.test', password: 'a good password' })).status, 200);
});

test('on the live server admin setup is switched off, so nobody can claim the admin account', async () => {
  const db = freshDb();
  const live = { NO_SETUP: true };
  const st = await handle(db, { method: 'GET', path: '/api/admin/status', env: live, now: clock });
  assert.deepEqual(st.json, { configured: false, canSetup: false });
  const r = await handle(db, { method: 'POST', path: '/api/admin/setup', body: { email: 'evil@x.co', password: 'long enough pass' }, env: live, now: clock });
  assert.equal(r.status, 403);
  assert.equal(db.admin, undefined);
  const withSecrets = { ...live, ADMIN_EMAIL: 'boss@pgh.test', ADMIN_PASSWORD: 'correct horse' };
  assert.equal((await handle(db, { method: 'POST', path: '/api/admin/login', body: { email: 'boss@pgh.test', password: 'correct horse' }, env: withSecrets, now: clock })).status, 200);
});

test('backup: export then import restores events, and kicks participants out to be safe', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 3);
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  const backup = await ok(db, 'GET', '/api/admin/export', { token });
  assert.equal(backup.events.length, 1);
  assert.ok(!JSON.stringify(backup).includes('sessions'));
  const other = setup().db; // a fresh server
  const { token: t2 } = await ok(other, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } });
  await fail(other, 'POST', '/api/admin/import', 400, { token: t2, body: { data: { v: 2 } } });
  const r = await ok(other, 'POST', '/api/admin/import', { token: t2, body: { data: backup } });
  assert.equal(r.events, 1);
  const view = await ok(other, 'GET', `/api/admin/events/${e.id}`, { token: t2 });
  assert.equal(view.members.length, 3);
  assert.equal(view.drawn, true);
  await ok(other, 'POST', `/api/join/${e.code}/login`, { body: { name: 'P1', passcode: '1234' } }); // passcodes survive the backup
  await fail(other, 'GET', '/api/admin/export', 401, { token: tokens[0] });
  const m = await ok(other, 'POST', `/api/admin/events/${e.id}/restart`, { token: t2 }); // ids keep working
  assert.equal(m.restarts, 1);
});

test('super admin creates sub admins with an email and password', async () => {
  const db = freshDb();
  const e = { ADMIN_EMAIL: 'boss@pgh.test', ADMIN_PASSWORD: 'correct horse' };
  const go = (method, path, body, token) => handle(db, { method, path, body, token, env: e, now: 1_700_000_000_000 });
  const boss = (await go('POST', '/api/admin/login', { email: 'boss@pgh.test', password: 'correct horse' })).json.token;
  assert.equal((await go('POST', '/api/admin/admins', { email: 'nope', password: 'helper-pass' }, boss)).status, 400);
  assert.equal((await go('POST', '/api/admin/admins', { email: 'h@pgh.test', password: 'short' }, boss)).status, 400);
  assert.equal((await go('POST', '/api/admin/admins', { email: 'BOSS@pgh.test', password: 'helper-pass' }, boss)).status, 409);
  const made = await go('POST', '/api/admin/admins', { email: 'Helper@pgh.test', password: 'helper-pass' }, boss);
  assert.equal(made.status, 200);
  assert.deepEqual(made.json.admins.map((a) => [a.email, a.password]), [['helper@pgh.test', 'helper-pass']]);
  assert.equal((await go('POST', '/api/admin/admins', { email: 'helper@pgh.test', password: 'other-pass1' }, boss)).status, 409);
  assert.ok(!JSON.stringify(db.admins.map((a) => a.hash + a.salt)).includes('helper-pass'));
  // the sub admin logs in with that email and password
  assert.equal((await go('POST', '/api/admin/login', { email: 'helper@pgh.test', password: 'wrongwrong' })).status, 401);
  const login = await go('POST', '/api/admin/login', { email: 'helper@pgh.test', password: 'helper-pass' });
  assert.equal(login.status, 200);
  const sub = login.json.token;
  assert.equal((await go('GET', '/api/admin/events', null, sub)).json.owner, false);
  assert.equal((await go('GET', '/api/admin/events', null, boss)).json.owner, true);
  // sub admins cannot see or manage admins
  assert.equal((await go('GET', '/api/admin/admins', null, sub)).status, 403);
  assert.equal((await go('POST', '/api/admin/admins', { email: 'x@pgh.test', password: 'longenough' }, sub)).status, 403);
  // changing the password logs them out and the old one stops working
  const id = made.json.admins[0].id;
  assert.equal((await go('PATCH', `/api/admin/admins/${id}`, { password: 'short' }, boss)).status, 400);
  const changed = await go('PATCH', `/api/admin/admins/${id}`, { password: 'new-password' }, boss);
  assert.equal(changed.json.admins[0].password, 'new-password');
  assert.equal((await go('GET', '/api/admin/events', null, sub)).status, 401);
  assert.equal((await go('POST', '/api/admin/login', { email: 'helper@pgh.test', password: 'helper-pass' })).status, 401);
  const again = await go('POST', '/api/admin/login', { email: 'helper@pgh.test', password: 'new-password' });
  assert.equal(again.status, 200);
  // removing ends their access
  await go('DELETE', `/api/admin/admins/${id}`, null, boss);
  assert.equal((await go('GET', '/api/admin/events', null, again.json.token)).status, 401);
  assert.equal((await go('POST', '/api/admin/login', { email: 'helper@pgh.test', password: 'new-password' })).status, 401);
});

test('sub admins have their own events; the super admin sees all and can remove them', async () => {
  const db = freshDb();
  const e = { ADMIN_EMAIL: 'boss@pgh.test', ADMIN_PASSWORD: 'correct horse' };
  const go = (method, path, body, token) => handle(db, { method, path, body, token, env: e, now: 1_700_000_000_000 });
  const ev = { max: 4, budget: 50, wishMax: 3, wishMin: 2 };
  const boss = (await go('POST', '/api/admin/login', { email: 'boss@pgh.test', password: 'correct horse' })).json.token;
  const sub = async (mail) => {
    await go('POST', '/api/admin/admins', { email: mail, password: 'sub-password' }, boss);
    return (await go('POST', '/api/admin/login', { email: mail, password: 'sub-password' })).json.token;
  };
  const a = await sub('a@pgh.test'), b = await sub('b@pgh.test');
  const bossEv = (await go('POST', '/api/admin/events', { name: 'Boss party', ...ev }, boss)).json;
  const aEv = (await go('POST', '/api/admin/events', { name: 'A party', ...ev }, a)).json;
  const names = async (t) => (await go('GET', '/api/admin/events', null, t)).json.events.map((x) => x.name).sort();
  assert.deepEqual(await names(a), ['A party']);
  assert.deepEqual(await names(b), []);
  assert.deepEqual(await names(boss), ['A party', 'Boss party']);
  // others cannot open, change or delete someone else's event
  assert.equal((await go('GET', `/api/admin/events/${aEv.id}`, null, b)).status, 404);
  assert.equal((await go('GET', `/api/admin/events/${bossEv.id}`, null, a)).status, 404);
  assert.equal((await go('DELETE', `/api/admin/events/${aEv.id}`, null, b)).status, 404);
  assert.equal((await go('GET', `/api/admin/events/${aEv.id}`, null, boss)).status, 200);
  // backup is super admin only
  assert.equal((await go('GET', '/api/admin/export', null, a)).status, 403);
  assert.equal((await go('GET', '/api/admin/export', null, boss)).status, 200);
  // removing a sub admin keeps their events, which move to the super admin
  const id = (await go('GET', '/api/admin/admins', null, boss)).json.admins.find((x) => x.email === 'a@pgh.test').id;
  await go('DELETE', `/api/admin/admins/${id}`, null, boss);
  assert.equal((await go('GET', '/api/admin/events', null, a)).status, 401);
  assert.equal((await go('GET', `/api/admin/events/${aEv.id}`, null, boss)).json.name, 'A party');
});

test('backup includes sub admins and restores them on a fresh server', async () => {
  const env2 = { ADMIN_EMAIL: 'boss@pgh.test', ADMIN_PASSWORD: 'correct horse' };
  const a = freshDb(), b = freshDb();
  const go = (db, method, path, body, token) => handle(db, { method, path, body, token, env: env2, now: 1_700_000_000_000 });
  const t1 = (await go(a, 'POST', '/api/admin/login', { email: 'boss@pgh.test', password: 'correct horse' })).json.token;
  await go(a, 'POST', '/api/admin/admins', { email: 'helper@pgh.test', password: 'helper-pass' }, t1);
  const sub = (await go(a, 'POST', '/api/admin/login', { email: 'helper@pgh.test', password: 'helper-pass' })).json.token;
  await go(a, 'POST', '/api/admin/events', { name: 'Mine', max: 4, budget: 50, wishMax: 2, wishMin: 1 }, sub);
  const backup = (await go(a, 'GET', '/api/admin/export', null, t1)).json;
  assert.equal(backup.admins.length, 1);
  const t2 = (await go(b, 'POST', '/api/admin/login', { email: 'boss@pgh.test', password: 'correct horse' })).json.token;
  assert.equal((await go(b, 'POST', '/api/admin/import', { data: { ...backup, admins: [{ id: 1 }] } }, t2)).status, 400);
  const r = await go(b, 'POST', '/api/admin/import', { data: backup }, t2);
  assert.equal(r.json.admins, 1);
  const again = await go(b, 'POST', '/api/admin/login', { email: 'helper@pgh.test', password: 'helper-pass' });
  assert.equal(again.status, 200);
  assert.equal((await go(b, 'GET', '/api/admin/events', null, again.json.token)).json.events.length, 1); // their event is theirs again
  // an older backup without admins leaves the current accounts alone
  const { admins, nextAdmin, ...old } = backup;
  await go(b, 'POST', '/api/admin/import', { data: old }, t2);
  assert.equal((await go(b, 'GET', '/api/admin/admins', null, t2)).json.admins.length, 1);
});

test('headcount can be raised or lowered before the draw, but never below the people already in', async () => {
  const { db } = setup();
  const { token, e } = await fullEvent(db, 3); // 3 approved, max 8
  await join(db, e.code, 'Waiting One'); // 1 more still waiting for approval
  const path = `/api/admin/events/${e.id}/headcount`;
  const before = await ok(db, 'GET', `/api/admin/events/${e.id}`, { token });
  // increase and decrease within what is allowed
  assert.equal((await ok(db, 'PATCH', path, { token, body: { max: 20 } })).max, 20);
  assert.equal((await ok(db, 'PATCH', path, { token, body: { max: 4 } })).max, 4);
  // below the 4 people already in (3 approved + 1 waiting): refused, with the numbers for the pop up
  const r = await fail(db, 'PATCH', path, 409, { token, body: { max: 2 } });
  assert.equal(r.members, 4); assert.equal(r.approved, 3); assert.equal(r.pending, 1); assert.equal(r.needRemove, 2);
  assert.match(r.error, /Remove or reject 2/);
  for (const bad of [1, 201, 'x', 3.5, null]) await fail(db, 'PATCH', path, 400, { token, body: { max: bad } });
  // nothing was removed or changed apart from the headcount
  const after = await ok(db, 'GET', `/api/admin/events/${e.id}`, { token });
  assert.equal(after.max, 4);
  assert.deepEqual(after.members, before.members);
  assert.equal(after.name, before.name); assert.equal(after.code, before.code);
  // removing someone makes room to go lower
  await ok(db, 'DELETE', `/api/admin/events/${e.id}/members/${after.members[0].id}`, { token });
  await ok(db, 'DELETE', `/api/admin/events/${e.id}/members/${after.members[1].id}`, { token });
  assert.equal((await ok(db, 'PATCH', path, { token, body: { max: 2 } })).max, 2);
  // joining respects the new limit
  await fail(db, 'POST', `/api/join/${e.code}/register`, 409, { body: { name: 'Too Late', passcode: '1234' } });
  // after the draw it is locked
  await ok(db, 'PATCH', path, { token, body: { max: 5 } });
  const members = (await ok(db, 'GET', `/api/admin/events/${e.id}`, { token })).members;
  for (const m of members) if (m.status !== 'approved') await ok(db, 'POST', `/api/admin/events/${e.id}/members/${m.id}/approve`, { token });
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  await fail(db, 'PATCH', path, 409, { token, body: { max: 9 } });
  // another admin's event is not reachable
  await fail(db, 'PATCH', path, 401, { body: { max: 9 } });
});

test('event setup can be edited before the draw, are locked after it, and unlock again on restart', async () => {
  const { db } = setup();
  const { token, e } = await fullEvent(db, 3);
  const path = `/api/admin/events/${e.id}/details`;
  const good = { name: 'Renamed party', desc: 'New description', max: 6, budget: 250, wishMax: 4, wishMin: 2 };
  const before = await ok(db, 'GET', `/api/admin/events/${e.id}`, { token });
  const r = await ok(db, 'PATCH', path, { token, body: good });
  assert.deepEqual([r.name, r.desc, r.max, r.budget, r.wishMax, r.wishMin], ['Renamed party', 'New description', 6, 250, 4, 2]);
  // people and the invitation link are untouched
  assert.equal(r.code, before.code);
  assert.deepEqual(r.members, before.members);
  // bad values change nothing
  for (const bad of [{ name: '' }, { max: 1 }, { max: 'x' }, { budget: 0 }, { wishMax: 11 }, { wishMin: 5 }]) await fail(db, 'PATCH', path, 400, { token, body: { ...good, ...bad } });
  // cannot go below the people already in; nothing else changes either
  const low = await fail(db, 'PATCH', path, 409, { token, body: { ...good, name: 'Should not stick', max: 2 } });
  assert.equal(low.needRemove, 1);
  assert.equal((await ok(db, 'GET', `/api/admin/events/${e.id}`, { token })).name, 'Renamed party');
  // raising the minimum sends people with fewer saved gifts back to "not saved"
  const tk = (await ok(db, 'POST', `/api/join/${e.code}/login`, { body: { name: 'P1', passcode: '1234' } })).token;
  await ok(db, 'PUT', '/api/me/wishlist', { token: tk, body: { wish: [{ desc: 'A' }, { desc: 'B' }] } });
  assert.equal((await ok(db, 'PATCH', path, { token, body: { ...good, wishMin: 3 } })).sentBack, 1);
  // locked after the draw
  await ok(db, 'POST', `/api/admin/events/${e.id}/draw`, { token });
  await fail(db, 'PATCH', path, 409, { token, body: good });
  // restart unlocks it
  await ok(db, 'POST', `/api/admin/events/${e.id}/restart`, { token });
  assert.equal((await ok(db, 'PATCH', path, { token, body: { ...good, name: 'After restart' } })).name, 'After restart');
  await fail(db, 'PATCH', path, 401, { body: good });
});

test('login tells the screen whether it is the super admin, so every page can show the right theme', async () => {
  const { db } = setup();
  const boss = await ok(db, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } });
  assert.equal(boss.owner, true);
  await ok(db, 'POST', '/api/admin/admins', { token: boss.token, body: { email: 'sub@pgh.test', password: 'sub-password' } });
  const sub = await ok(db, 'POST', '/api/admin/login', { body: { email: 'sub@pgh.test', password: 'sub-password' } });
  assert.equal(sub.owner, false);
});

test('two-step draw: draft as often as you like, nothing reaches participants until you confirm', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 5);
  const view = () => ok(db, 'GET', `/api/admin/events/${e.id}`, { token });
  const path = (x) => `/api/admin/events/${e.id}/${x}`;
  assert.equal((await view()).preview, null);
  await fail(db, 'POST', path('confirm'), 409, { token }); // nothing to confirm yet
  // draft 1
  const d1 = await ok(db, 'POST', path('preview'), { token });
  assert.equal(d1.drawn, false); assert.equal(d1.preview.n, 1);
  assert.equal(Object.keys(d1.preview.pairs).length, 5);
  assert.ok(d1.members.every((m) => m.target == null), 'a draft assigns nobody');
  // participants see nothing: still waiting, no recipient, cannot open an envelope
  const me = await ok(db, 'GET', '/api/me', { token: tokens[0] });
  assert.equal(me.event.drawn, false); assert.equal(me.recipient, null);
  await fail(db, 'POST', '/api/me/envelope', 409, { token: tokens[0] });
  // redraw many times: always valid (nobody gets themselves), and never the same as the draft before it
  let prev = d1.preview.pairs;
  for (let i = 2; i <= 25; i++) {
    const d = await ok(db, 'POST', path('preview'), { token });
    assert.equal(d.preview.n, i);
    for (const [giver, target] of Object.entries(d.preview.pairs)) assert.notEqual(Number(giver), target);
    assert.equal(new Set(Object.values(d.preview.pairs)).size, 5, 'everybody is gifted exactly once');
    assert.notDeepEqual(d.preview.pairs, prev); prev = d.preview.pairs;
  }
  // confirm sends exactly the last draft
  const done = await ok(db, 'POST', path('confirm'), { token });
  assert.equal(done.drawn, true); assert.equal(done.preview, null); assert.ok(done.sealCode);
  assert.equal(done.veiled, true); assert.ok(done.members.every((m) => m.target === null), 'hidden by default once sent');
  const shownBack = await ok(db, 'POST', path('unveil'), { token });
  for (const m of shownBack.members) assert.equal(m.target, prev[m.id]); // and it is exactly the last draft
  const after = await ok(db, 'GET', '/api/me', { token: tokens[0] });
  assert.equal(after.event.drawn, true);
  await ok(db, 'POST', '/api/me/envelope', { token: tokens[0] });
  // after confirming: no more drafts and no second confirm
  await fail(db, 'POST', path('preview'), 409, { token });
  await fail(db, 'POST', path('confirm'), 409, { token });
  // restart takes it back to before the draw, with no draft left over
  const re = await ok(db, 'POST', path('restart'), { token });
  assert.equal(re.drawn, false); assert.equal(re.preview, null);
  assert.equal((await ok(db, 'POST', path('preview'), { token })).preview.n, 1);
});

test('a draft is thrown away when the people in the event change, and cannot be confirmed', async () => {
  const { db } = setup();
  const { token, e } = await fullEvent(db, 4);
  const path = (x) => `/api/admin/events/${e.id}/${x}`;
  const first = await ok(db, 'POST', path('preview'), { token });
  assert.ok(first.preview);
  // someone new joins and is approved: the draft no longer covers everyone
  const t5 = await join(db, e.code, 'Late Lee');
  const lateId = (await ok(db, 'GET', `/api/admin/events/${e.id}`, { token })).members.find((m) => m.name === 'Late Lee').id;
  await ok(db, 'POST', `/api/admin/events/${e.id}/members/${lateId}/approve`, { token });
  assert.equal((await ok(db, 'GET', `/api/admin/events/${e.id}`, { token })).preview, null);
  await fail(db, 'POST', path('confirm'), 409, { token });
  const fresh = await ok(db, 'POST', path('preview'), { token });
  assert.equal(fresh.preview.n, 1); assert.equal(Object.keys(fresh.preview.pairs).length, 5);
  assert.equal((await ok(db, 'POST', path('confirm'), { token })).drawn, true);
  // at least two people are needed, and the one-step draw still works for older callers
  const solo = await adminAndEvent(db, { name: 'Solo' });
  await fail(db, 'POST', `/api/admin/events/${solo.e.id}/preview`, 409, { token: solo.token });
});

test('blind event (organiser also takes part): nobody can see who gives to whom, but the draw still works for everyone', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 5);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  const details = { name: 'Blind party', desc: '', max: 8, budget: 100, wishMax: 3, wishMin: 2 };
  assert.equal((await ok(db, 'GET', path(''), { token })).blind, false);
  assert.equal((await ok(db, 'PATCH', path('details'), { token, body: { ...details, blind: true } })).blind, true);
  // drafts: the admin gets no pairing at all
  const d = await ok(db, 'POST', path('preview'), { token });
  assert.equal(d.preview.n, 1); assert.equal(d.preview.pairs, null);
  assert.ok(!JSON.stringify(d).match(/"target":\s*\d/), 'no target ids anywhere in the admin view');
  await ok(db, 'POST', path('preview'), { token }); // can still draw again, blind
  // turning blind off (or on) throws the draft away, so it can never be used to peek
  const off = await ok(db, 'PATCH', path('details'), { token, body: { ...details, blind: false } });
  assert.equal(off.preview, null);
  await ok(db, 'PATCH', path('details'), { token, body: { ...details, blind: true } });
  await ok(db, 'POST', path('preview'), { token });
  const done = await ok(db, 'POST', path('confirm'), { token });
  assert.equal(done.drawn, true); assert.ok(done.members.every((m) => m.target === null), 'confirmed pairing is hidden too');
  assert.ok(!JSON.stringify(await ok(db, 'GET', path(''), { token })).match(/"target":\s*\d/));
  // yet every participant gets a real, different recipient and everybody is gifted exactly once
  const got = [];
  for (const [i, t] of tokens.entries()) {
    const r = await ok(db, 'POST', '/api/me/envelope', { token: t });
    assert.ok(r.recipient && r.recipient.name); got.push(r.recipient.name);
    assert.notEqual(r.recipient.name, 'P' + (i + 1), 'nobody gets themselves');
  }
  assert.equal(new Set(got).size, 5);
  assert.equal((await ok(db, 'GET', path(''), { token })).members.filter((m) => m.opened).length, 5, 'opened status is still visible');
  // locked after the draw like the rest of the setup
  await fail(db, 'PATCH', path('details'), 409, { token, body: { ...details, blind: false } });
  // a normal event is unchanged: the admin still sees the pairing
  const plain = await fullEvent(db, 3);
  const pd = await ok(db, 'POST', `/api/admin/events/${plain.e.id}/preview`, { token: plain.token });
  assert.equal(Object.keys(pd.preview.pairs).length, 3);
  // and creating an event blind from the start works
  const created = await ok(db, 'POST', '/api/admin/events', { token, body: { name: 'Born blind', max: 4, budget: 50, wishMax: 2, wishMin: 1, blind: true } });
  assert.equal(created.blind, true);
});

test('hide and show the names (no code): the draft can be hidden, and a confirmed draw is hidden by default', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 5);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  const draft = await ok(db, 'POST', path('preview'), { token });
  assert.ok(draft.preview.pairs); assert.equal(draft.veiled, false);
  // hide the draft: no code needed, and the server stops sending the names
  const hidden = await ok(db, 'POST', path('veil'), { token });
  assert.equal(hidden.veiled, true); assert.equal(hidden.preview.pairs, null);
  assert.ok(!JSON.stringify(hidden).match(/"target":\s*\d/));
  assert.equal((await ok(db, 'GET', path(''), { token })).preview.pairs, null);
  // no new draft while hidden
  await fail(db, 'POST', path('preview'), 409, { token });
  // it can still be confirmed while hidden
  assert.equal((await ok(db, 'POST', path('confirm'), { token })).drawn, true);
  // show again, then hide again: plain toggles
  const shown = await ok(db, 'POST', path('unveil'), { token });
  assert.equal(shown.veiled, false); assert.ok(shown.members.every((m) => typeof m.target === 'number'));
  assert.equal((await ok(db, 'POST', path('veil'), { token })).veiled, true);
  // participants still get real, different recipients whatever the screen shows
  const got = [];
  for (const t of tokens) got.push((await ok(db, 'POST', '/api/me/envelope', { token: t })).recipient.name);
  assert.equal(new Set(got).size, 5);
  // a fresh event: confirming sends the envelopes and hides the names by default, even from a visible draft
  const f = await fullEvent(db, 4);
  const fp = (x) => `/api/admin/events/${f.e.id}/${x}`;
  assert.equal((await ok(db, 'POST', fp('preview'), { token: f.token })).veiled, false);
  const sent = await ok(db, 'POST', fp('confirm'), { token: f.token });
  assert.equal(sent.drawn, true); assert.equal(sent.veiled, true); assert.ok(sent.members.every((m) => m.target === null));
  // restart wipes the pairing and the hiding together
  const re = await ok(db, 'POST', fp('restart'), { token: f.token });
  assert.equal(re.veiled, false); assert.equal(re.drawn, false);
  assert.equal((await ok(db, 'POST', fp('preview'), { token: f.token })).preview.n, 1);
  // a blind event has nothing to hide or show
  const bl = await ok(db, 'POST', '/api/admin/events', { token, body: { name: 'Blind', max: 4, budget: 50, wishMax: 2, wishMin: 1, blind: true } });
  await fail(db, 'POST', `/api/admin/events/${bl.id}/veil`, 409, { token });
  await fail(db, 'POST', `/api/admin/events/${bl.id}/unveil`, 409, { token });
  // the old one-step draw still works and is not hidden (the screen no longer uses it)
  const old = await fullEvent(db, 3);
  assert.ok((await ok(db, 'POST', `/api/admin/events/${old.e.id}/draw`, { token: old.token })).members.every((m) => typeof m.target === 'number'));
});

test('a hidden draft that gets thrown away does not leave the event stuck', async () => {
  const { db } = setup();
  const { token, e } = await fullEvent(db, 4);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  // nothing to hide before a draft exists
  await fail(db, 'POST', path('veil'), 409, { token });
  await ok(db, 'POST', path('preview'), { token });
  assert.equal((await ok(db, 'POST', path('veil'), { token })).veiled, true);
  // someone new is approved: the hidden draft is cleared
  await join(db, e.code, 'Late Lee');
  const lateId = (await ok(db, 'GET', path(''), { token })).members.find((m) => m.name === 'Late Lee').id;
  await ok(db, 'POST', `${path('members')}/${lateId}/approve`, { token });
  const now = await ok(db, 'GET', path(''), { token });
  assert.equal(now.preview, null);
  assert.equal(now.veiled, false, 'nothing is left to hide, so it is not shown as hidden');
  // and a new draw works and starts visible (this used to be refused with "The names are hidden")
  const fresh = await ok(db, 'POST', path('preview'), { token });
  assert.equal(fresh.veiled, false); assert.equal(fresh.preview.n, 1); assert.equal(Object.keys(fresh.preview.pairs).length, 5);
  // the real stuck state (setting left on, no draft) is also healed by simply drawing
  const g = await fullEvent(db, 3);
  const gp = (x) => `/api/admin/events/${g.e.id}/${x}`;
  db.events.find((x) => x.id === g.e.id).veil = true; // as it was saved before this fix
  assert.equal((await ok(db, 'GET', `/api/admin/events/${g.e.id}`, { token: g.token })).veiled, false);
  assert.equal((await ok(db, 'POST', gp('preview'), { token: g.token })).veiled, false);
  // a still-valid hidden draft keeps refusing a new draw, as designed
  await ok(db, 'POST', gp('veil'), { token: g.token });
  await fail(db, 'POST', gp('preview'), 409, { token: g.token });
});

test('cancel the draw: throws the draft away before anything is sent, and only before', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 4);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  // nothing to cancel is fine (nothing happens)
  const nothing = await ok(db, 'POST', path('cancel-draw'), { token });
  assert.equal(nothing.preview, null); assert.equal(nothing.drawn, false);
  // a visible draft is cancelled
  await ok(db, 'POST', path('preview'), { token });
  const c1 = await ok(db, 'POST', path('cancel-draw'), { token });
  assert.equal(c1.preview, null); assert.equal(c1.drawn, false); assert.equal(c1.veiled, false);
  await fail(db, 'POST', path('confirm'), 409, { token }); // nothing left to confirm
  // so is a hidden one, and a new draw starts visible afterwards
  await ok(db, 'POST', path('preview'), { token });
  await ok(db, 'POST', path('veil'), { token });
  const c2 = await ok(db, 'POST', path('cancel-draw'), { token });
  assert.equal(c2.veiled, false); assert.equal(c2.preview, null);
  const again = await ok(db, 'POST', path('preview'), { token });
  assert.equal(again.preview.n, 1); assert.equal(again.veiled, false); assert.ok(again.preview.pairs);
  // participants never noticed anything
  const me = await ok(db, 'GET', '/api/me', { token: tokens[0] });
  assert.equal(me.event.drawn, false); assert.equal(me.recipient, null);
  // once the envelopes are sent it is too late: Restart is the way
  await ok(db, 'POST', path('confirm'), { token });
  await fail(db, 'POST', path('cancel-draw'), 409, { token });
  assert.equal((await ok(db, 'POST', path('restart'), { token })).drawn, false);
  await fail(db, 'POST', path('cancel-draw'), 401, { body: {} });
});

test('export the result of the draw: only after it is sent, and only while the names are showing', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 4);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  await fail(db, 'GET', path('results'), 409, { token }); // nothing drawn yet
  await ok(db, 'POST', path('preview'), { token });
  await fail(db, 'GET', path('results'), 409, { token }); // a draft is not a result
  await ok(db, 'PUT', '/api/me/wishlist', { token: tokens[1], body: { wish: [{ desc: 'Blue mug', url: 'https://shop.test/mug' }, { desc: 'Surprise me' }] } });
  await ok(db, 'POST', path('confirm'), { token });
  // hidden by default once sent: the file would give the names away, so it is refused
  const refused = await fail(db, 'GET', path('results'), 409, { token });
  assert.match(refused.error, /hidden/i);
  // showing the names allows it
  const shown = await ok(db, 'POST', path('unveil'), { token });
  const res = await ok(db, 'GET', path('results'), { token });
  assert.equal(res.name, e.name); assert.equal(res.rows.length, 4);
  for (const row of res.rows) {
    const giver = shown.members.find((m) => m.no === row.no);
    const to = shown.members.find((m) => m.id === giver.target);
    assert.equal(row.giver, giver.name); assert.equal(row.to, to.name); assert.equal(row.toNo, to.no);
    assert.notEqual(row.giver, row.to);
  }
  assert.deepEqual(res.rows.map((r) => r.no), [1, 2, 3, 4], 'in giver order');
  const forBen = res.rows.find((r) => r.to === 'P2'); // P2 saved a wishlist with a link and one without
  assert.deepEqual(forBen.wishlist, ['Blue mug - https://shop.test/mug', 'Surprise me']);
  // hiding again closes it again
  await ok(db, 'POST', path('veil'), { token });
  await fail(db, 'GET', path('results'), 409, { token });
  // a blind event never exports a pairing
  const bl = await fullEvent(db, 3);
  await ok(db, 'PATCH', `/api/admin/events/${bl.e.id}/details`, { token: bl.token, body: { name: 'B', desc: '', max: 8, budget: 100, wishMax: 3, wishMin: 2, blind: true } });
  await ok(db, 'POST', `/api/admin/events/${bl.e.id}/preview`, { token: bl.token });
  await ok(db, 'POST', `/api/admin/events/${bl.e.id}/confirm`, { token: bl.token });
  await fail(db, 'GET', `/api/admin/events/${bl.e.id}/results`, 409, { token: bl.token });
  await fail(db, 'GET', path('results'), 401, {});
});

test('an admin invites another admin to run one event together; the invited admin accepts or rejects', async () => {
  const { db } = setup();
  const boss = (await ok(db, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } })).token;
  const mk = async (email) => {
    await ok(db, 'POST', '/api/admin/admins', { token: boss, body: { email, password: 'sub-password' } });
    return (await ok(db, 'POST', '/api/admin/login', { body: { email, password: 'sub-password' } })).token;
  };
  const A = await mk('a@pgh.test'), B = await mk('b@pgh.test'), C = await mk('c@pgh.test');
  const ev = await ok(db, 'POST', '/api/admin/events', { token: A, body: { name: 'Shared party', max: 8, budget: 100, wishMax: 3, wishMin: 1 } });
  const p = (x) => `/api/admin/events/${ev.id}${x ? '/' + x : ''}`;
  const inbox = (t) => ok(db, 'GET', '/api/admin/notifications', { token: t });
  const owned = await ok(db, 'GET', p(''), { token: A });
  assert.equal(owned.role, 'owner'); assert.deepEqual(owned.collaborators, []); assert.deepEqual(owned.invites, []); assert.equal(owned.ownerLabel, 'a@pgh.test');
  // who can be invited: an existing admin account, matched by email in any case
  await fail(db, 'POST', p('collaborators'), 404, { token: A, body: { email: 'nobody@pgh.test' } });
  await fail(db, 'POST', p('collaborators'), 400, { token: A, body: { email: '' } });
  await fail(db, 'POST', p('collaborators'), 409, { token: A, body: { email: 'boss@pgh.test' } }); // the super admin sees everything already
  await fail(db, 'POST', p('collaborators'), 409, { token: A, body: { email: 'A@PGH.test' } });   // already the owner
  await fail(db, 'POST', p('collaborators'), 404, { token: B, body: { email: 'c@pgh.test' } });   // B cannot even see the event yet
  // invite B: nothing is shared yet, but B has a notification with an open invitation
  const invited = await ok(db, 'POST', p('collaborators'), { token: A, body: { email: 'B@PGH.test' } });
  assert.deepEqual(invited.collaborators, []); assert.deepEqual(invited.invites.map((x) => x.email), ['b@pgh.test']);
  await fail(db, 'POST', p('collaborators'), 409, { token: A, body: { email: 'b@pgh.test' } }); // already invited
  await fail(db, 'GET', p(''), 404, { token: B });
  assert.deepEqual((await ok(db, 'GET', '/api/admin/events', { token: B })).events, []);
  const n1 = await inbox(B);
  assert.equal(n1.unread, 1); assert.equal(n1.items[0].type, 'invite'); assert.equal(n1.items[0].open, true);
  assert.equal(n1.items[0].eventId, ev.id); assert.equal(n1.items[0].eventName, 'Shared party'); assert.equal(n1.items[0].from, 'a@pgh.test');
  assert.equal((await inbox(A)).unread, 0);
  // C is invited and says no: nothing is shared, A is told, the invitation is gone
  await ok(db, 'POST', p('collaborators'), { token: A, body: { email: 'c@pgh.test' } });
  assert.equal((await inbox(C)).items[0].open, true);
  await ok(db, 'POST', `/api/admin/invites/${ev.id}/reject`, { token: C });
  await fail(db, 'POST', `/api/admin/invites/${ev.id}/reject`, 410, { token: C }); // answering twice
  await fail(db, 'POST', `/api/admin/invites/${ev.id}/accept`, 410, { token: C });
  await fail(db, 'GET', p(''), 404, { token: C });
  assert.equal((await inbox(C)).items[0].open, false);
  const afterNo = await inbox(A);
  assert.equal(afterNo.items[0].type, 'declined'); assert.equal(afterNo.items[0].from, 'c@pgh.test'); assert.equal(afterNo.unread, 1);
  assert.deepEqual((await ok(db, 'GET', p(''), { token: A })).invites.map((x) => x.email), ['b@pgh.test']);
  // B says yes: B now has the event, and A is told
  await fail(db, 'POST', `/api/admin/invites/${ev.id}/accept`, 410, { token: A }); // only the invited admin can answer
  assert.equal((await ok(db, 'POST', `/api/admin/invites/${ev.id}/accept`, { token: B })).ok, true);
  const list = (await ok(db, 'GET', '/api/admin/events', { token: B })).events;
  assert.equal(list.length, 1); assert.equal(list[0].role, 'collab'); assert.equal(list[0].by, 'a@pgh.test');
  const seen = await ok(db, 'GET', p(''), { token: B });
  assert.equal(seen.role, 'collab'); assert.equal(typeof seen.me, 'number'); assert.deepEqual(seen.invites, []);
  assert.equal((await inbox(A)).items[0].type, 'accepted');
  // reading clears the badge but keeps the messages
  await ok(db, 'POST', '/api/admin/notifications/read', { token: A });
  const read = await inbox(A);
  assert.equal(read.unread, 0); assert.equal(read.items.length, 2);
  // B runs the event together with A
  for (const n of ['P1', 'P2', 'P3']) await join(db, ev.code, n);
  for (const m of (await ok(db, 'GET', p(''), { token: B })).members) await ok(db, 'POST', p(`members/${m.id}/approve`), { token: B });
  assert.equal((await ok(db, 'PATCH', p('details'), { token: B, body: { name: 'Shared party 2', desc: '', max: 9, budget: 100, wishMax: 3, wishMin: 1 } })).name, 'Shared party 2');
  await ok(db, 'POST', p('preview'), { token: B });
  assert.equal((await ok(db, 'GET', p(''), { token: A })).preview.n, 1, 'A sees the draft B made');
  assert.equal((await ok(db, 'POST', p('confirm'), { token: A })).drawn, true);
  // what an added admin cannot do
  await fail(db, 'DELETE', p(''), 403, { token: B });
  await fail(db, 'POST', p('collaborators'), 403, { token: B, body: { email: 'c@pgh.test' } });
  // C is invited again and accepts; B cannot remove C
  await ok(db, 'POST', p('collaborators'), { token: A, body: { email: 'c@pgh.test' } });
  await ok(db, 'POST', `/api/admin/invites/${ev.id}/accept`, { token: C });
  const cId = (await ok(db, 'GET', p(''), { token: A })).collaborators.find((x) => x.email === 'c@pgh.test').id;
  await fail(db, 'DELETE', p(`collaborators/${cId}`), 403, { token: B });
  // the owner removes B: B loses access at once and is told
  const bId = seen.me;
  const after = await ok(db, 'DELETE', p(`collaborators/${bId}`), { token: A });
  assert.deepEqual(after.collaborators.map((x) => x.email), ['c@pgh.test']);
  await fail(db, 'GET', p(''), 404, { token: B });
  const bNotes = await inbox(B);
  assert.equal(bNotes.items[0].type, 'removed'); assert.equal(bNotes.items[0].from, 'a@pgh.test'); assert.equal(bNotes.unread, 2, 'the invitation B never opened, plus this one');
  // C leaves on their own, and A is told
  assert.equal((await ok(db, 'DELETE', p(`collaborators/${cId}`), { token: C })).left, true);
  await fail(db, 'GET', p(''), 404, { token: C });
  assert.equal((await inbox(A)).items[0].type, 'left');
  // the owner can take back an invitation that has not been answered
  await ok(db, 'POST', p('collaborators'), { token: A, body: { email: 'b@pgh.test' } });
  const cancelled = await ok(db, 'DELETE', p(`collaborators/${bId}`), { token: A });
  assert.deepEqual(cancelled.invites, []);
  assert.equal((await inbox(B)).items.find((x) => x.type === 'invite').open, false, 'the newest invitation shows as closed once taken back');
  await fail(db, 'POST', `/api/admin/invites/${ev.id}/accept`, 410, { token: B });
  // the super admin owns every event too: inviting from there tells the super admin when answered
  await ok(db, 'POST', p('collaborators'), { token: boss, body: { email: 'b@pgh.test' } });
  assert.equal((await inbox(B)).items[0].from, 'Super admin');
  await ok(db, 'POST', `/api/admin/invites/${ev.id}/accept`, { token: B });
  assert.equal((await inbox(boss)).items[0].type, 'accepted');
  // deleting an admin account clears their shared events, open invitations and inbox
  await ok(db, 'POST', p('collaborators'), { token: A, body: { email: 'c@pgh.test' } });
  const cAccount = (await ok(db, 'GET', '/api/admin/admins', { token: boss })).admins.find((x) => x.email === 'c@pgh.test').id;
  await ok(db, 'DELETE', `/api/admin/admins/${cAccount}`, { token: boss });
  assert.deepEqual((await ok(db, 'GET', p(''), { token: A })).invites, []);
  assert.equal(db.notices[String(cAccount)], undefined);
  // only the owner can delete, and then it is gone for everyone
  assert.equal((await call(db, 'DELETE', p(''), { token: A })).status, 200);
  await fail(db, 'GET', p(''), 409, { token: boss });
  await fail(db, 'GET', '/api/admin/notifications', 401, {});
});

test('the same admin can be logged in on several devices at once', async () => {
  const { db } = setup();
  const login = (email, password) => ok(db, 'POST', '/api/admin/login', { body: { email, password } });
  // super admin: three devices at once, all stay valid
  const phone = (await login('boss@pgh.test', 'correct horse')).token;
  const laptop = (await login('boss@pgh.test', 'correct horse')).token;
  const tablet = (await login('boss@pgh.test', 'correct horse')).token;
  assert.equal(new Set([phone, laptop, tablet]).size, 3);
  for (const t of [phone, laptop, tablet]) await ok(db, 'GET', '/api/admin/events', { token: t });
  // logging out on one device leaves the others signed in
  await ok(db, 'POST', '/api/admin/logout', { token: laptop });
  await fail(db, 'GET', '/api/admin/events', 401, { token: laptop });
  await ok(db, 'GET', '/api/admin/events', { token: phone });
  await ok(db, 'GET', '/api/admin/events', { token: tablet });
  // a sub admin too
  await ok(db, 'POST', '/api/admin/admins', { token: phone, body: { email: 'sub@pgh.test', password: 'sub-password' } });
  const s1 = (await login('sub@pgh.test', 'sub-password')).token;
  const s2 = (await login('sub@pgh.test', 'sub-password')).token;
  await ok(db, 'GET', '/api/admin/events', { token: s1 });
  await ok(db, 'GET', '/api/admin/events', { token: s2 });
  // two devices share one event without getting in each other's way
  const e = await ok(db, 'POST', '/api/admin/events', { token: s1, body: { name: 'Both devices', max: 4, budget: 50, wishMax: 2, wishMin: 1 } });
  assert.equal((await ok(db, 'GET', `/api/admin/events/${e.id}`, { token: s2 })).name, 'Both devices');
  // changing that admin's password signs out all of their devices at once
  const id = (await ok(db, 'GET', '/api/admin/admins', { token: phone })).admins[0].id;
  await ok(db, 'PATCH', `/api/admin/admins/${id}`, { token: phone, body: { password: 'new-password-1' } });
  await fail(db, 'GET', '/api/admin/events', 401, { token: s1 });
  await fail(db, 'GET', '/api/admin/events', 401, { token: s2 });
  await ok(db, 'GET', '/api/admin/events', { token: phone }); // the super admin's devices are not affected
});

test('only the super admin can export the result of a draw', async () => {
  const { db } = setup();
  const boss = (await ok(db, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } })).token;
  const mk = async (email) => {
    await ok(db, 'POST', '/api/admin/admins', { token: boss, body: { email, password: 'sub-password' } });
    return (await ok(db, 'POST', '/api/admin/login', { body: { email, password: 'sub-password' } })).token;
  };
  const A = await mk('a@pgh.test'), B = await mk('b@pgh.test');
  const ev = await ok(db, 'POST', '/api/admin/events', { token: A, body: { name: 'A event', max: 6, budget: 50, wishMax: 2, wishMin: 1 } });
  const p = (x) => `/api/admin/events/${ev.id}${x ? '/' + x : ''}`;
  for (const n of ['P1', 'P2', 'P3']) await join(db, ev.code, n);
  for (const m of (await ok(db, 'GET', p(''), { token: A })).members) await ok(db, 'POST', p(`members/${m.id}/approve`), { token: A });
  await ok(db, 'POST', p('preview'), { token: A }); await ok(db, 'POST', p('confirm'), { token: A }); await ok(db, 'POST', p('unveil'), { token: A });
  // the owner of the event, who is not the super admin, cannot export
  await fail(db, 'GET', p('results'), 403, { token: A });
  // nor can an admin who was invited to help (after accepting)
  await ok(db, 'POST', p('collaborators'), { token: A, body: { email: 'b@pgh.test' } });
  await ok(db, 'POST', `/api/admin/invites/${ev.id}/accept`, { token: B });
  await fail(db, 'GET', p('results'), 403, { token: B });
  // the super admin can
  assert.equal((await ok(db, 'GET', p('results'), { token: boss })).rows.length, 3);
  await fail(db, 'GET', p('results'), 401, {});
});

test('every draft is kept and the admin picks which one is sent', async () => {
  const { db } = setup();
  const { token, e, tokens } = await fullEvent(db, 5);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  await fail(db, 'POST', path('pick-draft'), 409, { token, body: { n: 1 } }); // nothing to pick yet
  const d1 = await ok(db, 'POST', path('preview'), { token });
  const d2 = await ok(db, 'POST', path('preview'), { token });
  const d3 = await ok(db, 'POST', path('preview'), { token });
  assert.deepEqual(d3.preview.versions.map((v) => v.n), [1, 2, 3]);
  assert.equal(d3.preview.picked, 3, 'the newest draft is picked by default');
  assert.deepEqual(d3.preview.pairs, d3.preview.versions[2].pairs);
  assert.deepEqual(d3.preview.versions[0].pairs, d1.preview.pairs); assert.deepEqual(d3.preview.versions[1].pairs, d2.preview.pairs);
  assert.notDeepEqual(d1.preview.pairs, d2.preview.pairs);
  // pick an earlier one: it becomes the one shown and the one that is sent
  await fail(db, 'POST', path('pick-draft'), 409, { token, body: { n: 99 } });
  await fail(db, 'POST', path('pick-draft'), 409, { token, body: { n: 0 } });
  const picked = await ok(db, 'POST', path('pick-draft'), { token, body: { n: 1 } });
  assert.equal(picked.preview.picked, 1); assert.deepEqual(picked.preview.pairs, d1.preview.pairs);
  assert.equal((await ok(db, 'GET', path(''), { token })).preview.picked, 1, 'the choice is remembered');
  assert.equal(picked.preview.versions.length, 3, 'nothing is thrown away by picking');
  // drawing again afterwards makes a new draft and picks it
  const d4 = await ok(db, 'POST', path('preview'), { token });
  assert.equal(d4.preview.n, 4); assert.equal(d4.preview.picked, 4);
  await ok(db, 'POST', path('pick-draft'), { token, body: { n: 2 } });
  // hidden drafts show no names at all, but can still be picked
  const hidden = await ok(db, 'POST', path('veil'), { token });
  assert.equal(hidden.preview.pairs, null); assert.ok(hidden.preview.versions.every((v) => v.pairs === null));
  assert.ok(!JSON.stringify(hidden).match(/"pairs":\{/), 'no pairing anywhere while hidden');
  assert.equal((await ok(db, 'POST', path('pick-draft'), { token, body: { n: 1 } })).preview.picked, 1);
  assert.equal((await ok(db, 'POST', path('pick-draft'), { token, body: { n: 2 } })).preview.picked, 2);
  // confirming sends exactly the picked draft (#2)
  const done = await ok(db, 'POST', path('confirm'), { token });
  assert.equal(done.drawn, true); assert.equal(done.drawnFrom, 2); assert.equal(done.preview, null);
  const shown = await ok(db, 'POST', path('unveil'), { token });
  for (const m of shown.members) assert.equal(m.target, d2.preview.pairs[m.id], 'draft #2 was sent');
  const got = [];
  for (const t of tokens) got.push((await ok(db, 'POST', '/api/me/envelope', { token: t })).recipient.name);
  assert.equal(new Set(got).size, 5);
  await fail(db, 'POST', path('pick-draft'), 409, { token, body: { n: 1 } }); // too late
  assert.equal((await ok(db, 'POST', path('restart'), { token })).drawnFrom, null);
});

test('drafts: only the last 20 are kept, cancel clears them, a draft saved the old way still works, blind events show none', async () => {
  const { db } = setup();
  const { token, e } = await fullEvent(db, 4);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  let last;
  for (let i = 0; i < 25; i++) last = await ok(db, 'POST', path('preview'), { token });
  assert.equal(last.preview.versions.length, 20);
  assert.equal(last.preview.versions[0].n, 6); assert.equal(last.preview.versions[19].n, 25); assert.equal(last.preview.picked, 25);
  const cancelled = await ok(db, 'POST', path('cancel-draw'), { token });
  assert.equal(cancelled.preview, null);
  assert.equal((await ok(db, 'POST', path('preview'), { token })).preview.n, 1, 'numbering starts again');
  // a draft stored before versions existed (one pairing, no list) is read as a single version and can be confirmed
  const doc = db.events.find((x) => x.id === e.id);
  const ids = doc.preview.ids, single = doc.preview.versions[0].pairs;
  doc.preview = { ids, pairs: single, at: 1, n: 7 };
  const legacy = await ok(db, 'GET', path(''), { token });
  assert.deepEqual(legacy.preview.versions.map((v) => v.n), [7]); assert.equal(legacy.preview.picked, 7);
  const sent = await ok(db, 'POST', path('confirm'), { token });
  assert.equal(sent.drawn, true); assert.equal(sent.drawnFrom, 7);
  // blind: drafts exist but no names are ever shown
  const b = await fullEvent(db, 3);
  await ok(db, 'PATCH', `/api/admin/events/${b.e.id}/details`, { token: b.token, body: { name: 'B', desc: '', max: 8, budget: 100, wishMax: 3, wishMin: 2, blind: true } });
  await ok(db, 'POST', `/api/admin/events/${b.e.id}/preview`, { token: b.token });
  const bd = await ok(db, 'POST', `/api/admin/events/${b.e.id}/preview`, { token: b.token });
  assert.equal(bd.preview.versions.length, 2); assert.ok(bd.preview.versions.every((v) => v.pairs === null)); assert.equal(bd.preview.pairs, null);
});

test('close a draft you do not want: the others keep their numbers, and the picked one is never lost by accident', async () => {
  const { db } = setup();
  const { token, e } = await fullEvent(db, 5);
  const path = (x) => `/api/admin/events/${e.id}${x ? '/' + x : ''}`;
  await fail(db, 'POST', path('discard-draft'), 409, { token, body: { n: 1 } }); // no drafts yet
  const d = [];
  for (let i = 0; i < 4; i++) d.push(await ok(db, 'POST', path('preview'), { token }));
  const pairsOf = (r, n) => r.preview.versions.find((v) => v.n === n).pairs;
  await ok(db, 'POST', path('pick-draft'), { token, body: { n: 2 } });
  // close #3 (not the picked one): #2 stays picked, numbers do not move
  const a = await ok(db, 'POST', path('discard-draft'), { token, body: { n: 3 } });
  assert.deepEqual(a.preview.versions.map((v) => v.n), [1, 2, 4]); assert.equal(a.preview.picked, 2);
  assert.deepEqual(pairsOf(a, 4), d[3].preview.pairs, 'the other drafts are untouched');
  await fail(db, 'POST', path('discard-draft'), 409, { token, body: { n: 3 } }); // already gone
  // close the picked one (#2): the newest left (#4) is picked instead
  const b = await ok(db, 'POST', path('discard-draft'), { token, body: { n: 2 } });
  assert.deepEqual(b.preview.versions.map((v) => v.n), [1, 4]); assert.equal(b.preview.picked, 4);
  assert.deepEqual(b.preview.pairs, d[3].preview.pairs);
  // a new draft gets a fresh number: numbers are never reused
  const c5 = await ok(db, 'POST', path('preview'), { token });
  assert.equal(c5.preview.picked, 5); assert.deepEqual(c5.preview.versions.map((v) => v.n), [1, 4, 5]);
  // what is sent is the picked one that is left
  await ok(db, 'POST', path('pick-draft'), { token, body: { n: 1 } });
  await ok(db, 'POST', path('discard-draft'), { token, body: { n: 5 } });
  const sent = await ok(db, 'POST', path('confirm'), { token });
  assert.equal(sent.drawnFrom, 1);
  await fail(db, 'POST', path('discard-draft'), 409, { token, body: { n: 1 } }); // too late
  // closing the last draft is the same as cancelling the draw
  await ok(db, 'POST', path('restart'), { token });
  await ok(db, 'POST', path('preview'), { token });
  await ok(db, 'POST', path('veil'), { token });
  const gone = await ok(db, 'POST', path('discard-draft'), { token, body: { n: 1 } });
  assert.equal(gone.preview, null); assert.equal(gone.veiled, false); assert.equal(gone.drawn, false);
  assert.equal((await ok(db, 'POST', path('preview'), { token })).preview.n, 1, 'numbering starts again from an empty list');
  await fail(db, 'POST', path('discard-draft'), 401, { body: { n: 1 } });
});

test('the super admin can see what each person wrote in their wishlist; other admins only see the count', async () => {
  const { db } = setup();
  const boss = (await ok(db, 'POST', '/api/admin/login', { body: { email: 'boss@pgh.test', password: 'correct horse' } })).token;
  await ok(db, 'POST', '/api/admin/admins', { token: boss, body: { email: 'a@pgh.test', password: 'sub-password' } });
  const A = (await ok(db, 'POST', '/api/admin/login', { body: { email: 'a@pgh.test', password: 'sub-password' } })).token;
  const ev = await ok(db, 'POST', '/api/admin/events', { token: A, body: { name: 'Wishes', max: 6, budget: 50, wishMax: 3, wishMin: 1 } });
  const p = (x) => `/api/admin/events/${ev.id}${x ? '/' + x : ''}`;
  const tk = {};
  for (const n of ['Mei', 'Ben', 'Cat']) tk[n] = await join(db, ev.code, n);
  for (const m of (await ok(db, 'GET', p(''), { token: A })).members) await ok(db, 'POST', p(`members/${m.id}/approve`), { token: A });
  await ok(db, 'PUT', '/api/me/wishlist', { token: tk.Mei, body: { wish: [{ desc: 'Blue mug', url: 'https://shop.test/mug' }, { desc: 'Surprise me' }] } });
  // an item saved the old way (a name and a price) still shows
  db.events.find((x) => x.id === ev.id).members.find((m) => m.name === 'Ben').wish = [{ name: 'Old book', price: 20 }];
  const sa = (await ok(db, 'GET', p(''), { token: boss })).members;
  const byName = (list, n) => list.find((m) => m.name === n);
  assert.deepEqual(byName(sa, 'Mei').wish, [{ desc: 'Blue mug', url: 'https://shop.test/mug' }, { desc: 'Surprise me', url: '' }]);
  assert.deepEqual(byName(sa, 'Ben').wish, [{ desc: 'Old book', url: '' }]);
  assert.deepEqual(byName(sa, 'Cat').wish, [], 'nothing saved yet');
  // the owner of the event, who is not the super admin, gets the count but not the contents
  const own = (await ok(db, 'GET', p(''), { token: A })).members;
  assert.equal(byName(own, 'Mei').wishCount, 2);
  assert.ok(own.every((m) => !('wish' in m)), 'no wishlist text for a normal admin');
  assert.ok(!JSON.stringify(await ok(db, 'GET', p(''), { token: A })).includes('Blue mug'));
  // an admin invited to help does not get it either
  await ok(db, 'POST', '/api/admin/admins', { token: boss, body: { email: 'b@pgh.test', password: 'sub-password' } });
  const B = (await ok(db, 'POST', '/api/admin/login', { body: { email: 'b@pgh.test', password: 'sub-password' } })).token;
  await ok(db, 'POST', p('collaborators'), { token: A, body: { email: 'b@pgh.test' } });
  await ok(db, 'POST', `/api/admin/invites/${ev.id}/accept`, { token: B });
  assert.ok((await ok(db, 'GET', p(''), { token: B })).members.every((m) => !('wish' in m)));
  // the super admin still sees it after an event update (it comes with every view of the event)
  assert.ok(byName((await ok(db, 'POST', p('preview'), { token: boss })).members, 'Mei').wish.length === 2);
});

test('an admin can ask which account they are logged in with', async () => {
  const { db } = setup();
  await fail(db, 'GET', '/api/admin/me', 401, {});
  // the super admin: whatever case they typed, the same account
  const boss = (await ok(db, 'POST', '/api/admin/login', { body: { email: 'BOSS@pgh.test', password: 'correct horse' } })).token;
  assert.deepEqual(await ok(db, 'GET', '/api/admin/me', { token: boss }), { email: 'boss@pgh.test', owner: true });
  // a sub admin: their own account, from their saved email
  await ok(db, 'POST', '/api/admin/admins', { token: boss, body: { email: 'Helper@PGH.test', password: 'sub-password' } });
  const sub = (await ok(db, 'POST', '/api/admin/login', { body: { email: ' HELPER@pgh.test ', password: 'sub-password' } })).token;
  assert.deepEqual(await ok(db, 'GET', '/api/admin/me', { token: sub }), { email: 'helper@pgh.test', owner: false });
  // two devices, two accounts: each login knows its own
  const sub2 = (await ok(db, 'POST', '/api/admin/login', { body: { email: 'helper@pgh.test', password: 'sub-password' } })).token;
  assert.equal((await ok(db, 'GET', '/api/admin/me', { token: sub2 })).email, 'helper@pgh.test');
  assert.equal((await ok(db, 'GET', '/api/admin/me', { token: boss })).email, 'boss@pgh.test');
  // a login made before accounts were recorded just has no email
  db.sessions[sub].email = undefined;
  assert.deepEqual(await ok(db, 'GET', '/api/admin/me', { token: sub }), { email: null, owner: false });
  // after logging out the login no longer works
  await ok(db, 'POST', '/api/admin/logout', { token: sub2 });
  await fail(db, 'GET', '/api/admin/me', 401, { token: sub2 });
});
