/**
 * Asking before the browser's Back or Forward leaves unsaved work.
 *
 * The address has already changed when the browser says so, but the app has
 * not followed yet: the event is stopped, the address put back, and the guard
 * added last (the form on top) asks. Browsers call listeners on the window in
 * the order they were added, so this one is added before Next's own
 * (src/instrumentation-client.ts).
 */
type Ask = (by: number) => void;
let guards: { id: string; ask: Ask; address: boolean }[] = [];
let listening = false;
/** Where the guarded page is: its path, and its place in the tab's history where the browser says. */
let path = '';
let search = '';
let index: number | null = null;
let returning = false;
let letThrough = false;

const { navigation } = (typeof window === 'undefined' ? {} : window) as { navigation?: EventTarget & { currentEntry?: { index: number } | null } };
const place = () => navigation?.currentEntry?.index ?? null;
/** Still on the guarded page. A form its address opens (?task=) is left when only that changes. */
const here = () => window.location.pathname === path && (window.location.search === search || !guards.some((guard) => guard.address));

export function listenFirst() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('popstate', (event) => {
    if (letThrough || !guards.length) { letThrough = false; returning = false; return; }
    // Another tab of the same screen keeps the form.
    if (here() && !returning) return;
    event.stopImmediatePropagation();
    returning = !here();
    if (!returning) return;
    const now = place();
    // Without a place it is taken for Back, by far the likelier.
    const by = now !== null && index !== null && now !== index ? now - index : -1;
    window.history.go(-by);
    guards[guards.length - 1].ask(by);
  }, true);
  navigation?.addEventListener('currententrychange', () => { if (guards.length && here()) index = place(); });
}

/** Asks through `ask` before Back or Forward leaves this page (address: or changes its ?query), until it is taken away again. */
export function guardHistory(id: string, ask: Ask, address = false): () => void {
  listenFirst();
  if (!guards.length) { path = window.location.pathname; index = place(); returning = false; }
  if (address) { search = window.location.search; index = place(); }
  guards = [...guards, { id, ask, address }];
  return () => { guards = guards.filter((guard) => guard.id !== id); };
}

/** This form's edits are given up: go where Back was going, unless a form under it has edits to ask about. */
export function leaveHistory(id: string, by: number) {
  // One that is gone already was on top. The ones above it were asked before it, so nobody is asked twice.
  const at = guards.findIndex((guard) => guard.id === id);
  const under = (at < 0 ? guards : guards.slice(0, at)).at(-1);
  if (under) { under.ask(by); return; }
  letThrough = true;
  window.history.go(by);
}
