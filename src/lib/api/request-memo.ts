import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A memo that lives for one request: the same lookup asked twice while a
 * request runs (a member's access, which inboxes they read, whether they may
 * act on an inbox) reads the database once. Routes that act in bulk open one
 * with withRequestMemo; anything asked outside one is read fresh, as before.
 * It holds promises, so two lookups started at once share one read, and a
 * failed read is dropped so the next caller tries again.
 */
const store = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** Runs `work` with a fresh memo, optionally seeded with what the caller already knows. */
export function withRequestMemo<T>(work: () => Promise<T>, seed: Record<string, unknown> = {}): Promise<T> {
  const memo = new Map<string, Promise<unknown>>(Object.entries(seed).map(([key, value]) => [key, Promise.resolve(value)]));
  return store.run(memo, work);
}

/** `read()` once per request under `key`; straight through outside a memo. */
export function memoized<T>(key: string, read: () => Promise<T>): Promise<T> {
  const memo = store.getStore();
  if (!memo) return read();
  const found = memo.get(key) as Promise<T> | undefined;
  if (found) return found;
  const pending = read();
  memo.set(key, pending);
  pending.catch(() => {
    if (memo.get(key) === pending) memo.delete(key);
  });
  return pending;
}

/** True the first time `key` is claimed in this request (always true outside a memo). For work done once per request, such as a deferred notification sync. */
export function firstInRequest(key: string): boolean {
  const memo = store.getStore();
  if (!memo) return true;
  if (memo.has(key)) return false;
  memo.set(key, Promise.resolve(true));
  return true;
}

/** The memo key of a member's resolved access. */
export const accessMemoKey = (memberId: string) => `access:${memberId}`;
