/**
 * The live answer's rules (src/lib/chat/live-stream.ts and live-steps.ts),
 * without a browser or a socket:
 * - Deltas append at their char offset; a duplicate or late event (seq at
 *   or below the last) changes nothing; a gap (offset past the text) waits
 *   for the next checkpoint, which replaces the segment whole.
 * - A newer attempt starts the message over (the failed try's words go);
 *   an older attempt is ignored.
 * - Text before a tool call is that step's note; only the last segment is
 *   the answer. A late joiner starts from a checkpoint.
 * - final keeps the words until the saved row shows; then the entry goes
 *   and every later event for that message is dropped. stop marks it.
 * - One frame's events applied together give the same result as one by one.
 * - Step words: the tool's label wins, then known tools and verbs, else
 *   "Using <tool in words>"; another server's tool names the server.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-chat-live.ts
 */
import { ChatTimings } from '../src/lib/chat/chat-timings';
import { LIVE_CLOSED_MAX, LIVE_EMPTY, liveReduce, liveReduceAll, liveView, type LiveAction, type LivePayload, type LiveState, type LiveStep } from '../src/lib/chat/live-stream';
import { formatWorked, splitToolName, stepLine, stepWords, workedSummary } from '../src/lib/chat/live-steps';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 800)}`);
}

const M = '11111111-1111-4111-8111-111111111111';
const M2 = '22222222-2222-4222-8222-222222222222';
const base = { message_id: M, conversation_id: 'c1', attempt: 1 };
const delta = (seq: number, offset: number, text: string, extra: Partial<LivePayload> = {}): LiveAction => ({ type: 'event', payload: { ...base, kind: 'delta', seq, offset, delta: text, segment: 0, ...extra } });
const checkpoint = (seq: number, text: string, extra: Partial<LivePayload> = {}): LiveAction => ({ type: 'event', payload: { ...base, kind: 'checkpoint', seq, text, segment: 0, steps: [], ...extra } });
const run = (...actions: LiveAction[]) => liveReduceAll(LIVE_EMPTY, actions);
const answer = (state: LiveState, id = M) => (state.entries[id] ? liveView(state.entries[id]).answer : null);
const step = (id: string, tool: string, status: LiveStep['status'], extra: Partial<LiveStep> = {}): LiveStep => ({ id, tool, status, started_at: '2026-12-07T10:00:00Z', ...extra });

// A live answer and the saved row can both paint. The same request counts once.
{
  const times = new ChatTimings();
  times.send('client1', 10);
  times.send('client2', 100);
  times.ack('client2', M2, 110);
  times.ack('client1', M, 130);
  check('paint: old messages are ignored', times.painted('history', 150) === null);
  const first = times.painted(M, 1010);
  check('paint: pair each request with its own send and acknowledgement, with no ids in the sample',
    first?.start === 10 && first.ackMs === 120 && first.duration === 1000 && Object.keys(first).length === 3, first);
  check('paint: saved after live counts once', times.painted(M, 1050) === null);
  check('paint: unrelated overlapping request stays intact', times.painted(M2, 1110)?.ackMs === 10);
  times.send('failed', 2000);
  times.send('failed', 5000);
  times.ack('failed', M, 5050);
  check('paint: retry from the outbox starts a new clock', times.painted(M, 5200)?.duration === 200);
  times.send('hidden', 8000);
  times.ack('hidden', M, 8100);
  times.clear();
  check('paint: no stale sample on return from background', times.painted(M, 10000) === null);
}

// ── Deltas, order and gaps.
{
  const s = run(delta(1, 0, 'Here is '), delta(2, 8, 'the plan.'));
  check('deltas append at their offset', answer(s) === 'Here is the plan.', answer(s));
  check('the first event makes the entry, live', s.entries[M]?.phase === 'live' && s.entries[M]?.conversationId === 'c1' && s.entries[M]?.attempt === 1);

  const dup = liveReduce(s, delta(2, 8, 'the plan.'));
  check('a duplicate (same seq) changes nothing, same object', dup === s);
  const late = liveReduce(s, delta(1, 0, 'Here is '));
  check('a late event (lower seq) changes nothing', late === s && answer(late) === 'Here is the plan.');

  const gap = liveReduce(s, delta(4, 30, ' More words.'));
  check('an offset past the text opens a gap, nothing appended', gap.entries[M].gap && answer(gap) === 'Here is the plan.', gap.entries[M]);
  const waits = liveReduce(gap, delta(5, 42, ' And more.'));
  check('in a gap, deltas wait', answer(waits) === 'Here is the plan.' && waits.entries[M].gap);
  const healed = liveReduce(waits, checkpoint(6, 'Here is the plan. And a better one.'));
  check('the next checkpoint replaces the segment and closes the gap', !healed.entries[M].gap && answer(healed) === 'Here is the plan. And a better one.', healed.entries[M]);
  const after = liveReduce(healed, delta(7, 35, ' Done.'));
  check('deltas resume after the checkpoint', answer(after) === 'Here is the plan. And a better one. Done.', answer(after));

  // An offset inside the text (a resend overlapping what is here) rewrites from there: never doubles words.
  const overlap = liveReduce(s, delta(3, 8, 'the plan. Step one.'));
  check('an overlapping delta rewrites from its offset, never doubles', answer(overlap) === 'Here is the plan. Step one.', answer(overlap));

  // A delta that lost its predecessor while the entry was new: a late joiner waits for a checkpoint.
  const joiner = run(delta(9, 120, 'middle of an answer'));
  check('a late joiner with a mid-answer delta waits (gap, no words)', joiner.entries[M]?.gap === true && answer(joiner) === '', joiner.entries[M]);
  const joined = liveReduce(joiner, checkpoint(10, 'The answer so far, '));
  check('then joins from the checkpoint', answer(joined) === 'The answer so far, ' && !joined.entries[M].gap);

  // Missing offset: appended (an older runtime that only sends words in order).
  const noOffset = run({ type: 'event', payload: { ...base, kind: 'delta', seq: 1, delta: 'Hi' } }, { type: 'event', payload: { ...base, kind: 'delta', seq: 2, delta: ' there' } });
  check('a delta without an offset appends', answer(noOffset) === 'Hi there', answer(noOffset));

  // A checkpoint older than the last applied delta is dropped.
  const stale = liveReduce(run(delta(1, 0, 'Abc'), delta(3, 3, 'def')), checkpoint(2, 'Ab'));
  check('an older checkpoint is dropped', answer(stale) === 'Abcdef', answer(stale));
}

// ── Attempts.
{
  const first = run(delta(1, 0, 'First try words'), delta(2, 15, ' and more'));
  const retry = liveReduce(first, { type: 'event', payload: { ...base, attempt: 2, kind: 'delta', seq: 1, offset: 0, delta: 'Second', segment: 0 } });
  check('a newer attempt starts over (the old words go)', answer(retry) === 'Second' && retry.entries[M].attempt === 2, retry.entries[M]);
  const old = liveReduce(retry, { type: 'event', payload: { ...base, attempt: 1, kind: 'delta', seq: 3, offset: 24, delta: ' stale' } });
  check('an older attempt is ignored', old === retry);
  const oldFinal = liveReduce(retry, { type: 'event', payload: { ...base, attempt: 1, kind: 'final', reply_id: 'r-old' } });
  check('an older attempt cannot finish the newer one', oldFinal === retry && retry.entries[M].phase === 'live');
  const newSeqs = liveReduce(retry, { type: 'event', payload: { ...base, attempt: 2, kind: 'delta', seq: 2, offset: 6, delta: ' try', segment: 0 } });
  check('seq restarts with the attempt', answer(newSeqs) === 'Second try', answer(newSeqs));
  const stopped = liveReduce(first, { type: 'stopping', messageId: M });
  const again = liveReduce(stopped, { type: 'event', payload: { ...base, attempt: 2, kind: 'checkpoint', seq: 1, text: 'Fresh', segment: 0, steps: [] } });
  check('a new attempt after Stopping is live again', again.entries[M].phase === 'live' && answer(again) === 'Fresh');
}

// ── Segments: text before a tool call is that step's note.
{
  const running = [step('s1', 'mcp__pm__list_tasks', 'running')];
  const s = run(
    delta(1, 0, 'Let me look at your tasks.'),
    checkpoint(2, '', { segment: 1, steps: running }),
    delta(3, 0, 'You have three ', { segment: 1 }),
    checkpoint(4, 'You have three open tasks.', { segment: 1, steps: [step('s1', 'mcp__pm__list_tasks', 'done', { ms: 900 })] }),
  );
  const view = liveView(s.entries[M]);
  check('only the last segment is the answer', view.answer === 'You have three open tasks.', view);
  check('the words before the tool call are its note', view.steps.length === 1 && view.steps[0].note === 'Let me look at your tasks.' && view.steps[0].step.status === 'done', view.steps);

  // A delta that opens the next segment at offset 0 moves on without waiting for a checkpoint.
  const moved = run(delta(1, 0, 'Checking.'), delta(2, 0, 'Found it.', { segment: 1 }));
  check('a delta at offset 0 of the next segment moves on', liveView(moved.entries[M]).answer === 'Found it.' && moved.entries[M].segments[0] === 'Checking.', moved.entries[M]);
  const jumped = run(delta(1, 0, 'Checking.'), delta(2, 5, 'lost start', { segment: 1 }));
  check('a delta mid-way into a new segment waits for a checkpoint', jumped.entries[M].gap && liveView(jumped.entries[M]).answer === 'Checking.', jumped.entries[M]);
  const olderSegment = liveReduce(moved, delta(3, 9, ' more', { segment: 0 }));
  check('a delta for a finished segment is ignored', liveView(olderSegment.entries[M]).answer === 'Found it.' && olderSegment.entries[M].segments[0] === 'Checking.');

  // Two tools back to back: the empty segment between them gives no note.
  const two = run(
    delta(1, 0, 'Looking.'),
    checkpoint(2, '', { segment: 1, steps: [step('a', 'list_tasks', 'done')] }),
    checkpoint(3, '', { segment: 2, steps: [step('a', 'list_tasks', 'done'), step('b', 'get_task', 'running')] }),
  );
  const twoView = liveView(two.entries[M]);
  check('notes line up with their steps; an empty one is null', twoView.steps[0].note === 'Looking.' && twoView.steps[1].note === null && twoView.answer === '', twoView);

  // The runtime keeps the latest 30 tool calls. Older notes must never move to a different tool.
  const rolled = run(
    ...Array.from({ length: 32 }, (_, segment) => delta(segment + 1, 0, 'Note ' + segment, { segment })),
    checkpoint(33, 'Answer', { segment: 32, steps: Array.from({ length: 30 }, (_, i) => step(String(i + 2), 'memory', 'done')) }),
  );
  const paired = (state: LiveState) => liveView(state.entries[M]).steps.every(({ step, note }) => note === 'Note ' + step.id);
  check('each retained tool keeps its own note', paired(rolled));
  check('a new segment without an updated step list cannot shift notes', paired(liveReduce(rolled, delta(34, 0, 'Next', { segment: 33 }))));

  // Steps ride on deltas too when the runtime sends them.
  const withSteps = run(delta(1, 0, 'Hi', { steps: [step('x', 'web_search', 'running')] }));
  check('steps on a delta are taken', withSteps.entries[M].steps.length === 1);
}

// ── final, saved, stop, clear.
{
  const s = run(delta(1, 0, 'All done.'));
  const fin = liveReduce(s, { type: 'event', payload: { ...base, kind: 'final', reply_id: 'reply-1' } });
  check('final keeps the words, marks the saved reply', fin.entries[M].phase === 'final' && fin.entries[M].replyId === 'reply-1' && answer(fin) === 'All done.', fin.entries[M]);
  const afterFinal = liveReduce(fin, delta(2, 9, ' Extra.'));
  check('events after final are dropped', afterFinal === fin);
  const saved = liveReduce(fin, { type: 'saved', messageId: M });
  check('saved removes the entry and closes the message', !saved.entries[M] && saved.closed.includes(M));
  const ghost = liveReduce(saved, checkpoint(9, 'ghost'));
  check('a closed message never comes back', ghost === saved && !ghost.entries[M]);
  const ghostRetry = liveReduce(saved, { type: 'event', payload: { ...base, attempt: 5, kind: 'checkpoint', seq: 1, text: 'ghost', segment: 0, steps: [] } });
  check('not even as a new attempt', ghostRetry === saved);

  const stop = liveReduce(s, { type: 'event', payload: { ...base, kind: 'stop' } });
  check('stop marks it stopping, words kept', stop.entries[M].phase === 'stopping' && answer(stop) === 'All done.');
  const keeps = liveReduce(stop, delta(2, 9, ' Last words.'));
  check('words still in flight after stop are kept until the final', answer(keeps) === 'All done. Last words.' && keeps.entries[M].phase === 'stopping', keeps.entries[M]);
  const stopUnknown = run({ type: 'event', payload: { ...base, message_id: M2, kind: 'stop' } });
  check('a stop for a message not seen yet makes no entry', !stopUnknown.entries[M2]);

  const clear = liveReduce(s, { type: 'clear', messageId: M });
  check('clear forgets the entry (Try again), without closing it', !clear.entries[M] && !clear.closed.includes(M));
  const back = liveReduce(clear, { type: 'event', payload: { ...base, attempt: 2, kind: 'checkpoint', seq: 1, text: 'New', segment: 0, steps: [] } });
  check('after clear the next attempt shows', answer(back) === 'New');

  const finalOnly = run({ type: 'event', payload: { ...base, kind: 'final', reply_id: 'r9' } });
  check('a final with nothing streamed makes no entry (the saved row is enough)', !finalOnly.entries[M] && finalOnly.closed.includes(M));

  const nothingSaved = liveReduce(s, { type: 'event', payload: { ...base, kind: 'final', outcome: 'failed' } });
  check('a final without a saved reply (stopped, nothing written) closes the entry', !nothingSaved.entries[M] && nothingSaved.closed.includes(M));

  const missing = liveReduce(s, { type: 'saved', messageId: M2 });
  check('saved for an unknown message still closes it', !missing.entries[M2] && missing.closed.includes(M2));

  let many: LiveState = LIVE_EMPTY;
  for (let i = 0; i < LIVE_CLOSED_MAX + 10; i++) many = liveReduce(many, { type: 'saved', messageId: `m${i}` });
  check('closed ids are capped, newest kept', many.closed.length === LIVE_CLOSED_MAX && many.closed[many.closed.length - 1] === `m${LIVE_CLOSED_MAX + 9}` && !many.closed.includes('m0'));
}

// ── Two messages at once, and bad payloads.
{
  const s = run(delta(1, 0, 'one'), { type: 'event', payload: { message_id: M2, attempt: 1, kind: 'delta', seq: 1, offset: 0, delta: 'two', segment: 0 } });
  check('messages are kept apart', answer(s) === 'one' && answer(s, M2) === 'two');
  const junk = liveReduce(s, { type: 'event', payload: { kind: 'delta', delta: 'x' } as unknown as LivePayload });
  check('a payload without a message id is ignored', junk === s);
  const weird = liveReduce(s, { type: 'event', payload: { ...base, kind: 'nonsense' } as unknown as LivePayload });
  check('an unknown kind is ignored', weird === s);
  const badSteps = liveReduce(s, checkpoint(2, 'one!', { steps: 'nope' as unknown as LiveStep[] }));
  check('steps that are not a list are ignored, text taken', answer(badSteps) === 'one!' && Array.isArray(badSteps.entries[M].steps));
  const untouched = s.entries[M2];
  const next = liveReduce(s, delta(2, 3, '!'));
  check('an event for one message keeps the other entry the same object', next.entries[M2] === untouched);
}

// ── One frame's batch equals one by one.
{
  const actions: LiveAction[] = [];
  let text = '';
  for (let i = 1; i <= 40; i++) {
    const piece = `w${i} `;
    actions.push(delta(i, text.length, piece));
    text += piece;
  }
  const batched = liveReduceAll(LIVE_EMPTY, actions);
  let single: LiveState = LIVE_EMPTY;
  for (const action of actions) single = liveReduce(single, action);
  check('a frame of 40 deltas gives the whole text', answer(batched) === text && answer(single) === text);
  // Shuffled within the frame (the socket may reorder nothing, but a retry may): seq keeps order, the gap waits.
  const swapped = liveReduceAll(LIVE_EMPTY, [delta(1, 0, 'a'), delta(3, 2, 'c'), delta(2, 1, 'b')]);
  check('out of order within a frame: the late one is dropped, the gap waits', swapped.entries[M].gap && answer(swapped) === 'a', swapped.entries[M]);
  check('an empty batch is the same state', liveReduceAll(batched, []) === batched);
}

// ── Step words.
{
  check('the label from the tool definition wins', stepWords({ tool: 'mcp__pm__list_tasks', label: 'searching tasks' }) === 'Searching tasks');
  check('a known tool', stepWords({ tool: 'web_search' }) === 'Searching the web');
  check('list reads as looking through', stepWords({ tool: 'mcp__pm__list_tasks' }) === 'Looking through tasks', stepWords({ tool: 'mcp__pm__list_tasks' }));
  check('get reads as reading a thing', stepWords({ tool: 'get_task' }) === 'Reading a task');
  check('an before a vowel', stepWords({ tool: 'create_issue' }) === 'Creating an issue');
  check('legacy tool names use section labels', stepWords({ tool: 'create_initiative' }) === 'Creating a section'
    && stepWords({ tool: 'mcp__pm__list_initiatives' }) === 'Looking through sections'
    && stepWords({ tool: 'add_initiative_entry' }) === 'Adding a section entry');
  check('"my" is left out', stepWords({ tool: 'get_my_status' }) === 'Reading a status', stepWords({ tool: 'get_my_status' }));
  check('short words keep their case', stepWords({ tool: 'get_ai_budget_usage' }) === 'Reading an AI budget usage', stepWords({ tool: 'get_ai_budget_usage' }));
  check('an unknown tool: Using its words', stepWords({ tool: 'mcp__pm__reconcile_ledgers' }) === 'Using reconcile ledgers', stepWords({ tool: 'mcp__pm__reconcile_ledgers' }));
  check('another server: Using the server', stepWords({ tool: 'mcp__finance__list_invoices' }) === 'Using finance');
  check('a dotted server name too', splitToolName('github.create_issue').server === 'github' && stepWords({ tool: 'github.create_issue' }) === 'Using github');
  check('the object comes apart from the words', JSON.stringify(stepLine({ tool: 'get_task', object: '  Q3 budget ' })) === JSON.stringify({ words: 'Reading a task', object: 'Q3 budget' }));
  check('no object, null', stepLine({ tool: 'get_task', object: '  ' }).object === null);
  check('raw arguments never appear', !/[{}"]/.test(stepWords({ tool: 'mcp__pm__update_task' })));
}

// ── How long it worked.
{
  check('seconds', formatWorked(14_200) === '14s');
  check('under a second reads 1s', formatWorked(300) === '1s');
  check('round up into a minute', formatWorked(59_750) === '1m');
  check('minutes and seconds', formatWorked(80_000) === '1m 20s', formatWorked(80_000));
  check('whole minutes', formatWorked(120_000) === '2m');
  check('hours', formatWorked(3_780_000) === '1h 3m', formatWorked(3_780_000));
  check('whole hours', formatWorked(3_600_000) === '1h');
  check('the folded line', workedSummary([1, 2, 3], 20_000) === 'Worked for 20s · 3 steps');
  check('one step', workedSummary([1], 2_000) === 'Worked for 2s · 1 step');
  check('without a stored time', workedSummary([1, 2], null) === 'Worked through 2 steps');
}

if (failures.length) {
  console.error(`chat live: ${failures.length} failed, ${passed} passed`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`chat live: all ${passed} checks passed`);
