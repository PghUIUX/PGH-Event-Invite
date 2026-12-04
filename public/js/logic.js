// All the rules of the gift exchange live here.
// handle(db, request) is pure apart from mutating `db`, so the same code runs in the
// Node server (data.json) and in the Cloudflare Worker (Durable Object storage).

const DAY = 864e5;
const MIN = 6e4;
const enc = new TextEncoder();

export const freshDb = () => ({ v: 1, events: [], sessions: {}, admins: [], nextEvent: 1, nextMember: 1, adminFails: { n: 0, until: 0 } });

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

// A wishlist item is a short description plus an optional web link. Only http(s) links are accepted ("shop.com/x" gets https://).
const giftUrl = (v) => {
  const raw = typeof v === 'string' ? v.trim() : '';
  if (!raw) bad('Add a link to the gift.');
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw); } catch { bad('That link does not look right. Paste the full web address.'); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || /\s/.test(raw)) bad('That link does not look right. Paste the full web address.');
  if (u.href.length > 500) bad('That link is too long (500 characters at most).');
  return u.href;
};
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
// `blind` events (the organiser is taking part): nobody sees who gives to whom on the admin screens, not even the admin.
// `withWish`: only the super admin's screen gets what each person wrote in their wishlist; other admins get just the count.
const adminMember = (m, blind, withWish) => ({
  id: m.id, name: m.name, no: m.no, status: m.status, wishCount: m.wish.length, submitted: m.submitted,
  reset: m.reset, target: blind ? null : m.target, opened: !!m.opened,
  ...(withWish ? { wish: m.wish.map((g) => ({ desc: g.desc || g.name || '', url: g.url || '' })) } : {}), // older items had a name and price
});
function approvedIds(e) { return approvedOf(e).map((m) => m.id).sort((x, y) => x - y); }
function previewOf(e) { // the draft pairing, only while the approved people are still exactly the ones it was drawn for
  const ids = approvedIds(e);
  return e.preview && e.preview.ids.length === ids.length && e.preview.ids.every((v, i) => v === ids[i]) ? e.preview : null;
}
// Every draft that is drawn is kept (the last 20), numbered #1, #2, #3... The admin picks which one to send; a new draft is picked by default.
const MAX_DRAFTS = 20;
function versionsOf(pv) { return pv.versions || [{ n: pv.n, pairs: pv.pairs, at: pv.at }]; } // a draft saved before versions existed is just one
function pickedOf(pv) { const v = versionsOf(pv); return v.find((x) => x.n === (pv.picked ?? pv.n)) || v[v.length - 1]; }
// The names are only "hidden" while there is a pairing to hide (a valid draft, or a confirmed draw). If the draft is thrown away
// (for example someone was approved or removed), there is nothing left to hide, so the setting no longer applies.
function veiledNow(e) { return !!e.veil && (!!e.drawn || !!previewOf(e)); }
// Who is who on an event: the owner (the admin who made it, or the super admin), and other admins the owner has added.
const whoIs = (db, id) => (id == null ? 'Super admin' : ((db.admins || []).find((a) => a.id === id) || {}).email || 'Removed admin');
const adminEvent = (e, c) => ({
  id: e.id, name: e.name, desc: e.desc, max: e.max, budget: e.budget, wishMax: e.wishMax, wishMin: minReq(e),
  code: e.code, drawn: !!e.drawn, ended: !!e.ended, wishLocked: !!e.wishLocked, sealCode: e.sealCode || null,
  restarts: e.restarts || 0, blind: !!e.blind, veiled: veiledNow(e),
  members: e.members.map((m) => adminMember(m, e.blind || veiledNow(e), !!(c && c.token && c.db.sessions[c.token] && c.db.sessions[c.token].owner))),
  drawnFrom: e.drawnFrom || null,
  preview: (() => {
    const pv = previewOf(e);
    if (!pv) return null;
    const hide = e.blind || veiledNow(e), pk = pickedOf(pv);
    return { n: pv.n, at: pv.at, picked: pk.n, pairs: hide ? null : pk.pairs, versions: versionsOf(pv).map((v) => ({ n: v.n, at: v.at, pairs: hide ? null : v.pairs })) };
  })(),
  // 'owner' may share and delete the event; 'collab' (an admin added by the owner) can manage everything else.
  role: (() => { const s = c && c.token ? c.db.sessions[c.token] : null; return s ? (canOwn(s, e) ? 'owner' : 'collab') : null; })(),
  me: (() => { const s = c && c.token ? c.db.sessions[c.token] : null; return s && s.adminId != null ? s.adminId : null; })(),
  ownerLabel: c ? whoIs(c.db, e.ownerId) : null,
  collaborators: c ? (e.collaborators || []).map((id) => ({ id, email: whoIs(c.db, id) })) : [],
  invites: c ? (e.invites || []).map((i) => ({ id: i.adminId, email: whoIs(c.db, i.adminId) })) : [],
});
const summary = (e) => {
  const a = approvedOf(e);
  return {
    id: e.id, name: e.name, desc: e.desc, max: e.max, budget: e.budget, drawn: !!e.drawn, ended: !!e.ended, createdAt: e.createdAt || null, endedAt: e.endedAt || null,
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
// Sub admins are created by the super admin (the ADMIN_EMAIL login) with an email and password. They cannot manage other admins.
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
  return { token: newSession(c.db, { role: 'admin', owner: true, email }, 12 * 60 * MIN, c.now), owner: true };
});
route('POST', '/api/admin/login', async (c) => {
  if (!hasAdmin(c)) bad('Create the admin account first.', 503);
  const f = c.db.adminFails;
  if (f.until > c.now) bad(`Too many wrong tries. Try again in ${Math.ceil((f.until - c.now) / MIN)} minute(s).`, 429);
  const typed = String(c.body.email || '').trim().toLowerCase();
  const mail = await sha(typed);
  const pass = String(c.body.password || '');
  let okMail, okPass;
  if (c.env.ADMIN_EMAIL && c.env.ADMIN_PASSWORD) {
    okMail = same(mail, await sha(c.env.ADMIN_EMAIL.trim().toLowerCase()));
    okPass = same(await sha(pass), await sha(c.env.ADMIN_PASSWORD));
  } else {
    okMail = same(mail, c.db.admin.email);
    okPass = same(await sha(c.db.admin.salt + pass), c.db.admin.hash);
  }
  const owner = okMail && okPass;
  const extra = owner ? null : (c.db.admins || []).find((a) => same(a.emailHash, mail));
  const okExtra = !!extra && same(await sha(extra.salt + pass), extra.hash);
  if (!owner && !okExtra) {
    if (++f.n >= 10) { f.n = 0; f.until = c.now + 10 * MIN; }
    bad('Email or password is wrong.', 401);
  }
  f.n = 0;
  return { token: newSession(c.db, { role: 'admin', owner, adminId: extra ? extra.id : null, email: extra ? extra.email : typed }, 12 * 60 * MIN, c.now), owner };
});
// Which account this login is, so the screen can show it. (A login made before this existed has no email: null.)
route('GET', '/api/admin/me', (c) => { const s = admin(c); return { email: s.email || null, owner: !!s.owner }; });
route('POST', '/api/admin/logout', (c) => { delete c.db.sessions[c.token]; });

/* sub admins */
const owner = (c) => { if (!session(c, 'admin').owner) bad('Only the super admin can manage admins.', 403); };
// The super admin chooses each sub admin's email and password. The password is also kept readable so
// the super admin can see it in the list; it is never sent to anyone else. Login checks the salted hash.
const adminsView = (db) => ({
  admins: (db.admins || []).map((a) => ({ id: a.id, email: a.email, password: a.plain || '', createdAt: a.createdAt })),
});
route('GET', '/api/admin/admins', (c) => { owner(c); return adminsView(c.db); });
route('POST', '/api/admin/admins', async (c) => {
  owner(c);
  const email = text(c.body.email, 120, 'Email').toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) bad('Enter a valid email address.');
  const pw = String(c.body.password || '');
  if (pw.length < 8 || pw.length > 100) bad('Password must be 8 to 100 characters.');
  const eh = await sha(email);
  const ownerMail = c.env.ADMIN_EMAIL ? await sha(c.env.ADMIN_EMAIL.trim().toLowerCase()) : c.db.admin && c.db.admin.email;
  c.db.admins ||= []; c.db.nextAdmin ||= 1;
  if (eh === ownerMail || c.db.admins.some((a) => a.emailHash === eh)) bad('That email already has an admin account.', 409);
  const salt = rnd(8);
  c.db.admins.push({ id: c.db.nextAdmin++, email, emailHash: eh, salt, hash: await sha(salt + pw), plain: pw, createdAt: c.now });
  return adminsView(c.db);
});
route('PATCH', '/api/admin/admins/:aid', async (c) => {
  owner(c);
  const a = (c.db.admins || []).find((x) => x.id === Number(c.p.aid));
  if (!a) bad('Sub admin not found.', 404);
  const pw = String(c.body.password || '');
  if (pw.length < 8 || pw.length > 100) bad('Password must be 8 to 100 characters.');
  a.salt = rnd(8); a.hash = await sha(a.salt + pw); a.plain = pw;
  for (const t of Object.keys(c.db.sessions)) if (c.db.sessions[t].adminId === a.id) delete c.db.sessions[t]; // must log in again
  return adminsView(c.db);
});
route('DELETE', '/api/admin/admins/:aid', (c) => {
  owner(c);
  const id = Number(c.p.aid);
  c.db.admins = (c.db.admins || []).filter((a) => a.id !== id);
  for (const e of c.db.events) if (e.ownerId === id) e.ownerId = null; // their events move to the super admin, nothing is lost
  for (const e of c.db.events) {
    if (e.collaborators) e.collaborators = e.collaborators.filter((x) => x !== id); // and they leave shared events
    if (e.invites) e.invites = e.invites.filter((i) => i.adminId !== id);
  }
  if (c.db.notices) delete c.db.notices[String(id)];
  for (const t of Object.keys(c.db.sessions)) if (c.db.sessions[t].adminId === id) delete c.db.sessions[t]; // signed out at once
  return adminsView(c.db);
});

const admin = (c) => session(c, 'admin');

// Backup: everything the admin manages, as one JSON file.
route('GET', '/api/admin/export', (c) => {
  owner(c);
  return { v: 1, events: c.db.events, admins: c.db.admins || [], nextEvent: c.db.nextEvent, nextMember: c.db.nextMember, nextAdmin: c.db.nextAdmin || 1 };
});
route('POST', '/api/admin/import', (c) => {
  owner(c);
  const d = c.body.data;
  const ok = d && d.v === 1 && Array.isArray(d.events) && d.events.every((e) => e && typeof e.name === 'string' && typeof e.code === 'string' && Array.isArray(e.members) && Number.isInteger(e.id));
  if (!ok) bad('That file is not a gift exchange backup.');
  c.db.events = d.events;
  c.db.nextEvent = Math.max(Number(d.nextEvent) || 1, ...d.events.map((e) => e.id + 1));
  c.db.nextMember = Math.max(Number(d.nextMember) || 1, ...d.events.flatMap((e) => e.members.map((m) => m.id + 1)), 1);
  // Sub admin accounts come back too when the backup has them (older backups leave current accounts alone).
  if (d.admins !== undefined) {
    const good = Array.isArray(d.admins) && d.admins.every((a) => a && Number.isInteger(a.id) && ['email', 'emailHash', 'salt', 'hash'].every((k) => typeof a[k] === 'string'));
    if (!good) bad('That file is not a gift exchange backup.');
    c.db.admins = d.admins;
    c.db.nextAdmin = Math.max(Number(d.nextAdmin) || 1, ...d.admins.map((a) => a.id + 1), 1);
  }
  const ids = new Set((c.db.admins || []).map((a) => a.id));
  for (const [t, s] of Object.entries(c.db.sessions)) if (s.role === 'member' || (s.adminId != null && !ids.has(s.adminId))) delete c.db.sessions[t];
  return { ok: true, events: c.db.events.length, admins: (c.db.admins || []).length };
});
// The super admin sees every event. A sub admin sees only the events they created.
const canOwn = (s, e) => !!s.owner || (s.adminId != null && e.ownerId === s.adminId); // may share and delete the event
// The super admin sees every event, an admin sees the events they own and the ones another admin shared with them.
const mine = (s, e) => canOwn(s, e) || (s.adminId != null && (e.collaborators || []).includes(s.adminId));
function ev(c) {
  const s = admin(c);
  const e = c.db.events.find((x) => x.id === Number(c.p.id));
  if (!e || !mine(s, e)) bad('Event not found.', 404);
  return e;
}
function liveEv(c) {
  const e = ev(c);
  if (e.deletedAt) bad('This event is deleted. Undo the delete first.', 409);
  return e;
}

route('GET', '/api/admin/events', (c) => {
  const s = admin(c);
  const all = c.db.events.filter((e) => mine(s, e));
  const by = (e) => whoIs(c.db, e.ownerId);
  return {
    events: all.filter((e) => !e.deletedAt).map((e) => ({ ...summary(e), by: by(e), role: canOwn(s, e) ? 'owner' : 'collab', shared: (e.collaborators || []).length })),
    trash: all.filter((e) => e.deletedAt).map((e) => ({ id: e.id, name: e.name, members: e.members.length, deletedAt: e.deletedAt, purgeAt: e.deletedAt + 3 * DAY })),
    now: c.now,
    owner: !!s.owner,
  };
});
route('POST', '/api/admin/events', (c) => {
  const s = admin(c);
  const b = c.body;
  const name = text(b.name, 80, 'Event name');
  const desc = typeof b.desc === 'string' ? b.desc.trim().slice(0, 120) : '';
  const max = whole(b.max, 2, 200, 'Number of participants');
  const budget = money(b.budget, 100000, 'Budget');
  const wishMax = whole(b.wishMax, 1, 10, 'Maximum gifts');
  const wishMin = whole(b.wishMin, 1, wishMax, 'Minimum gifts to save');
  let code;
  do { code = `${slug(name)}-${rnd(2)}`; } while (c.db.events.some((e) => e.code === code));
  const e = { id: c.db.nextEvent++, name, desc, max, budget, wishMax, wishMin, code, drawn: false, ended: false, wishLocked: false, seq: 0, createdAt: c.now, members: [], ownerId: s.adminId ?? null, blind: c.body.blind === true };
  c.db.events.unshift(e);
  return adminEvent(e, c);
});
route('GET', '/api/admin/events/:id', (c) => adminEvent(liveEv(c), c));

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
  return { ...adminEvent(e, c), sentBack: back };
});
// Change the headcount (number of spots) any time before the draw, up or down. It only changes the limit:
// nobody is ever removed here. To go below the number of people already in, the admin removes people first.
route('PATCH', '/api/admin/events/:id/headcount', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The draw has started. Use Restart to change the headcount.', 409);
  const max = whole(c.body.max, 2, 200, 'Number of participants');
  const n = e.members.length;
  if (max < n) {
    const approved = approvedOf(e).length;
    bad(`There are already ${n} people in this event, so the headcount cannot go below ${n}. Remove or reject ${n - max} first.`, 409, { members: n, approved, pending: n - approved, needRemove: n - max });
  }
  e.max = max;
  return adminEvent(e, c);
});
// Edit everything from the create form (name, description, headcount, budget, gift limits) before the draw.
// All checks run first and nothing changes unless they all pass. The invitation link and people are never touched.
// After the draw it is locked; Restart brings the event back to before-draw and unlocks it again.
route('PATCH', '/api/admin/events/:id/details', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('Event setup is locked after the draw. Restart the event to edit it.', 409);
  const b = c.body;
  const name = text(b.name, 80, 'Event name');
  const desc = typeof b.desc === 'string' ? b.desc.trim().slice(0, 120) : '';
  const max = whole(b.max, 2, 200, 'Number of participants');
  const budget = money(b.budget, 100000, 'Budget');
  const wishMax = whole(b.wishMax, 1, 10, 'Maximum gifts');
  const wishMin = whole(b.wishMin, 1, wishMax, 'Minimum gifts to save');
  const n = e.members.length;
  if (max < n) {
    const approved = approvedOf(e).length;
    bad(`There are already ${n} people in this event, so the headcount cannot go below ${n}. Remove or reject ${n - max} first.`, 409, { members: n, approved, pending: n - approved, needRemove: n - max });
  }
  const most = Math.max(0, ...approvedOf(e).filter((m) => m.submitted).map((m) => m.wish.length));
  if (wishMax < most) bad(`Someone has already saved ${most} gifts. Choose ${most} or more for the maximum.`);
  // Blind (organiser is also a participant). Any change throws away the draft, so switching it off can never be used to peek.
  const blind = b.blind === undefined ? !!e.blind : b.blind === true;
  if (blind !== !!e.blind) e.preview = null;
  Object.assign(e, { name, desc, max, budget, wishMax, wishMin, blind });
  let back = 0;
  for (const m of approvedOf(e)) if (m.submitted && m.wish.length < wishMin) { m.submitted = false; back++; }
  return { ...adminEvent(e, c), sentBack: back };
});
route('POST', '/api/admin/events/:id/lock', (c) => {
  const e = liveEv(c);
  if (e.ended) bad('The event has ended.', 409);
  e.wishLocked = !!c.body.locked;
  return adminEvent(e, c);
});
route('POST', '/api/admin/events/:id/members/:mid/approve', (c) => {
  const e = liveEv(c);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m || m.status !== 'pending') bad('That person is not waiting for approval.', 409);
  if (e.drawn || e.ended) bad('The draw has started, so nobody new can join.', 409);
  if (approvedOf(e).length >= e.max) bad('The event is full.', 409);
  m.status = 'approved';
  m.no = ++e.seq;
  return adminEvent(e, c);
});
route('POST', '/api/admin/events/:id/members/:mid/reject', (c) => {
  const e = liveEv(c);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m || m.status !== 'pending') bad('That person is not waiting for approval.', 409);
  e.members = e.members.filter((x) => x !== m);
  killSessions(c.db, e.id, m.id);
  return adminEvent(e, c);
});
route('DELETE', '/api/admin/events/:id/members/:mid', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The draw is done, so people cannot be removed.', 409);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m) bad('Participant not found.', 404);
  e.members = e.members.filter((x) => x !== m);
  killSessions(c.db, e.id, m.id);
  return adminEvent(e, c);
});
route('POST', '/api/admin/events/:id/members/:mid/reset', (c) => {
  const e = liveEv(c);
  const m = e.members.find((x) => x.id === Number(c.p.mid));
  if (!m || m.reset !== 'requested') bad('There is no reset request for that person.', 409);
  m.reset = c.body.approve ? 'approved' : 'declined';
  return adminEvent(e, c);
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
  e.drawn = true; e.preview = null;
  e.sealCode = rnd(2).toUpperCase();
  return adminEvent(e, c);
});
// Restart: undo the draw so the event is back to collecting. Everyone's recipient is cleared, saved wishlists stay,
// and new people can join or be approved again. The admin may raise the participant limit to make room.
// Step 1: draw a DRAFT pairing. Only the admin sees it and nothing is sent to participants. Draw again as often as you like;
// each new draft avoids repeating the previous one when it can.
route('POST', '/api/admin/events/:id/preview', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The draw is already confirmed. Restart the event to draw again.', 409);
  if (e.veil && !previewOf(e)) e.veil = null; // the hidden draft is gone, so nothing is left to hide: a new draft starts visible
  if (e.veil) bad('The names are hidden. Show them before drawing again.', 409);
  const ids = approvedIds(e);
  if (ids.length < 2) bad('You need at least 2 approved participants.', 409);
  const prev = previewOf(e);
  const last = prev ? versionsOf(prev).slice(-1)[0] : null;
  const r = derange(ids, last ? last.pairs : {});
  const n = (prev ? prev.n : 0) + 1;
  const versions = [...(prev ? versionsOf(prev) : []), { n, pairs: Object.fromEntries(ids.map((id, i) => [id, r[i]])), at: c.now }].slice(-MAX_DRAFTS);
  e.preview = { ids, n, at: c.now, picked: n, versions }; // the newest draft is picked until the admin picks another
  return adminEvent(e, c);
});
// ---------- sharing an event with other admins, by invitation ----------
// The owner (or the main admin) invites another admin by the email of an existing admin account. Nothing is shared until
// that admin accepts. Each admin has a small inbox of notices (invitations and what happened to them).
const noticeKey = (s) => (s.owner ? 'main' : String(s.adminId));
const ownerKey = (e) => (e.ownerId == null ? 'main' : String(e.ownerId));
function notify(db, key, n, now) {
  db.notices ||= {};
  const list = (db.notices[key] ||= []);
  list.push({ id: rnd(4), at: now, read: false, ...n });
  if (list.length > 60) list.splice(0, list.length - 60);
}
const inviteOpen = (db, eventId, s) => {
  const e = db.events.find((x) => x.id === eventId && !x.deletedAt);
  return !!e && s.adminId != null && (e.invites || []).some((i) => i.adminId === s.adminId);
};

route('POST', '/api/admin/events/:id/collaborators', async (c) => {
  const s = admin(c);
  const e = liveEv(c);
  if (!canOwn(s, e)) bad('Only the owner of this event can invite admins.', 403);
  const email = String(c.body.email || '').trim().toLowerCase();
  if (!email) bad("Enter the admin's email.");
  const eh = await sha(email);
  const superMail = c.env.ADMIN_EMAIL ? await sha(c.env.ADMIN_EMAIL.trim().toLowerCase()) : c.db.admin && c.db.admin.email;
  if (eh === superMail) bad('The super admin can already see every event.', 409);
  const a = (c.db.admins || []).find((x) => x.emailHash === eh);
  if (!a) bad('There is no admin account with that email. The super admin creates admin accounts first.', 404);
  if (a.id === e.ownerId) bad('That admin already owns this event.', 409);
  if ((e.collaborators || []).includes(a.id)) bad('That admin is already on this event.', 409);
  e.invites ||= [];
  if (e.invites.some((i) => i.adminId === a.id)) bad('That admin has already been invited. Waiting for their answer.', 409);
  e.invites.push({ adminId: a.id, at: c.now, by: noticeKey(s) }); // who sent it, so the answer reaches them
  notify(c.db, String(a.id), { type: 'invite', eventId: e.id, eventName: e.name, from: whoIs(c.db, s.owner ? null : s.adminId) }, c.now);
  return adminEvent(e, c);
});
// The invited admin answers.
route('POST', '/api/admin/invites/:eid/accept', (c) => {
  const s = admin(c);
  const eid = Number(c.p.eid);
  if (!inviteOpen(c.db, eid, s)) bad('That invitation is no longer open.', 410);
  const e = c.db.events.find((x) => x.id === eid);
  const sent = e.invites.find((i) => i.adminId === s.adminId);
  e.invites = e.invites.filter((i) => i.adminId !== s.adminId);
  e.collaborators ||= [];
  if (!e.collaborators.includes(s.adminId)) e.collaborators.push(s.adminId);
  for (const k of new Set([sent.by ?? ownerKey(e), ownerKey(e)])) notify(c.db, k, { type: 'accepted', eventId: e.id, eventName: e.name, from: whoIs(c.db, s.adminId) }, c.now);
  return { ok: true, eventId: e.id };
});
route('POST', '/api/admin/invites/:eid/reject', (c) => {
  const s = admin(c);
  const eid = Number(c.p.eid);
  if (!inviteOpen(c.db, eid, s)) bad('That invitation is no longer open.', 410);
  const e = c.db.events.find((x) => x.id === eid);
  const sent = e.invites.find((i) => i.adminId === s.adminId);
  e.invites = e.invites.filter((i) => i.adminId !== s.adminId);
  for (const k of new Set([sent.by ?? ownerKey(e), ownerKey(e)])) notify(c.db, k, { type: 'declined', eventId: e.id, eventName: e.name, from: whoIs(c.db, s.adminId) }, c.now);
  return { ok: true };
});
// The owner cancels an open invitation or removes an admin; an admin can also leave on their own.
route('DELETE', '/api/admin/events/:id/collaborators/:aid', (c) => {
  const s = admin(c);
  const e = ev(c);
  const id = Number(c.p.aid);
  const leaving = s.adminId != null && id === s.adminId;
  if (!canOwn(s, e) && !leaving) bad('Only the owner of this event can remove admins.', 403);
  e.invites = (e.invites || []).filter((i) => i.adminId !== id); // cancels an invitation that has not been answered
  const was = (e.collaborators || []).includes(id);
  e.collaborators = (e.collaborators || []).filter((x) => x !== id);
  if (was && leaving && !canOwn(s, e)) notify(c.db, ownerKey(e), { type: 'left', eventId: e.id, eventName: e.name, from: whoIs(c.db, id) }, c.now);
  if (was && !leaving) notify(c.db, String(id), { type: 'removed', eventId: e.id, eventName: e.name, from: whoIs(c.db, s.owner ? null : s.adminId) }, c.now);
  return leaving && !canOwn(s, e) ? { ok: true, left: true } : adminEvent(e, c);
});
// Each admin's own notices.
route('GET', '/api/admin/notifications', (c) => {
  const s = admin(c);
  const list = (c.db.notices && c.db.notices[noticeKey(s)]) || [];
  return {
    items: list.slice().reverse().map((n) => (n.type === 'invite' ? { ...n, open: inviteOpen(c.db, n.eventId, s) } : n)),
    unread: list.filter((n) => !n.read).length,
  };
});
route('POST', '/api/admin/notifications/read', (c) => {
  const s = admin(c);
  for (const n of (c.db.notices && c.db.notices[noticeKey(s)]) || []) n.read = true;
  return { ok: true };
});
// The result of a confirmed draw as plain rows, for a download. A file would get around "hide names", so this is refused
// while the names are hidden (and always in a blind event); the admin has to show the names first.
route('GET', '/api/admin/events/:id/results', (c) => {
  if (!admin(c).owner) bad('Only the super admin can export the result.', 403);
  const e = liveEv(c);
  if (!e.drawn) bad('The draw has not been confirmed yet.', 409);
  if (e.blind) bad('The pairings are hidden from everyone in this event, so there is nothing to export.', 409);
  if (e.veil) bad('The names are hidden. Show them first to export.', 409);
  const by = (id) => e.members.find((m) => m.id === id);
  const rows = approvedOf(e).sort((a, b) => a.no - b.no).map((m) => {
    const t = by(m.target);
    return {
      no: m.no, giver: m.name, toNo: t ? t.no : null, to: t ? t.name : '',
      wishlist: t ? t.wish.map((g) => (g.desc || g.name || '') + (g.url ? ' - ' + g.url : '')) : [],
      opened: !!m.opened,
    };
  });
  return { name: e.name, sealCode: e.sealCode || null, rows };
});
// Cancel the draw before anything is sent: the draft is thrown away (nobody ever saw it) and the event goes back to collecting.
// After the envelopes are sent, the way to cancel is Restart.
route('POST', '/api/admin/events/:id/cancel-draw', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The envelopes are already sent. Use Restart to cancel the draw.', 409);
  e.preview = null; e.veil = null;
  return adminEvent(e, c);
});
// Choose which of the drafts will be sent when you confirm.
route('POST', '/api/admin/events/:id/pick-draft', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The draw is already confirmed.', 409);
  const pv = previewOf(e);
  if (!pv) bad('There are no drafts. Draw the names first.', 409);
  const n = Number(c.body.n);
  if (!versionsOf(pv).some((v) => v.n === n)) bad('That draft does not exist any more.', 409);
  e.preview = { ...pv, versions: versionsOf(pv), picked: n };
  return adminEvent(e, c);
});
// Close a draft you do not want. The numbers of the others stay as they are (and are never reused). If the picked draft is
// closed, the newest one left is picked. Closing the last one is the same as cancelling the draw.
route('POST', '/api/admin/events/:id/discard-draft', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The draw is already confirmed.', 409);
  const pv = previewOf(e);
  if (!pv) bad('There are no drafts.', 409);
  const n = Number(c.body.n);
  const versions = versionsOf(pv);
  if (!versions.some((v) => v.n === n)) bad('That draft does not exist any more.', 409);
  const rest = versions.filter((v) => v.n !== n);
  if (!rest.length) { e.preview = null; e.veil = null; return adminEvent(e, c); }
  const was = pv.picked ?? pv.n;
  e.preview = { ...pv, versions: rest, picked: was === n ? rest[rest.length - 1].n : was };
  return adminEvent(e, c);
});
// Step 2: confirm the draft. Only now do the envelopes go to participants.
route('POST', '/api/admin/events/:id/confirm', (c) => {
  const e = liveEv(c);
  if (e.drawn || e.ended) bad('The draw is already confirmed.', 409);
  const pv = previewOf(e);
  if (!pv) bad('There is no draft pairing for the people who are in now. Draw the names again first.', 409);
  const pk = pickedOf(pv); // the draft the admin picked is the one that is sent
  for (const m of approvedOf(e)) { m.target = pk.pairs[m.id]; m.opened = false; }
  e.drawn = true; e.preview = null; e.drawnFrom = pk.n;
  e.veil = true; // after sending, the names are hidden on screen by default (show them from the result list)
  e.sealCode = rnd(2).toUpperCase();
  return adminEvent(e, c);
});
// Hide the names on the admin screens (the server stops sending them), or show them again. The draft can be hidden by
// the person drawing; once the draw is confirmed the names are hidden by default. No code: the screen asks "are you sure?".
route('POST', '/api/admin/events/:id/veil', (c) => {
  const e = liveEv(c);
  if (e.blind) bad('The pairings are already hidden from everyone in this event.', 409);
  if (!e.drawn && !previewOf(e)) bad('There are no names to hide yet. Draw the names first.', 409);
  e.veil = true;
  return adminEvent(e, c);
});
route('POST', '/api/admin/events/:id/unveil', (c) => {
  const e = liveEv(c);
  if (e.blind) bad('The pairings are hidden from everyone in this event.', 409);
  e.veil = null;
  return adminEvent(e, c);
});
route('POST', '/api/admin/events/:id/restart', (c) => {
  const e = liveEv(c);
  if (!e.drawn || e.ended) bad('There is no draw to restart.', 409);
  if (c.body.max !== undefined && c.body.max !== '') {
    const max = whole(c.body.max, 2, 200, 'Number of participants');
    if (max < e.members.length) bad(`There are already ${e.members.length} people in this event. Choose ${e.members.length} or more.`);
    e.max = max;
  }
  for (const m of e.members) {
    m.target = null; m.opened = false;
    if (m.status === 'approved') { m.notices = []; note(m, 'The admin restarted the event. A new draw will be done later.', c.now); }
  }
  e.drawn = false; e.sealCode = null; e.preview = null; e.veil = null; e.drawnFrom = null;
  e.restarts = (e.restarts || 0) + 1;
  return adminEvent(e, c);
});
route('POST', '/api/admin/events/:id/end', (c) => {
  const e = liveEv(c);
  if (!e.drawn) bad('You can end an event after the draw.', 409);
  e.ended = true; e.endedAt = c.now;
  for (const [t, s] of Object.entries(c.db.sessions)) if (s.role === 'member' && s.eventId === e.id) delete c.db.sessions[t];
  return adminEvent(e, c);
});
route('DELETE', '/api/admin/events/:id', (c) => {
  const s = admin(c);
  const e = liveEv(c);
  if (!canOwn(s, e)) bad('Only the owner of this event can delete it.', 403);
  e.deletedAt = c.now;
  for (const [t, s] of Object.entries(c.db.sessions)) if (s.role === 'member' && s.eventId === e.id) delete c.db.sessions[t];
});
route('POST', '/api/admin/events/:id/undo', (c) => {
  const e = ev(c);
  if (!e.deletedAt) bad('That event is not deleted.', 409);
  delete e.deletedAt;
  return adminEvent(e, c);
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
  const wish = list.map((g) => {
    const desc = text(g && g.desc, 120, 'Short description');
    const has = g.url !== undefined && g.url !== null && String(g.url).trim() !== '';
    return has ? { url: giftUrl(g.url), desc } : { desc };
  });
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
