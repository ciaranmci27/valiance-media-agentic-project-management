/** Tab-local only. Pair sends with saved request ids, never message contents.
 * Cap both maps so failed sends and unanswered chats cannot grow them forever. */
const LIMIT = 64;

function remember<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > LIMIT) map.delete(map.keys().next().value!);
}

export class ChatTimings {
  private sending = new Map<string, number>();
  private waiting = new Map<string, { start: number; ackMs: number }>();

  send(clientId: string, start: number) {
    remember(this.sending, clientId, start);
  }

  ack(clientId: string, messageId: string, now: number) {
    const start = this.sending.get(clientId);
    if (start === undefined) return;
    this.sending.delete(clientId);
    remember(this.waiting, messageId, { start, ackMs: now - start });
  }

  waitingFor(messageId: string) {
    return this.waiting.has(messageId);
  }

  painted(messageId: string, now: number) {
    const sample = this.waiting.get(messageId);
    if (!sample) return null;
    this.waiting.delete(messageId);
    return { ...sample, duration: now - sample.start };
  }

  clear() {
    this.sending.clear();
    this.waiting.clear();
  }
}

export const chatTimings = new ChatTimings();

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) chatTimings.clear();
  });
}

/** Observe the first frame containing visible words in the chat viewport. A
 * saved reply can win the race with the live row. Ignore background sends,
 * historical rows and offscreen text. No forced layout or additional fetch. */
export function observeAnswer(messageId: string | null, element: HTMLElement | null) {
  if (!messageId || !element || !chatTimings.waitingFor(messageId) || !element.textContent?.trim()
    || typeof IntersectionObserver === 'undefined' || document.hidden) return;
  const observer = new IntersectionObserver(([entry]) => {
    observer.disconnect();
    if (!entry?.isIntersecting || !element.isConnected || document.hidden) return;
    const sample = chatTimings.painted(messageId, entry.time);
    if (!sample) return;
    // The browser timeline holds durations only. Analytics never blocks chat.
    try {
      const name = 'pm:chat:send-to-answer';
      if (performance.getEntriesByName(name, 'measure').length >= LIMIT) performance.clearMeasures(name);
      performance.measure(name, { start: sample.start, duration: sample.duration, detail: { ackMs: sample.ackMs } });
    } catch { /* User Timing options are unavailable on older browsers. */ }
  });
  observer.observe(element);
  return () => observer.disconnect();
}
