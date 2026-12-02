// The admin page. Participants never load this file.
import * as admin from './admin.js';
import { bind } from './bind.js';

const app = document.getElementById('app');
let started = false;

function route() {
  if (started) admin.stop();
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] !== 'admin') { history.replaceState(null, '', '#/admin'); parts.length = 0; parts.push('admin'); }
  admin.start(app, parts.slice(1));
  started = true;
  scrollTo(0, 0);
}
addEventListener('hashchange', route);
bind(app, () => (started ? admin : null));
route();
