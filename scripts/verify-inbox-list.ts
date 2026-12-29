/**
 * The Inbox list: what a row says (its pill, its lines, its times), where it
 * sits, and what the filter offers. All pure, from the row alone.
 * - One pill, most pressing first; nothing on a row that waits for nobody.
 * - A quiet row says why in one line; one that waits or is done does not.
 * - A row finished here keeps its place until the list changes for another
 *   reason; a filter lets it go at once.
 *
 *   npm run -s test:inbox-list
 */
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InboxRow } from '../src/components/inbox/list/InboxRow';
import { placeRows, type Placement } from '../src/components/inbox/list/placement';
import { doneWords, filterChoices, meetingLine, quietLine, rowPill, shortAgo, waitedFor } from '../src/components/inbox/list/row-words';
import { rowWaiting } from '../src/lib/communications/inbox-optimistic';
import type { InboxThreadSummary } from '../src/lib/communications/inbox-types';
import { waitsOnYou } from '../src/lib/communications/inbox-view';
import { sortIssue } from '../src/lib/communications/inbox-waiting';
import { setAppTimeZone } from '../src/lib/time-zone';

setAppTimeZone('America/New_York');
const NOW = new Date('2026-12-28T22:00:00Z');
const waits = (row: InboxThreadSummary) => waitsOnYou(rowWaiting(row));

function row(id: string, extra: Partial<InboxThreadSummary> = {}): InboxThreadSummary {
  return {
    id, inbox_id: 'inbox', inbox_name: 'Studio', channel: 'email', meeting: null, subject: `Subject ${id}`,
    project: null, projects: [], last_message_at: '2026-12-28T17:00:00Z', message_count: 1,
    sender: { name: 'Rachel Moss', address: 'rachel@bloomwell.example' }, snippet: 'Opening words', state: 'handled',
    needs_you: false, needs_reply: false, has_new: false, urgent: false, untrusted: false, draft_ready: false,
    attachment_count: 0, summary: null, task_count: 0, reminder_count: 0, suggestion_count: 0, place: 'all', can_triage: true,
    ...extra,
  };
}
const plan = (id: string, extra: Partial<InboxThreadSummary> = {}) => row(id, { state: 'needs_you', needs_you: true, suggestion_count: 5, waits_on_you: true, ...extra });
const doneNow = (was: InboxThreadSummary): InboxThreadSummary => ({ ...was, state: 'handled', needs_you: false, needs_reply: false, reviewed: true, waits_on_you: false });

// ── The pill ──
const pill = (r: InboxThreadSummary, issue: Parameters<typeof rowPill>[2] = null) => rowPill(r, waits(r), issue, NOW);
assert.equal(pill(plan('a'))?.label, '5 to approve');
assert.equal(pill(plan('a', { question: true }))?.label, 'Question', 'A question comes before the plan');
assert.equal(pill(row('a', { state: 'needs_reply', needs_reply: true, draft_ready: true }))?.label, 'Reply ready');
const owed = pill(row('a', { state: 'needs_reply', needs_reply: true, asked: { who: 'Rachel', what: 'When does the page go live?' } }));
assert.deepEqual([owed?.label, owed?.hint], ['Reply needed', 'Rachel asked: When does the page go live?']);
const unread = pill(row('a', { state: 'new', has_new: true, unread: { since: '2026-12-28T16:20:00Z', reason: 'I was paused.' } }));
assert.deepEqual([unread?.label, unread?.hint], ['Not read for 5 h', 'I was paused.']);
assert.equal(pill(row('a')), null, 'Nothing waits: no pill');
assert.equal(pill(doneNow(plan('a'))), null, 'Done: no pill, whatever it still held');
assert.equal(pill(row('a', { state: 'new', has_new: true }), sortIssue('off'))?.label, 'Sorting is off');
assert.equal(pill(row('a', { state: 'new', has_new: true })), null, 'New mail waits on the agent');

// ── The lines and times ──
const quiet = row('a', { summary: 'Rachel said thanks.' });
assert.equal(quietLine(quiet, true, false), 'Rachel said thanks.');
assert.equal(quietLine({ ...quiet, quiet_reason: 'A receipt.' }, true, false), 'A receipt.');
assert.equal(quietLine(quiet, false, false), null, 'A row that waits has its pill instead');
assert.equal(quietLine({ ...quiet, reviewed: true }, true, false), null, 'Done: two lines');
assert.equal(quietLine({ ...quiet, place: 'fyi' }, true, true), 'In FYI · Rachel said thanks.');
assert.equal(quietLine({ ...quiet, place: 'fyi' }, true, false), 'Rachel said thanks.', 'The place is said only in a search');
assert.equal(quietLine({ ...quiet, reviewed: true, place: 'updates' }, true, true), 'In Updates');
assert.equal(meetingLine('2026-12-28T21:00:00Z', '2026-12-28T21:45:00Z', NOW), 'Today, 4:00 PM · 45 min');
assert.equal(meetingLine('2026-12-28T02:00:00Z', null, NOW), 'Yesterday, 9:00 PM', 'The day is the person’s, not UTC’s');
assert.equal(meetingLine('2026-12-22T15:30:00Z', '2026-12-22T17:00:00Z', NOW), 'Tue, Dec 22, 10:30 AM · 1 h 30 min');
assert.equal(meetingLine(null, null, NOW), 'Meeting');
assert.deepEqual(['2026-12-28T21:48:00Z', '2026-12-28T17:00:00Z', '2026-12-27T17:00:00Z'].map((at) => shortAgo(at, NOW)), ['12 min', '5 h', 'Yesterday']);
assert.deepEqual(['2026-12-28T21:15:00Z', '2026-12-28T16:01:00Z', '2026-12-26T12:00:00Z'].map((at) => waitedFor(at, NOW)), ['45 min', '5 h', '2 days']);
assert.deepEqual([doneWords(1, 0), doneWords(1, 1), doneWords(1, 5), doneWords(3, 8)],
  ['Done', 'Done. 1 suggestion wasn’t approved', 'Done. 5 suggestions weren’t approved', '3 done. 8 suggestions weren’t approved']);

// ── The filter ──
assert.deepEqual(filterChoices(null, false).map((c) => c.label), ['Meetings', 'With attachments', 'Needs reply', 'Done', 'No project']);
assert.ok(!filterChoices(null, true).some((c) => c.key === 'unassigned'), 'Inside a project everything has one');
assert.equal(filterChoices('new', false).at(-1)?.label, 'New', 'A choice from an older link can be turned off');

// ── Where rows sit ──
const at = (hour: number) => `2026-12-28T${String(hour).padStart(2, '0')}:00:00Z`;
const order = (p: Placement) => p.rows.map((r) => (p.needs.has(r.id) ? r.id.toUpperCase() : r.id)).join('');
const place = (previous: Placement | null, server: InboxThreadSummary[], shown = server, key = 'inbox') => placeRows(previous, { key, server, shown, waits });
const [a, b, c, d] = [plan('a', { last_message_at: at(12) }), plan('b', { last_message_at: at(10) }), row('c', { last_message_at: at(14) }), row('d', { last_message_at: at(9) })];
const start = place(null, [c, a, b, d]);
assert.equal(order(start), 'ABcd', 'What waits comes first, each part in the server’s order');
assert.equal(place(start, start.server as InboxThreadSummary[], start.shown as InboxThreadSummary[]), start, 'The same answer renders nothing');

const aDone = doneNow(a);
const pressed = place(start, [c, a, b, d], [c, aDone, b, d]);
assert.equal(order(pressed), 'ABcd', 'Finished here: it keeps its place');
assert.equal(pressed.rows[0].reviewed, true, 'and shows as done');
const saved = place(pressed, [b, c, aDone, d]);
assert.equal(order(saved), 'ABcd', 'The refresh its own save causes does not move it');
assert.equal(order(place(pressed, [b, c, d])), 'ABcd', 'Sorted out of the Inbox since: it stays until the list changes');
assert.equal(order(place(saved, [a, b, c, d])), 'ABcd', 'Undo: nothing moved');
const e = row('e', { state: 'new', has_new: true, last_message_at: at(16) });
assert.equal(order(place(saved, [b, e, c, aDone, d])), 'Becad', 'New mail: everything takes its place');
assert.equal(order(place(saved, [b, c, aDone, d], [b, c, aDone, d], 'other')), 'Bcad', 'Another view starts over');
assert.equal(order(place(start, [b, c, aDone, d])), 'Bcad', 'Finished by someone else: the list changed');
assert.equal(order(place(saved, [plan('d', { last_message_at: at(9) }), b, c, aDone])), 'DBca', 'One that starts waiting is news');

// Approving clears the suggestions here before the server says it no longer needs you.
const approving = place(start, [c, a, b, d], [c, { ...a, suggestion_count: 0 }, b, d]);
assert.equal(order(place(approving, [b, c, aDone, d])), 'ABcd', 'Approved here: it keeps its place too');

// Later pages: older rows of either group go where they belong.
const f = plan('f', { last_message_at: at(8) });
const g = row('g', { last_message_at: at(7) });
assert.equal(order(place(saved, [b, f, c, aDone, d, g])), 'ABFcdg', 'The next page moves nothing already there');

// A filter: what a change takes out of it goes at once.
const replies = [row('r', { state: 'needs_reply', needs_reply: true }), row('s', { state: 'needs_reply', needs_reply: true })];
assert.equal(order(place(place(null, replies), replies, [replies[1]])), 'S');

// ── The row itself ──
const nothing = () => {};
const html = (thread: InboxThreadSummary, extra: Partial<Parameters<typeof InboxRow>[0]> = {}) => renderToStaticMarkup(createElement(InboxRow, {
  thread, active: false, checked: false, selecting: false, searching: false, issue: null, projectName: 'Bloomwell', projectColor: undefined, isDemo: true,
  on: { open: nothing, done: nothing, toggle: nothing, startWith: nothing }, ...extra,
}));
const waiting = html(plan('a', { urgent: true, impostor: { label: 'This may not be Crest', reason: 'It came from another address.' }, message_count: 3, attachment_count: 2 }));
const marks = ['Rachel Moss', 'This may not be Crest', 'Urgent', ' emails', ' attachments', '<time'].map((word) => waiting.indexOf(word));
// The name is in the face's label too: read from the row's own button on.
marks[0] = waiting.indexOf('Rachel Moss', waiting.indexOf('data-row-open'));
assert.ok(marks.every((place, i) => place > 0 && (i === 0 || place > marks[i - 1])), 'Shield, flame, emails, attachments, then the time');
// Yes or no, so a failure does not print the whole row.
const says = (markup: string, words: RegExp, why?: string) => assert.ok(words.test(markup), why ?? `The row says ${words}`);
const never = (markup: string, words: RegExp, why?: string) => assert.ok(!words.test(markup), why ?? `The row does not say ${words}`);
says(waiting, />Question</, 'Whether it is really them comes before the plan');
says(html(plan('a')), />5 to approve</);
says(html(plan('a')), /aria-haspopup="dialog"/, 'The pill opens the plan');
says(waiting, /aria-label="Done: Rachel Moss"/);
says(waiting, /font-semibold text-white/);
const settled = html({ ...row('a', { summary: 'Rachel said thanks.' }), urgent: true, impostor: { label: 'This may not be Crest', reason: '' } });
never(settled, /font-semibold text-white|Urgent|This may not be Crest|aria-label="Done:|Bloomwell/, 'Nothing waits: no alarms, no Done, not bold');
says(settled, /Rachel said thanks\./);
const meeting = html(row('m', { channel: 'meeting', meeting: { title: 'Crest weekly', starts_at: at(21), ends_at: at(22), organizer: null, doc_url: null, dismissed: null }, attachment_count: 2, message_count: 2 }));
never(meeting, / attachments| emails/, 'A meeting’s notes and transcript are not emails with files');
says(meeting, /Crest weekly/);
never(html(plan('a', { can_triage: false })), /aria-label="Done:/, 'Someone who may only read gets no Done');
never(html(plan('a'), { selecting: true }), /aria-label="Done:/);

console.log('Inbox list checks passed');
