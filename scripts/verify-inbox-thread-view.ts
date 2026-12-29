/**
 * The open conversation's own rules (src/components/inbox): where a plan
 * line's words sit in an email whatever the email did to them, a meeting's
 * notes and transcript as they read, what a tap could ask the agent, and what
 * Done says. Pure logic.
 *
 *   npm run -s test:inbox-thread-view
 */
import { findWords, type WordNode } from '@/components/inbox/thread/find-words';
import { meetingNoteLines, parseNotes, parseTranscript } from '@/components/inbox/thread/meeting-text';
import { emailIdeas, knownPeople, namesSomeoneNew, quoteIdeas } from '@/components/inbox/thread/ask-ideas';
import { doneToast, recipientsLine } from '@/components/inbox/thread-parts';
import { threadAttachments } from '@/components/inbox/ThreadAttachmentsDialog';
import type { InboxMessage, InboxPlanItem } from '@/lib/communications/inbox-types';
import type { LivePlan } from '@/lib/communications/live-plan';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

// ── Finding words ──
const t = (value: string): WordNode => ({ nodeType: 3, nodeName: '#text', nodeValue: value, childNodes: [] });
const el = (nodeName: string, ...childNodes: WordNode[]): WordNode => ({ nodeType: 1, nodeName, nodeValue: null, childNodes });
/** The words a place covers, read back from the tree in order. */
function covered(root: WordNode, words: string): string | null {
  const place = findWords(root, words);
  if (!place) return null;
  const texts: WordNode[] = [];
  const walk = (node: WordNode) => { if (node.nodeType === 3) texts.push(node); else Array.from(node.childNodes).forEach(walk); };
  walk(root);
  const from = texts.indexOf(place.start.node);
  const to = texts.indexOf(place.end.node);
  return texts.slice(from, to + 1).map((node, i, all) => node.nodeValue!.slice(i === 0 ? place.start.offset : 0, i === all.length - 1 ? place.end.offset : undefined)).join('');
}

const plain = el('DIV', t('Hi Monica,\n\nThe launch moves to\nJanuary 12. Please send the \u201cfinal\u201d copy by Friday \u2014 thanks.'));
check('words wrapped over two lines are found', covered(plain, 'launch moves to January 12') === 'launch moves to\nJanuary 12', covered(plain, 'launch moves to January 12'));
check('straight quotes find curly ones', covered(plain, 'send the "final" copy') === 'send the \u201cfinal\u201d copy');
check('a plain dash finds a long one, whatever the case', covered(plain, 'BY FRIDAY - thanks') === 'by Friday \u2014 thanks');
check('words that are not there light nothing', findWords(plain, 'the invoice is overdue') === null);
check('no words light nothing', findWords(plain, ' " ') === null);

const html = el('BODY',
  el('STYLE', t('.price { color: red } two hundred units')),
  el('P', t('We need '), el('B', t('two'), t(' hundred')), t(' units\u00a0by'), el('BR'), t('March.')));
check('a sentence split over tags is found whole', covered(html, 'two hundred units by March') === 'two hundred units\u00a0byMarch', covered(html, 'two hundred units by March'));
check('a style sheet is never words', findWords(html, 'color: red') === null);

const short = el('DIV', t('Start now. The art is late.'));
check('a short word is a whole word', covered(short, 'art') === 'art' && findWords(short, 'art')?.start.offset === 15, findWords(short, 'art')?.start.offset);
check('and is not lit inside another one', findWords(el('DIV', t('Start now.')), 'art') === null);
check('an elided quote lights its longest piece', covered(plain, 'The launch moves ... send the final copy by Friday') === 'send the \u201cfinal\u201d copy by Friday', covered(plain, 'The launch moves ... send the final copy by Friday'));
check('a short piece alone is not enough', findWords(plain, 'Hi Monica ... gone for good now') === null);

// ── Meetings ──
const notes = parseNotes('Summary\nThe team agreed on the launch plan.\n\nLaunch plan\nNeoForge ships the new page on Monday.\n* Copy deadline: Monica sends it by Friday.\n- Everyone tests on their phone.\n\nNext steps\n[ ] Dana Lee will book the photographer.');
check('headings are told from sentences', notes.map((block) => block.heading).join('|') === 'Summary|Launch plan|Next steps', notes.map((block) => block.heading));
check('a bullet opens on what it is about', notes[1].lines[1].lead === 'Copy deadline' && notes[1].lines[1].text === 'Monica sends it by Friday.' && notes[1].lines[1].bullet, notes[1].lines[1]);
check('a bullet without one keeps its words', notes[1].lines[2].lead === null && notes[1].lines[2].text === 'Everyone tests on their phone.');
check('a checkbox is a bullet', notes[2].lines[0].bullet && notes[2].lines[0].text === 'Dana Lee will book the photographer.');
check('a name list is not headings', parseNotes('Invited\nDana Lee\nSam Park').every((block) => block.heading !== 'Dana Lee'));
check('no word of the notes is lost', JSON.stringify(notes).includes('NeoForge ships the new page on Monday.'));

const said = parseTranscript('00:01:20\nDana Lee: The date is fixed.\n\nSam Park: Good: then we print.');
check('a line has its speaker', said[1].who === 'Dana Lee' && said[1].text === 'The date is fixed.', said[1]);
check('only the first colon names one', said[2].who === 'Sam Park' && said[2].text === 'Good: then we print.');
check('a line nobody says stays a line', said.length === 3 && said[0].who === null && said[0].text === '00:01:20', said[0]);
check('what the page already shows is left out of the message', meetingNoteLines('Meeting transcript: Weekly\nWhen: Monday\nNo transcript was recorded.').join() === 'No transcript was recorded.');

// ── Asking ──
const known = knownPeople([{ name: 'Dana Lee', email: 'Dana@Bloomwell.example' }, { name: 'Sam Park', email: null }]);
check('a name nobody knows is somebody new', namesSomeoneNew('Please ask Maria Costa about it', known));
check('a contact is not, by name or address', !namesSomeoneNew('Dana Lee said so, write to dana@bloomwell.example', known));
check('a greeting is not part of a name', !namesSomeoneNew('Hi Dana Lee', known) && namesSomeoneNew('Hi Maria Costa', known));
check('a date is nobody', !namesSomeoneNew('It moves to Friday January 12, or Launch Monday', known));
check('an address nobody knows is somebody new', namesSomeoneNew('write to print@solstice.example.', known));

const item = (fields: Partial<InboxPlanItem>) => ({ id: 'i1', type: 'create_task', state: 'pending', ...fields }) as InboxPlanItem;
const plan = (...items: InboxPlanItem[]) => ({ waiting: items.map((one) => ({ item: one, steps: [] })), count: items.length, triage: {} }) as unknown as LivePlan;
const from = (address: string) => ({ channel: 'email', from: { address, name: 'x', contact_id: null }, original_sender: null }) as Pick<InboxMessage, 'channel' | 'from' | 'original_sender'>;
const comment = item({ type: 'comment_task', task_id: 't1', target_title: 'Launch page' } as Partial<InboxPlanItem>);
check('picked words offer a task, a reminder and the existing task', quoteIdeas('the new date', from('dana@bloomwell.example'), plan(item({}), comment), known).join('|') === 'Add a task|Remind me|Comment on Launch page', quoteIdeas('the new date', from('dana@bloomwell.example'), plan(item({}), comment), known));
check('a sender who is no contact can be saved', quoteIdeas('the new date', from('new@crest.example'), null, known).includes('Save as a contact'));
check('never by someone who may not add contacts', !quoteIdeas('the new date', from('new@crest.example'), null, null).includes('Save as a contact'));
check('a long task title is cut', quoteIdeas('x', from('dana@bloomwell.example'), plan({ ...comment, target_title: 'A'.repeat(90) }), known)[2].length <= 60);

const open = { channel: 'email', place: 'all', impostor: null } as Parameters<typeof emailIdeas>[0];
check('a dated plan can move', emailIdeas(open, plan(item({ due_date: '2026-01-12' })), 'plan', false)[0] === 'Move it a week later');
check('several dates move together', emailIdeas(open, plan(item({ due_date: '2026-01-12' }), item({ id: 'i2', remind_on: '2026-01-13' })), 'plan', false)[0] === 'Move it all a week later');
check('a meeting asks what was promised', emailIdeas({ ...open, channel: 'meeting' }, plan(item({})), 'plan', false).join() === 'What did we promise?');
check('a quiet email asks why', emailIdeas(open, plan(), null, false)[0] === 'Why is nothing needed?');
check('a written reply is not a quiet email', emailIdeas(open, plan(), 'reply', false).join() === 'Did I miss anything?');
check('an email nobody read asks nothing', emailIdeas(open, plan(), 'unread', false).length === 0);
check('a code and a finished one ask nothing', emailIdeas({ ...open, place: 'codes' }, plan(item({})), 'plan', false).length === 0 && emailIdeas(open, plan(item({})), 'plan', true).length === 0);
check('an impostor asks how it can tell', emailIdeas({ ...open, impostor: { label: 'x', reason: 'y' } }, plan(item({})), 'plan', false).join() === 'How can you tell?');

// ── Done, and who it went to ──
check('Done is one word when nothing was left', doneToast({ suggestions_left: 0, closed_reminders: [] }) === 'Done');
check('it says what was not approved', doneToast({ suggestions_left: 5, closed_reminders: [] }) === 'Done. 5 suggestions weren\u2019t approved', doneToast({ suggestions_left: 5, closed_reminders: [] }));
check('and the reminder it closed', doneToast({ closed_reminders: ['Reply to Monica'] }) === 'Done. \u201cReply to Monica\u201d is done too', doneToast({ closed_reminders: ['Reply to Monica'] }));
check('several are counted', doneToast({ suggestions_left: 1, closed_reminders: ['a', 'b'] }) === 'Done. 1 suggestion wasn\u2019t approved. 2 reply reminders are done too');

const person = (name: string) => ({ name, address: `${name}@crest.example` });
check('a short list is said in full', recipientsLine([person('a'), person('b')], [person('c')])?.more === 0);
check('a long one counts the rest, Cc included', recipientsLine([person('a'), person('b'), person('c')], [person('d')])?.short === 'To a, b and 2 more');

const file = (id: string, sha256: string | null) => ({ id, sha256, filename: id }) as InboxMessage['attachments'][number];
const mail = (...attachments: InboxMessage['attachments']) => ({ attachments }) as InboxMessage;
check('a picture quoted again is one file', threadAttachments([mail(file('a', 'h1')), mail(file('b', 'h1'), file('c', 'h2'), file('d', null))]).map((one) => one.attachment.id).join() === 'a,c,d');

console.log(`inbox thread view: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const failure of failures) console.error(`  FAIL ${failure}`);
  process.exit(1);
}
