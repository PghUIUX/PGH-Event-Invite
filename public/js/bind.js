// One set of listeners for a whole page; screens only describe buttons with data-act.
// `getCur()` returns the screen module that is on show (or null).
export function bind(app, getCur) {
  app.addEventListener('click', (e) => {
    const cur = getCur();
    const el = e.target.closest('[data-act]');
    if (!el || !cur || el.tagName === 'FORM') return;
    if (el.hasAttribute('data-self') && e.target !== el) return; // click inside a modal, not on the backdrop
    cur.act(el.dataset.act, el, e);
  });
  app.addEventListener('submit', (e) => {
    const f = e.target.closest('form[data-act]');
    if (!f) return;
    e.preventDefault();
    getCur()?.act(f.dataset.act, f, e);
  });
  app.addEventListener('change', (e) => getCur()?.change?.(e));
  app.addEventListener('keydown', (e) => {
    const el = e.target.closest?.('[role="button"][data-act]');
    if (el && (e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); getCur()?.act(el.dataset.act, el, e); }
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') getCur()?.act?.('escape', document.body, e); });
  // A tab that was in the background catches up as soon as it is shown again.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) getCur()?.external?.(); });
}
