// All the rules of the gift exchange live here.
// handle(db, request) is pure apart from mutating `db`, so the same code runs in the
// Node server (data.json) and in the Cloudflare Worker (Durable Object storage).

const DAY = 864e5;
const MIN = 6e4;
const enc = new TextEncoder();

export const freshDb = () => ({ v: 1, events: [], sessions: {}, nextEvent: 1, nextMember: 1, adminFails: { n: 0, until: 0 } });

/* ---------- small helpers ---------- */
class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (message, status = 400, extra) => { throw new HttpError(status, message, extra); };

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const rnd = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const same = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};
function randInt(n) {
  const limit = Math.floor(2 ** 32 / n) * n;
  let x;
  do { x = crypto.getRandomValues(new Uint32Array(1))[0]; } while (x >= limit);
  return x % n;
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = randInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
// A random assignment where nobody draws themselves (and, if possible, nobody repeats `prev`).
function derange(ids, prev = {}) {
  let r, tries = 0;
  do { r = shuffle(ids.slice()); tries++; }
  while (r.some((v, i) => v === ids[i] || (tries < 300 && v === prev[ids[i]])));
  return r;
}

const text = (v, max, label) => {
  if (typeof v !== 'string') bad(`${label} is required.`);
  const s = v.trim().replace(/\s+/g, ' ');
  if (!s) bad(`${label} is required.`);
  if (s.length > max) bad(`${label} must be ${max} characters or fewer.`);
  return s;
};
const whole = (v, min, max, label) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) bad(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
};
const money = (v, max, label) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > max) bad(`${label} must be more than 0 and at most ${max}.`);
  return Math.round(n * 100) / 100;
};
const passcode = (v) => {
  if (typeof v !== 'string' || !/^\d{4}$/.test(v)) bad('Passcode must be exactly 4 digits.');
  return v;
};
const nameKey = (s) => s.trim().replace(/\s+/g, ' ').normalize('NFKC').toLowerCase();

const minReq = (e) => Math.min(e.wishMin || 1, e.wishMax);
const approvedOf = (e) => e.members.filter((m) => m.status === 'approved');
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 4) || 'evt';

function note(m, msg, now) {
  m.notices.push({ id: rnd(4), text: msg, at: now, seen: false });
  if (m.notices.length > 50) m.notices.splice(0, m.notices.length - 50);
}

/* ---------- views (what each kind of user may see) ---------- */
const publicEvent = (e) => ({
  name: e.name, budget: e.budget, wishMax: e.wishMax, wishMin: minReq(e),
  wishLocked: !!e.wishLocked, drawn: !!e.drawn, ended: !!e.ended,
});
const selfView = (e, m) => ({
  event: publicEvent(e),
  me: {
    id: m.id, name: m.name, no: m.no, status: m.status, wish: m.wish, submitted: m.submitted,
    opened: !!m.opened, notices: m.notices.filter((n) => !n.seen),
  },
  // The recipient is only revealed after the participant opens the envelope.
  recipient: e.drawn && m.opened && m.target ? recipientOf(e, m) : null,
});
function recipientOf(e, m) {
  const t = e.members.find((x) => x.id === m.target);
  return t ? { name: t.name, wish: t.wish } : null;
}
const adminMember = (m) => ({
  id: m.id, name: m.name, no: m.no, status: m.status, wishCount: m.wish.length, submitted: m.submitted,
  reset: m.reset, target: m.target, opened: !!m.opened,
});
const adminEvent = (e) => ({
  id: e.id, name: e.name, desc: e.desc, max: e.max, budget: e.budget, wishMax: e.wishMax, wishMin: minReq(e),
  code: e.code, drawn: !!e.drawn, ended: !!e.ended, wishLocked: !!e.wishLocked, sealCode: e.sealCode || null,
  redraws: e.redraws || 0, members: e.members.map(adminMember),
});
const summary = (e) => {
  const a = approvedOf(e);
  return {
    id: e.id, name: e.name, desc: e.desc, max: e.max, budget: e.budget, drawn: !!e.drawn, ended: !!e.ended,
    approved: a.length, pending: e.members.filter((m) => m.status === 'pending').length, saved: a.filter((m) => m.submitted).length,
  };
};

/* ---------- router ---------- */
const routes = [];
const route = (method, path, fn) =>
  routes.push([method, new RegExp('^' + path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn]);

export async function handle(db, { method, path, body, token, now = Date.now(), env = {} }) {
  try {
    purge(db, now);
    for (const [m, re, fn] of routes) {
      if (m !== method) continue;
      const hit = re.exec(path);
      if (!hit) continue;
      const out = await fn({ db, now, env, token, body: body && typeof body === 'object' ? body : {}, p: hit.groups || {} });
      return { status: 200, json: out ?? { ok: true } };
    }
    return { status: 404, json: { error: 'Not found' } };
  } catch (err) {
    if (err instanceof HttpError) return { status: err.status, json: { error: err.message, ...(err.extra || {}) } };
    console.error(err);
    return { status: 500, json: { error: 'Something went wrong. Please try again.' } };
  }
}

// Deleted events are removed for good after 3 days. Expired sessions are dropped.
function purge(db, now) {
  db.events = db.events.filter((e) => !e.deletedAt || now - e.deletedAt < 3 * DAY);
  for (const t of Object.keys(db.sessions)) if (db.sessions[t].exp < now) delete db.sessions[t];
}

const newSession = (db, data, ttl, now) => {
  const t = rnd(24);
  db.sessions[t] = { ...data, exp: now + ttl };
  return t;
};
function session(c, role) {
  const s = c.token && c.db.sessions[c.token];
  if (!s || s.exp < c.now || s.role !== role) bad('Please log in again.', 401);
  return s;
}

/* ---------- admin ---------- */
// On the live server the admin email and password come from secrets (env.ADMIN_EMAIL / env.ADMIN_PASSWORD)
// and the "create the admin" screen is switched off (env.NO_SETUP), so nobody can claim the admin account.
// For a quick local try-out without secrets, the first visitor can create the admin instead.
const hasAdmin = (c) => !!((c.env.ADMIN_EMAIL && c.env.ADMIN_PASSWORD) || c.db.admin);
route('GET', '/api/admin/status', (c) => ({ configured: hasAdmin(c), canSetup: !c.env.NO_SETUP && !hasAdmin(c) }));
route('POST', '/api/admin/setup', async (c) => {
  if (c.env.NO_SETUP) bad('Admin setup is turned off. Add ADMIN_EMAIL and ADMIN_PASSWORD as secrets on the server.', 403);
  if (hasAdmin(c)) bad('An admin account already exists.', 409);
  const email = text(c.body.email, 120, 'Email').toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) bad('Enter a valid email address.');
  const pw = String(c.body.password || '');
  if (pw.length < 8 || pw.length > 100) bad('Password must be 8 to 100 characters.');
  const salt = rnd(8);
  c.db.admin = { email: await sha(email), salt, hash: await sha(salt + pw) };
  return { token: newSession(c.db, { role: 'admin' }, 12 * 60 * MIN, c.now) };
});
route('POST', '/api/admin/login', async (c) => {
  if (!hasAdmin(c)) bad('Create the admin account first.', 503);
  const f = c.db.adminFails;
  if (f.until > c.now) bad(`Too many wrong tries. Try again in ${Math.ceil((f.until - c.now) / MIN)} minute(s).`, 429);
  const mail = await sha(String(c.body.email || '').trim().toLowerCase());
  const pass = String(c.body.password || '');
  let okMail, okPass;
  if (c.env.ADMIN_EMAIL && c.env.ADMIN_PASSWORD) {
    okMail = same(mail, await sha(c.env.ADMIN_EMAIL.trim().toLowerCase()));
    okPass = same(await sha(pass), await sha(c.env.ADMIN_PASSWORD));
  } else {
    okMail = same(mail, c.db.admin.email);
    okPass = same(await sha(c.db.admin.salt + pass), c.db.admin.hash);
  }
  if (!(okMail && okPass)) {
    if (++f.n >= 10) { f.n = 0; f.until = c.now + 10 * MIN; }
    bad('Email or password is wrong.', 401);
  }
  f.n = 0;
  return { token: newSession(c.db, { role: 'admin' }, 12 * 60 * MIN, c.now) };
});
route('POST', '/api/admin/logout', (c) => { delete c.db.sessions[c.token]; });

const admin = (c) => session(c, 'admin');

// Backup: everything the admin manages, as one JSON file.
route('GET', '/api/admin/export', (c) => {
  admin(c);
  return { v: 1, events: c.db.events, nextEvent: c.db.nextEvent, nextMember: c.db.nextMember };
});
route('POST', '/api/admin/import', (c) => {
  admin(c);
  const d = c.body.data;
  const ok = d && d.v === 1 && Array.isArray(d.events) && d.events.every((e) => e && typeof e.name === 'string' && typeof e.code === 'string' && Array.isArray(e.members) && Number.isInteger(e.id));
  if (!ok) bad('That file is not a gift exchange backup.');
  c.db.events = d.events;
  c.db.nextEvent = Math.max(Number(d.nextEvent) || 1, ...d.events.map((e) => e.id + 1));
  c.db.nextMember = Math.max(Number(d.nextMember) || 1, ...d.events.flatMap((e) => e.members.map((m) => m.id + 1)), 1);
  for (const [t, s] of Object.entries(c.db.sessions)) if (s.role === 'member') delete c.db.sessions[t];
  return { ok: true, events: c.db.events.length };
});
function ev(c) {
  admin(c);
  const e = c.db.events.find((x) => x.id === Number(c.p.id));
  if (!e) bad('Event not found.', 404);
  return e;
}
function liveEv(c) {
  const e = ev(c);
  if (e.deletedAt) bad('This event is deleted. Undo the delete first.', 409);
  return e;
}

route('GET', '/api/admin/events', (c) => {
  admin(c);
  return {
    events: c.db.events.filter((e) => !e.deletedAt).map(summary),
    trash: c.db.events.filter((e) => e.deletedAt).map((e) => ({ id: e.id, name: e.name, members: e.members.length, deletedAt: e.deletedAt, purgeAt: e.deletedAt + 3 * DAY })),
    now: c.now,
  };
});
route('POST', '/api/admin/events', (c) => {
  admin(c);
  const b = c.body;
  const name = text(b.name, 80, 'Event name');
  const desc = typeof b.desc === 'string' ? b.desc.trim().slice(0, 120) : '';
  const max = whole(b.max, 2, 200, 'Number of participants');
  const budget = money(b.budget, 100000, 'Budget');
  const wishMax = whole(b.wishMax, 1, 10, 'Maximum gifts');
  const wishMin = whole(b.wishMin, 1, wishMax, 'Minimum gifts to save');
  let code;
  do { code = `${slug(name)}-${rnd(2)}`; } while (c.db.events.some((e) => e.code === code));
  const e = { id: c.db.nextEvent++, name, desc, max, budget, wishMax, wishMin, code, drawn: false, ended: false, wishLocked: false, seq: 0, createdAt: c.now, members: [] };
  c.db.events.unshift(e);
  return adminEvent(e);
});
route('GET', '/api/admin/events/:id', (c) => adminEvent(liveEv(c)));

route('PATCH', '/api/admin/events/:id/settings', (c) => {
  const e = liveEv(c);
  if (e.drawn) bad('Limits are locked after the draw.', 409);
  const wishMax = whole(c.body.wishMax, 1, 10, 'Maximum gifts');
  const wishMin = whole(c.body.wishMin, 1, wishMax, 'Minimum gifts to save');
  const most = Math.max(0, ...approvedOf(e).filter((m) => m.submitted).map((m) => m.wish.length));
  if (wishMax < most) bad(`Someone has already saved ${most} gifts. Choose ${most} or more for the maximum.`);
  e.wishMax = wishMax; e.wishMin = wishMin;
  let back = 0;
  for (const m of approvedOf(e)) if (m.submitted && m.wish.length < wishMin) { m.submitted = false; back++; }
  return { ...adminEvent(e), sentBack: back };
});
route('POST', '/api/admin/events/:id/lock', (c) => {
  const e = liveEv(c);
  if (e.ended) bad('The event has ended.', 409);
  e.wishLocked = !!c.body.locked;
  return adminEvent(e);
});
route('POST', '/api/admin/events/:id/members/:mid/approve', (c) => {
  const e = liveEv(c);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m || m.status !== 'pending') bad('That person is not waiting for approval.', 409);
  if (e.drawn || e.ended) bad('The draw has started, so nobody new can join.', 409);
  if (approvedOf(e).length >= e.max) bad('The event is full.', 409);
  m.status = 'approved';
  m.no = ++e.seq;
  return adminEvent(e);
});
route('POST', '/api/admin/events/:id/members/:mid/reject', (c) => {
  const e = liveEv(c);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m || m.status !== 'pending') bad('That person is not waiting for approval.', 409);
  e.members = e.members.filter((x) => x !== m);
  killSessions(c.db, e.id, m.id);
  return adminEvent(e);
});
route('DELETE', '/api/admin/events/:id/members/:mid', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The draw is done, so people cannot be removed.', 409);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m) bad('Participant not found.', 404);
  e.members = e.members.filter((x) => x !== m);
  killSessions(c.db, e.id, m.id);
  return adminEvent(e);
});
route('POST', '/api/admin/events/:id/members/:mid/reset', (c) => {
  const e = liveEv(c);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m || m.reset !== 'requested') bad('There is no reset request for that person.', 409);
  m.reset = c.body.approve ? 'approved' : 'declined';
  return adminEvent(e);
});
function killSessions(db, eventId, memberId) {
  for (const [t, s] of Object.entries(db.sessions)) if (s.role === 'member' && s.eventId === eventId && s.memberId === memberId) delete db.sessions[t];
}

route('POST', '/api/admin/events/:id/draw', (c) => {
  const e = liveEv(c);
  const a = approvedOf(e);
  if (e.drawn) bad('The draw has already started.', 409);
  if (a.length < 2) bad('You need at least 2 approved participants.', 409);
  const r = derange(a.map((m) => m.id));
  a.forEach((m, i) => { m.target = r[i]; m.opened = false; });
  e.drawn = true;
  e.sealCode = rnd(2).toUpperCase();
  return adminEvent(e);
});
route('POST', '/api/admin/events/:id/redraw', (c) => {
  const e = liveEv(c);
  if (!e.drawn || e.ended) bad('There is no active draw to redo.', 409);
  const a = approvedOf(e);
  const prev = Object.fromEntries(a.map((m) => [m.id, m.target]));
  const r = derange(a.map((m) => m.id), prev);
  a.forEach((m, i) => {
    m.target = r[i]; m.opened = false; m.notices = [];
    note(m, 'The admin redrew the names. You have a new recipient.', c.now);
  });
  e.redraws = (e.redraws || 0) + 1;
  e.sealCode = rnd(2).toUpperCase();
  return adminEvent(e);
});
route('POST', '/api/admin/events/:id/end', (c) => {
  const e = liveEv(c);
  if (!e.drawn) bad('You can end an event after the draw.', 409);
  e.ended = true;
  for (const [t, s] of Object.entries(c.db.sessions)) if (s.role === 'member' && s.eventId === e.id) delete c.db.sessions[t];
  return adminEvent(e);
});
route('DELETE', '/api/admin/events/:id', (c) => {
  const e = liveEv(c);
  e.deletedAt = c.now;
  for (const [t, s] of Object.entries(c.db.sessions)) if (s.role === 'member' && s.eventId === e.id) delete c.db.sessions[t];
});
route('POST', '/api/admin/events/:id/undo', (c) => {
  const e = ev(c);
  if (!e.deletedAt) bad('That event is not deleted.', 409);
  delete e.deletedAt;
  return adminEvent(e);
});

/* ---------- participants (reached through the invitation link) ---------- */
function eventByCode(c) {
  const e = c.db.events.find((x) => x.code === c.p.code);
  if (!e) bad('This invitation link is not valid.', 404);
  if (e.deletedAt) bad('This event was removed by the admin.', 410, { state: 'removed' });
  if (e.ended) bad('This event has ended.', 410, { state: 'ended' });
  return e;
}
route('GET', '/api/join/:code', (c) => {
  const e = eventByCode(c);
  return { ...publicEvent(e), registrationOpen: !e.drawn && e.members.length < e.max };
});
route('POST', '/api/join/:code/register', async (c) => {
  const e = eventByCode(c);
  const name = text(c.body.name, 60, 'Your name');
  const pin = passcode(c.body.passcode);
  if (e.drawn) bad('The draw has started, so registration is closed.', 409);
  if (e.members.some((m) => nameKey(m.name) === nameKey(name))) bad('That name is already registered. Log in instead.', 409);
  if (e.members.length >= e.max) bad('This event is full. Contact the admin.', 409);
  const salt = rnd(8);
  const m = {
    id: c.db.nextMember++, name, salt, hash: await sha(salt + pin), status: 'pending', no: 0, wish: [], submitted: false,
    target: null, opened: false, reset: null, resetHash: null, notices: [], fails: 0, lockedUntil: 0,
  };
  e.members.push(m);
  return { token: newSession(c.db, { role: 'member', eventId: e.id, memberId: m.id }, 14 * DAY, c.now) };
});
route('POST', '/api/join/:code/login', async (c) => {
  const e = eventByCode(c);
  const name = nameKey(String(c.body.name || ''));
  const pin = String(c.body.passcode || '');
  const m = e.members.find((x) => nameKey(x.name) === name);
  if (m && m.lockedUntil > c.now) bad(`Too many wrong tries. Try again in ${Math.ceil((m.lockedUntil - c.now) / MIN)} minute(s), or use "Forgot passcode".`, 429);
  if (!m || !same(await sha(m.salt + pin), m.hash)) {
    if (m && ++m.fails >= 5) { m.fails = 0; m.lockedUntil = c.now + 15 * MIN; }
    bad('Name or passcode is wrong.', 401);
  }
  m.fails = 0;
  return { token: newSession(c.db, { role: 'member', eventId: e.id, memberId: m.id }, 14 * DAY, c.now) };
});
// The reply is the same whether or not the name exists, so names cannot be probed.
route('POST', '/api/join/:code/forgot', async (c) => {
  const e = eventByCode(c);
  const name = nameKey(String(c.body.name || ''));
  const m = e.members.find((x) => nameKey(x.name) === name);
  const resetToken = rnd(16);
  if (m && m.status === 'approved') { m.reset = 'requested'; m.resetHash = await sha(resetToken); }
  return { resetToken };
});
route('POST', '/api/join/:code/forgot/status', async (c) => {
  const e = eventByCode(c);
  const m = e.members.find((x) => nameKey(x.name) === nameKey(String(c.body.name || '')));
  if (!m || !m.resetHash || !same(await sha(String(c.body.resetToken || '')), m.resetHash)) return { state: 'waiting' };
  return { state: m.reset === 'approved' ? 'approved' : m.reset === 'declined' ? 'declined' : 'waiting' };
});
route('POST', '/api/join/:code/forgot/complete', async (c) => {
  const e = eventByCode(c);
  const pin = passcode(c.body.passcode);
  const m = e.members.find((x) => nameKey(x.name) === nameKey(String(c.body.name || '')));
  if (!m || m.reset !== 'approved' || !m.resetHash || !same(await sha(String(c.body.resetToken || '')), m.resetHash)) bad('This reset is not approved yet.', 403);
  m.salt = rnd(8); m.hash = await sha(m.salt + pin);
  m.reset = null; m.resetHash = null; m.fails = 0; m.lockedUntil = 0;
  return { token: newSession(c.db, { role: 'member', eventId: e.id, memberId: m.id }, 14 * DAY, c.now) };
});

function who(c) {
  const s = session(c, 'member');
  const e = c.db.events.find((x) => x.id === s.eventId);
  if (!e || e.deletedAt) bad('This event was removed by the admin.', 410, { state: 'removed' });
  if (e.ended) bad('This event has ended.', 410, { state: 'ended' });
  const m = e.members.find((x) => x.id === s.memberId);
  if (!m) bad('Your account was removed.', 401);
  return { e, m };
}
route('GET', '/api/me', (c) => { const { e, m } = who(c); return selfView(e, m); });
route('PUT', '/api/me/wishlist', (c) => {
  const { e, m } = who(c);
  if (m.status !== 'approved') bad('The admin has not approved you yet.', 409);
  if (e.wishLocked) bad('Wishlist editing is closed. You can edit again if the admin reopens it.', 409);
  const list = c.body.wish;
  if (!Array.isArray(list)) bad('Wishlist is required.');
  if (list.length < minReq(e)) bad(`Add at least ${minReq(e)} gift${minReq(e) > 1 ? 's' : ''} to save.`);
  if (list.length > e.wishMax) bad(`You can add at most ${e.wishMax} gift${e.wishMax > 1 ? 's' : ''}.`);
  const wish = list.map((g) => ({ name: text(g && g.name, 80, 'Gift name'), price: money(g && g.price, e.budget, `Price (budget is ${e.budget})`) }));
  const first = m.wish.length === 0;
  m.wish = wish; m.submitted = true;
  if (e.drawn) {
    const giver = approvedOf(e).find((x) => x.target === m.id);
    if (giver) note(giver, first ? 'Your recipient added their wishlist' : 'Your recipient updated their wishlist', c.now);
  }
  return selfView(e, m);
});
route('POST', '/api/me/envelope', (c) => {
  const { e, m } = who(c);
  if (!e.drawn || m.status !== 'approved' || !m.target) bad('The draw has not happened yet.', 409);
  m.opened = true;
  return selfView(e, m);
});
route('POST', '/api/me/notices/seen', (c) => {
  const { e, m } = who(c);
  m.notices.forEach((n) => { n.seen = true; });
  return selfView(e, m);
});
