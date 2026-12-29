/**
 * The conversation screen's rules (src/lib/chat/chat-ui.ts and the thread
 * read in src/lib/reads.ts), without a browser:
 * - A ?since refresh merges into the cached page: a typing-only change
 *   keeps the very same page object; a new answer is added in order; a
 *   status change replaces only that message; unchanged messages (even with
 *   freshly signed file links) stay the same objects, so memoized bubbles
 *   never draw again.
 * - The thread read loads the page whole once, then refreshes with
 *   ?since=<newest at> (no full reloads while an agent types), and reads
 *   whole again on has_gap.
 * - Search is case and accent insensitive, matches words never link
 *   targets, reads quote replies but not quoted words, maps matches back
 *   to the shown text, lists newest first and counts "3 of 12+".
 * - A far page joins what is loaded only when they touch.
 * - App links name their record in every form (this origin, the configured
 *   one, bare paths); other sites and other pages do not.
 * - Only an answer naming exactly one record gets the compact row.
 * - A quote's words are found in the shown text by match key.
 * - A quote keeps a message's bare URLs (whole or selected over a pill) and
 *   the server accepts it; older excerpts without them still pass; search
 *   still never reads a link target.
 * - Older pasted quotes lose their markers at any depth.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-chat-thread.ts
 */
import { beginThreadReveal } from '../src/components/chat/ThreadSearch';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueuedMessages } from '../src/components/chat/QueuedMessages';
import type { AppChatAgent, AppChatMessageView, AppChatRefItem, AppChatThread, AppChatThreadSince } from '../src/lib/chat/app-chat';
import {
  findMatches, findQuoteRange, firstUnreadId, foldForSearch, joinPages, mergeHits, mergeSince, recordOfHref, searchLoaded, searchStatus, sendFailure, singleRecord, splitQuote, unreadOpenTop,
} from '../src/lib/chat/chat-ui';
import { wholeMessageExcerpt } from '../src/lib/chat/compose';
import { dictatedDraft, speechText } from '../src/lib/chat/dictation';
import { activeRequest, queueDecision } from '../src/lib/chat/chat-queue';
import { awayLine, awayMenuItem, chatSelectionHref, openChatId, watchChatSearch } from '../src/components/chat/chat-ui';
import { chatPlainText, excerptInMessage, excerptInMessageWords, ownWords } from '../src/lib/chat/plain-text';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 800)}`);
}

const AGENT = { id: 'a1', name: 'Atlas', avatar: null, avatar_tone: null, kind: 'assistant' as const, role: null, state: 'ready' as const, state_words: null };

// Recognition sends a complete list each time, including revisions of earlier guesses.
const speech = (...parts: string[]) => speechText(parts.map(transcript => [{ transcript }]));
check('dictation joins distinct segments', speech('Meet', ' tomorrow', 'at noon', '.') === 'Meet tomorrow at noon.');
check('dictation preserves intentional repeats', speech('very', 'very good') === 'very very good');
check('dictation keeps unspaced words together', speech('明天', '见') === '明天见');
const selectedWords = { text: 'Meet today, please', start: 5, end: 10 };
check('speech replaces the selection and keeps punctuation', dictatedDraft(selectedWords, 'tomorrow').text === 'Meet tomorrow, please');
check('a revision replaces interim speech', dictatedDraft(selectedWords, 'on Monday').text === 'Meet on Monday, please');
check('silence keeps selected words', dictatedDraft(selectedWords, '').text === selectedWords.text);
check('inserting at the start separates the next word', dictatedDraft({ text: 'tomorrow', start: 0, end: 0 }, 'Meet').text === 'Meet tomorrow');
check('dictation retains line breaks', dictatedDraft({ text: 'Plan\n', start: 5, end: 5 }, 'Next step').text === 'Plan\nNext step');
const inserted = dictatedDraft({ text: 'Meet Sam', start: 4, end: 4 }, 'with');
check('caret stays after the new words', inserted.text === 'Meet with Sam' && inserted.caret === 9);
const TASK = '11111111-1111-4111-8111-111111111111';
const TASK2 = '22222222-2222-4222-8222-222222222222';
const PROJECT = '33333333-3333-4333-8333-333333333333';
const PERSON = '44444444-4444-4444-8444-444444444444';
const PROJECT_SECTION = '55555555-5555-4555-8555-555555555555';

function msg(id: string, at: string, over: Partial<AppChatMessageView> = {}): AppChatMessageView {
  return {
    id, from: 'agent', text: `message ${id}`, at, provider: 'app', status: null, hold: null, context: null, refs: [], quote_of: null, quotes: [],
    reply_to: null, client_id: null, attachments: [], ...over,
  };
}
const ref = (kind: AppChatRefItem['kind'], id: string, name: string): AppChatRefItem => ({
  kind, id, name, path: kind === 'task' ? `/tasks/${id}` : kind === 'project' ? `/projects/${id}` : `/team/${id}`, meta: null, status: kind === 'task' ? 'todo' : null,
  assignee: null, due_date: null, avatar: null, agent_can_open: null,
});

function page(messages: AppChatMessageView[], over: Partial<AppChatThread> = {}): AppChatThread {
  return { agent: AGENT, messages, has_more: false, read_at: null, working_until: null, working_since: null, examples: [], ref_items: {}, ...over };
}
function since(over: Partial<AppChatThreadSince> = {}): AppChatThreadSince {
  return { agent: { ...AGENT }, messages: [], has_gap: false, statuses: [], read_at: null, working_until: null, working_since: null, ref_items: {}, ...over };
}

// ── mergeSince ─────────────────────────────────────────────────────────

const mine = msg('m1', '2026-12-04T10:00:00.000Z', { from: 'me', text: 'hello', status: 'waiting' });
const answer = msg('m2', '2026-12-04T10:00:05.000Z', { attachments: [{ kind: 'file', name: 'a.pdf', mime_type: 'application/pdf', size: 10, url: 'https://x/a?sig=1' } as AppChatMessageView['attachments'][number]] });
const cached = page([mine, answer]);

{
  const noop = () => {};
  const renderQueue = (count: number, paused: string | null = null) => renderToStaticMarkup(createElement(QueuedMessages, {
    items: Array.from({ length: count }, (_, i) => ({ clientId: String(i), text: 'Keep this change', refs: [] })),
    paused, busy: null, canInterrupt: true, onInterrupt: noop, onEdit: noop, onRemove: noop, onResume: noop,
  }));
  const html = renderQueue(1);
  check('one queued message shows the draft itself without a disclosure',
    html.includes('Keep this change') && !html.includes('1 queued') && !/<ol[^>]* hidden/.test(html));
  const two = renderQueue(2);
  const listId = two.match(/<ol[^>]* id="([^"]+)"/)?.[1];
  check('multiple drafts start collapsed under a count linked to the hidden list',
    !!listId && two.includes('2 queued') && two.includes('aria-expanded="false"') &&
    two.includes(`aria-controls="${listId}"`) && /<ol[^>]* hidden/.test(two));
  for (const count of [1, 2]) {
    const controls = renderQueue(count, 'Paused after Stop').split('<ol')[0];
    check(`pause reason and Resume are outside the list with ${count} queued`,
      controls.includes('Paused after Stop') && controls.includes('Resume'));
  }
  const immediate = html.match(/<button[^>]*aria-label="Send now"[^>]*>(.*?)<\/button>/)?.[1];
  check('the queue uses a labelled icon beside the menu without repeating Send now as text',
    !!immediate?.includes('<svg') && !immediate.replace(/<[^>]+>/g, '').trim() && html.includes('Actions for queued message 1'));
}

// A reply, not a send acknowledgement, advances the queue. The client id
// bridges the time before the first trip to the server finishes.
{
  const sent = { ...mine, client_id: 'first' };
  const pending = { clientId: 'first', state: 'sending' as const };
  const done = { ...sent, status: 'answered' as const };
  const reply = { ...answer, reply_to: mine.id };
  check('a quick second Enter sees the pending first request', activeRequest([], [pending])?.key === 'first');
  check('an unsaved request cannot be interrupted', !activeRequest([], [pending])?.interrupt);
  check('acknowledgement gives Send now the server id', activeRequest([sent], [])?.interrupt === sent.id);
  check('an approval or hold cannot be interrupted', !activeRequest([{ ...sent, hold: 'held' }], [])?.interrupt);
  check('a saved answer supersedes stale waiting and sending states', !activeRequest([sent, reply], [pending]));
  check('approval and other channels do not block new app chats', !activeRequest([{ ...sent, status: 'not_sent', hold: 'approval' }, { ...sent, provider: 'telegram' }], []));
  check('a new topic starts clean', !activeRequest([sent, { ...answer, from: 'app', topic: true }], []));
  check('a pending outbox entry holds the next message', queueDecision('first', [], [pending]).kind === 'wait');
  check('a failed send pauses the queue', queueDecision('first', [], [{ ...pending, state: 'failed' }]).kind === 'pause');
  check('an unrelated reply cannot release a follow-up', queueDecision('first', [sent, answer], []).kind === 'wait');
  check('status alone cannot release a follow-up', queueDecision('first', [done], []).kind === 'wait');
  check('a handled request without a reply pauses', queueDecision('first', [{ ...sent, status: 'handled' }], []).kind === 'pause');
  check('another tab without the sender’s outbox needs a fresh read before pausing', queueDecision('first', [answer], []).kind === 'missing');
  check('a stopped partial answer pauses', queueDecision('first', [done, { ...reply, stopped: true }], []).kind === 'pause');
  check('a topic change pauses', queueDecision('first', [done, reply, { ...answer, topic: true, from: 'app' }], []).kind === 'pause');
  check('a different active app request pauses', queueDecision('first', [done, reply, { ...mine, id: 'other' }], []).kind === 'pause');
  const next = queueDecision('first', [done, reply], []);
  check('only a matching answer releases the next request with its server guard', next.kind === 'send' && next.after === sent.id);
}

// The agent types: the newest message comes back (since is inclusive) with a freshly signed file link, and working_until moves.
const typing = mergeSince(cached, since({
  messages: [{ ...answer, attachments: [{ ...answer.attachments[0], url: 'https://x/a?sig=2' }] }],
  statuses: [{ id: 'm1', status: 'waiting', hold: null }],
  working_until: '2026-12-04T10:01:00.000Z',
}));
check('typing keeps the same messages array', typing.messages === cached.messages, typing.messages.map((m) => m.id));
check('typing keeps the same agent object', typing.agent === cached.agent);
check('typing moves working_until', typing.working_until === '2026-12-04T10:01:00.000Z');
const quiet = mergeSince(cached, since({ messages: [answer], statuses: [{ id: 'm1', status: 'waiting', hold: null }] }));
check('nothing changed: the very same page object', quiet === cached);

// A new answer and your message answered.
const reply = msg('m3', '2026-12-04T10:00:09.000Z', { text: 'done' });
const landed = mergeSince(cached, since({ messages: [answer, reply], statuses: [{ id: 'm1', status: 'answered', hold: null }], ref_items: { [TASK]: ref('task', TASK, 'Fix it') } }));
check('a new answer is added in order', landed.messages.map((m) => m.id).join() === 'm1,m2,m3', landed.messages.map((m) => m.id));
check('an unchanged message keeps its object', landed.messages[1] === answer);
check('the status change replaces only that message', landed.messages[0] !== mine && landed.messages[0].status === 'answered');
check('the new records arrive', landed.ref_items[TASK]?.name === 'Fix it');
check('the cached page itself is not changed', cached.messages.length === 2 && mine.status === 'waiting');

// An older answer arriving late (same time order rule as the server).
const late = msg('m0', '2026-12-04T09:59:00.000Z');
check('a message older than the newest lands in time order', mergeSince(cached, since({ messages: [late] })).messages[0].id === 'm0');

// A switch replaces only this page's selection. A docked record belongs to its chat.
const full = '/ai/chat?from=%2Fmy-tasks&agent=a&task=t&initiative=i';
{
  const chats = ['first', 'server', 'last', 'named'].map(id => ({ agent: { id } }));
  for (const wide of [true, false]) {
    const pick = (named: string | null, list?: typeof chats) => openChatId(named, list, wide, 'last', 'server');
    check('a named link waits for membership', pick('named') === null && pick('removed') === null);
    check('a remembered chat waits for membership', pick(null) === null);
    check('an explicit recipient never falls back', pick('removed', chats) === null && pick('', chats) === null && pick('named', []) === null);
    check('a valid recipient wins', pick('named', chats) === 'named');
    check('only a wide unnamed visit resumes', pick(null, chats) === (wide ? 'last' : null));
  }
  check('the server pick then the first chat are wide defaults',
    openChatId(null, chats, true, 'removed', 'server') === 'server' && openChatId(null, chats, true, null, null) === 'first');
}

async function chatSearchOrder() {
  // A history request may ignore cancellation or resolve just before a new jump.
  for (const result of [true, false]) {
    const active = { current: null as AbortController | null };
    let finishOld!: (result: boolean) => void;
    const older = beginThreadReveal(active, () => new Promise<boolean>(resolve => { finishOld = resolve; }));
    const newer = beginThreadReveal(active, async () => true);
    check('the newer loaded match wins immediately', await newer.done === true);
    finishOld(result);
    check('a superseded jump cannot flash, report failure or replace history', older.signal.aborted && await older.done === null);
    older.cancel();
    check('old cleanup never cancels a newer reveal', !newer.signal.aborted);
  }
  const answers: (string | null)[] = [];
  const report = (answer: string | null) => answers.push(answer);
  let finish!: (answer: string) => void;
  const stop = watchChatSearch(new Promise<string>(resolve => { finish = resolve; }), report);
  stop();
  watchChatSearch(Promise.resolve('new'), report);
  await Promise.resolve();
  finish('old');
  await Promise.resolve();
  check('a late search cannot replace the latest result', isDeepStrictEqual(answers, ['new']));
  watchChatSearch(Promise.reject(new Error('offline')), report);
  await Promise.resolve();
  check('a failed search is distinct from an empty answer', answers[1] === null);
}

check('switching chats retains the way back and clears the dock', chatSelectionHref(full, 'a', 'b') === '/ai/chat?from=%2Fmy-tasks&agent=b');
check('reselecting the chat keeps its open record', chatSelectionHref(full, 'a', 'a') === full);
check('All chats on a phone drops the selection', chatSelectionHref('/ai/chat?agent=a', 'a', null) === '/ai/chat');

// ── The thread read: whole once, then ?since ───────────────────────────

async function readLayer() {
  const calls: string[] = [];
  let answerWith: (url: string) => unknown = () => ({});
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify({ success: true, data: answerWith(url) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const { appChatThreadRead } = await import('../src/lib/reads');
  const { loadRead, peekRead, warmRead } = await import('../src/lib/query-cache');
  const read = appChatThreadRead('agent-1');
  answerWith = () => page([mine, answer]);
  const selected = warmRead(read);
  const first = await loadRead(appChatThreadRead('agent-1'));
  check('selection and opening share one thread request', await selected === first && calls.length === 1);
  check('first read is the whole page', calls.length === 1 && !calls[0].includes('since='), calls);
  answerWith = (url) => (url.includes('since=') ? since({ messages: [answer], statuses: [{ id: 'm1', status: 'waiting', hold: null }], working_until: '2026-12-04T10:02:00.000Z' }) : page([mine]));
  for (let i = 0; i < 15; i++) await loadRead(read, { force: true });
  const sinceCalls = calls.slice(1);
  check('15 typing refreshes are all ?since calls (no whole reloads)', sinceCalls.length === 15 && sinceCalls.every((url) => url.includes(`since=${encodeURIComponent(answer.at)}`)), sinceCalls.slice(0, 2));
  const after = peekRead(read)!;
  check('typing refreshes keep the cached messages', after.messages === first.messages && after.working_until === '2026-12-04T10:02:00.000Z');
  answerWith = (url) => (url.includes('since=') ? since({ has_gap: true }) : page([mine, answer, reply]));
  const gap = await loadRead(read, { force: true });
  check('has_gap reads the page whole', calls.length === 18 && !calls[17].includes('since=') && gap.messages.length === 3, calls.slice(-2));
  // A whole read of the newest page joins what the cache had grown to, when they share a message (no silent hole above it).
  const replyNow = { ...reply, text: 'done, edited' };
  const reply2 = msg('m4', '2026-12-04T10:00:20.000Z', { text: 'more' });
  answerWith = (url) => (url.includes('since=') ? since({ has_gap: true }) : page([replyNow, reply2], { has_more: true }));
  const joined = await loadRead(read, { force: true });
  check('a whole read joins the grown cached page', joined.messages.map((m) => m.id).join() === 'm1,m2,m3,m4', joined.messages.map((m) => m.id));
  check('the whole read wins for a message both have', joined.messages[2]?.text === 'done, edited');
  check('the joined page starts where the cached one did (its has_more)', joined.has_more === false);
  // Far apart (many messages since): the fresh page replaces the cached one.
  const far = msg('m9', '2026-12-05T10:00:00.000Z', { text: 'far' });
  answerWith = (url) => (url.includes('since=') ? since({ has_gap: true }) : page([far], { has_more: true }));
  const apart = await loadRead(read, { force: true });
  check('a whole read that does not touch the cache replaces it', apart.messages.map((m) => m.id).join() === 'm9' && apart.has_more, apart.messages.map((m) => m.id));
}

// ── Search ─────────────────────────────────────────────────────────────

check('fold: case and accents off, spaces collapsed', foldForSearch('  Café  ÉTÉ\n x ') === 'cafe ete x', foldForSearch('  Café  ÉTÉ\n x '));
const shown = 'Le Café is open. CAFE again.';
const spans = findMatches(shown, 'cafe');
check('matches map back to the shown text', spans.length === 2 && shown.slice(...spans[0]) === 'Café' && shown.slice(...spans[1]) === 'CAFE', spans);
check('whitespace in the query is loose', findMatches('due\n  friday', 'due friday').length === 1);
const loaded = [
  msg('s1', '2026-12-01T10:00:00.000Z', { text: 'See [the board](https://app.example.com/projects/abc) for details' }),
  msg('s2', '2026-12-02T10:00:00.000Z', { text: 'The **projects** list is long' }),
  msg('s3', '2026-12-03T10:00:00.000Z', { from: 'me', text: '', quotes: [{ message_id: 's2', excerpt: 'nothing about it', note: 'Which projects?', from: 'agent', author: 'Atlas' }] }),
  msg('s4', '2026-12-03T11:00:00.000Z', { from: 'me', text: 'ok', quotes: [{ message_id: 's2', excerpt: 'projects list', note: 'thanks', from: 'agent', author: 'Atlas' }] }),
  msg('s5', '2026-12-04T10:00:00.000Z', { from: 'app', text: 'projects are held' }),
];
const found = searchLoaded(loaded, 'Projects');
check('search: words and quote replies, newest first; never link targets, quoted words or app lines', found.map((h) => h.id).join() === 's3,s2', found);
check('search: link words still match', searchLoaded(loaded, 'board').map((h) => h.id).join() === 's1');
check('search: accents in the query fold', searchLoaded([msg('x', '2026-12-01T00:00:00.000Z', { text: 'Résumé ready' })], 'resume').length === 1);
const merged = mergeHits([{ id: 's3', at: '2026-12-03T10:00:00.000Z' }], [{ id: 'old', at: '2026-01-01T00:00:00.000Z' }, { id: 's3', at: '2026-12-03T10:00:00.000Z' }, { id: 'new', at: '2026-12-05T00:00:00.000Z' }]);
check('local and server hits merge once each, newest first', merged.map((h) => h.id).join() === 'new,s3,old', merged);
check('count while the server works', searchStatus({ query: 'pro', index: 2, hits: 3, total: null, pending: true }) === '3 of 3+');
check('count from the server total', searchStatus({ query: 'pro', index: 2, hits: 5, total: 12, pending: false }) === '3 of 12');
check('no matches', searchStatus({ query: 'pro', index: 0, hits: 0, total: 0, pending: false }) === 'No matches');
check('one letter searches nothing', searchStatus({ query: 'p', index: 0, hits: 0, total: null, pending: false }) === '');

// ── Far pages ──────────────────────────────────────────────────────────

const a = [msg('p1', '2026-12-01T01:00:00.000Z'), msg('p2', '2026-12-01T02:00:00.000Z')];
const touching = [msg('p0', '2026-12-01T00:00:00.000Z'), a[0]];
check('a page that touches what is loaded joins it in order', joinPages(a, touching)?.map((m) => m.id).join() === 'p0,p1,p2');
check('a page with a gap does not join', joinPages(a, [msg('far', '2026-11-01T00:00:00.000Z')]) === null);
check('joining keeps the loaded objects', joinPages(a, touching)?.[1] === a[0]);

// ── Records in links ───────────────────────────────────────────────────

const origins = ['http://localhost:3040', 'https://app.example.com'];
const kinds = [
  [`/tasks/${TASK}`, 'task', TASK],
  [`/projects/${PROJECT}/tasks/${TASK}`, 'task', TASK],
  [`/projects/${PROJECT}?task=${TASK}`, 'task', TASK],
  [`https://app.example.com/projects/${PROJECT}?task=${TASK.toUpperCase()}`, 'task', TASK],
  [`http://localhost:3040/projects/${PROJECT}`, 'project', PROJECT],
  [`/projects/${PROJECT}/initiatives/${PROJECT_SECTION}`, 'initiative', PROJECT_SECTION],
  [`/team/${PERSON}`, 'person', PERSON],
] as const;
for (const [href, kind, id] of kinds) {
  const target = recordOfHref(href, origins);
  check(`record of ${href}`, target?.kind === kind && target.id === id && target.path.startsWith('/'), target);
}
for (const href of [`https://evil.example.org/tasks/${TASK}`, '/ai/chat', `/projects/${PROJECT}/settings`, `//evil.example.org/tasks/${TASK}`, 'mailto:a@b.c']) {
  check(`not a record: ${href}`, recordOfHref(href, origins) === null, recordOfHref(href, origins));
}

// ── The compact row ────────────────────────────────────────────────────

const items = { [TASK]: ref('task', TASK, 'One'), [TASK2]: ref('task', TASK2, 'Two'), [PERSON]: ref('person', PERSON, 'Ana') };
check('one record: the row', singleRecord(`I made [it](/tasks/${TASK}) and linked /tasks/${TASK} again`, items)?.id === TASK);
check('two records: no row', singleRecord(`[a](/tasks/${TASK}) and [b](/tasks/${TASK2})`, items) === null);
check('a person: no row', singleRecord(`[Ana](/team/${PERSON})`, items) === null);
check('a record shown as a question card: no row', singleRecord(`[a](/tasks/${TASK})`, items, new Set([TASK])) === null);
check('a record the person cannot open: no row', singleRecord(`[x](/tasks/99999999-9999-4999-8999-999999999999)`, items) === null);

// ── Quote sources ──────────────────────────────────────────────────────

const text = 'You have 4 in progress,\n2 due this week. Happy Innovations leads.';
const range = findQuoteRange(text, '2 due this week... happy');
check('a quote is found by match key across lines and punctuation', !!range && text.slice(...range!) === '2 due this week. Happy', range);
check('words that are not there are not found', findQuoteRange(text, 'nowhere') === null);
check('a quote of nothing but marks is not found', findQuoteRange(text, '...') === null);

// ── Quotes of messages with links ──────────────────────────────────────

const linked = 'I created the task: http://localhost:3040/tasks/5a45400c-8c1c-4d42-8927-3e88c35d7999 so you can track it. See <https://example.com/doc> and [the brief](/projects/1).';
const whole = wholeMessageExcerpt(linked);
check('a whole-message quote keeps a bare URL as written', whole.includes('http://localhost:3040/tasks/5a45400c-8c1c-4d42-8927-3e88c35d7999 so you'), whole);
check('a whole-message quote keeps an autolink as its URL and a link as its words', whole.includes('See https://example.com/doc and the brief.'), whole);
check('the server accepts a whole-message quote with a URL', excerptInMessage(whole, linked));
check('the server accepts a selection over a bare-URL pill (its data-plain is the URL)', excerptInMessage('task: http://localhost:3040/tasks/5a45400c-8c1c-4d42-8927-3e88c35d7999 so you', linked));
check('an excerpt saved before URLs were kept still validates', excerptInMessage('I created the task: so you can track it', linked));
check('words not in the message still fail', !excerptInMessage('I deleted the task', linked));
check('search text still never holds a link target', !chatPlainText(linked).includes('http') && !chatPlainText(linked).includes('/projects/1'));
check('the jump finds a URL quote in the shown text', !!findQuoteRange('I created the task: http://localhost:3040/tasks/5a45400c-8c1c-4d42-8927-3e88c35d7999 so you can track it.', 'task: http://localhost:3040/tasks/5a45400c-8c1c-4d42-8927-3e88c35d7999 so'));

// ── Quotes of your own words (shown as typed) ──────────────────────────

const typed = '1. Fix login\n2. Ship it, see [docs](https://x.com/a) today';
check('a selection over your own numbered list validates', excerptInMessage('1. Fix login 2. Ship', typed, true));
check('a selection over your own typed link validates', excerptInMessage('[docs](https://x.com/a)', typed, true));
check('an answer\'s link address is still not part of its words', !excerptInMessage('x.com/a', typed));
check('words not in your message still fail', !excerptInMessage('3. Ship', typed, true));

// ── Opening at the first unread ────────────────────────────────────────

const opened = [
  msg('o1', '2026-12-01T10:00:00Z'), msg('o2', '2026-12-01T10:01:00Z', { from: 'me' }),
  msg('o3', '2026-12-01T10:02:00Z', { provider: 'telegram' }), msg('o4', '2026-12-01T10:03:00Z'), msg('o5', '2026-12-01T10:04:00Z', { from: 'app' }),
];
check('first unread: the first answer in the app after read_at', firstUnreadId(opened, '2026-12-01T10:00:30.000+00:00') === 'o4');
check('first unread: never read, the first answer in the app', firstUnreadId(opened, null) === 'o1');
check('first unread: a line the app said counts, your own and other channels do not', firstUnreadId(opened, '2026-12-01T10:03:00Z') === 'o5'
  && firstUnreadId([msg('m', '2026-12-02T00:00:00Z', { from: 'me' }), msg('t', '2026-12-02T00:00:01Z', { provider: 'slack' })], null) === null);
check('first unread: all read, none', firstUnreadId(opened, '2026-12-01T10:04:00Z') === null);
check('open: the divider more than a screen above the bottom opens 64px under it', unreadOpenTop({ dividerTop: 1000, scrollHeight: 3000, clientHeight: 800 }) === 936);
check('open: within one screen of the bottom, at the bottom', unreadOpenTop({ dividerTop: 2300, scrollHeight: 3000, clientHeight: 800 }) === null
  && unreadOpenTop({ dividerTop: 2200, scrollHeight: 3000, clientHeight: 800 }) === null);
check('open: no divider, at the bottom; near the top, never above it', unreadOpenTop({ dividerTop: null, scrollHeight: 3000, clientHeight: 800 }) === null
  && unreadOpenTop({ dividerTop: 30, scrollHeight: 3000, clientHeight: 800 }) === 0);

// ── Quotes of a message that quotes (its replies are its own words) ────

const quoting = { text: '', quotes: [{ message_id: 'm1', excerpt: 'You have 4 in progress', note: 'Move the Acme one', from: 'agent', author: 'Atlas' }, { message_id: 'm1', excerpt: 'on track', note: 'Who owns it?', from: 'agent', author: 'Atlas' }] };
check('a reply under a quote validates as the message\'s words', excerptInMessageWords('acme one', quoting) && excerptInMessageWords('Who owns it', quoting));
check('the quoted words of a message are not its own', !excerptInMessageWords('4 in progress', quoting) && !excerptInMessageWords('on track', quoting));
check('words across two replies do not validate', !excerptInMessageWords('Acme one Who owns', quoting));
check('the text still validates beside replies', excerptInMessageWords('send it', { ...quoting, text: 'And send it today' }));
check('a whole quote of a quote-only message takes its first reply', ownWords(quoting) === 'Move the Acme one' && ownWords({ ...quoting, text: 'Hi' }) === 'Hi');

// ── A send the server refused ──────────────────────────────────────────

check('a dropped connection or a server error offers Retry', sendFailure(0) === 'retry' && sendFailure(undefined) === 'retry' && sendFailure(503) === 'retry' && sendFailure(429) === 'retry' && sendFailure(408) === 'retry');
check('a refused message (4xx) is edited or removed, never retried as is', sendFailure(422) === 'edit' && sendFailure(400) === 'edit' && sendFailure(403) === 'edit');

// ── The New divider waits for the current answer ───────────────────

{
  const src = (file: string) => readFileSync(join(__dirname, '..', 'src', 'components', 'chat', file), 'utf8');
  const thread = src('ChatThread.tsx');
  const scroll = src('useThreadScroll.ts');
  check('the New divider is taken from a settled read, never a stale cached page', /if \(thread && settled && unreadMark\?\.agentId !== agentId\)/.test(thread));
  check('the opening scroll waits for the settled read too', thread.includes('opening: !!thread && settled') && scroll.includes('if (el && opening && openedFor.current !== resetKey)'));
}

// ── The away setting lives in the More menu of both conversation headers ──

{
  const read = (...parts: string[]) => readFileSync(join(__dirname, '..', 'src', 'components', ...parts), 'utf8');
  const unlinked = { away_forward: false, away_channel: null };
  check('without a linked account and with forwarding off, the action opens chat accounts',
    awayMenuItem(unlinked).checked === undefined);
  check('a lost connection still lets a person switch forwarding off',
    awayMenuItem({ ...unlinked, away_forward: true }).checked === true);
  const linked = awayMenuItem({ away_forward: false, away_channel: { provider: 'slack', label: 'Slack' } });
  check('forwarding describes the scope and automatic destination without promising a provider',
    linked.checked === false && /across chats/i.test(linked.label) && /private/i.test(linked.description)
      && /automatically/i.test(linked.description) && !/Slack/i.test(linked.label + linked.description));
  const page = read('chat', 'ChatsPage.tsx');
  const panel = read('chat', 'AskPanel.tsx');
  check('list and search waits have distinct busy labels', page.includes('label="Loading chats"') && page.includes('label="Searching chats"') && read('chat', 'AgentChooser.tsx').includes('<Skeleton label={label}'));
  check('search results target the selected message', page.includes('onOpen(agent.id, message.id)'));
  check('both headers share the search action', [page, panel].every(file => file.includes('search.action,')));
  const menu = read('ui', 'RowActionsMenu.tsx');
  check('the Chats page and the Ask panel both put the away setting last in the More menu', [page, panel].every((file) => file.includes('const away = useAwayAction();') && file.includes('...(away ? [away] : []),')));
  check('the Chats page search row has no settings popover', !page.includes('<Popover') && !page.includes('Settings2'));
  check('a check item is a menuitemcheckbox with aria-checked, and choosing it keeps the menu open; one of several is a menuitemradio and closes it',
    menu.includes("role={action.checked === undefined ? 'menuitem' : action.oneOf ? 'menuitemradio' : 'menuitemcheckbox'}")
    && menu.includes('aria-checked={action.checked}') && /if \(action\.checked === undefined \|\| action\.oneOf\) \{\s*setOpen\(false\);/.test(menu) && menu.includes('[role^="menuitem"]'));
}

// ── Older pasted quotes ────────────────────────────────────────────────

const nested = splitQuote('> > see these files\n> and this\nMy words');
check('older pasted quotes lose markers at any depth', nested.quote === 'see these files\nand this' && nested.rest === 'My words', nested);
check('no quote, all words', splitQuote('plain').quote === null);

// ── Edit on a refused message with files: they go back in the tray ─────

async function refusedFiles() {
  const { restoreChatFiles, takeChatFiles } = await import('../src/lib/chat/app-files-client');
  const upload = (n: number) => `0000000${n}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
  const added = restoreChatFiles('agent-files', [{ upload_id: upload(1), name: 'brief.pdf' }, { upload_id: upload(2), name: 'shot.png' }],
    [{ index: 0, kind: 'document', name: 'brief.pdf', mime_type: 'application/pdf', size: 10, url: null }, { index: 1, kind: 'photo', name: 'shot.png', mime_type: 'image/png', size: 20, url: null }]);
  const taken = takeChatFiles('agent-files');
  check('a refused message\'s uploaded files go back in the tray and leave with the next message', added === 2
    && taken?.files.map((f) => `${f.upload_id}:${f.name}`).join() === `${upload(1)}:brief.pdf,${upload(2)}:shot.png`, { added, taken });
}

// The line above the message box while an agent cannot answer names how it is, in the agent lists' words.
{
  const away = (state: AppChatAgent['state'], state_words: string | null) => awayLine({ name: 'Ashley', state, state_words });
  check('away line: paused, offline and starting each say so', away('paused', 'Paused') === "Ashley is paused. It gets your message when it's back."
    && away('on_hold', 'Paused') === "Ashley is paused. It gets your message when it's back."
    && away('offline', "Can't answer right now") === "Ashley is offline. It gets your message when it's back."
    && away('offline', 'Starting') === "Ashley is starting. It gets your message when it's back."
    && away('not_responding', 'Not responding') === "Ashley is offline. It gets your message when it's back.");
  check('away line: a used-up AI budget and a host that is down read as sentences', away('on_hold', 'AI budget used up') === "Ashley's AI budget is used up. It gets your message when it's back."
    && away('on_hold', "Can't answer right now") === "Ashley can't answer right now. It gets your message when it's back.");
  check('away line: a used-up AI budget says the server\'s line (who was told) once, so the row under the message is Extend alone',
    awayLine({ name: 'Ashley', state: 'on_hold', state_words: 'AI budget used up', budget: { line: "This month's AI budget is used up. Olivia has been told." } })
      === "This month's AI budget is used up. Olivia has been told. It gets your message when it's back.");
}

async function assistantShortcuts() {
  const { askWithText } = await import('../src/components/ai/assistant/assistant-setup-client');
  const { draftKey, readDraft, writeDraft, withAskContext } = await import('../src/lib/chat/compose');
  const memory = new Map<string, string>();
  const store = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => memory.set(k, v), removeItem: (k: string) => memory.delete(k) };
  const key = draftKey('owner', 'assistant');
  const task = { id: 't1', kind: 'task' as const, name: 'One', path: '/tasks/t1', agent_can_open: true };
  const draft = { text: 'Keep this', refs: [task], quotes: [{ message_id: 'a', excerpt: 'Words', note: 'Reply', from: 'agent' as const, author: 'Alex' }], files: 1 };
  writeDraft(store, key, draft);
  const target = new EventTarget();
  const requests: unknown[] = [];
  target.addEventListener('pm:open-ask', event => requests.push((event as CustomEvent).detail));
  Object.assign(globalThis, { window: Object.assign(target, { localStorage: store }) });
  try {
    askWithText('assistant', 'Question', 'owner');
    check('setup: send the prompt to the composer, preserving the saved words, quotes, files and task',
      isDeepStrictEqual(readDraft(store, key), draft)
      && isDeepStrictEqual(requests, [{ agentId: 'assistant', context: null, text: 'Question' }]));
  } finally { Reflect.deleteProperty(globalThis, 'window'); }
  const project = { ...task, id: 'p1', kind: 'project' as const, name: 'Project' };
  const full = Array.from({ length: 5 }, (_, i) => ({ ...task, id: String(i) }));
  check('context: keep every saved reference and insert only once', withAskContext(full, project) === full
    && withAskContext(withAskContext([task], project), project).map(r => r.id).join() === 'p1,t1');
  const { canAskOnProject, projectQuestion } = await import('../src/components/chat/useAskAi');
  const access: import('../src/lib/access-control').AccessContext = {
    member_id: 'owner', role: 'owner', status: 'active', app_permissions: ['*'], api_permissions: [], project_ids: [],
  };
  check('context: disabled modules and inaccessible projects hide the shortcut', canAskOnProject(access, 'p1', true)
    && !canAskOnProject({ ...access, modules: ['agents'] }, 'p1', true)
    && !canAskOnProject({ ...access, modules: ['billing', 'time'] }, 'p1', false)
    && !canAskOnProject({ ...access, app_permissions: ['projects.read'] }, 'p1', false));
  const ask = projectQuestion('assistant', project, ['projects.read', 'invoices.read'], 'INV-24');
  check('invoice: an editable number and a project, only with both reads', ask?.agentId === 'assistant'
    && ask.context?.id === project.id && ask.text?.includes('INV-24') === true
    && !projectQuestion('assistant', project, ['invoices.read'], 'INV-24')
    && !projectQuestion('assistant', project, ['projects.read'], 'INV-24')
    && !projectQuestion('assistant', project, ['projects.read', 'invoices.read'], 'A\nSend now'));
}

void readLayer().then(chatSearchOrder).then(refusedFiles).then(assistantShortcuts).then(() => {
  if (failures.length) {
    console.error(`verify-chat-thread: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`verify-chat-thread: all ${passed} checks passed`);
  process.exit(0);
}, (error) => { console.error(error); process.exit(1); });
