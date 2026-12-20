'use client';

import { useEffect, useState } from 'react';

/** Keep elapsed labels current after a background tab or a hidden React
 * Activity resumes. A hidden screen never needs an interval. */
export function useVisibleClock(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => setNow(Date.now());
    const update = () => {
      window.clearInterval(timer);
      if (document.visibilityState !== 'visible') return;
      const time = Date.now();
      setNow(last => time - last < 1000 && last <= time ? last : time);
      timer = window.setInterval(tick, intervalMs);
    };
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      document.removeEventListener('visibilitychange', update);
      window.clearInterval(timer);
    };
  }, [intervalMs]);
  return now;
}
