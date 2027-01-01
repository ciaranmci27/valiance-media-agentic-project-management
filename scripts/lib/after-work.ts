/**
 * settle(): waits for the work the app does once its answer is sent (audit
 * rows, notices, webhooks, typing: lib/api/after-response.ts), however long a
 * busy machine takes over it. Use it instead of a sleep before reading what
 * that work wrote, or before saying it wrote nothing.
 *
 * Importing this file is what keeps track. The work still starts at once, as
 * it does for a handler a test calls itself, and afterResponseOrNow still
 * finishes its work before it answers.
 */
import { createRequire } from 'node:module';

/** Work that never ends fails the suite with this message instead of hanging it. */
const STUCK_MS = 120_000;

const nextServer = createRequire(__filename)('next/server') as { after: (work: unknown) => void };
const running = new Set<Promise<void>>();

nextServer.after = (work) => {
  // Refused as Next does outside a request: afterResponseOrNow then does the work itself and waits for it.
  if (new Error().stack?.includes('afterResponseOrNow')) throw new Error('after() outside a request');
  const one: Promise<void> = (async () => { await (typeof work === 'function' ? work() : work); })()
    .catch((error) => console.error('work after the answer failed', error))
    .finally(() => { running.delete(one); });
  running.add(one);
};

/** Resolves once no work is left, what that work started in turn included. */
export async function settle(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`work after an answer is still running after ${STUCK_MS / 1000} s`)), STUCK_MS);
  });
  try {
    while (running.size) await Promise.race([Promise.all(running), stuck]);
  } finally {
    clearTimeout(timer);
  }
}
