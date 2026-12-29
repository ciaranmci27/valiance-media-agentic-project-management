import { clientUuid } from '@/lib/client-uuid';
import { normalizeAddress, validateClientSenderAddress } from './email/addresses';
import { mergeClientSenders, type ProjectContactAddress } from './mapping';
import { isPublicEmailDomain, validateClientDomain } from './email/public-domains';
import { attentionCounts, draftWaiting, matchesSearch, snippetOf, tabCounts, threadFlags, threadInTab, threadPlace, waitingOf, waitsOnYou, type InboxAttention, type MessageState, type ThreadExtras, type ThreadFlags, type WaitingThread } from './inbox-view';
import { isAgentChoice } from './inbox-types';
import { senderWarning, type SenderStanding } from './sender-standing';
import { makePersonalState } from './make-personal';
import { reopenChange } from './inbox-optimistic';
import { announceInboxChange } from './inbox-client';
import { asksDecision } from './inbox-decisions';
import { isPlanLine, livePlan, type LivePlan } from './live-plan';
import { impostorOf, threadImpostor } from './impostor';
import { riskyAsk } from './risky-ask';
import { unreadNotice } from './unread';
import { describeRule } from './sender-rules';
import type { InboxSenderRule } from './inbox-rules';
import type { MailTopic } from './sorting';
import { demoTasks, demoTeam } from '@/lib/demo-data';
import {
  ATLAS, BLOOMWELL, CREST, EMILY, IMPOSTOR_FACTS, INBOX_BILLING, INBOX_SCOUT, NEOFORGE, NEWSLETTER_RULE, SARAH, SCOUT, SOLSTICE,
  buildDemoThreads, demoFiles, hoursAgo, linkTo, memberOf, planOf, projectName, readAs, shortName, writtenDraft,
} from './inbox-demo-data';
import { afterFake, lineTitle, readingAfterAnswer, readingOf, replyFor, threadKey, understand, writerOf, type ChatRequest, type Reading, type Understood } from './inbox-demo-agent';
import type {
  ClientEmailDomain, ClientSenderAddress, ClientSenderAddressList, InboxMessage, InboxReplyDraft, InboxSettings, InboxSettingsInput, InboxSettingsList, InboxTab,
  MyInboxInput, MyInboxList, PersonalInboxHealth, InboxMember, InboxMemberList, InboxMembershipList,
  InboxHabitQuestion, InboxPlanItem, InboxThreadDetail, InboxThreadList, InboxThreadSummary, MxStatus,
  SetThreadProjectRequest, SetThreadProjectResult, TaskLinkRelation, TaskSourceEmails, ThreadProject,
  OwnDomain, UnlistedAddress, UnlistedDomain, YourAddress, YourAddressInput, YourAddressList, YourAddressPatchInput,
  ApprovePlanRequest, ApprovePlanResult, ApprovePlanUndo, InboxFilter, PlanChangeReceipt, PlanLineEdits, StartedWork, ThreadHandledResult, ThreadHandledUndo, ThreadProjectChange, ThreadRepliedResult,
} from './inbox-types';

/**
 * Demo mode for the Inbox: the sample emails (inbox-demo-data.ts) held in
 * memory, with every action on them working as the server's does, and an
 * agent that answers from a script (inbox-demo-agent.ts). Changes last until
 * the page reloads. Approving never reaches the demo's task list: that lives
 * in the app's own state, which nothing outside React can write to.
 */

// ── How a conversation reads ─────────────────────────────────────────────

const DEMO_AGENTS = new Set([ATLAS.id, SCOUT.id]);
const DEMO_TEAM_EMAILS = new Set(['sarah@example.com', INBOX_SCOUT.address, INBOX_BILLING.address]);

let threads: InboxThreadDetail[] | null = null;
const store = () => (threads ??= buildDemoThreads());

/** What the server keeps on a message and its answers leave out: when somebody replied, and when it went back to the agent. */
const repliedAt = new Map<string, string>();
const requeuedAt = new Map<string, string>();

const threadOf = (threadId: string): InboxThreadDetail => {
  const detail = store().find((t) => t.id === threadId);
  if (!detail) throw new Error('Thread not found');
  return detail;
};
const messageOf = (detail: InboxThreadDetail, messageId: string): InboxMessage => {
  const message = detail.messages.find((m) => m.id === messageId);
  if (!message) throw new Error('Message not found');
  return message;
};
const newestOf = (detail: InboxThreadDetail) => detail.messages[detail.messages.length - 1];

const isWaiting = (item: InboxPlanItem) => item.state === 'pending' || item.state === 'accepting';
const isApplied = (item: InboxPlanItem) => item.state === 'accepted' || item.state === 'done';
const openPoints = (m: InboxMessage) => (m.reply_points ?? []).filter((point) => point.state === 'open' && !point.to_agent);

/** The email check's record of a message (messages.auth), as the impostor rule reads it. */
function authOf(m: InboxMessage) {
  const { standing, signals, check, level } = m.trust;
  return {
    trust: level, standing: standing ?? messageStanding(m), signals: signals ?? [], ...(check ? { sender_check: check } : {}),
    risky_ask: riskyAsk(m.new_text ?? ''), impostor: IMPOSTOR_FACTS[m.from?.address ?? ''] ?? null,
  };
}
const impostorInput = (m: InboxMessage) => ({ auth: authOf(m), sender: m.original_sender ?? m.from, plan_risky_ask: m.plan?.risky_ask });

function stateOf(m: InboxMessage): MessageState {
  return {
    status: m.status, reviewed_at: m.reviewed_at, outcome: m.triage?.outcome ?? null, urgent: m.triage?.urgent ?? false, trust: m.trust.level, standing: messageStanding(m),
    kind: m.sorting?.kind ?? null, topic: m.sorting?.topic ?? null, category: m.triage?.category ?? null,
    ever_work: m.triage?.category === 'work',
    replied_at: repliedAt.get(m.id) ?? null,
    ...(m.plan || m.reply_points ? { reply_open: openPoints(m).length > 0 } : {}),
  };
}

/** What a demo thread holds beyond its messages: a written draft still waiting on a person, by the server's rule. */
function extrasOf(detail: InboxThreadDetail): ThreadExtras {
  return {
    meeting: detail.channel === 'meeting',
    has_files: detail.messages.some((m) => m.attachments.some((file) => !file.content_id)),
    draft_ready: draftWaiting(detail.reply_draft ? [detail.reply_draft] : [], detail.messages.map((m) => ({
      received_at: m.received_at,
      // Somebody who replied from their own mail is done with the draft too.
      reviewed_at: repliedAt.get(m.id) ?? m.reviewed_at,
      reviewed_by_person: repliedAt.has(m.id) || (!!m.reviewed_by && !DEMO_AGENTS.has(m.reviewed_by.id)),
    }))),
  };
}

/** Scout was paused for a while this morning: mail from then was never read. */
const SCOUT_WHEN_MISSED = { state: 'paused', reason: null, since: hoursAgo(6) } as const;

function unreadOf(detail: InboxThreadDetail) {
  const m = detail.messages.find((one) => one.status === 'new');
  return m ? unreadNotice({
    status: m.status, kind: m.sorting?.kind ?? null, topic: m.sorting?.topic ?? null, received_at: m.received_at, requeued_at: requeuedAt.get(m.id) ?? null, muted: false,
    sorting_state: detail.inbox.sorting_state, agent: SCOUT_WHEN_MISSED,
  }) : null;
}

/** Everything the list, the counts and the open conversation read from it, worked out once by the shared rules. */
interface Face { flags: ThreadFlags; waiting: WaitingThread; live: LivePlan; unread: ReturnType<typeof unreadOf> }
function faceOf(detail: InboxThreadDetail): Face {
  const flags = threadFlags(detail.messages.map(stateOf), extrasOf(detail));
  const live = livePlan(detail);
  const unread = unreadOf(detail);
  return { flags, live, unread, waiting: waitingOf(flags, { suggestion_count: live.count, confirm_project: isAgentChoice(detail.project?.source), unread: !!unread }) };
}

/** Why it needs nothing: what the agent said when it read it so, or why it was sorted where it is. */
function quietReason(detail: InboxThreadDetail, { waiting, live, flags }: Face): string | null {
  if (waitsOnYou(waiting) || flags.has_new || live.count || live.added.some((item) => item.type !== 'file_project')) return null;
  const { triage, sorting } = newestOf(detail);
  return (triage?.outcome === 'no_action' ? triage.summary : null) ?? sorting?.reason ?? null;
}

const warningOf = (detail: InboxThreadDetail) => senderWarning(detail.messages.map((m) => ({
  sender: m.from, original: m.routing_basis === 'forwarded_original' ? m.original_sender : null, forwarder: m.forwarded_by?.name,
  standing: messageStanding(m), signals: m.trust.signals ?? [],
})));

/** What the list row and the open conversation both say. */
function sharedOf(detail: InboxThreadDetail, face: Face) {
  const { flags, unread, live } = face;
  return {
    state: flags.state, urgent: flags.urgent, untrusted: flags.untrusted, standing: flags.standing, sender_warning: warningOf(detail),
    impostor: threadImpostor(detail.messages.map(impostorInput)), unread, quiet_reason: quietReason(detail, face), place: threadPlace(flags),
    summary: live.summary ?? detail.summary,
  };
}

/** A thread as its page opens it. */
function present(detail: InboxThreadDetail): InboxThreadDetail {
  const seen = new Map<string, string>();
  for (const m of [...detail.messages].reverse()) {
    // A teammate's forward offers the original sender.
    const from = m.original_sender ?? m.from;
    if (!from || DEMO_TEAM_EMAILS.has(from.address) || seen.has(from.address)) continue;
    seen.set(from.address, from.name);
  }
  const senders = [...seen.entries()].map(([address, name]) => {
    const host = address.split('@')[1];
    const publicHost = !validateClientDomain(host).ok;
    const contactIds = detail.messages.filter((m) => m.from?.address === address && m.from.contact_id).map((m) => m.from!.contact_id!);
    return {
      address,
      name,
      domain: host,
      domain_is_public: publicHost,
      contact_ids: [...new Set(contactIds)],
      mapped_project_ids: [...new Set([
        ...(contactIds.length && detail.project ? [detail.project.id] : []),
        ...demoSenders.filter((row) => row.address === address).map((row) => row.project_id),
      ])],
      domain_project_ids: demoDomains.filter((d) => d.domain === host).map((d) => d.project_id),
    };
  });
  const face = faceOf(detail);
  return structuredClone({
    ...detail, ...sharedOf(detail, face), senders,
    habit: habit && habit.threadId === detail.id && !habit.answer ? habit.question : null,
    // Codes are never read by an agent, so there is nobody to ask about one.
    ask_agent: face.flags.code ? null : detail.inbox.handler,
  });
}

function summary(detail: InboxThreadDetail): InboxThreadSummary {
  const face = faceOf(detail);
  const { flags, waiting, live } = face;
  const latest = newestOf(detail);
  const asked = live.asked[0];
  return {
    ...sharedOf(detail, face),
    id: detail.id,
    inbox_id: detail.inbox.id,
    inbox_name: detail.inbox.name,
    channel: detail.channel,
    meeting: detail.meeting ? {
      title: detail.meeting.title, starts_at: detail.meeting.starts_at, ends_at: detail.meeting.ends_at,
      organizer: detail.meeting.organizer, doc_url: detail.meeting.doc_url, dismissed: detail.meeting.dismissed,
    } : null,
    subject: detail.meeting?.title || latest.subject || detail.subject,
    project: detail.project,
    projects: detail.projects,
    last_message_at: latest.received_at,
    message_count: detail.messages.length,
    sender: latest.original_sender ?? (latest.from ? { name: latest.from.name, address: latest.from.address } : null),
    snippet: snippetOf(latest.new_text || latest.text_body),
    needs_you: flags.needs_you,
    needs_reply: flags.needs_reply,
    has_new: flags.has_new,
    draft_ready: flags.draft_ready,
    asked: asked ? { who: asked.who, what: asked.what } : null,
    question: !!live.questionOn,
    attachment_count: detail.messages.reduce((total, m) => total + m.attachments.length, 0),
    task_count: new Set(detail.messages.flatMap((m) => m.linked_tasks.map((task) => task.task_id))).size,
    reminder_count: 0,
    suggestion_count: waiting.suggestion_count,
    confirm_project: waiting.confirm_project,
    reviewed: flags.reviewed,
    can_triage: true,
    waits_on_you: waitsOnYou(waiting),
  };
}

let demoDomains: ClientEmailDomain[] = [
  { id: '9a9a9a9a-0001-4000-8000-000000000001', domain: 'crestfinancial.com', project_id: CREST, created_at: hoursAgo(400) },
  { id: '9a9a9a9a-0002-4000-8000-000000000002', domain: 'bloomwell.co', project_id: BLOOMWELL, created_at: hoursAgo(300) },
  { id: '9a9a9a9a-0003-4000-8000-000000000003', domain: 'neoforge.io', project_id: NEOFORGE, created_at: hoursAgo(200) },
];
/** The demo projects' contact addresses, as project_contacts and contact_emails would give them. */
const DEMO_CONTACT_ADDRESSES: (ProjectContactAddress & { project_id: string })[] = [
  { project_id: CREST, address: 'david@crestfinancial.com', contact_id: 'b2b2b2b2-0001-4000-8000-000000000001', contact_name: 'David Lawson' },
  { project_id: CREST, address: 'lisa@crestfinancial.com', contact_id: 'b2b2b2b2-0006-4000-8000-000000000006', contact_name: 'Lisa Martinez' },
  { project_id: BLOOMWELL, address: 'monica@bloomwell.co', contact_id: 'b2b2b2b2-0002-4000-8000-000000000002', contact_name: 'Monica Reeves' },
  { project_id: SOLSTICE, address: 'rachel@solsticerealty.com', contact_id: 'b2b2b2b2-0004-4000-8000-000000000004', contact_name: 'Rachel Kim' },
];
let demoSenders: { id: string; address: string; project_id: string; created_at: string }[] = [
  { id: '9a9a9a9a-0101-4000-8000-000000000001', address: 'andre.williams@gmail.com', project_id: NEOFORGE, created_at: hoursAgo(150) },
];

// ── The rules an action follows ──────────────────────────────────────────

const pause = () => new Promise((resolve) => setTimeout(resolve, 180));
const now = () => new Date().toISOString();

/** Every line of the conversation's plans, with the email it came from. */
const linesOf = (detail: InboxThreadDetail) => detail.messages.flatMap((message) => (message.plan?.items ?? []).map((item) => ({ item, message })));
function lineOf(itemId: string) {
  for (const detail of store()) {
    const found = linesOf(detail).find(({ item }) => item.id === itemId);
    if (found) return { detail, ...found };
  }
  throw new Error('Not found');
}

const asksPerson = (m: InboxMessage) => !!m.triage && asksDecision(m.triage) && !m.answer;

/**
 * Where each email stands once something on it changed: it needs a person
 * while a line or a question waits, and is handled when neither does. Mail a
 * person marked done stays so, and mail back with the agent waits for it.
 */
function settle(detail: InboxThreadDetail) {
  for (const m of detail.messages) {
    if (!m.triage || m.reviewed_at || m.status === 'new' || m.status === 'ignored') continue;
    const items = m.plan?.items ?? [];
    const waits = asksPerson(m) || items.some((item) => isPlanLine(item) && isWaiting(item));
    m.status = waits ? 'needs_human' : 'handled';
    m.triage.outcome = waits ? 'needs_human' : openPoints(m).length ? 'needs_reply'
      : items.some((item) => isApplied(item) && item.type !== 'file_project') ? 'task' : 'no_action';
  }
}

/** Nothing is left for a person to do on it: no line, no question, no reply. */
const nothingWaits = (detail: InboxThreadDetail) => {
  const { flags, live } = faceOf(detail);
  return !flags.needs_you && !flags.needs_reply && !flags.draft_ready && !flags.has_new && live.count === 0;
};

/** Done: everything counts as handled, waiting lines are set aside and replies owed are closed, with what Undo needs to put it all back. */
function markDone(detail: InboxThreadDetail): ThreadHandledUndo & { handled: number; reviewed: number } {
  const messages: ThreadHandledUndo['messages'] = [];
  let handled = 0;
  let reviewed = 0;
  for (const m of detail.messages) {
    if (m.status === 'ignored') continue;
    const before = { id: m.id, status: m.status, unreviewed: !m.reviewed_at };
    if (m.status !== 'handled') { m.status = 'handled'; handled++; }
    if (!m.reviewed_at) { m.reviewed_at = now(); m.reviewed_by = SARAH; reviewed++; }
    if (before.status !== 'handled' || before.unreviewed) messages.push(before);
  }
  const suggestions = linesOf(detail).map(({ item }) => item).filter((item) => isPlanLine(item) && isWaiting(item));
  for (const item of suggestions) item.state = 'dismissed';
  const points = detail.messages.flatMap(openPoints);
  for (const point of points) point.state = 'resolved';
  return { messages, reminders: [], suggestions: suggestions.map((item) => item.id), reply_points: points.map((point) => point.id), handled, reviewed };
}

const receiptOf = ({ messages, reminders, suggestions, reply_points }: ThreadHandledUndo): ThreadHandledUndo => ({ messages, reminders, suggestions, reply_points });

function undoDone(detail: InboxThreadDetail, undo: ThreadHandledUndo): number {
  let reopened = 0;
  for (const back of undo.messages) {
    const m = detail.messages.find((message) => message.id === back.id);
    if (!m || m.status !== 'handled') continue;
    m.status = back.status;
    if (back.unreviewed) { m.reviewed_at = null; m.reviewed_by = null; }
    reopened++;
  }
  for (const { item } of linesOf(detail)) if (undo.suggestions?.includes(item.id) && item.state === 'dismissed') item.state = 'pending';
  setPoints(detail, undo.reply_points ?? [], 'open');
  return reopened;
}

function setPoints(detail: InboxThreadDetail, ids: readonly string[], state: 'open' | 'resolved') {
  for (const point of detail.messages.flatMap((m) => m.reply_points ?? [])) if (ids.includes(point.id)) point.state = state;
}

/** How each approved line read before it was, so undoing it puts back what the agent suggested. */
const approvals = new Map<string, { before: InboxPlanItem; linked: boolean }>();

function edited(item: InboxPlanItem, edits: PlanLineEdits): Partial<InboxPlanItem> {
  const to = (field: string) => (field === 'due_date' || field === 'remind_on' || field === 'remind_at' ? edits[field] : undefined);
  return {
    ...(item.changes ? { changes: item.changes.map((change) => (to(change.field) === undefined ? change : { ...change, to: to(change.field) ?? null })) } : {
      ...(edits.due_date !== undefined ? { due_date: edits.due_date } : {}),
      ...(edits.remind_on !== undefined ? { remind_on: edits.remind_on } : {}),
      ...(edits.remind_at !== undefined ? { remind_at: edits.remind_at } : {}),
    }),
    ...(edits.suggested_assignee_id !== undefined ? { suggested_assignee: (edits.suggested_assignee_id && memberOf(edits.suggested_assignee_id)) || undefined } : {}),
    ...(edits.project_id ? { project_id: edits.project_id, project_name: projectName(edits.project_id), section: null } : {}),
  };
}

function approveLine(message: InboxMessage, item: InboxPlanItem, edits: PlanLineEdits = {}) {
  const linked = !!item.task_id && !message.linked_tasks.some((link) => link.task_id === item.task_id);
  approvals.set(item.id, { before: { ...item }, linked });
  Object.assign(item, edited(item, edits), { state: 'accepted' });
  if (linked) message.linked_tasks.push(linkTo(item.task_id!, 'updated', 'agent'));
}

/** The line waits again, as it did before it was approved. */
function unapproveLine(message: InboxMessage, item: InboxPlanItem) {
  const approval = approvals.get(item.id);
  // One approved before the demo began: the task it made goes with it.
  Object.assign(item, approval?.before ?? { state: 'pending', started_by: null });
  if (approval ? approval.linked : item.type === 'create_task') message.linked_tasks = message.linked_tasks.filter((link) => link.task_id !== item.task_id);
  if (!approval && item.type === 'create_task') item.task_id = null;
  approvals.delete(item.id);
}

// ── The agent at work ────────────────────────────────────────────────────

/** Long enough to see that it is reading. */
const READING_MS = 1500;
const WRITING_MS = 1000;

/** The email goes to the agent, reads as being read, and comes back with what it made of it. */
function readSoon(detail: InboxThreadDetail, m: InboxMessage, read: () => Reading | null) {
  const back = now();
  m.status = 'new';
  m.reviewed_at = null;
  m.reviewed_by = null;
  requeuedAt.set(m.id, back);
  setTimeout(() => {
    // Marked done, taken back or sent again meanwhile: this reading no longer counts.
    if (m.status !== 'new' || requeuedAt.get(m.id) !== back) return;
    const reading = read();
    m.status = 'handled';
    if (reading) {
      m.triage = reading.triage && { ...reading.triage, member: detail.inbox.handler ?? reading.triage.member };
      m.answer = null;
      // What it had done already stays on the card.
      if (reading.plan) m.plan = { ...reading.plan, items: [...reading.plan.items, ...(m.plan?.items ?? []).filter((item) => !reading.plan!.items.some((one) => one.type === item.type && one.label === item.label))] };
      if (reading.reply_points) m.reply_points = [...(m.reply_points ?? []), ...reading.reply_points];
      if (reading.draft) detail.reply_draft = writtenDraft(reading.draft, now());
    }
    settle(detail);
    announceInboxChange();
  }, READING_MS);
}

/** Read again: one with a plan or work done keeps what it had, any other gets its first plan. */
const readingAgain = (detail: InboxThreadDetail, m: InboxMessage) => (m.triage && (m.plan || m.triage.outcome !== 'no_action') ? null : readingOf(detail, m));

// ── The sender rules ─────────────────────────────────────────────────────

function ruleFor(more: Pick<InboxSenderRule, 'match_kind' | 'match_value' | 'topic' | 'action' | 'reason'> & Partial<InboxSenderRule>): InboxSenderRule {
  return {
    id: clientUuid(), source: 'person', recipient: null, created_by: SARAH.id, created_by_name: SARAH.name, hit_count: 0, last_hit_at: null, disabled_at: null, created_at: now(),
    scope: 'workspace', inbox_id: null, inbox_name: null, label: describeRule(more), ...more,
  };
}
let demoRules: InboxSenderRule[] = [
  ruleFor({ id: NEWSLETTER_RULE, match_kind: 'domain', match_value: 'designweekly.example', topic: 'newsletter', action: 'ignore', reason: 'Newsletters go straight to Filtered.', hit_count: 11, last_hit_at: hoursAgo(36), created_at: hoursAgo(1900) }),
];
/** Changes the sender's rule, or makes one: one address has one rule per topic. */
function setRule(more: Parameters<typeof ruleFor>[0]): InboxSenderRule {
  const same = (rule: InboxSenderRule) => rule.match_kind === more.match_kind && rule.match_value === more.match_value && rule.topic === more.topic;
  const known = demoRules.find(same);
  const rule = known ? { ...known, ...more, disabled_at: null } : ruleFor(more);
  demoRules = [rule, ...demoRules.filter((one) => !same(one))];
  return rule;
}
const always = (address: string) => setRule({ match_kind: 'address', match_value: address, topic: null, action: 'always', reason: 'Moved to the Inbox by a person.' });

// ── A person's word on a sender ──────────────────────────────────────────

/** How each checked email read before, for Undo, and the rule the check made. */
const checks = new Map<string, { before: InboxMessage; ruleId: string | null }>();

function checkSender(detail: InboxThreadDetail, m: InboxMessage, verdict: 'real' | 'fake') {
  if (m.trust.check?.verdict === verdict) return;
  if (m.trust.check) uncheckSender(m);
  const wasImpostor = !!impostorOf(impostorInput(m));
  checks.set(m.id, { before: structuredClone(m), ruleId: null });
  const check = { verdict, by: SARAH.name, at: now() };
  if (verdict === 'real') {
    m.trust = { ...m.trust, level: 'trusted', standing: 'known', signals: [{ code: 'confirmed_by_person', text: `${SARAH.name} confirmed this is really them.` }], check };
    if (wasImpostor && asksPerson(m)) {
      m.answer = { text: 'It’s real', by: SARAH, at: now() };
      readSoon(detail, m, () => readingAfterAnswer(detail, m, 'It’s real'));
    }
    return;
  }
  m.trust = { ...m.trust, standing: 'suspicious', signals: [{ code: 'reported_fake', text: `${SARAH.name} reported this as fake.` }, ...(m.trust.signals ?? [])], check };
  if (!wasImpostor) return;
  m.triage = afterFake(m.triage?.member);
  m.answer = null;
  settle(detail);
  checks.get(m.id)!.ruleId = setRule({ match_kind: 'address', match_value: m.from!.address, topic: null, action: 'ignore', reason: 'Reported as fake.' }).id;
}

function uncheckSender(m: InboxMessage) {
  const check = checks.get(m.id);
  if (!check) throw new Error('Nothing to undo');
  Object.assign(m, check.before);
  if (check.ruleId) demoRules = demoRules.filter((rule) => rule.id !== check.ruleId);
  checks.delete(m.id);
}

// ── A habit worth asking about ───────────────────────────────────────────

/** The same choice three times in a row for one client: asked once, on the conversation where the third was made. */
let habit: { threadId: string; itemId: string; answer: 'yes' | 'no' | null; question: InboxHabitQuestion } | null = null;

function noteGiven(threadId: string, items: readonly InboxPlanItem[]) {
  const third = items.find((item) => item.type === 'create_task' && item.project_id === CREST && item.suggested_assignee?.id === EMILY.id);
  if (!third || habit) return;
  const before = demoTasks.filter((task) => task.project_id === CREST && task.assignee_ids.includes(EMILY.id) && !task.parent_task_id && task.status !== 'done').slice(0, 2);
  habit = {
    threadId, itemId: third.id, answer: null,
    question: { id: '9a9a9a9a-0501-4000-8000-000000000001', text: 'You’ve given Emily the last 3 Crest tasks. Do this every time?', evidence: [...before.map((task) => task.title), lineTitle(third)] },
  };
}
/** The third choice was taken back, so there is nothing to ask about. */
function forgetGiven(itemIds: readonly string[]) {
  if (habit && !habit.answer && itemIds.includes(habit.itemId)) habit = null;
}

// ── Another project ──────────────────────────────────────────────────────

/** The plan follows the conversation: new work moves along, and lines about the old project's own tasks come off. */
function moveProject(detail: InboxThreadDetail, projectId: string): ThreadProjectChange {
  const project: ThreadProject = { id: projectId, name: projectName(projectId), source: 'person' };
  const undo: ThreadProjectChange['undo'] = { projects: detail.projects.map(({ id, source }) => ({ id, source })), items: [], taken_off: [] };
  const from = detail.project?.id ?? null;
  detail.project = project;
  detail.projects = [project];
  if (from === projectId) return { project, note: `Filed under ${shortName(projectId)}.`, undo };
  const lost: InboxPlanItem[] = [];
  for (const { item } of linesOf(detail)) {
    const filing = item.type === 'file_project' && item.state === 'done';
    if (!isWaiting(item) && !filing) continue;
    if (item.type !== 'create_task' && item.task_id) {
      item.state = 'expired';
      item.replaced = true;
      undo.taken_off.push(item.id);
      lost.push(item);
      continue;
    }
    // A lead belongs to no project.
    if (item.type === 'create_lead') continue;
    undo.items.push({ id: item.id, project_id: item.project_id, payload: { section: item.section ?? null, label: item.label } });
    Object.assign(item, { project_id: projectId, project_name: project.name, section: null, ...(filing ? { label: `File on ${project.name}` } : {}) });
  }
  const short = shortName(projectId);
  const words = (item: InboxPlanItem) => (item.type === 'update_task' ? `Move ${lineTitle(item)}` : item.type === 'comment' ? `Comment on ${lineTitle(item)}` : lineTitle(item));
  const note = lost.length ? ` I took off ${lost.map((item) => `“${words(item)}”`).join(' and ')}, because ${short} has no task like that.` : '';
  return { project, note: `${from ? 'Moved it' : 'Filed it under'}${from ? ' to' : ''} ${short}.${note}`, undo };
}

function unmoveProject(detail: InboxThreadDetail, undo: ThreadProjectChange['undo']) {
  detail.projects = undo.projects.map(({ id, source }) => ({ id, name: projectName(id), source }));
  detail.project = detail.projects[0] ?? null;
  for (const { item } of linesOf(detail)) {
    const back = undo.items.find((one) => one.id === item.id);
    if (back) Object.assign(item, back.payload, { project_id: back.project_id, project_name: back.project_id ? projectName(back.project_id) : null });
    if (undo.taken_off.includes(item.id) && item.state === 'expired') { item.state = 'pending'; item.replaced = false; }
  }
}

// ── A change asked for in the chat ───────────────────────────────────────

interface PlanChange {
  receipt: PlanChangeReceipt;
  /** The lines it changed, as they were. */
  before: InboxPlanItem[];
  summary: { messageId: string; plan: string | null; triage: string | null } | null;
  project: ThreadProjectChange['undo'] | null;
  /** The email the new lines went on, as it stood. */
  holder: Pick<InboxMessage, 'id' | 'status' | 'reviewed_at' | 'reviewed_by' | 'triage' | 'plan'>;
}
const planChanges = new Map<string, PlanChange>();

function applyUnderstood(detail: InboxThreadDetail, wanted: Understood): { receipt: PlanChangeReceipt | null; answer: string } {
  const m = newestOf(detail);
  if (wanted.draft) detail.reply_draft = writtenDraft(wanted.draft, now(), { requested_by: SARAH });
  if (wanted.filter) setRule({ match_kind: 'address', match_value: writerOf(m).address, topic: null, action: 'ignore', reason: 'Asked for in the chat.' });
  if (!wanted.add && !wanted.change && !wanted.remove && !wanted.already && !wanted.project) return { receipt: null, answer: wanted.answer };

  const change: PlanChange = {
    receipt: { id: clientUuid(), thread_id: detail.id, added: [], changed: [], removed: wanted.remove ?? [], already: wanted.already ?? [], undone: false },
    before: [], summary: null, project: null, holder: { id: m.id, status: m.status, reviewed_at: m.reviewed_at, reviewed_by: m.reviewed_by, triage: m.triage, plan: m.plan ?? null },
  };
  let { answer } = wanted;
  if (wanted.project) {
    const moved = moveProject(detail, wanted.project);
    answer = moved.note;
    change.project = moved.undo;
    change.receipt.changed = linesOf(detail).map(({ item }) => item).filter((item) => isWaiting(item) && moved.undo.items.some((one) => one.id === item.id)).map((item) => item.id);
    change.receipt.removed = moved.undo.taken_off;
  }
  for (const { item } of linesOf(detail)) {
    const after = wanted.change?.find((one) => one.id === item.id);
    if (after) {
      change.before.push({ ...item });
      change.receipt.changed.push(item.id);
      Object.assign(item, after, { from_chat: true });
    }
    // Off the plan, and never "not approved": nobody was asked about it.
    if (wanted.remove?.includes(item.id)) { item.state = 'expired'; item.replaced = true; }
  }
  if (wanted.add?.length) {
    const items = wanted.add.map((item) => ({ ...item, from_chat: true }));
    const words = wanted.summary ?? m.triage?.summary ?? 'Here’s what you asked for.';
    m.plan = m.plan ? { ...m.plan, items: [...m.plan.items, ...items] } : planOf(words, now(), items);
    m.triage = m.triage ? { ...m.triage } : readAs({ summary: words, created_at: now() });
    // It waits on its own, also on mail that was finished, filtered or never read.
    Object.assign(m, { status: 'handled', reviewed_at: null, reviewed_by: null });
    change.receipt.added = items.map((item) => item.id);
  }
  if (wanted.summary && !wanted.add) {
    const said = [...detail.messages].reverse().find((one) => one.plan) ?? m;
    change.summary = { messageId: said.id, plan: said.plan?.summary ?? null, triage: said.triage?.summary ?? null };
    if (said.plan) said.plan.summary = wanted.summary;
    if (said.triage) said.triage.summary = wanted.summary;
  } else if (wanted.summary && m.plan && m.triage) {
    m.plan.summary = wanted.summary;
    m.triage.summary = wanted.summary;
  }
  noteGiven(detail.id, [...(wanted.change ?? [])]);
  settle(detail);
  planChanges.set(change.receipt.id, change);
  return { receipt: structuredClone(change.receipt), answer };
}

/**
 * What the demo's chat does with a message about an email: the agent's
 * answer, and the change it made to the waiting plan, if any, with an id
 * Undo takes. It never adds what is already there.
 */
export async function demoPlanChange(threadId: string, request: ChatRequest): Promise<{ receipt: PlanChangeReceipt | null; answer: string }> {
  await pause();
  const detail = threadOf(threadId);
  return applyUnderstood(detail, understand(detail, request));
}

/** Where a demo file opens, for a preview, a thumbnail or a download. */
export function demoAttachmentUrl(attachmentId: string): string {
  store();
  const file = demoFiles.get(attachmentId);
  if (!file) throw new Error('This file was not stored, so there is nothing to open.');
  return file.url;
}

export const demoInbox = {
  async listThreads(filters: { inboxId: string | null; projectId: string | null; taskId?: string | null; tab: InboxTab; state?: InboxFilter | null; search: string; limit: number; offset: number }): Promise<InboxThreadList> {
    await pause();
    const scoped = store()
      .filter((t) => !filters.inboxId || t.inbox.id === filters.inboxId)
      .filter((t) => !filters.projectId || t.projects.some((project) => project.id === filters.projectId))
      .filter((t) => !filters.taskId || t.messages.some((m) => m.linked_tasks.some((link) => link.task_id === filters.taskId)))
      // As on the server: subject, people, project, inbox, the agent's summary, the emails' and transcripts' text, and file names.
      .filter((t) => matchesSearch(filters.search, [
        t.meeting?.title,
        ...(t.meeting?.attendees ?? []).flatMap((person) => [person.name, person.address]),
        ...t.messages.map((m) => m.subject),
        ...t.messages.flatMap((m) => [writerOf(m).name, writerOf(m).address, m.new_text || m.text_body, ...m.attachments.map((file) => file.filename)]),
        ...t.projects.map((project) => project.name),
        t.inbox.name,
        t.summary,
      ]))
      .map((t) => ({ row: summary(t), flags: faceOf(t).flags }))
      // What waits on you first, then newest activity first.
      .sort((a, b) => Number(b.row.waits_on_you) - Number(a.row.waits_on_you) || (a.row.last_message_at < b.row.last_message_at ? 1 : -1));
    const inTab = scoped.filter(({ row, flags }) => threadInTab(flags, row.project?.id ?? null, filters.tab) && (!filters.state || threadInTab(flags, row.project?.id ?? null, filters.state)));
    return {
      inboxes: [INBOX_SCOUT, INBOX_BILLING],
      threads: structuredClone(inTab.slice(filters.offset, filters.offset + filters.limit).map(({ row }) => row)),
      total: inTab.length,
      counts: tabCounts(scoped.map(({ row, flags }) => ({ flags, project_id: row.project?.id ?? null }))),
      // The demo's code came in hours ago: only a fresh one is pinned.
      latest_code: null,
      waiting: inTab.filter(({ row }) => row.waits_on_you).length,
    };
  },

  async threadDetail(threadId: string): Promise<InboxThreadDetail> {
    await pause();
    return present(threadOf(threadId));
  },

  // -- The plan ---------------------------------------------------------------

  async approvePlan(threadId: string, request: ApprovePlanRequest): Promise<ApprovePlanResult> {
    await pause();
    const detail = threadOf(threadId);
    const lines = linesOf(detail);
    const failed: ApprovePlanResult['failed'] = [];
    const approved: InboxPlanItem[] = [];
    const leftOut: InboxPlanItem[] = [];
    for (const wanted of request.items) {
      const line = lines.find(({ item }) => item.id === wanted.id);
      if (!line || !isWaiting(line.item)) { failed.push({ id: wanted.id, error: 'This no longer waits.' }); continue; }
      const handed = wanted.edits?.suggested_assignee_id === EMILY.id && line.item.suggested_assignee?.id !== EMILY.id;
      // A step goes in with its task, never without it.
      const parent = lines.find(({ item }) => item.id === line.item.parent_item_id);
      if (parent && isWaiting(parent.item) && !request.items.some((one) => one.id === parent.item.id)) {
        approveLine(parent.message, parent.item);
        approved.push(parent.item);
      }
      approveLine(line.message, line.item, wanted.edits);
      approved.push(line.item);
      if (handed) noteGiven(detail.id, [line.item]);
    }
    for (const { item } of lines) if (request.left_out.includes(item.id) && isWaiting(item)) { item.state = 'dismissed'; leftOut.push(item); }
    settle(detail);
    const finished = !failed.length && nothingWaits(detail);
    return structuredClone({
      items: [...approved, ...leftOut], failed, finished, reply_needed: faceOf(detail).flags.needs_reply,
      undo: { approved: approved.map((item) => item.id), left_out: leftOut.map((item) => item.id), handled: finished ? receiptOf(markDone(detail)) : null },
    });
  },

  /** Asks first when somebody already works on one of them: `keep` leaves those, `undo` takes everything back. */
  async undoApprove(threadId: string, undo: ApprovePlanUndo, started?: 'keep' | 'undo'): Promise<{ undone: string[]; started: StartedWork[] }> {
    await pause();
    const detail = threadOf(threadId);
    const lines = linesOf(detail).filter(({ item }) => undo.approved.includes(item.id) && isApplied(item));
    const work = lines.filter(({ item }) => item.started_by).map(({ item }) => ({ item_id: item.id, title: lineTitle(item), by: item.started_by! }));
    if (work.length && !started) return { undone: [], started: work };
    const back = lines.filter(({ item }) => started !== 'keep' || !item.started_by);
    for (const { item, message } of back) unapproveLine(message, item);
    for (const { item } of linesOf(detail)) if (undo.left_out.includes(item.id) && item.state === 'dismissed') item.state = 'pending';
    if (undo.handled) undoDone(detail, undo.handled);
    // What waits again needs its email open, also when it was finished some other way.
    for (const { message } of back) { message.reviewed_at = null; message.reviewed_by = null; }
    settle(detail);
    forgetGiven(undo.approved);
    return { undone: back.map(({ item }) => item.id), started: [] };
  },

  /** A person resolves one plan item: accepted or dismissed (a proposal), or undone (applied). */
  async resolvePlanItem(itemId: string, state: 'accepted' | 'dismissed' | 'undone'): Promise<{ undone?: boolean }> {
    await pause();
    const { detail, item, message } = lineOf(itemId);
    const lines = linesOf(detail);
    // A task takes its waiting steps along; a step approved alone brings its task.
    const along = lines.filter((line) => isWaiting(line.item) && (line.item.parent_item_id === item.id || (state === 'accepted' && line.item.id === item.parent_item_id)));
    for (const line of [{ item, message }, ...(state === 'undone' ? [] : along)]) {
      if (state === 'accepted') approveLine(line.message, line.item);
      else line.item.state = state;
    }
    settle(detail);
    return state === 'undone' ? { undone: true } : {};
  },

  /** Takes back an undo (its work returns) or a skip (it waits again). */
  async restorePlanItem(itemId: string): Promise<{ restored: boolean; state: string }> {
    await pause();
    const { detail, item } = lineOf(itemId);
    if (item.state !== 'dismissed' && item.state !== 'undone') throw new Error('There is nothing to restore');
    item.state = item.state === 'dismissed' ? 'pending' : 'accepted';
    settle(detail);
    return { restored: true, state: item.state };
  },

  async undoPlan(planId: string): Promise<{ items: unknown[] }> {
    await pause();
    const detail = store().find((t) => t.messages.some((m) => m.plan?.id === planId));
    const plan = detail?.messages.map((m) => m.plan).find((p) => p?.id === planId);
    if (!detail || !plan) throw new Error('Not found');
    for (const item of plan.items) if (isApplied(item)) item.state = 'undone';
    plan.status = 'undone';
    settle(detail);
    return { items: [] };
  },

  async undoPlanChange(changeId: string): Promise<PlanChangeReceipt> {
    await pause();
    const change = planChanges.get(changeId);
    if (!change) throw new Error('Not found');
    const { receipt, holder } = change;
    if (receipt.undone) return structuredClone(receipt);
    const detail = threadOf(receipt.thread_id);
    for (const { item } of linesOf(detail)) {
      const before = change.before.find((one) => one.id === item.id);
      // One approved since stays as it went in.
      if (before && isWaiting(item)) Object.assign(item, before, { from_chat: before.from_chat });
      if (receipt.removed.includes(item.id) && item.state === 'expired') { item.state = 'pending'; item.replaced = false; }
    }
    if (change.project) unmoveProject(detail, change.project);
    if (receipt.added.length) {
      const m = messageOf(detail, holder.id);
      const left = (m.plan?.items ?? []).filter((item) => !receipt.added.includes(item.id) || !isWaiting(item));
      m.plan = left.length || holder.plan ? { ...m.plan!, items: left, summary: holder.plan ? holder.plan.summary : m.plan!.summary } : null;
      // With nothing of the change left, the email is as it was: unread, filtered or finished.
      if (!left.some((item) => receipt.added.includes(item.id) || isWaiting(item))) Object.assign(m, { status: holder.status, reviewed_at: holder.reviewed_at, reviewed_by: holder.reviewed_by, triage: holder.triage });
    }
    if (change.summary) {
      const said = messageOf(detail, change.summary.messageId);
      if (said.plan) said.plan.summary = change.summary.plan;
      if (said.triage && change.summary.triage) said.triage.summary = change.summary.triage;
    }
    settle(detail);
    forgetGiven(receipt.changed);
    receipt.undone = true;
    return structuredClone(receipt);
  },

  async answerHabit(habitId: string, answer: 'yes' | 'no' | null): Promise<{ id: string; answer: 'yes' | 'no' | null }> {
    await pause();
    if (!habit || habit.question.id !== habitId) throw new Error('Not found');
    habit = { ...habit, answer };
    return { id: habitId, answer };
  },

  // -- The conversation -------------------------------------------------------

  async markHandled(threadId: string): Promise<ThreadHandledResult> {
    await pause();
    const done = markDone(threadOf(threadId));
    return { handled: done.handled, reviewed: done.reviewed, closed_reminders: [], suggestions_left: done.suggestions!.length, undo: receiptOf(done) };
  },

  async undoHandled(threadId: string, undo: ThreadHandledUndo): Promise<{ reopened: number; reminders: number }> {
    await pause();
    return { reopened: undoDone(threadOf(threadId), undo), reminders: 0 };
  },

  /** "I replied": what they waited for is answered, and the conversation is done when nothing else waits. */
  async markReplied(threadId: string): Promise<ThreadRepliedResult> {
    await pause();
    const detail = threadOf(threadId);
    const messages = detail.messages.filter((m) => m.status !== 'ignored' && !repliedAt.has(m.id)).map((m) => m.id);
    const points = detail.messages.flatMap(openPoints).map((point) => point.id);
    for (const messageId of messages) repliedAt.set(messageId, now());
    setPoints(detail, points, 'resolved');
    settle(detail);
    const finished = nothingWaits(detail);
    return { finished, undo: { messages, reply_points: points, handled: finished ? receiptOf(markDone(detail)) : null } };
  },

  async undoReplied(threadId: string, undo: ThreadRepliedResult['undo']): Promise<{ undone: boolean }> {
    await pause();
    const detail = threadOf(threadId);
    if (undo.handled) undoDone(detail, undo.handled);
    for (const messageId of undo.messages) repliedAt.delete(messageId);
    setPoints(detail, undo.reply_points, 'open');
    settle(detail);
    return { undone: true };
  },

  async resolveReplyPoint(pointId: string): Promise<{ resolved: true }> {
    await pause();
    const detail = store().find((t) => t.messages.some((m) => m.reply_points?.some((point) => point.id === pointId)));
    if (!detail) throw new Error('Not found');
    setPoints(detail, [pointId], 'resolved');
    settle(detail);
    return { resolved: true };
  },

  /** As the server's reopenThread: the newest handled email needs you again; nothing else changes. */
  async reopenThread(threadId: string): Promise<{ message_id: string }> {
    await pause();
    const detail = threadOf(threadId);
    const change = reopenChange(detail.messages);
    if (!change) throw new Error('It already waits on someone');
    const m = messageOf(detail, change.messages[0].id);
    m.status = 'needs_human';
    m.reviewed_at = null;
    m.reviewed_by = null;
    return { message_id: m.id };
  },

  /** The agent reads its newest email now and makes a plan. */
  async planNow(threadId: string): Promise<{ message_id: string }> {
    await pause();
    const detail = threadOf(threadId);
    const m = newestOf(detail);
    if (faceOf(detail).flags.code) throw new Error('Codes are never read by an agent.');
    readSoon(detail, m, () => (m.plan?.items.some((item) => item.state === 'pending') ? null : readingOf(detail, m)));
    return { message_id: m.id };
  },

  async sendBack(threadId: string, messageId: string | null): Promise<{ message_id: string }> {
    await pause();
    const detail = threadOf(threadId);
    const m = messageId ? messageOf(detail, messageId) : newestOf(detail);
    if (m.status === 'new') throw new Error('It is already waiting for the agent');
    readSoon(detail, m, () => readingAgain(detail, m));
    return { message_id: m.id };
  },

  async moveToInbox(threadId: string, messageId: string): Promise<{ message_id: string }> {
    await pause();
    const detail = threadOf(threadId);
    const m = messageOf(detail, messageId);
    if (m.status !== 'ignored') throw new Error('It is already in the Inbox');
    const rule = always(writerOf(m).address);
    m.sorting = { ...(m.sorting ?? { kind: 'person', topic: null, superseded_by: null }), action: 'always', reason: 'Moved to the Inbox: read in full.', rule_id: rule.id };
    readSoon(detail, m, () => readingAgain(detail, m));
    return { message_id: m.id };
  },

  async answerQuestion(threadId: string, messageId: string, answer: string): Promise<{ message_id: string }> {
    await pause();
    const detail = threadOf(threadId);
    const m = messageOf(detail, messageId);
    if (m.answer) return { message_id: m.id };
    if (!asksPerson(m)) throw new Error('This email has no question waiting');
    if (threadKey(detail) === 'crestAccounts' && /fake|\bno\b/i.test(answer)) { checkSender(detail, m, 'fake'); return { message_id: m.id }; }
    if (threadKey(detail) === 'crestAccounts') { checkSender(detail, m, 'real'); return { message_id: m.id }; }
    m.answer = { text: answer.trim(), by: SARAH, at: now() };
    readSoon(detail, m, () => readingAfterAnswer(detail, m, answer));
    return { message_id: m.id };
  },

  async senderCheck(threadId: string, messageId: string, verdict: 'real' | 'fake' | 'undo'): Promise<{ message_ids: string[]; standing: SenderStanding }> {
    await pause();
    const detail = threadOf(threadId);
    const m = messageOf(detail, messageId);
    if (verdict === 'undo') uncheckSender(m);
    else checkSender(detail, m, verdict);
    return { message_ids: [m.id], standing: messageStanding(m) };
  },

  // -- The reply --------------------------------------------------------------

  async requestDraft(threadId: string, instructions = ''): Promise<InboxReplyDraft> {
    await pause();
    const detail = threadOf(threadId);
    if (detail.reply_draft?.status === 'requested') return structuredClone(detail.reply_draft);
    const draft: InboxReplyDraft = {
      id: clientUuid(), status: 'requested', instructions, body: null, failure: null, requested_by: SARAH, drafted_by: null, created_at: now(), completed_at: null, copied_at: null,
    };
    detail.reply_draft = draft;
    setTimeout(() => {
      if (detail.reply_draft !== draft) return;
      Object.assign(draft, { status: 'ready', body: replyFor(detail, instructions), drafted_by: detail.inbox.handler, completed_at: now() });
      announceInboxChange();
    }, WRITING_MS);
    return structuredClone(draft);
  },

  /** The first copy of a written draft is kept, as on the server. */
  async markDraftCopied(threadId: string, draftId: string): Promise<InboxReplyDraft> {
    await pause();
    const draft = store().find((t) => t.id === threadId)?.reply_draft;
    if (!draft || draft.id !== draftId) throw new Error('Draft not found');
    if (draft.status !== 'ready') throw new Error('Only a written draft can be copied');
    draft.copied_at ??= now();
    return structuredClone(draft);
  },

  // -- Its projects, tasks and files ------------------------------------------

  async setProject(threadId: string, request: SetThreadProjectRequest): Promise<SetThreadProjectResult> {
    await pause();
    const detail = threadOf(threadId);
    detail.project = { id: request.project_id, name: projectName(request.project_id), source: 'person' };
    detail.projects = [detail.project];
    let rememberedDomain: SetThreadProjectResult['remembered_domain'] = null;
    if (request.remember_domain) {
      const valid = validateClientDomain(request.remember_domain.domain);
      if (!valid.ok) throw new Error(valid.error);
      const added = request.remember_domain.project_ids.filter((projectId) => !demoDomains.some((d) => d.domain === valid.domain && d.project_id === projectId));
      demoDomains = [...demoDomains, ...added.map((projectId) => ({ id: clientUuid(), domain: valid.domain, project_id: projectId, created_at: now() }))];
      rememberedDomain = { domain: valid.domain, added_project_ids: added };
    }
    return {
      project: detail.project,
      remembered_sender: request.remember_sender
        ? { contact_id: clientUuid(), created_contact: true, linked_project_ids: request.remember_sender.project_ids }
        : null,
      remembered_domain: rememberedDomain,
    };
  },

  async addProject(threadId: string, request: SetThreadProjectRequest): Promise<SetThreadProjectResult> {
    await pause();
    const detail = threadOf(threadId);
    const project = { id: request.project_id, name: projectName(request.project_id), source: 'person' as const };
    // A person's project ranks first; the agent's choices and the rest follow.
    detail.projects = [project, ...detail.projects.filter((p) => p.id !== project.id)];
    detail.project = detail.projects[0];
    return { project, remembered_sender: null, remembered_domain: null };
  },

  async removeProject(threadId: string, projectId: string): Promise<{ removed: boolean }> {
    await pause();
    const detail = threadOf(threadId);
    if (detail.messages.some((m) => m.linked_tasks.some((task) => task.project_id === projectId))) {
      throw new Error('A task on that project is linked to this thread. Unlink the task, or move it, first.');
    }
    const before = detail.projects.length;
    detail.projects = detail.projects.filter((p) => p.id !== projectId);
    detail.project = detail.projects[0] ?? null;
    return { removed: detail.projects.length < before };
  },

  async changeProject(threadId: string, projectId: string): Promise<ThreadProjectChange> {
    await pause();
    const detail = threadOf(threadId);
    const change = moveProject(detail, projectId);
    settle(detail);
    return structuredClone(change);
  },

  async undoChangeProject(threadId: string, undo: ThreadProjectChange['undo']): Promise<{ undone: boolean }> {
    await pause();
    const detail = threadOf(threadId);
    unmoveProject(detail, undo);
    settle(detail);
    return { undone: true };
  },

  /** On the newest email unless one is named; a conversation with no project takes the task's. */
  async linkTask(threadId: string, request: { task_id: string; relation?: TaskLinkRelation; message_id?: string | null }): Promise<{ task_id: string; message_id: string; relation: TaskLinkRelation; project_set: boolean }> {
    await pause();
    const detail = threadOf(threadId);
    const task = demoTasks.find((one) => one.id === request.task_id);
    if (!task) throw new Error('Task not found');
    const m = request.message_id ? messageOf(detail, request.message_id) : newestOf(detail);
    const relation = m.linked_tasks.find((link) => link.task_id === task.id)?.relation ?? request.relation ?? 'related';
    if (!m.linked_tasks.some((link) => link.task_id === task.id)) m.linked_tasks.push(linkTo(task.id, relation, 'person'));
    const projectSet = !detail.projects.some((project) => project.id === task.project_id);
    if (projectSet) detail.projects = [...detail.projects, { id: task.project_id, name: projectName(task.project_id), source: 'person' }];
    detail.project = detail.projects[0];
    return { task_id: task.id, message_id: m.id, relation, project_set: projectSet };
  },

  async unlinkTask(threadId: string, taskId: string): Promise<{ removed: number }> {
    await pause();
    const linked = threadOf(threadId).messages.filter((m) => m.linked_tasks.some((link) => link.task_id === taskId));
    for (const m of linked) m.linked_tasks = m.linked_tasks.filter((link) => link.task_id !== taskId);
    return { removed: linked.length };
  },

  async attachmentUrl(attachmentId: string): Promise<{ url: string; filename: string }> {
    await pause();
    return { url: demoAttachmentUrl(attachmentId), filename: demoFiles.get(attachmentId)!.filename };
  },

  // -- Sender rules -----------------------------------------------------------

  async senderRules(): Promise<{ rules: InboxSenderRule[] }> {
    await pause();
    return { rules: structuredClone(demoRules) };
  },

  /** With a thread, its open mail from that sender is filtered now too. */
  async createSenderRule(request: { match_kind: 'address' | 'domain'; match_value: string; topic: string | null; action: 'ignore' | 'fyi' | 'always'; reason?: string; thread_id?: string | null }): Promise<{ rule: InboxSenderRule; filtered: number }> {
    await pause();
    const value = request.match_value.trim().toLowerCase();
    const rule = setRule({ match_kind: request.match_kind, match_value: value, topic: request.topic as MailTopic | null, action: request.action, reason: request.reason?.trim() || 'Made in the Inbox.' });
    const from = (m: InboxMessage) => { const address = writerOf(m).address.toLowerCase(); return request.match_kind === 'address' ? address === value : address.endsWith(`@${value}`); };
    const open = request.action === 'ignore' && request.thread_id ? threadOf(request.thread_id).messages.filter((m) => (m.status === 'new' || m.status === 'needs_human') && from(m)) : [];
    for (const m of open) {
      m.status = 'ignored';
      m.sorting = { ...(m.sorting ?? { kind: 'person', topic: null, superseded_by: null }), action: 'ignore', reason: `Filtered by the rule for mail from ${value}.`, rule_id: rule.id };
    }
    return structuredClone({ rule, filtered: open.length });
  },

  async updateSenderRule(ruleId: string, request: { action?: 'ignore' | 'fyi' | 'always'; enabled?: boolean }): Promise<{ rule: InboxSenderRule }> {
    await pause();
    const rule = demoRules.find((one) => one.id === ruleId);
    if (!rule) throw new Error('Rule not found');
    if (request.action) rule.action = request.action;
    if (request.enabled !== undefined) rule.disabled_at = request.enabled ? null : now();
    return structuredClone({ rule });
  },

  async attentionCount(): Promise<InboxAttention> {
    return attentionCounts(store().map((detail) => faceOf(detail).waiting));
  },

  async taskSources(taskId: string): Promise<TaskSourceEmails> {
    await pause();
    const emails = store().flatMap((t) => t.messages
      .flatMap((m) => m.linked_tasks.filter((link) => link.task_id === taskId).map((link) => ({
        message_id: m.id,
        thread_id: t.id,
        inbox_id: t.inbox.id,
        channel: t.channel,
        meeting_title: t.meeting?.title ?? null,
        meeting_starts_at: t.meeting?.starts_at ?? null,
        subject: m.subject,
        from: m.from ? { name: m.from.name, address: m.from.address } : null,
        received_at: m.received_at,
        relation: link.relation,
        by: link.by,
        linked_at: m.received_at,
        linked_by: null,
      }))));
    return { link_count: emails.length, emails };
  },

  async listDomains(projectId: string): Promise<ClientEmailDomain[]> {
    await pause();
    return demoDomains.filter((d) => d.project_id === projectId).sort((a, b) => a.domain.localeCompare(b.domain));
  },

  async addDomain(projectId: string, input: string): Promise<ClientEmailDomain> {
    await pause();
    const valid = validateClientDomain(input);
    if (!valid.ok) throw new Error(valid.error);
    if (demoDomains.some((d) => d.project_id === projectId && d.domain === valid.domain)) throw new Error(`${valid.domain} is already on this project.`);
    const row = { id: clientUuid(), domain: valid.domain, project_id: projectId, created_at: new Date().toISOString() };
    demoDomains = [...demoDomains, row];
    return row;
  },

  async removeDomain(projectId: string, domainId: string): Promise<void> {
    await pause();
    demoDomains = demoDomains.filter((d) => !(d.id === domainId && d.project_id === projectId));
  },

  async listSenders(projectId: string): Promise<ClientSenderAddressList> {
    await pause();
    return {
      addresses: mergeClientSenders(
        DEMO_CONTACT_ADDRESSES.filter((row) => row.project_id === projectId),
        demoSenders.filter((row) => row.project_id === projectId),
        true,
      ),
    };
  },

  async addSender(projectId: string, input: string): Promise<ClientSenderAddress> {
    await pause();
    const valid = validateClientSenderAddress(input);
    if (!valid.ok) throw new Error(valid.error);
    if (DEMO_TEAM_EMAILS.has(valid.address)) throw new Error(`${valid.address} is one of your own addresses, not a client's.`);
    if (demoSenders.some((row) => row.project_id === projectId && row.address === valid.address)) throw new Error(`${valid.address} is already on this project.`);
    if (DEMO_CONTACT_ADDRESSES.some((row) => row.project_id === projectId && row.address === valid.address)) {
      throw new Error(`${valid.address} belongs to a contact on this project, so it already routes here.`);
    }
    const row = { id: clientUuid(), address: valid.address, project_id: projectId, created_at: new Date().toISOString() };
    demoSenders = [...demoSenders, row];
    return { address: row.address, source: 'manual', id: row.id, contact_id: null, contact_name: null, created_at: row.created_at };
  },

  async removeSender(projectId: string, senderId: string): Promise<void> {
    await pause();
    demoSenders = demoSenders.filter((row) => !(row.id === senderId && row.project_id === projectId));
  },
};

// -- Settings ----------------------------------------------------------------

let relay = 'relay.example.com';

/** An inbox's handlers and defaults in demo mode: its one handler as the primary, no defaults. */
function demoHandlers(primary: string | null, extra: InboxSettingsInput['handlers'] = []) {
  return {
    handlers: [
      ...(primary ? [{ member_id: primary, group_id: null, is_primary: true }] : []),
      ...(extra ?? []).filter((h) => h.group_id || h.member_id !== primary).map((h) => ({ member_id: h.member_id ?? null, group_id: h.group_id ?? null, is_primary: false })),
    ],
    default_assignee_member_id: null,
    default_assignee_group_id: null,
    default_project_id: null,
    decision_member_id: null,
    decision_group_id: null,
  };
}

let settings: InboxSettings[] = [
  {
    id: INBOX_SCOUT.id, name: 'Scout', address: INBOX_SCOUT.address, routing_local_part: 'scout', routing_domain: relay,
    routing_address: `scout@${relay}`, handler_member_id: SCOUT.id, enabled: true, retention_days: 90, max_attachment_mb: 25,
    agent_readable_types: ['image', 'pdf', 'text'], summary_interval_minutes: 30, filter_auto_mail: true, aliases: [], triage_mode: 'legacy', auto_apply: false, verification_code: 'VM-7K2Q',
    verified_at: hoursAgo(240), last_received_at: hoursAgo(0.6), last_error: null, last_error_at: null,
    access_member_ids: [SCOUT.id, SARAH.id], message_count: 9, address_count: 0, created_at: hoursAgo(300), owner_member_id: null,
    ...demoHandlers(SCOUT.id),
  },
  {
    id: INBOX_BILLING.id, name: 'Billing', address: INBOX_BILLING.address, routing_local_part: 'billing', routing_domain: relay,
    routing_address: `billing@${relay}`, handler_member_id: ATLAS.id, enabled: true, retention_days: 180, max_attachment_mb: 10,
    agent_readable_types: ['pdf'], summary_interval_minutes: 60, filter_auto_mail: true, aliases: [], triage_mode: 'legacy', auto_apply: false, verification_code: 'VM-3XPA',
    verified_at: null, last_received_at: hoursAgo(9), last_error: 'Attachment invoice-scan.tiff was over the 10 MB limit and was not stored',
    last_error_at: hoursAgo(9), access_member_ids: [ATLAS.id], message_count: 1, address_count: 0, created_at: hoursAgo(20), owner_member_id: null,
    ...demoHandlers(ATLAS.id),
  },
];

/** Your own inboxes in demo mode, and the workspace switch. */
let mine: InboxSettings[] = [];
let ownersReadPersonal = false;

/**
 * Make it personal as the demo's Owner sees it: who reads each shared inbox
 * (by name and as handlers) and whose it can become. An inbox handled by a
 * group is not offered here (the demo keeps no group members).
 */
function withMakePersonal(inbox: InboxSettings): InboxSettings {
  if (inbox.handlers.some((handler) => handler.group_id)) return inbox;
  const ids = [...new Set([...inbox.access_member_ids, ...inbox.handlers.map((handler) => handler.member_id).filter((id): id is string => !!id)])];
  const readers = ids.flatMap((id) => {
    const member = demoTeam.find((m) => m.id === id);
    return member ? [{ member_id: member.id, name: member.name, is_agent: member.role === 'agent', works_for: member.delegate_of ?? null, group: null }] : [];
  });
  return { ...inbox, make_personal: makePersonalState(readers, SARAH.id) };
}

function applyInput(base: InboxSettings, input: InboxSettingsInput): InboxSettings {
  const local = input.routing_local_part || input.address.split('@')[0].replace(/[^a-z0-9._-]/g, '');
  const domain = input.routing_domain || relay;
  const moved = local !== base.routing_local_part || domain !== base.routing_domain;
  const access = [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])];
  const { handlers, ...rest } = input;
  const kept = demoHandlers(input.handler_member_id, handlers ?? base.handlers.filter((h) => !h.is_primary).map((h) => ({ member_id: h.member_id ?? undefined, group_id: h.group_id ?? undefined })));
  const pick = <K extends keyof InboxSettings>(key: K) => (rest[key as keyof typeof rest] !== undefined ? rest[key as keyof typeof rest] : base[key]) as InboxSettings[K];
  return {
    ...base,
    ...rest,
    handlers: kept.handlers,
    default_assignee_member_id: pick('default_assignee_member_id'),
    default_assignee_group_id: pick('default_assignee_group_id'),
    default_project_id: pick('default_project_id'),
    decision_member_id: pick('decision_member_id'),
    decision_group_id: pick('decision_group_id'),
    auto_apply: pick('auto_apply'),
    routing_local_part: local,
    routing_domain: domain,
    routing_address: `${local}@${domain}`,
    verified_at: moved ? null : base.verified_at,
    access_member_ids: access,
  };
}

/** The demo's members of a shared inbox: its readers and handlers, by the names the demo knows. */
const DEMO_NAMES = new Map<string, { name: string; agent: boolean }>([
  [SARAH.id, { name: SARAH.name, agent: false }], [ATLAS.id, { name: ATLAS.name, agent: true }], [SCOUT.id, { name: SCOUT.name, agent: true }],
]);

function demoMembers(inbox: InboxSettings): InboxMember[] {
  const handlers = new Set([inbox.handler_member_id, ...inbox.handlers.map((h) => h.member_id)].filter((id): id is string => !!id));
  return [...new Set([...inbox.access_member_ids, ...handlers])].map((id): InboxMember => ({
    kind: 'person', id, name: DEMO_NAMES.get(id)?.name ?? 'Teammate', role: handlers.has(id) ? 'handler' : 'member',
    ...(DEMO_NAMES.get(id)?.agent ? { is_agent: true } : {}), ...(inbox.handler_member_id === id ? { is_primary: true } : {}),
  })).sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'handler' ? -1 : 1));
}

export const demoInboxSettings = {
  async members(inboxId: string): Promise<InboxMemberList> {
    await pause();
    const inbox = settings.find((s) => s.id === inboxId);
    if (!inbox) throw new Error('Inbox not found');
    return { inbox_id: inboxId, members: demoMembers(inbox) };
  },
  async setMember(inboxId: string, input: { member_id?: string; group_id?: string; role?: 'member' | 'handler' }): Promise<InboxMemberList> {
    await pause();
    const inbox = settings.find((s) => s.id === inboxId);
    if (!inbox) throw new Error('Inbox not found');
    if (!input.member_id) throw new Error('Groups are not in the demo workspace.');
    const id = input.member_id;
    const others = inbox.handlers.filter((h) => h.member_id !== id);
    const updated: InboxSettings = {
      ...inbox,
      access_member_ids: [...new Set([...inbox.access_member_ids, id])],
      handlers: input.role === 'handler' ? [...others, { member_id: id, group_id: null, is_primary: false }] : others,
      handler_member_id: input.role !== 'handler' && inbox.handler_member_id === id ? null : inbox.handler_member_id,
    };
    settings = settings.map((s) => (s.id === inboxId ? updated : s));
    return { inbox_id: inboxId, members: demoMembers(updated) };
  },
  async removeMember(inboxId: string, memberId: string): Promise<InboxMemberList> {
    await pause();
    const inbox = settings.find((s) => s.id === inboxId);
    if (!inbox) throw new Error('Inbox not found');
    const updated: InboxSettings = {
      ...inbox,
      access_member_ids: inbox.access_member_ids.filter((id) => id !== memberId),
      handlers: inbox.handlers.filter((h) => h.member_id !== memberId),
      handler_member_id: inbox.handler_member_id === memberId ? null : inbox.handler_member_id,
    };
    settings = settings.map((s) => (s.id === inboxId ? updated : s));
    return { inbox_id: inboxId, members: demoMembers(updated) };
  },
  async memberships(): Promise<InboxMembershipList> {
    await pause();
    // The demo signs in as an Owner who is in the first shared inbox.
    return {
      inboxes: settings.slice(0, 1).map((inbox) => ({
        id: inbox.id, name: inbox.name, address: inbox.address, enabled: inbox.enabled, role: 'member' as const,
        members: demoMembers(inbox), last_received_at: inbox.last_received_at,
      })),
    };
  },
  async list(): Promise<InboxSettingsList> {
    await pause();
    const inboxes = settings.map((inbox) => withMakePersonal({ ...inbox, address_count: demoYourAddresses.filter((row) => row.inbox_id === inbox.id).length }));
    return structuredClone({ relay_domain: relay, inboxes });
  },
  async create(input: InboxSettingsInput): Promise<InboxSettings> {
    await pause();
    if (settings.some((s) => s.address === input.address.toLowerCase())) throw new Error('An inbox already uses that address.');
    const blank: InboxSettings = {
      ...settings[0], id: clientUuid(), routing_local_part: '', routing_domain: '', verified_at: null,
      verification_code: `VM-${Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'Q').padEnd(4, 'Q')}`,
      last_received_at: null, last_error: null, last_error_at: null, message_count: 0, created_at: new Date().toISOString(),
    };
    const created = applyInput(blank, input);
    settings = [...settings, created];
    return structuredClone(created);
  },
  async update(inboxId: string, input: InboxSettingsInput): Promise<InboxSettings> {
    await pause();
    const base = settings.find((s) => s.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    const updated = applyInput(base, input);
    settings = settings.map((s) => (s.id === inboxId ? updated : s));
    return structuredClone(updated);
  },
  async setRelay(domain: string): Promise<{ relay_domain: string }> {
    await pause();
    relay = domain.trim().toLowerCase();
    return { relay_domain: relay };
  },
  /** A shared inbox becomes someone's personal inbox: the demo Owner's lands in Your inbox; anyone else's leaves the list. */
  async makePersonal(inboxId: string, personId: string): Promise<PersonalInboxHealth> {
    await pause();
    const base = settings.find((inbox) => inbox.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    const losing = withMakePersonal(base).make_personal?.losing ?? [];
    if (losing.length) throw new Error('Someone else reads it and would lose access. Take them out first.');
    settings = settings.filter((inbox) => inbox.id !== inboxId);
    const made: InboxSettings = {
      ...base, owner_member_id: personId, access_member_ids: base.access_member_ids.filter((id) => id !== personId),
      ...demoHandlers(base.handler_member_id === personId ? null : base.handler_member_id),
      handler_member_id: base.handler_member_id === personId ? null : base.handler_member_id,
    };
    if (personId === SARAH.id) mine = [...mine, made];
    const owner = demoTeam.find((m) => m.id === personId);
    const { id, name, address, enabled, verified_at, last_received_at, last_error, last_error_at, message_count, created_at } = made;
    return { id, name, address, owner: owner ? { id: owner.id, name: owner.name } : null, enabled, verified_at, last_received_at, last_error, last_error_at, message_count, created_at };
  },
  // Personal inboxes: the demo signs in as an Owner with no personal inbox
  // yet; one connected here lasts until a reload.
  async switchPersonal(inboxId: string, enabled: boolean): Promise<PersonalInboxHealth> {
    await pause();
    const base = mine.find((inbox) => inbox.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    mine = mine.map((inbox) => (inbox.id === inboxId ? { ...inbox, enabled } : inbox));
    const { id, name, address, verified_at, last_received_at, last_error, last_error_at, message_count, created_at } = base;
    return { id, name, address, owner: null, enabled, verified_at, last_received_at, last_error, last_error_at, message_count, created_at };
  },
  async setPersonalPolicy(ownersRead: boolean): Promise<{ owners_read_personal: boolean }> {
    await pause();
    ownersReadPersonal = ownersRead;
    return { owners_read_personal: ownersRead };
  },
  async myInboxes(): Promise<MyInboxList> {
    await pause();
    return structuredClone({ relay_domain: relay, inboxes: mine, owners_read_personal: ownersReadPersonal });
  },
  async createMine(input: MyInboxInput): Promise<InboxSettings> {
    await pause();
    const local = input.address.split('@')[0].replace(/[^a-z0-9._-]/g, '') || 'inbox';
    const created: InboxSettings = {
      ...settings[0], id: clientUuid(), name: 'You', address: input.address.toLowerCase(), routing_local_part: local, routing_domain: relay,
      routing_address: `${local}@${relay}`, handler_member_id: input.handler_member_id, enabled: input.enabled, aliases: [], verified_at: null,
      verification_code: 'VM-DEMO', last_received_at: null, last_error: null, last_error_at: null, message_count: 0, address_count: 0,
      access_member_ids: [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])],
      created_at: new Date().toISOString(), owner_member_id: 'demo-you', triage_mode: 'plans', auto_apply: input.auto_apply ?? false, ...demoHandlers(input.handler_member_id),
    };
    mine = [...mine, created];
    return structuredClone(created);
  },
  async updateMine(inboxId: string, input: MyInboxInput): Promise<InboxSettings> {
    await pause();
    const base = mine.find((inbox) => inbox.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    const updated: InboxSettings = {
      ...base, address: input.address.toLowerCase(), handler_member_id: input.handler_member_id, enabled: input.enabled,
      auto_apply: input.auto_apply ?? base.auto_apply,
      handlers: demoHandlers(input.handler_member_id).handlers,
      access_member_ids: [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])],
    };
    mine = mine.map((inbox) => (inbox.id === inboxId ? updated : inbox));
    return structuredClone(updated);
  },
  async removeMine(inboxId: string): Promise<void> {
    await pause();
    mine = mine.filter((inbox) => inbox.id !== inboxId);
  },
  async mx(domain: string): Promise<MxStatus> {
    await pause();
    return domain.endsWith('example.com')
      ? { domain, found: true, records: [{ exchange: 'inbound-smtp.us-east-1.amazonaws.com', priority: 10 }], error: null }
      : { domain, found: false, records: [], error: null };
  },

  // Your addresses: the project rows above plus addresses with no project
  // (some keep the relay address a project once gave them), your domains and
  // addresses that are not yours.
  async yourAddresses({ review = false }: { review?: boolean } = {}): Promise<YourAddressList> {
    await pause();
    return structuredClone({
      addresses: demoYourAddresses,
      domains: demoOwnDomains,
      inboxes: settings.map(({ id, name, routing_address, enabled, handler_member_id }) => ({ id, name, routing_address, enabled, handler_member_id })),
      unlisted: review ? demoUnlistedByDomain() : [],
      relay_domain: relay,
    });
  },
  async addYourAddress(input: YourAddressInput): Promise<YourAddress> {
    await pause();
    const address = normalizeAddress(input.address);
    if (!address) throw new Error('Enter the address in full, such as hello@yourdomain.com.');
    if (demoYourAddresses.some((row) => row.address === address)) throw new Error(`${address} is already one of your addresses.`);
    if (settings.some((inbox) => inbox.address === address || inbox.routing_address === address)) throw new Error(`${address} is an inbox's own address.`);
    const inbox = input.inbox_id ? settings.find((row) => row.id === input.inbox_id) : primaryInbox();
    if (!inbox) throw new Error(input.inbox_id ? 'Choose the inbox this address delivers to.' : 'Set up an inbox first.');
    demoIgnored.delete(address);
    const row: YourAddress = {
      id: clientUuid(), address, owner_member_id: input.owner_member_id, routing_address: null,
      inbox_id: inbox.id, enabled: true, last_received_at: null,
    };
    demoYourAddresses = [...demoYourAddresses, row];
    return structuredClone(row);
  },
  async updateYourAddress(addressId: string, input: YourAddressPatchInput): Promise<YourAddress> {
    await pause();
    const current = demoYourAddresses.find((row) => row.id === addressId);
    if (!current) throw new Error('Address not found');
    if (input.inbox_id && !settings.some((inbox) => inbox.id === input.inbox_id)) throw new Error('Choose the inbox this address delivers to.');
    const next: YourAddress = { ...current, ...input };
    demoYourAddresses = demoYourAddresses.map((row) => (row.id === addressId ? next : row));
    return structuredClone(next);
  },
  async removeYourAddress(addressId: string): Promise<void> {
    await pause();
    const removed = demoYourAddresses.find((row) => row.id === addressId);
    if (!removed) throw new Error('Address not found');
    demoYourAddresses = demoYourAddresses.filter((row) => row.id !== addressId);
    demoIgnored.add(removed.address);
  },
  async ignoreAddress(input: string): Promise<void> {
    await pause();
    const address = normalizeAddress(input);
    if (!address) throw new Error('Enter the address in full.');
    demoIgnored.add(address);
  },
  async addOwnDomain(input: string): Promise<OwnDomain> {
    await pause();
    const domain = input.trim().toLowerCase().replace(/^@/, '');
    if (!DOMAIN_PATTERN.test(domain)) throw new Error('Enter a domain such as yourdomain.com.');
    if (!validateClientDomain(domain).ok) throw new Error('A public email domain (like gmail.com) cannot be yours.');
    if (demoDomains.some((row) => row.domain === domain)) throw new Error(`${domain} is a client's domain on a project.`);
    if (demoOwnDomains.some((row) => row.domain === domain)) throw new Error(`${domain} is already one of your domains.`);
    const row: OwnDomain = { id: clientUuid(), domain, created_at: new Date().toISOString() };
    demoOwnDomains = [...demoOwnDomains, row].sort((a, b) => a.domain.localeCompare(b.domain));
    return structuredClone(row);
  },
  async removeOwnDomain(domainId: string): Promise<void> {
    await pause();
    if (!demoOwnDomains.some((row) => row.id === domainId)) throw new Error('Domain not found');
    demoOwnDomains = demoOwnDomains.filter((row) => row.id !== domainId);
  },
};

const DOMAIN_PATTERN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

let demoYourAddresses: YourAddress[] = [
  {
    id: '9b9b9b9b-0101-4000-8000-000000000001', address: 'sarah@example.com', owner_member_id: SARAH.id,
    routing_address: null, inbox_id: INBOX_SCOUT.id, enabled: true, last_received_at: hoursAgo(5),
  },
  {
    id: '9b9b9b9b-0001-4000-8000-000000000001', address: 'studio@example.com', owner_member_id: null,
    routing_address: null, inbox_id: INBOX_SCOUT.id, enabled: true, last_received_at: hoursAgo(2),
  },
];
let demoOwnDomains: OwnDomain[] = [];
const demoIgnored = new Set<string>();
const demoUnlisted: UnlistedAddress[] = [
  { address: 'hello@example.com', messages: 3, last_seen: hoursAgo(26), inbox_id: INBOX_SCOUT.id },
  { address: 'info@example.com', messages: 2, last_seen: hoursAgo(50), inbox_id: INBOX_SCOUT.id },
  { address: 'accounts@example.com', messages: 2, last_seen: hoursAgo(70), inbox_id: INBOX_BILLING.id },
  { address: 'careers@example.com', messages: 1, last_seen: hoursAgo(120), inbox_id: INBOX_SCOUT.id },
  // Never suggested: a public mail domain is nobody's, as on the server.
  { address: 'someone@gmail.com', messages: 1, last_seen: hoursAgo(30), inbox_id: INBOX_SCOUT.id },
];

/**
 * Unlisted addresses as the server's review returns them, by domain: not
 * listed or dismissed, and never on a domain of yours, a client's or a
 * public mail service's. Each names the inbox its latest mail arrived at.
 */
function demoUnlistedByDomain(): UnlistedDomain[] {
  const listed = new Set(demoYourAddresses.map((row) => row.address));
  const notOurs = new Set([relay, ...demoOwnDomains.map((row) => row.domain), ...demoDomains.map((row) => row.domain)]);
  const byDomain = new Map<string, UnlistedAddress[]>();
  for (const row of demoUnlisted) {
    const domain = row.address.split('@')[1] ?? '';
    if (listed.has(row.address) || demoIgnored.has(row.address) || notOurs.has(domain) || isPublicEmailDomain(domain)) continue;
    byDomain.set(domain, [...(byDomain.get(domain) ?? []), row]);
  }
  return [...byDomain.entries()]
    .map(([domain, addresses]) => ({ domain, addresses: [...addresses].sort((a, b) => b.last_seen.localeCompare(a.last_seen)) }))
    .sort((a, b) => b.addresses.length - a.addresses.length);
}

function primaryInbox(): InboxSettings | null {
  return settings.find((inbox) => inbox.enabled) ?? settings[0] ?? null;
}

/** The demo's email standing: its own, else read from its check level. */
function messageStanding(m: InboxMessage): SenderStanding {
  return m.trust.standing ?? (m.trust.level === 'trusted' ? 'verified' : 'unverified');
}
