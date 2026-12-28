import { useLayoutEffect } from 'react';

// Several independently saved cards can share one page and leave guard.
// Keep only a count here. Drafts and requests belong to their own forms.
let pending = 0;
let held = 0;
const waiting = new Set<() => void>();

function warnBeforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); }

/** Counts a save that outlives its screen. Closing the page asks first. */
export function holdPendingSave() {
  if (!held++ && typeof window !== 'undefined') window.addEventListener('beforeunload', warnBeforeUnload);
  const release = hold();
  return () => {
    if (!--held && typeof window !== 'undefined') window.removeEventListener('beforeunload', warnBeforeUnload);
    release();
  };
}

function hold() {
  pending++;
  return () => {
    pending--;
    if (!pending) waiting.forEach(notify => notify());
  };
}

export function usePendingSave(active: boolean) {
  useLayoutEffect(() => (active ? hold() : undefined), [active]);
}

/** Going somewhere else is leaving the box someone types in, also where a tap or Back does not take the focus: what waited for that can save. */
export function leaveField() {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

/** Let the last response commit, including any edit queued behind it. */
export function whenSavesSettle(done: () => void) {
  let frame: number;
  function check() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (pending) return;
      waiting.delete(check);
      done();
    });
  }
  waiting.add(check);
  if (!pending) check();
  return () => {
    waiting.delete(check);
    cancelAnimationFrame(frame);
  };
}
