// The participant page. It never loads the admin screens.
import * as participant from './participant.js';
import { bind } from './bind.js';

const app = document.getElementById('app');
let cur = null;

function landing() {
  return `<div class="phone" style="min-height:0"><div class="brand"><b>PGH 收金哥</b></div>
    <div class="center" style="padding:10px 0 6px"><div class="big">🎁</div><h2 style="margin-top:12px">PGH Gift Exchange</h2>
    <p class="muted">Open the invitation link your admin sent you to join an event.</p></div></div>`;
}

function route() {
  cur?.stop?.();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'join' && parts[1]) { cur = participant; participant.start(app, parts[1]); }
  else if (parts[0] === 'admin') { cur = null; location.replace(new URL('admin/' + location.hash, location.href)); return; } // old admin links still work
  else { cur = null; app.innerHTML = landing(); }
  scrollTo(0, 0);
}
addEventListener('hashchange', route);
bind(app, () => cur);
route();
