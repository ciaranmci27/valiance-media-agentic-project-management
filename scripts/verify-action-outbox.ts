/**
 * The action outbox (src/lib/action-outbox.ts), on a fake fetch and storage:
 * - An action is saved before it is sent, with an Idempotency-Key and keepalive.
 * - A reload mid-request replays it from storage with the same key.
 * - Offline, it waits; back online, it goes.
 * - A refusal (4xx) takes the overlay back and keeps the failure for Retry,
 *   which sends again under a new key; a 409 counts as done.
 * - Two actions on one item go in order; a bulk answer fails only its refused ids.
 * - 409 IDEMPOTENCY_IN_FLIGHT (the first request with the key still runs)
 *   asks again with the same key; it is never "handled" or failed.
 * - Another member signing in drops the last one's entries from memory and
 *   tells their waiters (cancelled); their storage keeps what they owe.
 * - A sent action is never cancelled locally (its opposite goes behind it).
 * - Server errors retry with backoff (1, 2, 4 s, capped at 30 s), then fail.
 *
 *   npm run -s test:action-outbox
 */
import {
  __outboxEntriesForTests, __resetOutboxForTests, __setOnlineForTests, cancel, enqueue, findWaiting, itemLanded, retryDelay, overlayPatches, pendingFor, registerOutboxKind, retry, startOutbox,
  type OutboxEntry,
} from '../src/lib/action-outbox';

let passed = 0;
// A result promise that never settles drains the event loop silently: that is a failure too.
let finished = false;
process.on('exit', () => {
  if (finished) return;
  console.error('action outbox: stopped before the end (a result never settled)');
  process.exitCode = 1;
});
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 600)}`);
}

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}

interface Call { url: string; key: string; keepalive: boolean; body: unknown }
type Reply = { status: number; body: unknown } | 'network' | 'hang';

/** A fetch that answers from a script, and records each call. */
function fakeFetch(replies: Reply[], calls: Call[]) {
  return (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({ url, key: headers['Idempotency-Key'], keepalive: !!init.keepalive, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const reply = replies.shift() ?? { status: 200, body: { success: true, data: {} } };
    if (reply === 'network') throw new TypeError('Failed to fetch');
    if (reply === 'hang') return new Promise<Response>(() => {});
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const rows = [{ id: 'a', state: 'pending' }, { id: 'b', state: 'pending' }];
const accept = (id: string) => ({
  kind: 'inbox-plan', action: 'accept', targets: [id], scope: 't1', url: `/api/workspace/inbox/plan-items/${id}/accept`,
  patch: { [id]: { state: 'accepted' } }, label: 'Add',
});

async function main() {
  // 1. Saved before it is sent, keyed per member, sent with the key and keepalive.
  {
    const storage = new MemoryStorage();
    const calls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch(['hang'], calls), storage });
    startOutbox('member-1');
    const { key } = enqueue(accept('a'));
    const saved = JSON.parse(storage.getItem('pm:outbox:member-1') ?? '[]') as OutboxEntry[];
    check('saved in storage before the answer', saved.length === 1 && saved[0].key === key, saved);
    check('sent once with its Idempotency-Key', calls.length === 1 && calls[0].key === key, calls);
    check('sent with keepalive', calls[0]?.keepalive === true);
    check('shows at once through the overlay', overlayPatches(rows, [saved[0]], 'inbox-plan', 't1')[0].state === 'accepted');

    // 2. The page reloads mid-request: the next load replays it with the same key.
    const replayCalls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch([{ status: 200, body: { success: true, data: { item: { id: 'a', state: 'accepted' } } } }], replayCalls), storage });
    let doneWith: unknown = null;
    registerOutboxKind('inbox-plan', { done: (_entry, data) => { doneWith = data; } });
    startOutbox('member-1');
    await tick();
    check('replayed after reload', replayCalls.length === 1, replayCalls);
    check('replay reuses the same Idempotency-Key', replayCalls[0]?.key === key, { sent: replayCalls[0]?.key, key });
    check('done handler got the item', (doneWith as { item?: { id: string } } | null)?.item?.id === 'a', doneWith);
    check('storage cleared once done', storage.getItem('pm:outbox:member-1') === null);
  }

  // 3. Another member on this browser never replays someone else's actions.
  {
    const storage = new MemoryStorage();
    storage.setItem('pm:outbox:member-1', JSON.stringify([{ ...accept('a'), key: 'k1', method: 'POST', at: Date.now(), attempts: 1, state: 'sending' }]));
    const calls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch([], calls), storage });
    startOutbox('member-2');
    await tick();
    check('another member replays nothing', calls.length === 0, calls);
  }

  // 4. A refusal: overlay goes, failure stays for Retry, which uses a new key.
  {
    const calls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch([{ status: 422, body: { success: false, error: { message: 'Project archived' } } }], calls), storage: new MemoryStorage() });
    startOutbox('m');
    const { key, result } = enqueue(accept('a'));
    const outcome = await result;
    check('4xx answers failed', outcome.status === 'failed' && outcome.message === 'Project archived', outcome);
    check('a failed entry is not waiting', findWaiting('a') === undefined);
    check('the failure stays for Retry', __outboxEntriesForTests().some((e) => e.key === key && e.state === 'failed' && e.error === 'Project archived'));
    const again = retry(key);
    check('Retry sends again', again !== null);
    await again;
    check('Retry uses a new key', calls.length === 2 && calls[1].key !== key, calls.map((c) => c.key));
  }

  // 5. Overlay ignores failed entries (the change was taken back on screen).
  {
    const failedEntry = { ...accept('a'), key: 'x', method: 'POST', at: 0, attempts: 1, state: 'failed', error: 'no' } as OutboxEntry;
    check('failed entries lay nothing', overlayPatches(rows, [failedEntry], 'inbox-plan', 't1')[0].state === 'pending');
    check('pending state says failed', pendingFor([failedEntry], 'a')?.state === 'failed');
  }

  // 6. 409: someone got there first, taken as done.
  {
    __resetOutboxForTests({ fetch: fakeFetch([{ status: 409, body: { success: false, error: 'Already added by Mia' } }], []), storage: new MemoryStorage() });
    startOutbox('m');
    let handled = '';
    registerOutboxKind('inbox-plan', { handled: (_e, message) => { handled = message; } });
    const outcome = await enqueue(accept('a')).result;
    check('409 answers handled', outcome.status === 'handled' && handled === 'Already added by Mia', { outcome, handled });
  }

  // 7. Offline: it waits (and Undo can cancel it), then goes when back online.
  {
    const calls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch([], calls), storage: new MemoryStorage(), online: false });
    startOutbox('m');
    __setOnlineForTests(false);
    const first = enqueue(accept('a'));
    const second = enqueue(accept('b'));
    check('nothing sent while offline', calls.length === 0);
    check('says offline while waiting', pendingFor([{ ...accept('b'), key: second.key, method: 'POST', at: 0, attempts: 0, state: 'queued' } as OutboxEntry], 'b', false)?.state === 'offline');
    check('a waiting action can be cancelled', cancel(first.key) === true);
    __setOnlineForTests(true);
    await second.result;
    check('only the uncancelled one went once online', calls.length === 1 && calls[0].url.endsWith('/b/accept'), calls);
  }

  // 7b. Undo on a bulk entry still waiting (Decline all): any of its ids finds it, one cancel takes back all of them,
  // and each id's waiter hears it never landed (so no opposite write goes behind it).
  {
    const calls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch([], calls), storage: new MemoryStorage(), online: false });
    startOutbox('m');
    __setOnlineForTests(false);
    const bulk = enqueue({
      kind: 'suggestion', action: 'dismiss', targets: ['s1', 's2'], url: '/api/workspace/task-suggestions/bulk', bulk: true,
      body: { action: 'dismiss', ids: ['s1', 's2'] }, label: 'Decline 2', patch: { s1: { status: 'declined' }, s2: { status: 'declined' } },
    });
    const waiting = findWaiting('s2', 'dismiss');
    check('either id finds the shared entry', waiting?.key === bulk.key && findWaiting('s1', 'dismiss')?.key === bulk.key, waiting);
    check('one cancel takes the whole entry back', cancel(bulk.key) === true && !findWaiting('s1', 'dismiss') && !findWaiting('s2', 'dismiss'));
    const outcome = await bulk.result;
    check('...and neither id counts as landed', !itemLanded(outcome, 's1') && !itemLanded(outcome, 's2'), outcome);
    __setOnlineForTests(true);
    await tick();
    check('nothing was sent', calls.length === 0, calls);
  }

  // 8. Two actions on one item go in order: the Undo waits for the Add.
  {
    const calls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch([], calls), storage: new MemoryStorage() });
    startOutbox('m');
    const add = enqueue(accept('a'));
    enqueue({ ...accept('a'), action: 'undo', url: '/api/workspace/inbox/plan-items/a/undo', patch: { a: { state: 'undone' } } });
    check('the second waits while the first is out', calls.length === 1, calls);
    await add.result;
    await tick();
    check('then the second goes', calls.length === 2 && calls[1].url.endsWith('/undo'), calls);
  }

  // 9. Bulk: one request, refused ids fail on their own with their edits.
  {
    const calls: Call[] = [];
    __resetOutboxForTests({
      fetch: fakeFetch([{ status: 200, body: { success: true, data: { results: [{ id: 'a', ok: true, item: { id: 'a' } }, { id: 'b', ok: false, status: 422, error: 'Gone' }] } } }], calls),
      storage: new MemoryStorage(),
    });
    startOutbox('m');
    const done: string[] = [];
    registerOutboxKind('inbox-plan', { itemDone: (_e, r) => { done.push(r.id); } });
    const outcome = await enqueue({
      kind: 'inbox-plan', action: 'accept', targets: ['a', 'b', 'c'], url: '/api/workspace/inbox/plan-items/bulk', bulk: true,
      body: { action: 'accept', ids: ['a', 'b', 'c'], edits: { b: { title: 'B' } } }, label: 'Add', patch: { a: { state: 'accepted' }, b: { state: 'accepted' }, c: { state: 'accepted' } },
    }).result;
    check('one request for the lot', calls.length === 1);
    // What an Undo waits on: did this one id go through (a refused or unanswered one did not).
    check('itemLanded: the ok id landed, the refused and unanswered ones did not',
      itemLanded(outcome, 'a') && !itemLanded(outcome, 'b') && !itemLanded(outcome, 'c'), outcome);
    check('the ok one is done', done.join() === 'a', done);
    check('nothing still waits', !findWaiting('a') && !findWaiting('b'));
    const left = __outboxEntriesForTests();
    const b = left.find((e) => e.targets.join() === 'b');
    check('the refused id fails on its own, with its edits', b?.state === 'failed' && b.error === 'Gone'
      && JSON.stringify(b.body) === JSON.stringify({ action: 'accept', ids: ['b'], edits: { b: { title: 'B' } } }), b);
    check('an unanswered id fails too', left.some((e) => e.targets.join() === 'c' && e.state === 'failed'), left);
  }

  // 10. The same key still running elsewhere (409 in flight): asked again with that key until it replays.
  {
    const calls: Call[] = [];
    const timers: Array<{ run: () => void; ms: number }> = [];
    __resetOutboxForTests({
      fetch: fakeFetch([
        { status: 409, body: { success: false, error: { code: 'IDEMPOTENCY_IN_FLIGHT', message: 'This is still being saved.', details: { reason: 'idempotency_in_flight' } } } },
        { status: 200, body: { success: true, data: { item: { id: 'a', state: 'accepted' } } } },
      ], calls),
      storage: new MemoryStorage(),
      timer: (run, ms) => { timers.push({ run, ms }); return timers.length; },
    });
    startOutbox('m');
    let handled = false;
    registerOutboxKind('inbox-plan', { handled: () => { handled = true; } });
    const { key, result } = enqueue(accept('a'));
    await tick();
    const waiting = __outboxEntriesForTests().find((e) => e.key === key);
    check('in flight: still waiting, not handled', waiting?.state === 'queued' && !handled, waiting);
    check('in flight: a retry is timed', timers.length === 1);
    timers.shift()!.run();
    const outcome = await result;
    check('in flight: asked again with the same key', calls.length === 2 && calls[0].key === key && calls[1].key === key, calls.map((c) => c.key));
    check('in flight: then done', outcome.status === 'done' && !handled, outcome);
  }

  // 11. Another member signs in: the last one's entries leave memory, their waiters hear cancelled, their storage keeps them.
  {
    const storage = new MemoryStorage();
    const calls: Call[] = [];
    __resetOutboxForTests({ fetch: fakeFetch([{ status: 422, body: { success: false, error: 'Refused' } }, 'hang'], calls), storage });
    startOutbox('member-a');
    await enqueue(accept('a')).result;
    const pendingA = enqueue(accept('b'));
    check('member A has a failure and a waiting action', __outboxEntriesForTests().length === 2);
    startOutbox('member-b');
    check('member B sees none of A\'s entries', __outboxEntriesForTests().length === 0, __outboxEntriesForTests());
    const outcome = await pendingA.result;
    check('A\'s waiter hears cancelled', outcome.status === 'cancelled', outcome);
    const keptForA = JSON.parse(storage.getItem('pm:outbox:member-a') ?? '[]') as OutboxEntry[];
    check('A\'s storage keeps what A owes', keptForA.length === 1 && keptForA[0].key === pendingA.key, keptForA);
    check('nothing stored under B', storage.getItem('pm:outbox:member-b') === null);
    startOutbox(null);
    check('signed out: nothing in memory', __outboxEntriesForTests().length === 0);
  }

  // 12. Sent once already (it may have happened): no local cancel.
  {
    const timers: Array<() => void> = [];
    __resetOutboxForTests({ fetch: fakeFetch(['network'], []), storage: new MemoryStorage(), timer: (run) => { timers.push(run); return 1; } });
    startOutbox('m');
    const { key } = enqueue(accept('a'));
    await tick();
    const entry = __outboxEntriesForTests().find((e) => e.key === key);
    check('after a dropped send it waits to go again', entry?.state === 'queued' && entry.attempts === 1, entry);
    check('and cannot be cancelled locally', cancel(key) === false);
  }

  // 13. Server errors: backoff 1, 2, 4 s capped at 30 s; after the last try it fails with Retry.
  {
    check('backoff doubles', retryDelay(1) === 1000 && retryDelay(2) === 2000 && retryDelay(3) === 4000, [retryDelay(1), retryDelay(2), retryDelay(3)]);
    check('backoff is capped at 30 s', retryDelay(6) === 30_000 && retryDelay(50) === 30_000, [retryDelay(6), retryDelay(50)]);
    const calls: Call[] = [];
    const timers: Array<{ run: () => void; ms: number }> = [];
    const boom = { status: 503, body: { success: false, error: 'Down' } };
    __resetOutboxForTests({ fetch: fakeFetch([boom, boom, boom, boom], calls), storage: new MemoryStorage(), timer: (run, ms) => { timers.push({ run, ms }); return timers.length; } });
    startOutbox('m');
    const { key, result } = enqueue(accept('a'));
    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      await tick();
      const next = timers.shift();
      if (next) { waits.push(next.ms); next.run(); }
    }
    check('waits 1 s, 2 s, then 4 s between tries', waits.join() === '1000,2000,4000', waits);
    const outcome = await result;
    check('tried four times, same key', calls.length === 4 && calls.every((c) => c.key === key), calls.map((c) => c.key));
    check('then failed', outcome.status === 'failed' && outcome.httpStatus === 503, outcome);
  }

  finished = true;
  console.log(`action outbox: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
}

void main();
