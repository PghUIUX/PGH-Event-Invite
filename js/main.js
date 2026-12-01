import * as admin from './admin.js';
import * as participant from './participant.js';

const app = document.getElementById('app');
let cur = null;

function landing() {
  return `<div class="phone" style="min-height:0"><div class="brand"><b>PGH 收金哥</b></div>
    <div class="center" style="padding:10px 0 6px"><div class="big">🎁</div><h2 style="margin-top:12px">PGH Gift Exchange</h2>
    <p class="muted">Open the invitation link your admin sent you to join an event.</p>
    <p style="margin-top:18px"><a href="#/admin"><button class="sm" type="button">Admin login</button></a></p></div></div>`;
}

function route() {
  cur?.stop?.();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'join' && parts[1]) { cur = participant; participant.start(app, parts[1]); }
  else if (parts[0] === 'admin') { cur = admin; admin.start(app, parts.slice(1)); }
  else { cur = null; app.innerHTML = landing(); }
  scrollTo(0, 0);
}
addEventListener('hashchange', route);

// One set of listeners for the whole app; screens only describe buttons with data-act.
app.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !cur || el.tagName === 'FORM') return;
  if (el.hasAttribute('data-self') && e.target !== el) return; // click inside a modal, not on the backdrop
  cur.act(el.dataset.act, el, e);
});
app.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-act]');
  if (!f) return;
  e.preventDefault();
  cur?.act(f.dataset.act, f, e);
});
app.addEventListener('change', (e) => cur?.change?.(e));
app.addEventListener('keydown', (e) => {
  const el = e.target.closest?.('[role="button"][data-act]');
  if (el && (e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); cur?.act(el.dataset.act, el, e); }
});
addEventListener('keydown', (e) => { if (e.key === 'Escape') cur?.act?.('escape', document.body, e); });

// Another tab in this browser changed the data: refresh what is on screen.
addEventListener('storage', (e) => { if (e.key === 'gx-db-v1') cur?.external?.(); });
// A tab that was in the background catches up as soon as it is shown again.
document.addEventListener('visibilitychange', () => { if (!document.hidden) cur?.external?.(); });

route();
