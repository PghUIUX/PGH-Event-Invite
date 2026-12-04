import { api } from './api.js';
import { esc, rm, rmShort, pad, ini, timeOf, plural, opts, val, ICON, get, set, paint } from './util.js';

const KEY = 'gx-admin';
// Dark mode is a choice for the super admin only, remembered in this browser.
let dark = false;
try { dark = localStorage.getItem('gx-dark') === '1'; } catch { /* storage blocked */ }
const AUTO_REFRESH_MS = 45000;
const tok = () => get(KEY);
const chk = (id) => !!document.getElementById(id)?.checked;
// A clean one-page sheet for "Save as PDF". The browser's own print window makes the PDF, so any language prints correctly.
function printSheet(r) {
  document.getElementById('printSheet')?.remove();
  const day = new Date().toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
  const rows = r.rows.map((x) => `<tr><td class="no">${pad(x.no)}</td><td class="gv">${esc(x.giver)}</td><td class="ar">→</td><td class="to">${esc(x.to)}</td>
    <td class="wl">${x.wishlist.length ? x.wishlist.map((g) => `<span>${esc(g)}</span>`).join('') : '<span>No wishlist yet</span>'}</td><td>${x.opened ? 'Opened' : 'Not yet'}</td></tr>`).join('');
  const el = document.createElement('div');
  el.id = 'printSheet';
  el.innerHTML = `<h1>Who gives to whom</h1><p class="ps-sub">${esc(r.name)} · ${esc(day)}</p>
    <p class="ps-warn"><b>Confidential.</b> This list shows who is gifting to whom. Do not share it with the participants.</p>
    <table><tr><th>No.</th><th class="g">Giver</th><th class="g"></th><th class="t">Gives to</th><th>Their wishlist</th><th>Envelope</th></tr>${rows}</table>
    <p class="ps-foot">PGH Gift Exchange${r.sealCode ? ' · draw #' + esc(r.sealCode) : ''}</p>`;
  document.body.appendChild(el);
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); el.remove(); removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  setTimeout(done, 120000); // never leave the sheet behind
  window.print();
}
const pwEye = (id) => `<button type="button" class="pw-eye" data-act="toggle-pw" data-for="${id}" aria-label="Show password" title="Show password">${EYE}</button>`;
const DOWNLOAD ='<svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>';
const EYE = '<svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 17.9A10.1 10.1 0 0 1 12 19c-6.4 0-10-7-10-7a17.7 17.7 0 0 1 4.1-4.9"/><path d="M9.9 4.2A9.7 9.7 0 0 1 12 4c6.4 0 10 8 10 8a17.9 17.9 0 0 1-2.2 3.2"/><path d="M14.1 14.1a3 3 0 1 1-4.2-4.2"/><path d="M2 2l20 20"/></svg>';

let root = null;
let S = null;
let timer = null;

export function start(el, parts) {
  root = el;
  S = { me: tok() && get('gx-email') ? { email: get('gx-email') } : null, notes: { items: [], unread: 0 }, popped: new Set(), owner: !!tok() && get('gx-owner') === '1', view: tok() ? 'loading' : 'login', route: parts, events: [], trash: [], ev: null, tab: 'people', modal: null, err: '', note: '', info: '', synced: null, busy: false, setup: false, noAdmin: false };
  clearInterval(timer);
  timer = setInterval(() => { if (tok() && !S.modal && !S.busy && !document.hidden) load(true); }, AUTO_REFRESH_MS);
  if (tok()) load(); else status();
}
async function status() {
  try { const r = await api('/api/admin/status'); S.setup = !!r.canSetup; S.noAdmin = !r.configured && !r.canSetup; } catch (e) { S.err = e.message; }
  draw();
}
// A short name shuffle when the names are drawn, so drawing feels like a moment. Skipped when the names are hidden or for "reduce motion".
let shuffleTimer = null;
function startShuffle() {
  if (!S || !S.ev || S.ev.blind || S.ev.veiled || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const names = S.ev.members.filter((x) => x.status === 'approved').map((x) => x.name);
  if (names.length < 2) return;
  S.shuffleUntil = Date.now() + 1700;
  clearInterval(shuffleTimer);
  shuffleTimer = setInterval(() => {
    if (!S || !root || Date.now() >= S.shuffleUntil) { clearInterval(shuffleTimer); shuffleTimer = null; if (S) { S.shuffleUntil = 0; draw(); } return; }
    root.querySelectorAll('.shuf').forEach((el) => { el.textContent = names[Math.floor(Math.random() * names.length)]; });
  }, 85);
}
export function stop() { clearInterval(timer); clearInterval(shuffleTimer); document.body.classList.remove('super', 'dark'); root = null; S = null; }

/* ---------- data ---------- */
// The admin's own notifications: invitations to help run an event, and updates about them.
async function loadMe() {
  try { const r = await api('/api/admin/me', { token: tok() }); S.me = r.email ? { email: r.email } : null; set('gx-email', r.email || ''); } catch { /* the page still works without it */ }
}
async function loadNotes() {
  try { S.notes = await api('/api/admin/notifications', { token: tok() }); } catch { /* the page still works without it */ }
}
// A new invitation pops up once per page, with Accept and Reject. "Cancel" leaves it in the bell for later.
function maybeInvitePopup() {
  if (!S || S.modal || S.view === 'login' || S.view === 'loading') return;
  const n = ((S.notes && S.notes.items) || []).find((x) => x.type === 'invite' && x.open && !S.popped.has(x.eventId));
  if (n) { S.popped.add(n.eventId); S.modal = { type: 'invite-popup', n, err: '' }; }
}
async function load(quiet) {
  if (!S) return;
  try {
    if (S.route[0] === 'event') { S.ev = await api(`/api/admin/events/${S.route[1]}`, { token: tok() }); S.view = 'event'; }
    else { const r = await api('/api/admin/events', { token: tok() }); S.events = r.events; S.trash = r.trash; S.owner = r.owner; set('gx-owner', r.owner ? '1' : ''); S.view = 'list'; if (r.owner && S.main === 'admins') S.team = await api('/api/admin/admins', { token: tok() }); }
    S.synced = Date.now();
    await loadNotes();
    if (!S.me) await loadMe();
    if (!quiet) S.err = '';
  } catch (e) { fail(e, quiet); }
  maybeInvitePopup();
  draw();
}
function fail(e, quiet) {
  if (e.status === 401) { set(KEY, null); set('gx-owner', ''); set('gx-email', ''); S.me = null; S.owner = false; S.view = 'login'; S.err = quiet ? '' : e.message; return; }
  // Only a missing event sends you back to the list. Any other "not found" means this server does not have the
  // action yet (it was not restarted or redeployed), so say that and stay on the page.
  if (e.status === 404 && S.route[0] === 'event' && /event not found/i.test(e.message)) { location.hash = '#/admin'; return; }
  if (e.status === 404 && /^not found\.?$/i.test(e.message)) e.message ='The server does not know this action yet. Restart or redeploy the server with the latest files, then try again.';
  if (!quiet) S.err = e.message;
}
async function run(fn, { keepModal = false } = {}) {
  S.busy = true; S.err = ''; S.note = ''; S.msg = '';
  try { await fn(); if (!keepModal) S.modal = null; }
  catch (e) { fail(e); if (S.modal) S.modal.err = e.message; }
  S.busy = false;
  draw();
}
const post = (path, body) => api(path, { method: 'POST', body, token: tok() });
const evPath = (s = '') => `/api/admin/events/${S.ev.id}${s}`;

/* ---------- actions ---------- */
export async function act(name, el) {
  if (!S) return;
  const d = el.dataset;
  switch (name) {
    case 'login': return run(async () => {
      const r = await api('/api/admin/login', { method: 'POST', body: { email: val('email'), password: val('password') } });
      set(KEY, r.token); set('gx-owner', r.owner ? '1' : ''); S.owner = !!r.owner; S.view = 'loading'; await load();
    }, { keepModal: true });
    case 'setup': return run(async () => {
      if (val('sPass') !== val('sPass2')) throw new Error('The two passwords do not match.');
      const r = await api('/api/admin/setup', { method: 'POST', body: { email: val('sEmail'), password: val('sPass') } });
      set(KEY, r.token); S.view = 'loading'; S.setup = false; await load();
    }, { keepModal: true });
    case 'main-tab': S.main = d.tab; S.note = ''; S.shown = {}; return S.main === 'admins' ? load() : draw();
    case 'add-admin': return run(async () => {
      S.team = await post('/api/admin/admins', { email: val('aEmail'), password: val('aPass') });
      S.note = 'Sub admin created ✓';
    });
    case 'show-pass': S.shown = S.shown || {}; S.shown[d.id] = !S.shown[d.id]; return draw();
    case 'ask-reset-admin': S.modal = { type: 'reset-admin', id: Number(d.id), err: '' }; return draw();
    case 'reset-admin': return run(async () => { S.team = await api(`/api/admin/admins/${S.modal.id}`, { method: 'PATCH', body: { password: val('rPass') }, token: tok() }); S.note = 'Password changed ✓'; });
    case 'del-admin': return run(async () => { S.team = await api(`/api/admin/admins/${d.id}`, { method: 'DELETE', token: tok() }); S.note = 'Sub admin removed'; });
    case 'ask-del-admin': S.modal = { type: 'del-admin', id: Number(d.id), err: '' }; return draw();
    case 'export-pdf': return run(async () => {
      const r = await api(evPath('/results'), { token: tok() });
      S.msg = 'In the print window, choose "Save as PDF" as the printer. The file shows who gives to whom, so keep it private.';
      draw(); // show the message and close the pop up before the print window opens
      await new Promise((ok) => setTimeout(ok, 60));
      printSheet(r);
    });
    case 'export': return run(async () => {
      const data = await api('/api/admin/export', { token: tok() });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      a.download = `gift-exchange-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      S.msg = 'Backup downloaded. Keep the file private.';
    });
    case 'import-pick': return document.getElementById('importFile')?.click();
    case 'dark': dark = !dark; try { localStorage.setItem('gx-dark', dark ? '1' : '0'); } catch { /* storage blocked */ } return draw();
    case 'logout': try { await post('/api/admin/logout'); } catch { /* already out */ } set(KEY, null); set('gx-owner', ''); set('gx-email', ''); S.me = null; S.owner = false; S.modal = null; location.hash = '#/admin'; S.view = 'login'; return draw();
    case 'refresh': return load();
    case 'open': location.hash = `#/admin/event/${d.id}`; return;
    case 'back': location.hash = '#/admin'; return;
    case 'tab': S.tab = d.tab; return draw();
    case 'modal': S.modal = { type: d.type, id: d.id ? Number(d.id) : null, err: '' }; return draw();
    case 'close-modal': case 'escape': if (S.modal) { S.modal = null; draw(); } return;
    case 'create': return run(async () => {
      const e = await post('/api/admin/events', { name: val('cName'), desc: val('cDesc'), max: val('cMax'), budget: val('cBud'), wishMax: val('cWish'), wishMin: val('cMin'), blind: chk('cBlind') });
      location.hash = `#/admin/event/${e.id}`;
    }, { keepModal: true });
    case 'approve': return run(async () => { S.ev = await post(evPath(`/members/${d.id}/approve`)); });
    case 'reject': return run(async () => { S.ev = await post(evPath(`/members/${d.id}/reject`)); });
    case 'reset-ok': return run(async () => { S.ev = await post(evPath(`/members/${d.id}/reset`), { approve: true }); });
    case 'reset-no': return run(async () => { S.ev = await post(evPath(`/members/${d.id}/reset`), { approve: false }); });
    case 'remove': return run(async () => { S.ev = await api(evPath(`/members/${S.modal.id}`), { method: 'DELETE', token: tok() }); });
    case 'del-toggle': if (S.modal) { S.modal.delOpen = !S.modal.delOpen; draw(); } return;
    case 'settings-edit': if (S.modal && S.modal.type === 'settings' && !S.ev.drawn && !S.ev.ended) { S.modal.edit = true; S.modal.err = ''; draw(); document.getElementById('sName')?.focus(); } return;
    case 'card-edit': return run(async () => {
      S.ev = await api(`/api/admin/events/${d.id}`, { token: tok() });
      S.modal = { type: 'settings', edit: !S.ev.drawn && !S.ev.ended, err: '' };
    }, { keepModal: true });
    case 'save-settings': return run(async () => {
      const r = await api(evPath('/details'), { method: 'PATCH', body: { name: val('sName'), desc: val('sDesc'), max: val('sMax'), budget: val('sBud'), wishMax: val('sWish'), wishMin: val('sMin'), blind: chk('sBlind') }, token: tok() });
      S.ev = r;
      if (S.view === 'list') await load(true); // keep the cards in the list up to date
      S.msg = 'Event setup saved ✓' + (r.sentBack ? ` · ${plural(r.sentBack, 'participant')} need to add more gifts and save again.` : '');
    });
    case 'toggle-lock': return run(async () => { S.ev = await post(evPath('/lock'), { locked: !S.ev.wishLocked }); });
    case 'veil': return run(async () => { S.ev = await post(evPath('/veil')); S.msg = 'The names are hidden. Press Show names to see them again.'; });
    case 'unveil': return run(async () => { S.ev = await post(evPath('/unveil')); S.msg = 'The names are showing.'; });
    case 'notes': return run(async () => {
      await loadNotes();
      S.modal = { type: 'notes', fresh: ((S.notes && S.notes.items) || []).filter((n) => !n.read).map((n) => n.id), err: '' };
      await post('/api/admin/notifications/read'); // opening the list marks everything as seen
      S.notes.unread = 0;
    }, { keepModal: true });
    case 'invite-accept': case 'invite-reject': { const accept = name === 'invite-accept', stay = S.modal && S.modal.type === 'notes'; const fresh = stay ? S.modal.fresh : null;
      return run(async () => {
        await post(`/api/admin/invites/${d.id}/${accept ? 'accept' : 'reject'}`);
        S.msg = accept ? 'You joined the event. It is in your list now.' : 'Invitation rejected.';
        await loadNotes();
        if (S.route[0] !== 'event') { const r = await api('/api/admin/events', { token: tok() }); S.events = r.events; S.trash = r.trash; }
        if (stay) S.modal = { type: 'notes', fresh, err: '' };
      }, { keepModal: stay }); }
    case 'toggle-pw': { // show or hide what is typed, without redrawing the page (so nothing typed is lost)
      const i = document.getElementById(d.for); if (!i) return;
      const show = i.type === 'password';
      i.type = show ? 'text' : 'password';
      el.innerHTML = show ? EYE_OFF : EYE;
      el.title = show ? 'Hide password' : 'Show password'; el.setAttribute('aria-label', el.title);
      i.focus(); return;
    }
    case 'add-collab': return run(async () => { S.ev = await post(evPath('/collaborators'), { email: val('colEmail') }); S.msg = 'Invitation sent. They will see it in their notifications, and can accept or reject it.'; });
    case 'del-collab': return run(async () => {
      const r = await api(evPath(`/collaborators/${d.id}`), { method: 'DELETE', token: tok() });
      if (r.left) { location.hash = '#/admin'; return; } // you left: back to your events
      S.ev = r; S.msg = 'Admin removed from this event.';
    });
    case 'cancel-draw': return run(async () => { S.ev = await post(evPath('/cancel-draw')); S.msg = 'Draw cancelled. Nothing was sent to participants.'; });
    case 'discard-draft': return run(async () => { S.ev = await post(evPath('/discard-draft'), { n: Number(d.n) }); });
    case 'pick-draft': return run(async () => { S.ev = await post(evPath('/pick-draft'), { n: Number(d.n) }); });
    case 'preview': return run(async () => { S.ev = await post(evPath('/preview')); startShuffle(); });
    case 'confirm-draw': return run(async () => { S.ev = await post(evPath('/confirm')); S.msg = 'Draw confirmed. The envelopes are now with the participants.' + (S.ev.blind ? '' : ' The names are hidden on this screen: press Show names to see them.'); });
    case 'restart': return run(async () => { S.ev = await post(evPath('/restart'), { max: val('rMax') }); S.tab = 'people'; S.msg = 'Event restarted. All ' + S.ev.members.length + ' participants are still in. Start a new draw when you are ready.'; });
    case 'end': return run(async () => { S.ev = await post(evPath('/end')); });
    case 'delete': return run(async () => { await api(evPath(), { method: 'DELETE', token: tok() }); location.hash = '#/admin'; if (S.view === 'list') await load(true); });
    case 'undo': return run(async () => { await post(`/api/admin/events/${d.id}/undo`); const r = await api('/api/admin/events', { token: tok() }); S.events = r.events; S.trash = r.trash; S.msg = 'Event restored ✓'; S.modal = { type: 'history', tab: 'deleted', err: '' }; if (S.route[0] === 'event') S.ev = await api(evPath(), { token: tok() }).catch(() => S.ev); }, { keepModal: true });
    case 'history': return run(async () => { const r = await api('/api/admin/events', { token: tok() }); S.events = r.events; S.trash = r.trash; S.owner = r.owner; S.modal = { type: 'history', tab: S.trash.length ? 'deleted' : 'ended', err: '' }; }, { keepModal: true });
    case 'history-tab': if (S.modal && S.modal.type === 'history') { S.modal.tab = d.tab; draw(); } return;
    case 'copy': return copyLink(el);
  }
}
export async function change(e) {
  const t = e.target;
  if (t.id === 'importFile' && t.files && t.files[0]) {
    const file = t.files[0];
    t.value = '';
    let data;
    try { data = JSON.parse(await file.text()); } catch { S.err = 'That file is not valid JSON.'; return draw(); }
    return run(async () => {
      const r = await post('/api/admin/import', { data });
      S.msg = `Backup imported (${plural(r.events, 'event')}).`;
      await load(true);
    });
  }
  if (t.id === 'wMax' || t.id === 'cWish' || t.id === 'sWish') {
    const mn = document.getElementById(t.id === 'wMax' ? 'wMin' : t.id === 'sWish' ? 'sMin' : 'cMin');
    mn.innerHTML = opts(Number(t.value), Math.min(Number(mn.value) || 1, Number(t.value)));
  }
}
function copyLink(btn) {
  const url = inviteUrl(S.ev);
  const done = () => { btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = 'Copy link'; }, 1600); };
  const fallback = () => {
    const r = document.createRange(); r.selectNodeContents(document.getElementById('linkText'));
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); btn.textContent = 'Press Ctrl+C';
  };
  try { navigator.clipboard.writeText(url).then(done, fallback); } catch { fallback(); }
}
// The admin page lives at .../admin/, the participants' link is on the main page.
const inviteUrl = (e) => `${location.origin}${location.pathname.replace(/admin[/]?(index[.]html)?$/, '')}#/join/${e.code}`;

/* ---------- views ---------- */
function draw() {
  if (!root || !S) return;
  const sa = !!S.owner && S.view !== 'login';
  document.body.classList.toggle('super', sa); // the super admin console has its own colours
  document.body.classList.toggle('dark', sa && dark);
  const body = S.view === 'login' ? loginView() : S.view === 'loading' ? '<div class="loading">Loading…</div>' : (shell(S.view === 'event' ? eventView() : listView()));
  paint(root, body + (S.modal ? modalView() : ''), !!(S.err || (S.modal && S.modal.err)));
}
function shell(inner) {
  return `<header class="top"><div class="brand"><b>PGH 收金哥</b><small class="${S.owner ? 'sa-badge' : ''}">${S.owner ? 'Super admin console' : 'Admin console'}</small></div>
    <div class="row">${S.me ? `<span class="who" title="You are logged in as ${esc(S.me.email)}"><span class="avatar" aria-hidden="true">${esc(ini(S.me.email))}</span><span class="who-t">${esc(S.me.email)}</span></span>` : ''}<small>${S.synced ? 'Updated ' + timeOf(S.synced) : ''}</small><button class="sm warm icononly bell" data-act="notes" title="Notifications" aria-label="Notifications${S.notes && S.notes.unread ? ', ' + S.notes.unread + ' new' : ''}"><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>${S.notes && S.notes.unread ? `<span class="notif">${S.notes.unread > 9 ? '9+' : S.notes.unread}</span>` : ''}</button><button class="sm violet icononly" data-act="history" title="History" aria-label="History${S.trash && S.trash.length ? ', ' + S.trash.length + ' recently deleted' : ''}"><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3 4v4.5h4.5"/><path d="M12 7.5V12l3 1.8"/></svg>${S.trash && S.trash.length ? `<span class="notif" aria-label="${S.trash.length} recently deleted">${S.trash.length > 9 ? '9+' : S.trash.length}</span>` : ''}</button>${S.owner ? `<button class="sm grey icononly" data-act="dark" title="${dark ? 'Light mode' : 'Dark mode'}" aria-label="${dark ? 'Switch to light mode' : 'Switch to dark mode'}" aria-pressed="${dark}">${dark ? '<svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>' : '<svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>'}</button>` : ''}<button class="sm mint icononly" data-act="refresh" title="Refresh" aria-label="Refresh"><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/></svg></button><button class="sm rose icononly" data-act="modal" data-type="logout" title="Log out" aria-label="Log out"><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg></button></div></header>
    ${S.err ? `<div class="banner bad" role="alert">${esc(S.err)}</div>` : ''}${S.msg ? `<div class="banner ok" role="status">${esc(S.msg)}</div>` : ''}${inner}`;
}
function loginView() {
  const info = S.info ? `<div class="banner ok" role="status">${esc(S.info)}</div>` : '';
  if (S.noAdmin) return `<div class="phone" style="min-height:0"><div class="brand"><b>PGH 收金哥</b></div>
    <h2 class="center">Admin login is not set up</h2>
    <p class="muted">In Cloudflare, open this Worker, then Settings &gt; Variables and Secrets, and add two secrets: <b>ADMIN_EMAIL</b> and <b>ADMIN_PASSWORD</b>. Then deploy again and reload this page.</p></div>`;
  if (S.setup) return `<div class="phone" style="min-height:0"><div class="brand"><b>PGH 收金哥</b></div>
    <h2 class="center">Create the admin account</h2>
    <p class="muted center"><small>First time here. Choose the email and password you will use to manage events.</small></p>${info}
    <form data-act="setup" autocomplete="on">
      <label for="sEmail">Email</label><input id="sEmail" type="email" autocomplete="username" required>
      <label for="sPass">Password (8 or more characters)</label><input id="sPass" type="password" autocomplete="new-password" minlength="8" required>
      <label for="sPass2">Confirm password</label><input id="sPass2" type="password" autocomplete="new-password" minlength="8" required>
      <div class="err" role="alert">${esc(S.err)}</div>
      <button class="primary block" type="submit" ${S.busy ? 'disabled' : ''}>Create account</button>
    </form>
    </div>`;
  return `<div class="phone" style="min-height:0"><div class="brand"><b>PGH 收金哥</b></div>
    <h2 class="center">Admin login</h2>${info}
    <form data-act="login" autocomplete="on">
      <label for="email">Email</label><input id="email" type="email" autocomplete="username" required>
      <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" required>
      <div class="err" role="alert">${esc(S.err)}</div>
      <button class="primary block" type="submit" ${S.busy ? 'disabled' : ''}>Log in</button>
    </form>
    <p class="center" style="margin-top:12px"><small>Forgot the password? It is set in the Cloudflare Worker settings (ADMIN_PASSWORD).</small></p></div>`;
}

function listView() {
  const cards = S.events.map((e) => `
    <div class="card ev" style="margin:0" role="button" tabindex="0" aria-label="Open ${esc(e.name)}" data-act="open" data-id="${e.id}">
      <div class="row"><h3 class="grow">${esc(e.name)}</h3><span class="pill ${e.ended ? '' : e.drawn ? 'ok' : 'wait'}">${e.ended ? 'Ended' : e.drawn ? 'Drawn' : 'Collecting'}</span><button class="iconbtn" style="margin-left:8px" data-act="card-edit" data-id="${e.id}" title="Edit event" aria-label="Edit ${esc(e.name)}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button></div>
      <p class="muted" style="margin-bottom:12px">${esc(e.desc || 'No description')}</p>${(() => { const bits = []; if (e.role === 'collab') bits.push('Shared with you by ' + esc(e.by)); else { if (S.owner && e.by !== 'Super admin') bits.push('Created by ' + esc(e.by)); if (e.shared) bits.push('Shared with ' + plural(e.shared, 'admin')); } return bits.length ? `<p style="margin:-6px 0 10px"><small>${bits.join(' · ')}</small></p>` : ''; })()}
      <div class="row" style="gap:18px;margin-bottom:12px">
        <div><b>${e.approved}/${e.max}</b><br><small>Approved</small></div>
        <div><b>${e.saved}/${e.approved}</b><br><small>Saved</small></div>
        <div><b>${rmShort(e.budget)}</b><br><small>Budget</small></div></div>
      <div class="row" style="justify-content:space-between;min-height:30px">${e.pending ? `<span class="pill bad">${e.pending} waiting for approval</span>` : '<span></span>'}<span class="chev" aria-hidden="true">${ICON.chev}</span></div>
    </div>`).join('');
  const tabs = S.owner ? `<div class="tabs" role="tablist" style="margin-bottom:14px">
      <button class="${S.main !== 'admins' ? 'on' : ''}" data-act="main-tab" data-tab="events">Events</button>
      <button class="${S.main === 'admins' ? 'on' : ''}" data-act="main-tab" data-tab="admins">Sub admins${S.team && S.team.admins.length ? `<span class="cnt">${S.team.admins.length}</span>` : ''}</button></div>` : '';
  if (S.owner && S.main === 'admins') return tabs + teamView();
  return tabs + `<div class="row" style="margin-bottom:12px"><h1 class="grow" style="margin:0">${S.owner ? 'All events &amp; projects' : 'My events &amp; projects'}</h1><button class="primary" data-act="modal" data-type="create">+ New event</button></div>
    <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(290px,1fr))">${cards}</div>
    ${S.events.length ? '' : '<div class="card center"><p class="muted">No events yet. Create one to get an invitation link.</p></div>'}
    ${S.owner ? `<div class="card tight" style="margin-top:18px"><div class="row"><div class="grow"><b>Backup</b><br><small>Download a copy of all events and sub admin accounts as a JSON file now and then. Keep the file private: it contains the sub admin passwords.</small></div>
      <button class="sm" data-act="export">Export data</button><button class="sm" data-act="import-pick">Import…</button><input id="importFile" type="file" accept="application/json,.json" hidden></div></div>` : ''}`;
}
function teamView() {
  const t = S.team || { admins: [] };
  return `<div class="row" style="margin-bottom:12px"><h1 class="grow" style="margin:0">Sub admins</h1></div>
    <div class="card"><h3 style="margin-top:0">Create a sub admin</h3>
      <p class="muted">Choose their email and password, then tell them. They log in on the normal admin login page and can create and run their own events and projects. They cannot see other people's events or manage admins. You see everything.</p>
      <form data-act="add-admin" autocomplete="off"><div class="row" style="align-items:flex-end">
        <div class="grow"><label for="aEmail">Email (their login ID)</label><input id="aEmail" type="email" placeholder="name@company.com" required></div>
        <div class="grow"><label for="aPass">Password (8 or more characters)</label><div class="pw"><input id="aPass" type="password" minlength="8" autocomplete="new-password" required>${pwEye('aPass')}</div></div>
        <button class="primary" type="submit" style="margin-bottom:3px" ${S.busy ? 'disabled' : ''}>Create</button></div></form>
      <div style="min-height:20px;margin-top:6px;color:var(--green);font-size:13px">${esc(S.note || '')}</div></div>
    <div class="card"><h3 style="margin-top:0">Sub admin list</h3>
      ${t.admins.length ? `<div class="scroll"><table><tr><th>Email (ID)</th><th>Password</th><th></th></tr>${t.admins.map((a) => `<tr>
        <td><b>${esc(a.email)}</b></td>
        <td><code>${S.shown && S.shown[a.id] ? esc(a.password || 'not saved') : '••••••••'}</code> <button class="sm" data-act="show-pass" data-id="${a.id}">${S.shown && S.shown[a.id] ? 'Hide' : 'Show'}</button></td>
        <td><button class="sm" data-act="ask-reset-admin" data-id="${a.id}">Change password</button> <button class="danger sm" data-act="ask-del-admin" data-id="${a.id}">Remove</button></td></tr>`).join('')}</table></div>
        <small>Only you can see these passwords. Give each sub admin a password they do not use anywhere else.</small>` : '<p class="muted">No sub admins yet.</p>'}</div>`;
}
function left(purgeAt) {
  const ms = Math.max(0, purgeAt - Date.now());
  return `${Math.floor(ms / 864e5)}d ${Math.floor((ms % 864e5) / 36e5)}h`;
}

function eventView() {
  const e = S.ev;
  const approved = e.members.filter((m) => m.status === 'approved').sort((a, b) => a.no - b.no);
  const pending = e.members.filter((m) => m.status === 'pending');
  const resets = e.members.filter((m) => m.reset === 'requested');
  const saved = approved.filter((m) => m.submitted).length;
  const full = approved.length >= e.max, allSaved = approved.length > 0 && saved === approved.length, canDraw = approved.length >= 2 && !e.drawn;
  const byId = (id) => e.members.find((m) => m.id === id);
  const steps = [[`Participants approved (${approved.length}/${e.max})`, approved.length >= 2], [`Wishlists saved (${saved}/${approved.length})`, allSaved], ['Draw confirmed', e.drawn]];
  const opened = approved.filter((m) => m.opened).length;

  const people = approved.length ? `<div class="scroll tall"><table><tr><th>No.</th><th>Name</th><th>Wishlist</th><th>Status</th><th></th></tr>${approved.map((m) => `<tr>
      <td class="num">${pad(m.no)}</td><td><b>${esc(m.name)}</b></td><td>${S.owner && m.wish ? `<button class="sm" data-act="modal" data-type="wishlist" data-id="${m.id}" title="See ${esc(m.name)}'s wishlist">${m.wishCount}/${e.wishMax} · View</button>` : `${m.wishCount}/${e.wishMax}`}</td>
      <td>${m.submitted ? '<span class="pill ok">Saved</span>' : '<span class="pill">Not saved</span>'}</td>
      <td><button class="danger sm" style="padding:6px 8px;line-height:0" aria-label="Remove ${esc(m.name)}" ${e.drawn ? 'disabled title="The draw is done, so people cannot be removed"' : 'title="Remove participant"'} data-act="modal" data-type="remove" data-id="${m.id}">${ICON.bin}</button></td></tr>`).join('')}</table></div>` : '<p class="muted">Approve people to build the list.</p>';
  const approvals = pending.length ? `<div class="list">${pending.map((m) => `<div><span class="avatar">${esc(ini(m.name))}</span><b class="grow">${esc(m.name)}</b>
      <button class="green sm" ${full || e.drawn ? 'disabled' : ''} data-act="approve" data-id="${m.id}">Approve</button><button class="danger sm" data-act="reject" data-id="${m.id}">Reject</button></div>`).join('')}</div>${full ? '<small>Event is full. Reject someone to approve more.</small>' : ''}` : '<p class="muted">No one is waiting. New registrations appear here after you refresh.</p>';
  const resetList = resets.length ? `<div class="list">${resets.map((m) => `<div><span class="avatar">${esc(ini(m.name))}</span><div class="grow"><b>${esc(m.name)}</b><br><small>Forgot passcode</small></div>
      <button class="green sm" data-act="reset-ok" data-id="${m.id}">Approve reset</button><button class="danger sm" data-act="reset-no" data-id="${m.id}">Decline</button></div>`).join('')}</div><small>After you approve, the participant sets a new 4-digit passcode themselves. You never see it.</small>` : '<p class="muted">No requests. When a participant forgets their passcode, the request appears here.</p>';

  const veiled = !!e.veiled, shuffling = !!S.shuffleUntil && S.shuffleUntil > Date.now();
  const mask = '<span class="mask" title="Hidden">••••••</span>';
  const veilBtn = (e.drawn || e.preview) && !e.blind
    ? (veiled ? `<button class="sm grey" data-act="modal" data-type="unveil">${EYE}Show names</button>` : `<button class="sm grey" data-act="modal" data-type="veil">${EYE_OFF}Hide names</button>`)
    : '';
  const pairs = e.drawn && !e.blind ? `<div class="card"><div class="row"><h3 class="grow">Who gives to whom</h3>${veilBtn}${S.owner ? `<button class="sm warm" data-act="modal" data-type="export-draw" ${veiled ? 'disabled title="Show the names first to export"' : 'title="Download this list as a file"'}>${DOWNLOAD}Export</button>` : ''}<span class="pill">${veiled ? 'Hidden' : 'Admin only'}</span></div>
    <div class="scroll"><table class="pairing"><tr><th class="giver" colspan="2">Giver</th><th class="to">Gives to</th><th>Their wishlist</th><th>Envelope</th></tr>${approved.map((m) => { const t = veiled ? null : byId(m.target); return `<tr>
      <td class="giver"><span class="num">${pad(m.no)}</span> <b>${esc(m.name)}</b></td><td class="arrow" aria-hidden="true">→</td>
      <td class="to">${veiled ? mask : t ? `<span class="num">${pad(t.no)}</span> <b>${esc(t.name)}</b>` : '—'}</td><td>${veiled ? mask : t ? `${t.wishCount}/${e.wishMax}` : '—'}</td>
      <td>${m.opened ? '<span class="pill ok">Opened</span>' : '<span class="pill wait">Not yet</span>'}</td></tr>`; }).join('')}</table></div>
    <small>${veiled ? 'The names are hidden by default once the envelopes are sent. Press Show names to see them (it asks you to confirm first).' : 'Do not share this list. Participants never see who is gifting to them.'}</small></div>` : '';

  // Every draft that was drawn is kept: tap one to pick it. The picked draft is the one that is sent when you confirm.
  const draftTabs = !e.drawn && e.preview && !e.blind && !veiled && e.preview.versions.length > 1
    ? `<div class="drafttabs" role="tablist" aria-label="Drafts">${e.preview.versions.map((v) => `<span class="dt-wrap ${v.n === e.preview.picked ? 'on' : ''}"><button type="button" class="dt" role="tab" aria-selected="${v.n === e.preview.picked}" data-act="pick-draft" data-n="${v.n}">Draft #${v.n}${v.n === e.preview.picked ? ' ✓' : ''}</button><button type="button" class="dt-x" data-act="modal" data-type="close-draft" data-id="${v.n}" title="Close draft #${v.n}" aria-label="Close draft #${v.n}">×</button></span>`).join('')}</div>
      <p class="muted" style="margin:0 0 8px"><small><b>Draft #${e.preview.picked}</b> is the one that will be sent when you confirm. Tap another draft to pick it instead, or tap × to close a draft you do not want.</small></p>`
    : '';
  const draft = !e.drawn && e.preview && !e.blind ? `<div class="card draft"><div class="row"><h3 class="grow">Draft pairing <small>#${e.preview.picked}</small></h3>${veilBtn}<span class="pill wait">${veiled ? 'Draft · hidden' : 'Draft · not sent'}</span></div>
    ${draftTabs}<div class="scroll"><table class="pairing"><tr><th class="giver" colspan="2">Giver</th><th class="to">Gives to</th></tr>${approved.map((m) => { const t = veiled || !e.preview.pairs ? null : byId(e.preview.pairs[m.id]); return `<tr>
      <td class="giver"><span class="num">${pad(m.no)}</span> <b>${esc(m.name)}</b></td><td class="arrow" aria-hidden="true">→</td><td class="to">${veiled ? mask : shuffling ? '<span class="shuf">…</span>' : t ? `<span class="num">${pad(t.no)}</span> <b>${esc(t.name)}</b>` : '—'}</td></tr>`; }).join('')}</table></div>
    <small>${veiled ? 'The names are hidden, but you can still confirm to send the envelopes. To draw again, show the names first.' : 'Only you can see this draft. Participants see nothing until you confirm. Not happy with it? Draw again.'}</small></div>` : '';

  // Blind events (the organiser is also taking part): no names are shown, to anyone, until the end of time.
  const blindPairs = e.drawn && e.blind ? `<div class="card"><div class="row"><h3 class="grow">Envelopes</h3><span class="pill">Pairings hidden</span></div>
    <div class="scroll"><table><tr><th>Participant</th><th>Envelope</th></tr>${approved.map((m) => `<tr><td><span class="num">${pad(m.no)}</span> <b>${esc(m.name)}</b></td><td>${m.opened ? '<span class="pill ok">Opened</span>' : '<span class="pill wait">Not yet</span>'}</td></tr>`).join('')}</table></div>
    <small>You are taking part, so nobody can see who gives to whom here, not even you.</small></div>` : '';
  const blindDraft = !e.drawn && e.blind && e.preview ? `<div class="card draft"><div class="row"><h3 class="grow">Draft pairing <small>#${e.preview.picked}</small></h3><span class="pill wait">Draft · hidden</span></div>
    <p class="muted" style="margin:6px 0 0">The names are drawn, but nobody can see them, not even you, because you are taking part. Draw again if you want a different draft, or confirm to send the envelopes.</p></div>` : '';
  // The admins who run this event: the owner, plus any admin the owner added (they can manage it, but not delete it or add admins).
  const isOwner = e.role === 'owner';
  const teamCard = `<div class="card tight"><h3 style="margin:0 0 2px;font-size:15px">Event admins</h3>
    <p class="muted" style="margin:0 0 8px"><small>${isOwner ? 'Invite another admin so you can run this event together. They get a notification and can accept or reject. Once they accept, they can manage it, but cannot delete it or invite more admins.' : 'You are helping to run this event. You can manage it, but only the owner can delete it or invite admins.'}</small></p>
    <div class="list"><div><span class="avatar">${esc(ini(e.ownerLabel || '?'))}</span><b class="grow">${esc(e.ownerLabel || '')}</b><span class="pill">Owner</span></div>
    ${(e.collaborators || []).map((a) => `<div><span class="avatar">${esc(ini(a.email))}</span><span class="grow"><b>${esc(a.email)}</b>${a.id === e.me ? ' <small>(you)</small>' : ''}</span>${isOwner ? `<button class="danger sm" data-act="modal" data-type="del-collab" data-id="${a.id}">Remove</button>` : a.id === e.me ? `<button class="sm" data-act="modal" data-type="del-collab" data-id="${a.id}">Leave</button>` : ''}</div>`).join('')}
    ${(e.invites || []).map((a) => `<div><span class="avatar">${esc(ini(a.email))}</span><span class="grow"><b>${esc(a.email)}</b><br><small>Waiting for their answer</small></span><span class="pill wait">Invited</span>${isOwner ? `<button class="sm" data-act="modal" data-type="del-collab" data-id="${a.id}">Cancel</button>` : ''}</div>`).join('')}</div>
    ${isOwner ? `<form data-act="add-collab" autocomplete="off" style="margin-top:8px"><div class="row" style="align-items:flex-end"><div class="grow"><label for="colEmail" style="margin-top:0">Admin's email</label><input id="colEmail" type="email" placeholder="name@company.com" required></div><button class="primary sm" type="submit" style="margin-bottom:3px">Invite admin</button></div></form>` : ''}</div>`;
  const drawBox = e.drawn
    ? `<p class="note g" style="margin-top:10px"><b>Draw done · #${esc(e.sealCode)}${e.drawnFrom ? ' · from draft #' + e.drawnFrom : ''}</b><br>${e.blind ? 'Nobody sees who gives to whom, not even you.' : e.veiled ? 'The names are hidden on this screen.' : 'Only you see who gives to whom.'}${e.restarts ? ` Restarted ${e.restarts}×.` : ''}</p>
       <div class="row" style="margin-top:10px"><small class="grow">Envelopes opened</small><b>${opened}/${approved.length}</b></div>
       <div class="bar" style="margin-top:6px"><i style="width:${approved.length ? Math.round(opened / approved.length * 100) : 0}%"></i></div>
       ${e.ended ? '<p class="note" style="margin-top:12px">Event ended. All participant accounts are closed.</p>' : `<div class="row" style="margin-top:12px"><button class="sm warm" data-act="modal" data-type="restart">↻ Restart…</button><button class="sm danger" data-act="modal" data-type="end">End event…</button></div>
       <small>Restart cancels the draw so you can add people, then draw again. Ending closes every participant account for good.</small>`}`
    : (e.preview
      ? `<p class="note" style="margin-top:10px"><b>Draft #${e.preview.picked} ${e.preview.versions.length > 1 ? 'is selected' : 'is ready'}.</b><br>${e.blind ? 'Nobody can see it, not even you.' : e.veiled ? 'The names are hidden.' : 'Nobody can see it yet.'} ${e.veiled ? 'Show them to draw again, or confirm to send the envelopes.' : 'Draw again until you are happy, then confirm to send the envelopes.'}</p>
         <div class="row" style="margin-top:10px"><button class="sm warm" data-act="preview" ${S.busy || e.veiled ? 'disabled' : ''} ${e.veiled ? 'title="Show the names first to draw again"' : ''}><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></svg>Draw again</button><button class="primary grow" data-act="modal" data-type="confirm-draw">✓ Confirm &amp; send envelopes</button></div>
         <p style="margin:10px 0 0"><button class="sm danger" data-act="modal" data-type="cancel-draw">Cancel draw…</button></p>
         <small>${pending.length ? `${pending.length} waiting for approval are not in this draft. ` : ''}If you approve or remove someone, the draft is cleared and you draw again.</small>`
      : `<button class="primary block" style="margin-top:10px" ${canDraw ? '' : 'disabled'} data-act="preview"><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 3h5v5"/><path d="M4 20 21 3"/><path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/></svg>Draw names</button>
         <small>${canDraw ? (e.blind ? 'This makes a hidden draft: nobody can see who gives to whom, not even you. ' : 'This only makes a draft that you alone can see. ') + 'Draw again as often as you like. Nothing is sent to participants until you confirm.' : 'Needs at least 2 approved participants.'}${pending.length ? ` ${pending.length} waiting for approval will not be in the draw.` : ''}</small>`);

  return `<div class="row" style="margin-bottom:14px"><button class="sm sky" data-act="back">← All events</button><h1 class="grow" style="margin:0">${esc(e.name)}</h1>
      <button class="sm grey" data-act="modal" data-type="settings" title="${e.drawn || e.ended ? 'View event setup (locked after the draw)' : 'Event setup'}"><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7H13"/><path d="M19 7h1.5"/><circle cx="16" cy="7" r="2.6"/><path d="M3.5 17H5"/><path d="M11 17h9.5"/><circle cx="8" cy="17" r="2.6"/></svg>Event setup</button></div>
    <div class="cards" style="margin-bottom:12px">
      <div class="stat"><b>${approved.length}/${e.max}</b>Approved</div>
      <div class="stat ${pending.length ? 'alert' : ''}"><b>${pending.length}</b>${pending.length ? 'Waiting for approval' : 'Pending'}</div>
      <div class="stat"><b>${saved}/${approved.length}</b>Saved</div><div class="stat"><b>${rmShort(e.budget)}</b>Budget each</div></div>
    <div class="grid2"><div>
      <div class="card tight"><div class="row" style="margin-bottom:8px"><b class="grow" style="font-size:14px">Invitation link</b><small>${e.max - e.members.length > 0 ? plural(e.max - e.members.length, 'spot') + ' open' : 'Event is full'} · ${e.max} max</small>
</div>
        <div class="link"><code id="linkText">${esc(inviteUrl(e))}</code><button class="primary sm" data-act="copy">Copy link</button></div></div>
      ${e.blind ? blindPairs : pairs}${e.blind ? blindDraft : draft}
      <div class="card">
        <div class="tabs" role="tablist">
          <button class="${S.tab === 'people' ? 'on' : ''}" data-act="tab" data-tab="people">Participants<span class="cnt">${approved.length}</span></button>
          <button class="${S.tab === 'approve' ? 'on' : ''}" data-act="tab" data-tab="approve">Approvals${pending.length ? `<span class="tabn">${pending.length}</span>` : ''}</button>
          <button class="${S.tab === 'reset' ? 'on' : ''}" data-act="tab" data-tab="reset">Passcode resets${resets.length ? `<span class="tabn">${resets.length}</span>` : ''}</button>
        </div>
        ${S.tab === 'approve' ? approvals : S.tab === 'reset' ? resetList : people}</div>
    </div><div>
      <div class="card tight">
        <div><div class="row"><div class="grow"><b>Allow wishlist editing</b><br>
          <small>${e.wishLocked ? 'Off: nobody can add, edit or save a wishlist until you turn it on.' : 'On: after the draw, each save sends an update to the person gifting to them.'}</small></div>
          <span class="sw-lbl ${e.wishLocked ? '' : 'on'}">${e.wishLocked ? 'Off' : 'On'}</span><button type="button" class="switch ${e.wishLocked ? '' : 'on'}" role="switch" aria-checked="${!e.wishLocked}" aria-label="Allow wishlist editing" ${e.ended ? 'disabled' : ''} data-act="modal" data-type="wish-toggle"><i></i></button></div></div></div>
      ${teamCard}
      <div class="card"><h3 style="margin-bottom:0">Draw</h3>
        ${steps.map(([t, d]) => `<div class="check ${d ? 'done' : ''}"><span class="dot">${d ? '✓' : ''}</span><div><b>${t}</b></div></div>`).join('')}
        ${drawBox}</div>
    </div></div>
    `;
}

function modalView() {
  const m = S.modal, e = S.ev;
  const box = (title, inner, actions, closeLabel = 'Cancel') => `<div class="overlay" data-act="close-modal" data-self><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${inner}
    <div class="err" role="alert">${esc(m.err || '')}</div><div class="row" style="margin-top:8px">${actions}<button data-act="close-modal">${esc(closeLabel)}</button></div></div></div>`;
  if (m.type === 'settings') {
    const locked = e.drawn || e.ended, on = !!m.edit && !locked, dis = on ? '' : 'disabled';
    const top = locked
      ? `<p class="note" style="margin-top:0">🔒 <b>Locked after the draw.</b> Use <b>Restart</b> in the Draw box to edit these again.</p>`
      : on ? '<p class="muted" style="margin-top:0">Change what you need, then press <b>Save changes</b>. The invitation link stays the same and nobody is removed.</p>'
        : `<div class="row" style="margin-bottom:6px"><span class="muted grow">These are the current event setup. Press <b>Edit</b> to change them.</span><button class="sm warm" data-act="settings-edit"><svg class="ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Edit</button></div>`;
    return box('Event setup', `${top}
    <form data-act="save-settings" id="settingsForm">
    <label for="sName">Event or project name *</label><input id="sName" maxlength="80" value="${esc(e.name)}" required ${dis}>
    <label for="sDesc">Short description</label><input id="sDesc" maxlength="120" value="${esc(e.desc || '')}" ${dis}>
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="sMax">Number of participants *</label><input id="sMax" type="number" min="2" max="200" value="${e.max}" ${dis}></div>
      <div class="grow"><label for="sBud">Gift budget (RM) *</label><input id="sBud" type="number" min="1" step="1" value="${e.budget}" ${dis}></div></div>
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="sWish">Maximum gifts *</label><select id="sWish" ${dis}>${opts(10, e.wishMax)}</select></div>
      <div class="grow"><label for="sMin">Minimum gifts to save *</label><select id="sMin" ${dis}>${opts(e.wishMax, e.wishMin)}</select></div></div>
    <label class="check-row" for="sBlind"><input type="checkbox" id="sBlind" ${e.blind ? 'checked' : ''} ${dis}><span><b>I am also taking part in this event</b><br><small>Hides who gives to whom from the admin screens, so the organiser cannot see who is gifting to them. Can only be changed before the draw.</small></span></label>
    </form>
    <small>${e.members.length} of ${e.max} spots are used${on ? '. The headcount cannot go below the people already in.' : '.'}</small>
    ${e.role === 'collab' ? '<small style="display:block;margin-top:14px">Only the owner of this event can delete it.</small>' : `<div style="border-top:1px solid var(--line);margin-top:16px;padding-top:6px">
      <button type="button" class="acc" data-act="del-toggle" aria-expanded="${!!m.delOpen}"><span class="grow">Delete this event<br><small>${m.delOpen ? 'Click to hide the delete button.' : 'Click here to show the delete button.'}</small></span><span class="acc-arrow ${m.delOpen ? 'open' : ''}" aria-hidden="true">▾</span></button>
      ${m.delOpen ? '<div class="acc-body"><small class="grow">You can undo a delete within 3 days.</small><button class="danger solid sm" data-act="modal" data-type="delete">Delete event…</button></div>' : ''}
    </div>`}`,
      on ? '<button class="primary" data-act="save-settings">Save changes</button>' : '');
  }
  if (m.type === 'wish-toggle') {
    const turnOff = !e.wishLocked;
    const saved = e.members.filter((x) => x.status === 'approved' && x.submitted).length, open = e.members.filter((x) => x.status === 'approved' && !x.submitted).length;
    return turnOff
      ? box('Turn off wishlist editing?', `<ul class="muted"><li>Nobody can add, edit or save a wishlist until you turn it back on.</li><li>Participants see "Wishlist editing is closed".</li>${open ? `<li><b>${plural(open, 'participant')}</b> ${open === 1 ? 'has' : 'have'} not saved a wishlist yet and cannot until you turn it on.</li>` : ''}<li>Wishlists already saved${saved ? ' (' + saved + ')' : ''} stay as they are.</li></ul>`, '<button class="danger solid" data-act="toggle-lock">Turn off</button>')
      : box('Turn on wishlist editing?', `<ul class="muted"><li>Participants can add, edit and save their wishlist again.</li>${e.drawn ? '<li>After the draw, each save sends an update to the person gifting to them.</li>' : ''}</ul>`, '<button class="primary" data-act="toggle-lock">Turn on</button>');
  }
  if (m.type === 'history') {
    const ended = (S.events || []).filter((x) => x.ended), gone = S.trash || [];
    const day = (t) => t ? new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const list = m.tab === 'ended'
      ? (ended.length ? `<div class="list">${ended.map((x) => `<div><div class="grow"><b>${esc(x.name)}</b><br><small>Ended${x.endedAt ? ' ' + day(x.endedAt) : ''} · ${plural(x.approved, 'participant')}${x.createdAt ? ' · created ' + day(x.createdAt) : ''}</small></div><button class="sm" data-act="open" data-id="${x.id}">Open</button></div>`).join('')}</div>` : '<p class="muted">No ended events yet. An event appears here after you end it.</p>')
      : (gone.length ? `<p class="muted"><small>Deleted events and their participant accounts are removed for good after 3 days. Undo brings everything back.</small></p><div class="list">${gone.map((t) => `<div><div class="grow"><b>${esc(t.name)}</b><br><small>${plural(t.members, 'participant account')} disabled · removed for good in <b>${left(t.purgeAt)}</b></small></div><button class="primary sm" data-act="undo" data-id="${t.id}">Undo delete</button></div>`).join('')}</div>` : '<p class="muted">Nothing deleted recently.</p>');
    return box('History', `<div class="tabs" role="tablist" style="margin-bottom:12px">
      <button class="${m.tab === 'deleted' ? 'on' : ''}" data-act="history-tab" data-tab="deleted">Recently deleted${gone.length ? `<span class="tabn">${gone.length}</span>` : ''}</button>
      <button class="${m.tab === 'ended' ? 'on' : ''}" data-act="history-tab" data-tab="ended">Ended events<span class="cnt">${ended.length}</span></button></div>${list}`, '');
  }
  if (m.type === 'logout') return box('Log out?', `<p class="muted">${S.me ? 'You are logged in as <b>' + esc(S.me.email) + '</b>. ' : ''}You will be signed out of the admin console. You need your email and password to log in again.</p>`, '<button class="danger solid" data-act="logout">Log out</button>');
  if (m.type === 'del-admin') { const a = ((S.team && S.team.admins) || []).find((x) => x.id === m.id);
    return box(`Remove ${a ? a.email : 'sub admin'}?`, `<p class="muted">They are logged out right away and can no longer log in. Their events and projects are not deleted: they move to you.</p>`, '<button class="danger solid" data-act="del-admin" data-id="' + m.id + '">Remove sub admin</button>'); }
  if (m.type === 'reset-admin') { const a = ((S.team && S.team.admins) || []).find((x) => x.id === m.id);
    return box(`New password for ${a ? a.email : 'sub admin'}`, `<form data-act="reset-admin"><label for="rPass">New password (8 or more characters)</label><div class="pw"><input id="rPass" type="password" minlength="8" autocomplete="new-password" required>${pwEye('rPass')}</div></form><p class="muted"><small>They are logged out and must use the new password.</small></p>`, '<button class="primary" data-act="reset-admin">Save password</button>'); }
  if (m.type === 'create') return box('Create an event', `
    <form data-act="create" id="createForm">
    <p class="muted">Set the size and budget first. You get an invitation link as soon as it is created.</p>
    <label for="cName">Event or project name *</label><input id="cName" maxlength="80" placeholder="e.g. Year-End Gift Exchange 2026" required>
    <label for="cDesc">Short description</label><input id="cDesc" maxlength="120" placeholder="e.g. All HQ staff">
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="cMax">Number of participants *</label><input id="cMax" type="number" min="2" max="200" value="10"></div>
      <div class="grow"><label for="cBud">Gift budget (RM) *</label><input id="cBud" type="number" min="1" step="1" value="100"></div></div>
    <div class="row" style="align-items:flex-start"><div class="grow"><label for="cWish">Maximum gifts *</label><select id="cWish">${opts(10, 3)}</select></div>
      <div class="grow"><label for="cMin">Minimum gifts to save *</label><select id="cMin">${opts(3, 2)}</select></div></div>
    <label class="check-row" for="cBlind"><input type="checkbox" id="cBlind"><span><b>I am also taking part in this event</b><br><small>Hides who gives to whom from the admin screens, so you cannot see who is gifting to you. Nobody can see it, not even you.</small></span></label>
    <small>Example: max 3 and min 2 lets a participant save with 2 gifts and still add a 3rd later. You can change both until the draw.</small>
    </form>`, '<button class="primary" data-act="create">Create &amp; get invitation link</button>');
  if (m.type === 'delete') return box(`Delete “${e.name}”?`, `<p>This will remove:</p><ul class="muted"><li>${plural(e.members.length, 'participant account')} and their passcodes</li><li>All wishlists${e.drawn ? ' and the draw results' : ''}</li><li>The invitation link</li></ul>
    <p class="note g">You have 3 days to undo. After that it is deleted permanently.</p>`, '<button class="danger solid" data-act="delete">Delete event</button>');
  if (m.type === 'remove') { const p = e.members.find((x) => x.id === m.id); return box(`Remove ${p ? p.name : 'participant'}?`, `<p class="muted">Their account, passcode and wishlist${p && p.submitted ? ' (already saved)' : ''} are deleted and they can no longer log in. Their spot opens up again.</p>`, '<button class="danger" data-act="remove">Remove participant</button>'); }
  if (m.type === 'veil') return box('Hide the names?', `<p>The names in the <b>Gives to</b> column will be hidden on this screen, for everyone who looks at it.</p>
    <ul class="muted"><li>You can still confirm and send the envelopes while they are hidden.</li><li>You can show them again with <b>Show names</b>. It will ask you to confirm first.</li></ul>`, '<button class="primary" data-act="veil">Hide names</button>');
  if (m.type === 'unveil') return box('Show who gives to whom?', `<p class="note">Anyone looking at this screen will be able to read the full pairing.</p>
    <ul class="muted"><li><b>If you are also taking part in this event, you will see who is gifting to you.</b></li><li>Only go on if you are sure.</li></ul>`, '<button class="primary" data-act="unveil">Yes, show the names</button>');
  if (m.type === 'export-draw') return box('Save who gives to whom as a PDF?', `<p>A clean one-page list with every giver, who they give to, the recipient's wishlist, and whether each envelope is opened.</p>
    <ul class="muted"><li>A print window opens. Choose <b>Save as PDF</b> as the printer, then save.</li></ul>
    <p class="note"><b>The file shows the full pairing.</b> Keep it private. If you are also taking part, you will see who is gifting to you.</p>`, '<button class="primary" data-act="export-pdf">Save as PDF</button>');
  if (m.type === 'invite-popup') { const n = m.n || {};
    return box('You are invited to an event', `<p><b>${esc(n.from || 'An admin')}</b> invited you to help run <b>“${esc(n.eventName || 'an event')}”</b>.</p>
      <ul class="muted"><li>If you accept, the event appears in your list and you can manage it with them: approve people, change the setup, draw and send the envelopes.</li><li>${esc(n.from || 'They')} stays the owner. Only the owner can delete the event or add other admins.</li><li>You can leave the event any time.</li></ul>`,
      `<button class="primary" data-act="invite-accept" data-id="${n.eventId}">Accept</button><button class="danger" data-act="invite-reject" data-id="${n.eventId}">Reject</button>`, 'Later'); }
  if (m.type === 'notes') { const items = (S.notes && S.notes.items) || [];
    const when = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const text = (n) => {
      const q = `“${esc(n.eventName)}”`;
      if (n.type === 'invite') return `<b>${esc(n.from)}</b> invited you to help run <b>${q}</b>.`;
      if (n.type === 'accepted') return `<b>${esc(n.from)}</b> accepted your invitation to <b>${q}</b>.`;
      if (n.type === 'declined') return `<b>${esc(n.from)}</b> declined your invitation to <b>${q}</b>.`;
      if (n.type === 'left') return `<b>${esc(n.from)}</b> left <b>${q}</b>.`;
      if (n.type === 'removed') return `You were removed from <b>${q}</b> by ${esc(n.from)}.`;
      return esc(n.type);
    };
    const row = (n) => `<div class="note-row ${m.fresh && m.fresh.includes(n.id) ? 'fresh' : ''}"><div class="grow"><div>${text(n)}</div><small>${when(n.at)}${n.type === 'invite' && !n.open ? ' · no longer open' : ''}</small></div>${n.type === 'invite' && n.open ? `<div class="row" style="gap:6px;flex:none"><button class="primary sm" data-act="invite-accept" data-id="${n.eventId}">Accept</button><button class="danger sm" data-act="invite-reject" data-id="${n.eventId}">Reject</button></div>` : ''}</div>`;
    return box('Notifications', items.length ? `<div class="notes-list">${items.map(row).join('')}</div>` : '<p class="muted">No notifications yet. Invitations to help run an event, and updates about them, show up here.</p>', '', 'Close'); }
  if (m.type === 'del-collab') { const pend = (e.invites || []).find((x) => x.id === m.id); const t = (e.collaborators || []).find((x) => x.id === m.id); const me = t && t.id === e.me;
    if (pend) return box(`Cancel the invitation to ${pend.email}?`, '<p>They will no longer be able to accept it. You can invite them again later.</p>', `<button class="danger solid" data-act="del-collab" data-id="${m.id}">Cancel invitation</button>`);
    return me
      ? box('Leave this event?', '<p>You will no longer see or manage this event. The owner can invite you again later.</p>', `<button class="danger solid" data-act="del-collab" data-id="${m.id}">Leave event</button>`)
      : box(`Remove ${t ? t.email : 'this admin'}?`, '<p>They lose access to this event at once. The event, its participants and the draw are not changed.</p>', `<button class="danger solid" data-act="del-collab" data-id="${m.id}">Remove admin</button>`); }
  if (m.type === 'close-draft') { const vs = (e.preview && e.preview.versions) || [], isPicked = e.preview && e.preview.picked === m.id, last = vs.length <= 1;
    return box(`Close Draft #${m.id}?`, `<p>This draft will be thrown away. You cannot get it back, but you can always draw again.</p>
      <ul class="muted">${isPicked && !last ? '<li><b>This is the draft that will be sent.</b> The newest draft left will be picked instead.</li>' : ''}${last ? '<li>It is your only draft, so closing it cancels the draw. Nothing has been sent.</li>' : '<li>Your other drafts are not changed.</li>'}</ul>`,
      `<button class="danger solid" data-act="discard-draft" data-n="${m.id}">Close draft</button>`); }
  if (m.type === 'wishlist') { const p = e.members.find((x) => x.id === m.id) || {}; const items = p.wish || [];
    const link = (u) => { if (!u || !/^https?:\/\//i.test(u)) return ''; let host = u; try { host = new URL(u).hostname.replace(/^www\./, ''); } catch { /* show the raw link */ } return `<br><a href="${esc(u)}" target="_blank" rel="noopener noreferrer"><small>🔗 ${esc(host)} ↗</small></a>`; };
    return box(`${p.name || 'Participant'}'s wishlist`, `<p class="muted" style="margin-top:0"><small>${p.submitted ? 'Saved' : 'Not saved yet'} · ${items.length} of up to ${e.wishMax} gift${e.wishMax > 1 ? 's' : ''}. Only the super admin can see this here.</small></p>
      ${items.length ? `<div class="list">${items.map((g, i) => `<div><span class="n" style="font-size:20px">${['🥇', '🥈', '🥉'][i] || '🎁'}</span><div class="grow"><b>${esc(g.desc)}</b>${link(g.url)}</div></div>`).join('')}</div>` : '<p class="muted">Nothing saved yet. Their wishlist will show here once they save it.</p>'}`, '', 'Close'); }
  if (m.type === 'cancel-draw') return box('Cancel the draw?', `<p>${e.preview && e.preview.versions.length > 1 ? 'All ' + e.preview.versions.length + ' drafts will be thrown away.' : 'The draft pairing will be thrown away.'}</p>
    <ul class="muted"><li><b>Nothing has been sent.</b> Participants never saw it.</li><li>The event goes back to collecting. You can press <b>Draw names</b> again whenever you are ready.</li></ul>`, '<button class="danger solid" data-act="cancel-draw">Yes, cancel the draw</button>');
  if (m.type === 'confirm-draw') { const a = e.members.filter((x) => x.status === 'approved'); const ns = a.filter((x) => !x.submitted).length, pe = e.members.filter((x) => x.status === 'pending').length;
    return box('Send the envelopes?', `<p><b>Last check.</b> You are about to confirm${e.preview ? ' draft #' + e.preview.picked : ' the draft'}.</p>
      <ul class="muted"><li>${a.length} participants each get a recipient. Nobody gets themselves.</li><li><b>Participants can open their envelope straight away</b> and see who they are gifting to.</li>${e.blind ? '' : '<li><b>After sending, the names are hidden on this screen by default.</b> You can show them from the result list; it asks you to confirm first.</li>'}${e.blind ? '<li><b>You will not see who gives to whom.</b> That is the point: you are taking part too.</li>' : ''}<li><b>You cannot draw again after this.</b> To change it you would have to Restart, which cancels this draw for everyone.</li>${ns ? `<li>${ns} have not saved a wishlist yet. They can save after the draw.</li>` : ''}${pe ? `<li>${pe} waiting for approval are not in the draw.</li>` : ''}</ul>`, '<button class="primary" data-act="confirm-draw">Yes, send the envelopes</button>'); }
  if (m.type === 'restart') { const n = e.members.length;
    return box('Restart the event?', `<ul class="muted"><li><b>Nobody is removed.</b> Every participant stays in the event, with their wishlist.</li><li>The draw is cancelled. Everyone's recipient is cleared and every envelope closes.</li><li>The event goes back to collecting. New people can join with the invitation link, and you can approve or remove people again.</li><li>Saved wishlists stay. You can change the gift limits again.</li><li>When you are ready, start a new draw.</li></ul>
      <label for="rMax">Number of participants (now ${n} of ${e.max})</label><input id="rMax" type="number" min="${Math.max(2, n)}" max="200" value="${e.max}"><small>Raise this if you want to add more people.</small>`, '<button class="primary" data-act="restart">Restart</button>'); }
  if (m.type === 'end') return box(`End “${e.name}”?`, `<p class="muted">Participant accounts are one-time and only work for this event. Ending it closes all ${e.members.filter((x) => x.status === 'approved').length} accounts, and nobody can log in again. This cannot be undone.</p>`, '<button class="danger solid" data-act="end">End event</button>');
  return '';
}
