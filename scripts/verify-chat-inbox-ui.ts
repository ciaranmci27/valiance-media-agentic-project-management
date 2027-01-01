/**
 * The chat about an email, in the browser (lib/chat/compose.ts, chat-ui.ts,
 * app-chat-client.ts and demo-chat.ts), without a screen:
 * - Words picked in an email wait as a quote: the same words again take the
 *   place of the ones waiting, a sixth is refused, a draft keeps them, and
 *   they go only with words that say what to do.
 * - The chat follows the email on screen; one taken off stays off until
 *   another opens or somebody asks about it again.
 * - A line names the email above the first message that turns to it, in the
 *   middle of a run too.
 * - What an answer changed on a plan: which lines light up, what Undo still
 *   has to take back, and an undone change reaching a cached conversation.
 * - The demo: a message, the agent at work, an answer that changes the demo
 *   Inbox's plan, "already there", Undo, and never a request.
 *
 *   npm run -s test:chat-inbox-ui
 */
import type { AppChatMessageView, AppChatThread } from '@/lib/chat/app-chat';
import { APP_CHAT_QUOTES_MAX, groupChatMessages } from '@/lib/chat/app-chat';
import { addQuoteDraft, quoteToResend, quotesAsShown, quotesToSend, readDraft, sendCheck, writeDraft, type InboxQuoteDraft, type QuoteDraft } from '@/lib/chat/compose';
import { cutGroups, emailTurns, mergeSince, newestEmail, planLinesOf, undoablePlanChanges } from '@/lib/chat/chat-ui';
import {
  askAbout, askAboutEmail, chatThreadRead, chatsRead, emailContext, emailOnScreen, goneChatQuotes, makeChatMessage, markAppChatRead, postChatMessage, removeAskContext, searchChatRefs, setAskContext, undoPlanChanges,
} from '@/lib/chat/app-chat-client';
import { inboxClient } from '@/lib/communications/inbox-client';
import { DEMO_THREADS } from '@/lib/communications/inbox-demo-data';
import type { PlanChangeReceipt } from '@/lib/communications/inbox-types';
import { livePlan } from '@/lib/communications/live-plan';
import { loadRead, peekRead } from '@/lib/query-cache';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 800)}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const requests: string[] = [];
globalThis.fetch = (async (url: unknown) => { requests.push(String(url)); throw new Error('The demo made a request'); }) as typeof fetch;

const LAUNCH = '10000000-0000-4000-8000-000000000001';
const CARDS = '10000000-0000-4000-8000-000000000002';
const picked = (excerpt: string, more: Partial<InboxQuoteDraft> = {}) => ({ source: 'inbox' as const, from: 'other' as const, thread_id: LAUNCH, message_id: 'mail-1', author: 'Dana Reed', excerpt, ...more });

function quotes() {
  const one = addQuoteDraft([], picked('Could we move the launch?'));
  const again = addQuoteDraft([{ message_id: 'chat-1', excerpt: 'Done.', note: 'Thanks', from: 'agent', author: 'Atlas' }, ...one.list], picked('could we move  the launch', { message_id: 'mail-2' }));
  check('The same words of the same email take the place of the ones waiting', again.result === 'exists' && again.index === 1 && again.list.length === 2 && again.list[1].message_id === 'mail-2', again);
  check('The same words of another email are another quote', addQuoteDraft(one.list, picked('Could we move the launch?', { thread_id: CARDS })).list.length === 2);
  let list: QuoteDraft[] = [];
  for (let n = 0; n < APP_CHAT_QUOTES_MAX; n++) list = addQuoteDraft(list, picked(`Line number ${n}`)).list;
  check('A sixth quote is refused', addQuoteDraft(list, picked('One more')).result === 'full' && list.length === APP_CHAT_QUOTES_MAX);

  check('A quote alone cannot be sent, and is not asked for a reply it has no field for', same(sendCheck({ text: '', quotes: one.list, files: false }), { ok: false, problem: 'empty', words: '' }), sendCheck({ text: '', quotes: one.list, files: false }));
  check('With words it goes', sendCheck({ text: 'Add a task', quotes: one.list, files: false }).ok);
  check('It is sent with its email', same(quotesToSend(one.list), [{ source: 'inbox', thread_id: LAUNCH, message_id: 'mail-1', excerpt: 'Could we move the launch?', note: '' }]), quotesToSend(one.list));
  const [shown] = quotesAsShown(one.list);
  check('Shown, it points at no message of the chat', shown.message_id === null && shown.inbox_message_id === 'mail-1' && shown.author === 'Dana Reed', shown);
  check('Tried again, it is the same quote', same(quotesToSend([quoteToResend(shown)!]), quotesToSend(one.list)));

  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } as unknown as Storage;
  writeDraft(storage, 'draft', { text: 'Move it', refs: [], quotes: one.list });
  check('A draft keeps it', same(readDraft(storage, 'draft')?.quotes?.map((quote) => quote.excerpt), ['Could we move the launch?']), readDraft(storage, 'draft'));
}

function following() {
  const launch = { kind: 'inbox' as const, id: LAUNCH, name: 'Spring launch', from: 'Dana Reed' };
  const cards = { kind: 'inbox' as const, id: CARDS, name: 'Business cards' };
  setAskContext(launch, ['Move it a week later']);
  check('The chat is about the email on screen', askAbout()?.email.id === LAUNCH && askAbout()?.ideas.length === 1);
  removeAskContext();
  setAskContext(launch, ['Another idea']);
  check('Taken off, it stays off while that email is open', askAbout() === null && emailOnScreen(LAUNCH));
  setAskContext(null);
  setAskContext(launch);
  check('Closed and opened again it is still off', askAbout() === null);
  setAskContext(cards, ['Give it to Emily']);
  check('Another email brings it back', askAbout()?.email.id === CARDS);
  setAskContext(launch);
  check('And so the first one can come back', askAbout()?.email.id === LAUNCH);
  removeAskContext();
  askAboutEmail(launch);
  check('Asking about it again puts it back', askAbout()?.email.id === LAUNCH);
  setAskContext(null);
  check('No email open, none in the chat', askAbout() === null && !emailOnScreen(LAUNCH));

  const task = { kind: 'task' as const, id: 'task-1', name: 'Order cards', path: '/projects/p?task=task-1', agent_can_open: true };
  check('A message with a mention is still about its email', makeChatMessage('agent', 'Move it', emailContext(launch), { refs: [task] }).context?.id === LAUNCH);
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();
const message = (id: string, minute: number, more: Partial<AppChatMessageView> = {}): AppChatMessageView => ({
  id, from: 'me', text: id, at: at(minute), provider: 'app', status: null, hold: null, context: null, refs: [], quote_of: null, quotes: [], reply_to: null, client_id: null, attachments: [], ...more,
});
const about = (id: string) => emailContext({ kind: 'inbox', id, name: id === LAUNCH ? 'Spring launch' : 'Business cards' });
const receipt = (id: string, more: Partial<PlanChangeReceipt> = {}): PlanChangeReceipt => ({ id, thread_id: LAUNCH, added: [], changed: [], removed: [], already: [], undone: false, ...more });

function conversation() {
  const list = [
    message('a', 0, { context: about(LAUNCH) }), message('b', 1, { from: 'agent' }), message('c', 2, { context: about(LAUNCH) }),
    message('d', 3, { context: about(CARDS) }), message('e', 4, { context: about(LAUNCH) }), message('f', 5),
  ];
  const turns = emailTurns(list);
  check('A line stands above each message that turns to another email, and only there', same([...turns.keys()], ['a', 'd', 'e']), [...turns.keys()]);
  check('What the newest message is about, answers aside', newestEmail(list.slice(0, 2)) === LAUNCH && newestEmail(list) === null && newestEmail([]) === null);
  const cut = cutGroups(groupChatMessages(list), (one) => turns.has(one.id));
  check('A run is cut where the line goes, with nothing lost', same(cut.map((group) => group.messages.map((one) => one.id).join('')), ['a', 'b', 'c', 'd', 'ef']), cut.map((group) => group.messages.map((one) => one.id)));
  const opening = cutGroups(groupChatMessages([list[0], list[3]]), (one) => turns.has(one.id));
  check('Only the first part of a cut run carries the day', opening.length === 2 && !!opening[0].day && !opening[1].day, opening.map((group) => group.day));

  const changed = { plan_changes: [receipt('1', { added: ['x'] }), receipt('2', { changed: ['y'], removed: ['z'], already: ['x'] })] };
  check('New, changed and already there lines light up once, removed ones cannot', same(planLinesOf(changed), { threadId: LAUNCH, ids: ['x', 'y'] }), planLinesOf(changed));
  check('An answer that touched no plan has none', planLinesOf({}) === null);
  check('Undo has nothing to do when it was all there already, or is undone', undoablePlanChanges({ plan_changes: [receipt('1', { already: ['x'] }), receipt('2', { added: ['y'], undone: true })] }).length === 0);
  check('Undo takes back one that only removed lines', undoablePlanChanges({ plan_changes: [receipt('1', { removed: ['x'] })] }).length === 1);

  const answer = message('g', 6, { from: 'agent', plan_changes: [receipt('1', { added: ['x'] })] });
  const agent = { id: 'agent', name: 'Atlas', avatar: null, avatar_tone: null, kind: 'company' as const, role: null, state: 'ready' as const, state_words: null };
  const cached: AppChatThread = { agent, messages: [answer], has_more: false, read_at: null, working_until: null, working_since: null, examples: [], ref_items: {} };
  const undone = mergeSince(cached, {
    agent, messages: [{ ...answer, plan_changes: [receipt('1', { added: ['x'], undone: true })] }], has_gap: false, statuses: [], read_at: null, working_until: null, working_since: null, ref_items: {},
  });
  check('A change undone elsewhere reaches the open conversation', undone.messages[0].plan_changes?.[0].undone === true);
}

async function demo() {
  const chats = await loadRead(chatsRead(true));
  check('The demo has agents to ask, an assistant among them', chats.length > 1 && chats.some((chat) => chat.agent.kind === 'assistant') && chats.every((chat) => !chat.agent.unavailable), chats.map((chat) => chat.agent.name));
  const agentId = chats.find((chat) => chat.agent.kind === 'company')!.agent.id;
  const read = chatThreadRead(agentId);
  await loadRead(read);
  const newest = () => peekRead(read)!.messages.at(-1)!;
  const settled = async () => { const until = Date.now() + 60_000; while (peekRead(read)!.working_until && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50)); };
  const threadId = DEMO_THREADS.david;
  const inbox = inboxClient(true);
  const plan = async () => livePlan(await inbox.threadDetail(threadId)).waiting.flatMap(({ item, steps }) => [item, ...steps]).map((item) => item.id);
  const email = emailContext({ kind: 'inbox', id: threadId, name: 'Spring launch' });
  const ask = async (text: string, waiting: QuoteDraft[] = []) => {
    postChatMessage('member', makeChatMessage(agentId, text, email, { quotes: waiting }));
    check(`"${text}" shows at once, with the agent at work`, newest().from === 'me' && newest().text === text && newest().context?.id === threadId && !!peekRead(read)!.working_until);
    await settled();
    check(`"${text}" is answered`, newest().from === 'agent' && newest().text.length > 0 && !peekRead(read)!.working_until && peekRead(read)!.messages.at(-2)?.status === 'answered', newest());
    return newest();
  };

  const before = await plan();
  const added = await ask('Add a task: Book the photo studio');
  const lines = planLinesOf(added);
  const after = await plan();
  check('The answer’s line is really on the plan of that email', lines?.threadId === threadId && lines.ids.length === 1 && after.includes(lines.ids[0]) && after.length === before.length + 1, { lines, before, after });
  const twice = await ask('Add a task: Book the photo studio');
  check('Asked twice, it says so and points at the same line', same(planLinesOf(twice)?.ids, lines?.ids) && undoablePlanChanges(twice).length === 0 && (await plan()).length === after.length, twice);
  await undoPlanChanges(agentId, added);
  check('Undo takes it off the plan and says so under the answer', same(await plan(), before) && !!peekRead(read)!.messages.find((one) => one.id === added.id)?.plan_changes?.every((change) => change.undone));
  let refused: unknown = null;
  await undoPlanChanges(agentId, added).catch((error) => { refused = error; });
  check('Undone twice changes nothing more', refused !== null || same(await plan(), before));
  const plain = await ask('Tell me a story');
  check('What it does not know changes nothing', !plain.plan_changes?.length && same(await plan(), before), plain);
  check('The list shows the last message', (await loadRead(chatsRead(true))).find((chat) => chat.agent.id === agentId)?.last_message?.text === plain.text);

  check('Its people, tasks and projects can be mentioned', (await searchChatRefs('', agentId)).length > 0);
  await markAppChatRead(agentId);
  check('An email’s quote is never taken for a message that is gone', (await goneChatQuotes(agentId, [picked('Hello') as InboxQuoteDraft])).length === 0);
  check('Nothing in the demo made a request', requests.length === 0, requests);
}

async function main() {
  quotes();
  following();
  conversation();
  await demo();
  console.log(`${passed} passed, ${failures.length} failed`);
  for (const failure of failures) console.log(`  FAIL ${failure}`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
