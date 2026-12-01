export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const rm = (n) => 'RM ' + Number(n).toFixed(2);
export const rmShort = (n) => 'RM ' + (Number.isInteger(Number(n)) ? Number(n) : Number(n).toFixed(2));
export const pad = (n) => String(n || 0).padStart(3, '0');
export const ini = (s) => (String(s).trim()[0] || '?').toUpperCase();
export const timeOf = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const medal = (i) => ['🥇', '🥈', '🥉'][i] || '🎁';
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const opts = (max, sel) => Array.from({ length: max }, (_, i) => i + 1).map((n) => `<option ${n === sel ? 'selected' : ''}>${n}</option>`).join('');
export const val = (id) => document.getElementById(id)?.value ?? '';

export const ICON = {
  chev: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
  bin: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
};

export const get = (key) => { try { return sessionStorage.getItem(key); } catch { return null; } };
export const set = (key, v) => { try { v == null ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, v); } catch { /* private mode */ } };

// Replace the page HTML. When `keep` is true (a form just failed) typed text is put back, so people never retype.
export function paint(root, html, keep) {
  const saved = keep ? [...root.querySelectorAll('input[id]')].map((i) => [i.id, i.value]) : [];
  root.innerHTML = html;
  for (const [id, v] of saved) { const el = root.querySelector('#' + CSS.escape(id)); if (el && el.tagName === 'INPUT') el.value = v; }
}
