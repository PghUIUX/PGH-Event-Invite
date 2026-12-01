import { api } from './api.js';
import { esc, rm, medal, plural, val, get, set, paint } from './util.js';

const POLL_MS = 20000;

let root = null;
let S = null;
let timer = null;
let code = '';
const tokKey = () => `gx-p-${code}`;
const rstKey = () => `gx-r-${code}`;
const tok = () => get(tokKey());

export function start(el, c) {
  root = el; code = c;
  S = { view: 'loading', info: null, me: null, recipient: null, tab: 'login', draft: [], editing: false, reveal: 'idle', err: '', busy: false, flash: '', forgot: null, state: '' };
  clearInterval(timer);
  timer = setInterval(poll, POLL_MS);
  boot();
}
export function stop() { clearInterval(timer); document.body.classList.remove('xmas'); root = null; S = null; }
export function external() { poll(); }

/* ---------- loading ---------- */
async function boot() {
  try {
    S.info = await api(`/api/join/${code}`);
  } catch (e) { return ended(e); }
  if (tok()) return loadMe();
  const r = safeJson(get(rstKey()));
  if (r) { S.tab = 'forgot'; S.forgot = r; checkReset(); }
  S.view = 'auth'; draw();
}
function safeJson(s) { try { return s ? JSON.parse(s) : null; } catch { return null; } }
function ended(e) {
  if (e.status === 410 || e.status === 404) { S.view = 'gone'; S.state = e.data?.state || (e.status === 404 ? 'invalid' : 'removed'); set(tokKey(), null); return draw(); }
  S.view = 'auth'; S.err = e.message; draw();
}
async function loadMe(quiet) {
  try {
    const r = await api('/api/me', { token: tok() });
    S.me = r.me; S.info = { ...S.info, ...r.event }; S.recipient = r.recipient; S.view = 'me';
    if (!quiet) S.err = '';
  } catch (e) {
    if (e.status === 401) { set(tokKey(), null); S.view = 'auth'; S.err = quiet ? '' : e.message; S.me = null; }
    else return ended(e);
  }
  draw();
}
async function poll() {
  if (S && S.view === 'auth' && S.forgot && S.forgot.state === 'waiting' && !document.hidden) return checkReset();
  if (!S || S.view !== 'me' || S.editing || S.busy || document.hidden || S.reveal === 'opening') return;
  const before = JSON.stringify([S.me, S.recipient, S.info]);
  try {
    const r = await api('/api/me', { token: tok() });
    if (JSON.stringify([r.me, r.recipient, { ...S.info, ...r.event }]) !== before) { S.me = r.me; S.recipient = r.recipient; S.info = { ...S.info, ...r.event }; draw(); }
  } catch (e) { if (e.status === 401 || e.status === 410) ended(e); }
}

/* ---------- actions ---------- */
async function run(fn) {
  S.busy = true; S.err = '';
  try { await fn(); } catch (e) { if (e.status === 410) return ended(e); S.err = e.message; if (e.status === 401 && S.view === 'me') { set(tokKey(), null); S.view = 'auth'; } }
  S.busy = false; draw();
}
export function act(name, el) {
  if (!S) return;
  switch (name) {
    case 'tab': S.tab = el.dataset.tab; S.err = ''; return draw();
    case 'register': return run(async () => {
      const r = await api(`/api/join/${code}/register`, { method: 'POST', body: { name: val('rName'), passcode: val('rPin') } });
      set(tokKey(), r.token); await loadMe();
    });
    case 'login': return run(async () => {
      const r = await api(`/api/join/${code}/login`, { method: 'POST', body: { name: val('lName'), passcode: val('lPin') } });
      set(tokKey(), r.token); await loadMe();
    });
    case 'forgot': return run(async () => {
      const name = val('fName').trim();
      if (!name) throw new Error('Enter your name.');
      const r = await api(`/api/join/${code}/forgot`, { method: 'POST', body: { name } });
      S.forgot = { name, resetToken: r.resetToken, state: 'waiting' }; set(rstKey(), JSON.stringify(S.forgot));
    });
    case 'forgot-again': S.forgot = null; set(rstKey(), null); S.err = ''; return draw();
    case 'forgot-check': return checkReset(true);
    case 'forgot-done': return run(async () => {
      if (val('nPin') !== val('nPin2')) throw new Error('The two passcodes do not match.');
      const r = await api(`/api/join/${code}/forgot/complete`, { method: 'POST', body: { name: S.forgot.name, resetToken: S.forgot.resetToken, passcode: val('nPin') } });
      set(rstKey(), null); S.forgot = null; set(tokKey(), r.token); S.tab = 'login'; await loadMe();
    });
    case 'back-login': S.tab = 'login'; S.forgot = null; set(rstKey(), null); S.err = ''; return draw();
    case 'logout': set(tokKey(), null); S.me = null; S.view = 'auth'; S.tab = 'login'; S.editing = false; S.err = ''; return draw();
    case 'refresh': return loadMe();
    case 'edit': if (S.info.wishLocked) return; S.draft = S.me.wish.map((g) => ({ ...g })); S.slots = 0; S.editing = true; S.flash = ''; S.err = ''; return draw();
    case 'cancel-edit': S.editing = false; S.draft = []; S.slots = 0; S.err = ''; return draw();
    case 'add-slot': S.draft = rawGifts(); S.slots = Math.min(S.info.wishMax, S.slots + 1); S.err = ''; return draw();
    case 'del-slot': { const rows = rawGifts(); rows.splice(Number(el.dataset.i), 1); S.draft = rows; S.slots = Math.max(1, S.slots - 1); S.err = ''; S.fresh = true; return draw(); }
    case 'save': return run(async () => {
      const r = await api('/api/me/wishlist', { method: 'PUT', body: { wish: readGifts() }, token: tok() });
      S.me = r.me; S.info = { ...S.info, ...r.event }; S.recipient = r.recipient; S.editing = false; S.draft = []; S.slots = 0;
      S.flash = S.info.drawn ? 'Saved. The person gifting to you has been told your wishlist changed.' : '';
    });
    case 'open-envelope': return openEnvelope();
    case 'seen': return run(async () => { const r = await api('/api/me/notices/seen', { method: 'POST', token: tok() }); S.me = r.me; });
  }
}
async function checkReset(manual) {
  if (!S.forgot) return;
  try {
    const r = await api(`/api/join/${code}/forgot/status`, { method: 'POST', body: { name: S.forgot.name, resetToken: S.forgot.resetToken } });
    S.forgot.state = r.state; set(rstKey(), JSON.stringify(S.forgot));
  } catch (e) { if (manual) S.err = e.message; }
  draw();
}
// One wishlist item: short description, then the link. Older items (name + price) still display.
function giftBody(g) {
  const title = g.desc || g.name || '';
  let link = '';
  if (g.url && /^https?:\/\//i.test(g.url)) {
    let host = g.url; try { host = new URL(g.url).hostname.replace(/^www\./, ''); } catch { /* show the raw link */ }
    link = '<br><a href="' + esc(g.url) + '" target="_blank" rel="noopener noreferrer"><small>🔗 ' + esc(host) + ' ↗</small></a>';
  } else if (g.price) link = '<br><small>' + rm(g.price) + '</small>';
  return '<b>' + esc(title) + '</b>' + link;
}
// The gift rows exactly as typed (no checks), so the form can add or remove a row without losing text.
function rawGifts() { return Array.from({ length: S.slots }, (_, i) => ({ desc: val('gDesc' + i), url: val('gUrl' + i) })); }
// Reads every gift row on the screen. A row needs a description; the link is optional.
function readGifts() {
  const { wishMin: min } = S.info, wish = [];
  for (let i = 0; i < S.slots; i++) {
    const desc = val('gDesc' + i).trim().replace(/\s+/g, ' '), url = val('gUrl' + i).trim();
    if (!desc && !url) continue;
    if (!desc) throw new Error('Gift ' + (i + 1) + ': add a short description.');
    if (!url) { wish.push({ desc }); continue; }
    let u = null;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : 'https://' + url); } catch { /* checked below */ }
    if (!u || !/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || /\s/.test(url)) throw new Error('Gift ' + (i + 1) + ': that link does not look right. Paste the full web address, or leave it empty.');
    wish.push({ desc, url: u.href });
  }
  if (wish.length < min) throw new Error('Fill in at least ' + min + ' gift' + (min > 1 ? 's' : '') + ' to save.');
  return wish;
}
async function openEnvelope() {
  S.busy = true; S.reveal = 'opening'; draw();
  try {
    const [r] = await Promise.all([api('/api/me/envelope', { method: 'POST', token: tok() }), new Promise((ok) => setTimeout(ok, 1600))]);
    S.me = r.me; S.recipient = r.recipient; S.reveal = 'open';
  } catch (e) { S.reveal = 'idle'; S.err = e.message; }
  S.busy = false; draw();
}

/* ---------- views ---------- */
const FX_MS = 3000;
// Confetti from the revealed name, on top of the page. Skipped for people who asked for less motion.
function burst() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const target = root.querySelector('.reveal-name');
  const r = target ? target.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 3, width: 0, height: 0 };
  const box = document.createElement('div');
  const colors = ['#D9A82B', '#EBCB7A', '#C8102E', '#E5484D', '#0E9F6E', '#1F8A5B']; // gold, red, green
  for (let i = 0; i < 46; i++) {
    const a = Math.PI * (1.1 + Math.random() * 0.8), v = 140 + Math.random() * 260; // fan upwards, then fall
    const c = document.createElement('i');
    c.className = 'confetti';
    c.style.cssText = '--x:' + (r.left + r.width / 2) + 'px;--y:' + (r.top + r.height / 2) + 'px;--c:' + colors[i % colors.length] +
      ';--dx:' + Math.round(Math.cos(a) * v) + 'px;--dy:' + Math.round(Math.sin(a) * v + 220 + Math.random() * 160) + 'px;--rot:' + Math.round(Math.random() * 900 - 450) + 'deg;--dur:' + (0.9 + Math.random() * 0.7).toFixed(2) + 's';
    box.appendChild(c);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 2000);
}
function draw() {
  if (!root || !S) return;
  S.glowOn = false;
  document.body.classList.toggle('xmas', S.view === 'me'); // festive background only after login
  const inner = S.view === 'loading' ? '<div class="loading">Loading…</div>' : S.view === 'gone' ? goneView() : S.view === 'auth' ? authView() : meView();
  // The glow keeps pulsing while the revealed card is on screen. It follows the clock, so a redraw does not restart the beat.
  const glow = S.glowOn ? ' glow" style="--t:' + ((Date.now() % 4800) / 1000).toFixed(2) + 's' : '';
  const card = `<div class="phone${glow}"><div class="brand"><b>PGH 收金哥</b></div>${inner}</div>`;
  // The corner pieces sit beside the card, not inside it, so their movement never makes the frosted card redraw.
  const corners = '<i class="corner tl"></i><i class="corner tr"></i><i class="corner bl"></i><i class="corner br"></i>';
  const page = S.view === 'me' ? `<div class="phone-wrap" style="--c:${((Date.now() % 3400) / 1000).toFixed(2)}s">${card}${corners}</div>` : card;
  paint(root, `${page}<p class="foot">PGH Gift Exchange</p>`, !!S.err || (!!root.querySelector('#gDesc0') && !S.fresh));
  S.fresh = false;
  if (S.fx && !S.fx.fired) { S.fx.fired = true; burst(); }
}
const head = (sub) => `<div class="center" style="margin-bottom:14px"><h2 style="margin:0">${esc(S.info.name)}</h2><small>Budget ${rm(S.info.budget)} per gift${sub ? ' · ' + sub : ''}</small></div>`;
const errBox = () => `<div class="err" role="alert">${esc(S.err)}</div>`;

function goneView() {
  const t = { ended: ['🏁', 'This event has ended', 'Accounts are one-time and only worked for this event, so this one is now closed.'],
    removed: ['🗑', 'This event was removed', 'The admin deleted this event, so your account for it is disabled. If this was a mistake, ask the admin to undo it.'],
    invalid: ['🔗', 'This link is not valid', 'Check the invitation link you were sent, or ask the admin for a new one.'] }[S.state] || ['🔗', 'Link not available', 'Ask the admin for help.'];
  return `<div class="center" style="padding:40px 0"><div class="big">${t[0]}</div><h2 style="margin-top:14px">${t[1]}</h2><p class="muted">${t[2]}</p></div>`;
}

function authView() {
  if (S.tab === 'forgot') return forgotView();
  const reg = S.tab === 'register';
  return `${head(S.info.registrationOpen === false ? 'registration closed' : '')}
    <div class="tabs"><button class="${reg ? 'on' : ''}" data-act="tab" data-tab="register">Create account</button><button class="${reg ? '' : 'on'}" data-act="tab" data-tab="login">Log in</button></div>
    ${reg ? `<form data-act="register"><label for="rName">Your name</label><input id="rName" maxlength="60" autocomplete="off" placeholder="As colleagues know you" required>
      <label for="rPin">Create 4-digit passcode</label><input id="rPin" class="pin" inputmode="numeric" pattern="\\d{4}" maxlength="4" type="password" placeholder="••••" autocomplete="new-password" required>
      ${errBox()}<button class="primary block" type="submit" ${S.busy || S.info.registrationOpen === false ? 'disabled' : ''}>Join event</button></form>
      <p class="note" style="margin-top:12px">You can only join through this invitation link, and the admin must approve you first.<br><b>One-time account:</b> it only works for this event and cannot be used for any other event.</p>`
    : `<form data-act="login"><label for="lName">Your name</label><input id="lName" autocomplete="username" placeholder="Name you registered with" required>
      <label for="lPin">4-digit passcode</label><input id="lPin" class="pin" inputmode="numeric" pattern="\\d{4}" maxlength="4" type="password" placeholder="••••" autocomplete="current-password" required>
      ${errBox()}<button class="primary block" type="submit" ${S.busy ? 'disabled' : ''}>Log in</button></form>
      <p class="center" style="margin-top:12px"><button class="sm" data-act="tab" data-tab="forgot">Forgot passcode?</button></p>`}`;
}
function forgotView() {
  const back = '<p class="center" style="margin-top:14px"><button class="sm" data-act="back-login">← Back to log in</button></p>';
  const f = S.forgot;
  if (!f) return `${head('Forgot passcode')}<p class="muted">Enter your name. The admin approves a reset, then you choose a new 4-digit passcode.</p>
    <form data-act="forgot"><label for="fName">Your name</label><input id="fName" autocomplete="off" placeholder="Name you registered with" required>${errBox()}
    <button class="primary block" type="submit" ${S.busy ? 'disabled' : ''}>Request reset</button></form>${back}`;
  if (f.state === 'approved') return `${head('Forgot passcode')}<div class="note g">Reset approved, ${esc(f.name)}. Choose a new passcode.</div>
    <form data-act="forgot-done"><label for="nPin">New 4-digit passcode</label><input id="nPin" class="pin" inputmode="numeric" pattern="\\d{4}" maxlength="4" type="password" placeholder="••••" autocomplete="new-password" required>
    <label for="nPin2">Confirm passcode</label><input id="nPin2" class="pin" inputmode="numeric" pattern="\\d{4}" maxlength="4" type="password" placeholder="••••" autocomplete="new-password" required>${errBox()}
    <button class="primary block" type="submit" ${S.busy ? 'disabled' : ''}>Save &amp; log in</button></form>`;
  if (f.state === 'declined') return `${head('Forgot passcode')}<div class="center" style="padding:14px 0"><div class="big">✕</div><h2 style="margin-top:12px">Request declined</h2><p class="muted">The admin did not approve this reset. Please contact the admin directly.</p><button class="primary" data-act="forgot-again">Ask again</button></div>${back}`;
  return `${head('Forgot passcode')}<div class="center" style="padding:14px 0"><div class="big">⏳</div><h2 style="margin-top:12px">Waiting for the admin</h2><p class="muted">Your reset request was sent. Check again once the admin has approved it.</p>${errBox()}<button class="primary" data-act="forgot-check">Check again</button></div>${back}`;
}

function meView() {
  const { me, info } = S;
  const banner = me.status === 'approved' && info.wishLocked && !info.ended ? '<div class="note" style="margin-bottom:12px">🔒 <b>Wishlist editing is closed.</b> You cannot add, change or save until the admin reopens it.</div>' : '';
  let b;
  if (me.status === 'pending') b = pendingView();
  else if (info.drawn) b = S.editing ? wishView() : resultView();
  else if (info.wishLocked && !me.submitted) b = closedView();
  else if (me.submitted && !S.editing) b = waitView();
  else b = wishView();
  return banner + b;
}
const logoutBtn = '<p class="center" style="margin-top:12px"><button class="sm" data-act="refresh">↻ Refresh</button> <button class="sm" data-act="logout">Log out</button></p>';
function pendingView() {
  return `${head('')}<div class="center" style="padding:20px 0"><div class="big">⏳</div><h2 style="margin-top:12px">Waiting for approval</h2><p class="muted">Thanks, ${esc(S.me.name)}. The admin will approve your request. This page updates by itself.</p>
    ${errBox()}</div>${logoutBtn}`;
}
function closedView() {
  return `${head('Hi ' + esc(S.me.name))}<div class="center" style="padding:20px 0"><div class="big">🔒</div><h2 style="margin-top:12px">Wishlist editing is closed</h2><p class="muted">You did not save a wishlist before it closed. You can add gifts if the admin reopens editing.</p></div>${logoutBtn}`;
}
function wishView() {
  const { info, me } = S, d = S.draft, N = info.wishMax, min = info.wishMin, gs = min > 1 ? 'gifts' : 'gift';
  if (!S.slots) S.slots = Math.min(N, Math.max(1, min, d.length));
  const rows = Array.from({ length: S.slots }, (_, i) => {
    const g = d[i] || {};
    return `<div class="gift"><div class="row" style="margin-bottom:4px"><span class="n">${medal(i)}</span><b class="grow">Gift ${i + 1}</b>${i < min ? '<small>required</small>' : `<small>optional</small><button class="danger sm" style="margin-left:8px" data-act="del-slot" data-i="${i}">Remove</button>`}</div>
      <label for="gDesc${i}" style="margin-top:0">Short description</label><input id="gDesc${i}" maxlength="120" value="${esc(g.desc || g.name || '')}" placeholder="e.g. Coffee tumbler, black, 500ml" autocomplete="off">
      <label for="gUrl${i}">Link (optional)</label><input id="gUrl${i}" type="text" inputmode="url" maxlength="500" value="${esc(g.url || '')}" placeholder="https://shopee.com.my/..." autocomplete="off"></div>`;
  }).join('');
  return `${head('Hi ' + esc(me.name))}
    <div class="card flat" style="margin-top:14px;padding:14px"><h3>My wishlist</h3>
    <p class="muted"><small>Fill in at least ${min} ${gs}. You can add up to ${N}. Add a link if you have one, or just describe what you would love. Your Secret Santa will pick from these.</small></p>
    ${rows}${S.slots < N ? '<button class="block" type="button" data-act="add-slot">+ Add another gift</button><p class="center" style="margin:6px 0 0"><small>' + S.slots + ' of up to ' + N + '</small></p>' : '<p class="center" style="margin:6px 0 0"><small>You have reached the maximum of ' + N + '.</small></p>'}${errBox()}</div>
    <button class="primary block" ${S.busy ? 'disabled' : ''} data-act="save">Save</button>
    ${S.editing ? '<button class="block" style="margin-top:8px" data-act="cancel-edit">Cancel, keep my old wishlist</button>' : ''}
    <p class="note" style="margin-top:10px">${info.drawn ? 'When you save, the person gifting to you gets an update with your latest wishlist.' : 'You can keep editing until the admin closes wishlist editing.'}</p>${logoutBtn}`;
}
function waitView() {
  const { me, info } = S;
  return `${head('Hi ' + esc(me.name))}<div class="center" style="padding:6px 0 14px"><div class="big">✓</div><h2 style="margin-top:10px">Wishlist saved</h2>
    <p class="muted">You can still change it until the admin closes wishlist editing.</p></div>
    <div class="card flat" style="padding:12px;margin-top:10px"><b>Your wishlist</b>${me.wish.map((g, i) => `<div class="row" style="margin-top:6px"><span>${medal(i)}</span><span class="grow">${giftBody(g)}</span></div>`).join('')}</div>
    ${info.wishLocked ? '' : '<p class="center" style="margin-top:12px"><button class="primary" data-act="edit">Edit my wishlist</button></p>'}${logoutBtn}`;
}
function resultView() {
  const { me, info } = S, t = S.recipient;
  if (!me.opened || S.reveal === 'opening') {
    S.fxSeen = false; S.fx = null;
    return `${head('Draw is open')}<div class="center"><div class="letter ${S.reveal === 'opening' ? 'opening' : ''}">✉</div><h2>Your mystery envelope</h2>
      <p class="muted">Someone is waiting for the perfect gift from you.</p>${errBox()}<button class="primary" ${S.reveal === 'opening' ? 'disabled' : ''} data-act="open-envelope">Open my envelope</button></div>${logoutBtn}`;
  }
  const notices = me.notices.length ? `<div class="note" style="margin-bottom:12px"><b>🔔 ${plural(me.notices.length, 'update')}</b><br>${me.notices.map((n) => esc(n.text) + ' · ' + new Date(n.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })).join('<br>')}<br><button class="sm" style="margin-top:6px" data-act="seen">Got it</button></div>` : '';
  if (!S.fxSeen) { S.fxSeen = true; S.fx = { at: Date.now(), fired: false }; setTimeout(() => { if (S) S.fx = null; }, FX_MS); }
  S.glowOn = true;
  const fxOn = !!S.fx;
  const up = fxOn ? ' fx-up' : '';
  return `<div class="fx">${head('Draw complete')}${notices}
    <div class="center"><small class="${fxOn ? 'fx-up' : ''}" style="--i:0">🥂 YOU ARE GIVING A GIFT TO</small><h1 class="${fxOn ? 'reveal-name' : ''}" style="font-size:32px;margin:4px 0 2px">${esc(t ? t.name : '')}</h1><small class="${fxOn ? 'fx-up' : ''}" style="--i:4">Budget up to ${rm(info.budget)}</small></div>
    <div class="card flat gift other${up}" style="--i:5;margin-top:14px;padding:12px;border-style:solid"><h3>${esc(t ? t.name : '')}'s wishlist</h3>
      ${t && t.wish.length ? t.wish.map((g, i) => `<div class="gift"><div class="row"><span class="n">${medal(i)}</span><div class="grow">${giftBody(g)}</div></div></div>`).join('') : '<p class="muted"><small>No wishlist yet. You will get an update when they save one.</small></p>'}</div>
    <div class="card flat${up}" style="--i:6;padding:12px;margin-top:10px"><div class="row"><b class="grow">My wishlist</b>${info.wishLocked ? '<span class="pill">Editing closed</span>' : `<button class="sm" data-act="edit">${me.wish.length ? 'Edit' : 'Add wishlist'}</button>`}</div>
      ${S.flash ? `<p class="note g" style="margin-top:8px">${esc(S.flash)}</p>` : ''}
      ${me.wish.length ? me.wish.map((g, i) => `<div class="row" style="margin-top:6px"><span>${medal(i)}</span><span class="grow">${giftBody(g)}</span></div>`).join('') : '<p class="muted"><small>You have not saved a wishlist yet.</small></p>'}</div>
    <p class="note g" style="margin-top:10px">Keep it secret. Nobody, including ${esc(t ? t.name : 'them')}, knows who is gifting to them.</p>${logoutBtn}</div>`;
}
