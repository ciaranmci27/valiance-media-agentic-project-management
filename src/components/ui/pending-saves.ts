import { useLayoutEffect } from 'react';

// Several independently saved cards can share one page and leave guard.
// Keep only a count here. Drafts and requests belong to their own forms.
let pending = 0;
const waiting = new Set<() => void>();

export function usePendingSave(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    pending++;
    return () => {
      pending--;
      if (!pending) waiting.forEach(notify => notify());
    };
  }, [active]);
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
