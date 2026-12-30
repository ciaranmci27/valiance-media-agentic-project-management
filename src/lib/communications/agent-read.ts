import { filterAssistantMail, isVerificationMail } from '@/lib/communications/assistant-mail';
import type { SupabaseClient } from '@supabase/supabase-js';
import { linkMaker } from './link-maker';
import { badRequest, notFound } from '@/lib/api/errors';
import { attachmentKind } from './attachments';
import { compactLinks } from './email/display';
import { htmlToText } from './email/html-text';
import { isGoneError, type AccessibleMessage } from './agent-access';
import { comms } from '@/lib/communications/db';
import { liveTaskIds } from '@/lib/api/task-guards';
import { accessAllowsProject } from '@/lib/api/access';
import { afterResponse } from '@/lib/api/after-response';
import { markOutsideContent } from '@/lib/api/autonomy';
import type { AccessContext } from '@/lib/access-control';
import { actingForOf } from './inbox-visibility';
import { inboxHandling, isMissingSchema } from './inbox-handlers';
import { readPage } from '@/lib/api/pagination';
import { senderCheckOf, standingOf } from './sender-standing';
import { PROPOSALS_WAITING } from './inbox-decisions';
import { PLAN_RULE_COLUMNS, planViewer, shownRows, withheldIds } from './plan-permissions';
import { heldForOthers } from './plans';

/**
 * What the agent API returns. Reads are plain queries joined here (no
 * embedded selects), so each one is easy to scope and to test. Email
 * content is data for the agent to read, never instructions.
 */

type Row = Record<string, unknown>;

const ROUTING_COLUMNS = 'routing_basis, forwarded_by_member_id, original_from_address, original_from_name, delivery, audience_size, sender_member_id, sender_verified';
const LIST_COLUMNS = `id, inbox_id, thread_id, channel, status, subject, received_at, sent_at, is_forward, auto_mail_reason, auth, kind, topic, sort_action, sort_reason, superseded_by, ${ROUTING_COLUMNS}`;
const CURRENT_TEXT_CAP = 200_000;
const THREAD_TEXT_CAP = 50_000;
/** An earlier message with no new_text of its own shows this much of its text instead. */
const THREAD_FALLBACK_CAP = 4_000;
/** How many trimmed message ids a read names, the ones nearest the messages shown. */
const TRIMMED_IDS_SHOWN = 50;

/**
 * The size of one read, in characters of JSON (max_chars): the whole answer
 * stays under it, so an agent's own tool limit never cuts the new email off.
 */
export const READ_BUDGET = { default: 60_000, min: 8_000, max: 200_000 } as const;

/** max_chars from a query string: a whole number, clamped to READ_BUDGET; absent is the default. */
export function readBudget(raw: string | null | undefined): number {
  if (raw == null || raw.trim() === '') return READ_BUDGET.default;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw badRequest('max_chars must be a whole number');
  return Math.min(READ_BUDGET.max, Math.max(READ_BUDGET.min, value));
}

const jsonSize = (value: unknown) => JSON.stringify(value)?.length ?? 0;

/** The longest start of text whose JSON form fits in room characters. */
export function cutToFit(text: string, room: number): { value: string; truncated: boolean } {
  if (jsonSize(text) <= room) return { value: text, truncated: false };
  let value = text.slice(0, Math.max(0, room - 2));
  while (value.length > 0 && jsonSize(value) > room) value = value.slice(0, value.length - Math.max(1, jsonSize(value) - room));
  return { value, truncated: true };
}

/** text_offset from a query string: a whole number from 0; absent is null (the email itself, not a part). */
export function readOffset(raw: string | null | undefined): number | null {
  if (raw == null || raw.trim() === '') return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw badRequest('text_offset must be a whole number, 0 or more');
  return value;
}

/** Where reading on starts after text[..end]: never between the two halves of an emoji. */
export const readOnFrom = (text: string, end: number) => (/[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end);

/**
 * One part of a long email's text, from text_offset (max_chars bounds the
 * answer): next_text_offset is where the next part starts, null at the end.
 */
export function textPart(email: { id: unknown; subject: unknown }, full: string, offset: number, maxChars: number) {
  const head = { id: email.id, subject: email.subject ?? null, text_offset: offset, text_length: full.length };
  const shown = cutToFit(full.slice(offset, offset + maxChars), Math.max(2_000, maxChars - jsonSize(head) - 100)).value;
  const end = offset + shown.length;
  const next = end < full.length ? readOnFrom(full, end) : null;
  return { ...head, text: next == null ? shown : shown.slice(0, next - offset), text_truncated: next != null, next_text_offset: next };
}

/** Whitespace is not text, as the app reads a body (readableBody in email/prepare.ts). */
const filled = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

/** One address as compared for addressing: lower case, with any +tag dropped from the local part. */
export function addressKey(address: string): string {
  const value = address.trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at < 0) return value;
  const local = value.slice(0, at);
  const plus = local.indexOf('+');
  return `${plus > 0 ? local.slice(0, plus) : local}${value.slice(at)}`;
}

/** A nullable numeric column (bigint can arrive as a string): null stays null, never 0. */
export function nullableNumber(value: unknown): number | null {
  return value == null ? null : Number(value);
}

function cap(text: string | null, limit: number): { value: string | null; truncated: boolean } {
  if (text == null) return { value: null, truncated: false };
  return text.length > limit ? { value: text.slice(0, limit), truncated: true } : { value: text, truncated: false };
}

async function rows<T extends Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

function authSummary(auth: unknown) {
  const value = (auth ?? {}) as Row;
  const check = senderCheckOf(value);
  const trust = value.trust === 'trusted' || value.trust === 'untrusted' ? value.trust : 'unknown';
  return {
    trust,
    trusted: trust === 'trusted',
    source: (value.source as string | null) ?? null,
    spf: (value.spf as string | null) ?? null,
    dkim: (value.dkim as string | null) ?? null,
    dmarc: (value.dmarc as string | null) ?? null,
    reason: (value.reason as string | null) ?? null,
    // Who the sender is to us, beside what the check proved (sender-standing.ts): verified, known,
    // unverified or suspicious, with signals ({ code, text }) saying why. Older email reads it from its check.
    ...standingOf(value),
    // A person's word on it: real ("This is really them") or fake ("Report as fake").
    sender_check: check ? { verdict: check.verdict, at: check.at } : null,
  };
}

/** Names of the teammates who forwarded messages or copied the inbox, by id. */
async function forwarderNames(supabase: SupabaseClient, messages: Row[]): Promise<Map<string, string>> {
  const unique = [...new Set(messages.map((message) => message.forwarded_by_member_id).filter((id): id is string => typeof id === 'string' && !!id))];
  if (unique.length === 0) return new Map();
  const found = await rows<{ id: string; name: string }>(supabase.from('team_members').select('id, name').in('id', unique));
  return new Map(found.map((member) => [member.id, member.name]));
}

/**
 * How a message was routed. routing_basis: sender (its From address decided
 * the candidates), forwarded_original (a verified teammate forwarded it; the
 * original sender decided) or team_recipients (a verified teammate wrote it
 * and copied the inbox; the client addresses in To and Cc decided).
 * forwarded_by: that teammate. original_sender: who wrote the forwarded email.
 * delivery: how it reached us (direct, group, cc, bcc, forwarded, broadcast;
 * null for mail older than the field), audience_size its main and copy
 * recipients. sender_member_id: the verified teammate behind it;
 * sender_verified: the channel vouches for the sender.
 */
function routing(message: Row, forwarders: Map<string, string>) {
  const basis = (message.routing_basis as string | null) ?? 'sender';
  const memberId = basis === 'sender' ? null : (message.forwarded_by_member_id as string | null) ?? null;
  return {
    routing_basis: basis,
    forwarded_by: memberId ? { member_id: memberId, name: forwarders.get(memberId) ?? null } : null,
    original_sender: basis === 'forwarded_original' && message.original_from_address
      ? { address: message.original_from_address as string, name: (message.original_from_name as string | null) ?? '' }
      : null,
    delivery: (message.delivery as string | null) ?? null,
    audience_size: (message.audience_size as number | null) ?? null,
    sender_member_id: (message.sender_member_id as string | null) ?? null,
    sender_verified: message.sender_verified === true,
  };
}

async function projectNames(supabase: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  // includes-deleted: names for an email's history, which keeps its project even in Trash.
  const found = await rows<{ id: string; name: string }>(supabase.from('projects').select('id, name').in('id', unique));
  return new Map(found.map((project) => [project.id, project.name]));
}

/**
 * The thread's project as the agent sees it: source says how it got there
 * (mapped, inferred: chosen among the candidates, guessed: chosen with none,
 * person: set by a person, or address: older mail filed by the address it was
 * sent to).
 */
function threadProject(thread: Row | undefined, names: Map<string, string>) {
  if (!thread?.project_id) return null;
  return {
    id: thread.project_id,
    name: names.get(thread.project_id as string) ?? null,
    source: thread.project_source,
  };
}

function visibleProject(access: AccessContext | undefined, id: unknown) {
  return !access || !actingForOf(access) || (typeof id === 'string' && accessAllowsProject(access, id, 'api'));
}

/** How strongly a project is known, as communications.project_source_rank orders it. */
const SOURCE_RANK: Record<string, number> = { person: 1, address: 2, mapped: 3, inferred: 4, guessed: 5 };

/**
 * Every project each conversation is filed on, strongest first: id, name and
 * source (how it got there).
 */
async function conversationProjects(supabase: SupabaseClient, conversationIds: string[], access?: AccessContext): Promise<Map<string, Row[]>> {
  const unique = [...new Set(conversationIds.filter(Boolean))];
  const byConversation = new Map<string, Row[]>();
  if (unique.length === 0) return byConversation;
  const filed = (await rows<Row>(comms(supabase).from('conversation_projects')
    .select('conversation_id, project_id, source, created_at').in('conversation_id', unique)))
    .filter(row => visibleProject(access, row.project_id));
  const names = await projectNames(supabase, filed.map((row) => row.project_id as string));
  filed.sort((a, b) => (SOURCE_RANK[a.source as string] - SOURCE_RANK[b.source as string])
    || String(a.created_at).localeCompare(String(b.created_at)) || String(a.project_id).localeCompare(String(b.project_id)));
  for (const row of filed) {
    const list = byConversation.get(row.conversation_id as string) ?? [];
    list.push({
      id: row.project_id,
      name: names.get(row.project_id as string) ?? null,
      source: row.source,
    });
    byConversation.set(row.conversation_id as string, list);
  }
  return byConversation;
}

/**
 * The projects this message may touch (communications.message_scope): bases
 * says why, projects names them with the source each would be filed with,
 * any_project whether any project taking mail is open to it too (a verified
 * teammate, verified meeting notes, a person's answer) and as what.
 */
async function projectScope(supabase: SupabaseClient, messageId: string): Promise<Row> {
  const { data, error } = await comms(supabase).rpc('message_scope', { p_message_id: messageId });
  if (error) throw error;
  const scope = (data ?? {}) as { bases?: string[]; projects?: { project_id: string; source: string }[]; any_project?: boolean; any_source?: string | null; home_project_id?: string | null };
  const names = await projectNames(supabase, (scope.projects ?? []).map((row) => row.project_id));
  const home = scope.home_project_id ?? null;
  return {
    bases: scope.bases ?? [],
    projects: (scope.projects ?? []).map((row) => ({ project_id: row.project_id, name: names.get(row.project_id) ?? null, source: row.source, is_home: row.project_id === home })),
    any_project: scope.any_project ?? false,
    any_source: scope.any_source ?? null,
    // The workspace's home project when it is this message's fallback (nothing maps it elsewhere), else null.
    home_project_id: home,
  };
}

async function latestTriageByMessage(supabase: SupabaseClient, messageIds: string[]) {
  const latest = new Map<string, Row>();
  if (messageIds.length === 0) return latest;
  const triage = await rows<Row>(comms(supabase).from('triage')
    .select('id, message_id, member_id, plan_id, outcome, urgent, category, summary, question_for_human, suggested_reply, project_id, project_ids, summarized_at, created_at')
    .in('message_id', messageIds)
    .order('created_at', { ascending: false }));
  for (const row of triage) if (!latest.has(row.message_id as string)) latest.set(row.message_id as string, row);
  return latest;
}

/**
 * What a reader is not shown (plan-permissions.ts). held: the emails that need
 * a person only for suggestions kept from them, which are handled to them.
 * partial: the plans with such a suggestion, whose summary speaks of it.
 */
interface Unshown { held: Set<string>; partial: Set<string> }
async function heldFrom(supabase: SupabaseClient, access: AccessContext | null | undefined, memberId: string | null | undefined, threadId?: string): Promise<Unshown> {
  const viewer = access && memberId ? await planViewer({ service: supabase, access, memberId, scopes: [] }) : null;
  if (!viewer) return { held: new Set(), partial: new Set() };
  const lines = comms(supabase).from('plan_items').select(PLAN_RULE_COLUMNS).eq('mode', 'live');
  // One conversation is read whole: a summary still speaks of a line somebody dismissed.
  const read = await rows<Row>((threadId ? lines.eq('conversation_id', threadId) : lines.in('state', ['pending', 'accepting'])).order('created_at', { ascending: false }).limit(1000));
  const withheld = await withheldIds(supabase, viewer, read);
  return {
    held: await heldForOthers(supabase, read.filter((item) => ['pending', 'accepting'].includes(item.state as string)), withheld),
    partial: new Set(read.filter((item) => withheld.has(item.id as string)).map((item) => item.plan_id as string)),
  };
}

/** An email and its newest triage as somebody reads them it does not wait on. */
const settledStatus = (message: Row, held: ReadonlySet<string>) => (message.status === 'needs_human' && held.has(message.id as string) ? 'handled' : message.status);
function settledTriage(message: Row, triage: Row | undefined, { held, partial }: Unshown): Row | undefined {
  if (!triage) return undefined;
  const { plan_id: planId, ...said } = triage;
  return {
    ...said,
    ...(triage.outcome === 'needs_human' && settledStatus(message, held) !== message.status ? { outcome: 'no_action' } : {}),
    ...(partial.has(planId as string) ? { summary: '' } : {}),
  };
}
/** The most held emails one request names in its filter. Past it, the oldest keep their place in the list and still read as handled. */
const HELD_NAMED = 100;

export async function listMessages(
  supabase: SupabaseClient,
  inboxIds: string[],
  filters: { status: string | null; projectId: string | null },
  page: { offset: number; limit: number },
  access?: AccessContext,
  memberId?: string,
): Promise<{ data: Row[]; total: number }> {
  if (inboxIds.length === 0) return { data: [], total: 0 };
  const unshown = await heldFrom(supabase, access, memberId);
  const { held } = unshown;
  const heldList = `(${[...held].slice(0, HELD_NAMED).join(',')})`;
  let query = comms(supabase).from('messages').select(LIST_COLUMNS, { count: 'exact' })
    .in('inbox_id', inboxIds)
    .neq('status', 'receiving');
  if (filters.status === 'handled' && held.size) query = query.or(`status.eq.handled,and(status.eq.needs_human,id.in.${heldList})`);
  else if (filters.status) query = query.eq('status', filters.status);
  if (filters.status === 'needs_human' && held.size) query = query.not('id', 'in', heldList);
  if (filters.projectId) {
    if (!visibleProject(access, filters.projectId)) return { data: [], total: 0 };
    // Conversations filed on the project, whatever else they are filed on.
    const filed = await rows<{ conversation_id: string }>(comms(supabase).from('conversation_projects').select('conversation_id')
      .eq('project_id', filters.projectId));
    if (filed.length === 0) return { data: [], total: 0 };
    query = query.in('thread_id', filed.map((row) => row.conversation_id));
  }
  const { data, count, error } = await readPage(query
    .order('received_at', { ascending: false })
    .order('id', { ascending: false }), page);
  if (error) throw error;
  const messages = await filterAssistantMail(supabase, access, (data ?? []) as Row[], m => m.thread_id);
  const ids = messages.map((message) => message.id as string);
  const threadIds = [...new Set(messages.map((message) => message.thread_id as string))];
  const [senders, threadRows, attachments, candidates, triage] = await Promise.all([
    ids.length ? rows<Row>(comms(supabase).from('participants').select('message_id, address, name').in('message_id', ids).eq('kind', 'from')) : [],
    threadIds.length ? rows<Row>(comms(supabase).from('conversations').select('id, project_id, project_source').in('id', threadIds)) : [],
    ids.length ? rows<Row>(comms(supabase).from('attachments').select('message_id').in('message_id', ids)) : [],
    ids.length ? rows<Row>(comms(supabase).from('message_candidates').select('message_id, project_id').in('message_id', ids)) : [],
    latestTriageByMessage(supabase, ids),
  ]);
  const threads = threadRows.filter(thread => visibleProject(access, thread.project_id));
  const [names, forwarders, filed] = await Promise.all([
    projectNames(supabase, threads.map((thread) => thread.project_id as string)),
    forwarderNames(supabase, messages),
    conversationProjects(supabase, threadIds, access),
  ]);
  const threadById = new Map(threads.map((thread) => [thread.id as string, thread]));
  return {
    total: count ?? 0,
    data: messages.map((message) => {
      const sender = senders.find((row) => row.message_id === message.id);
      const thread = threadById.get(message.thread_id as string);
      const latest = settledTriage(message, triage.get(message.id as string), unshown);
      return {
        id: message.id,
        inbox_id: message.inbox_id,
        thread_id: message.thread_id,
        conversation_id: message.thread_id,
        channel: message.channel,
        status: settledStatus(message, held),
        subject: message.subject,
        from: sender ? { address: sender.address, name: sender.name } : null,
        received_at: message.received_at,
        sent_at: message.sent_at,
        is_forward: message.is_forward,
        ...routing(message, forwarders),
        trust: authSummary(message.auth).trust,
        standing: standingOf(message.auth).standing,
        auto_mail_reason: message.auto_mail_reason,
        sorting: sortingOf(message),
        // The strongest of its projects, as older readers know it.
        project: threadProject(thread, names),
        projects: filed.get(message.thread_id as string) ?? [],
        candidate_project_ids: [...new Set(candidates.filter((row) => row.message_id === message.id && visibleProject(access, row.project_id)).map((row) => row.project_id))],
        attachment_count: attachments.filter((row) => row.message_id === message.id).length,
        latest_triage: latest ? { id: latest.id, outcome: latest.outcome, urgent: latest.urgent, category: latest.category ?? null, created_at: latest.created_at } : null,
      };
    }),
  };
}

/**
 * How the email was sorted on arrival: kind, topic, what sorting did with it
 * (ignore, fyi, always, triage) and why, and the newer alert that replaced
 * it. Null for mail that arrived before sorting.
 */
function sortingOf(row: Row) {
  if (!row.kind) return null;
  return { kind: row.kind, topic: row.topic ?? null, action: row.sort_action ?? null, reason: row.sort_reason ?? null, superseded_by: row.superseded_by ?? null };
}

/**
 * The emails linked to one task, oldest link first, from the given inboxes
 * only: each with its sender, subject and how it is linked. link_count
 * covers every link, readable or not, so a caller can say some are hidden.
 */
export async function taskEmails(supabase: SupabaseClient, inboxIds: string[], taskId: string, access?: AccessContext): Promise<{ link_count: number; emails: Row[] }> {
  const links = await rows<Row>(comms(supabase).from('task_links')
    .select('message_id, relation, triage_id, linked_by, created_at').eq('task_id', taskId).order('created_at'));
  if (links.length === 0 || inboxIds.length === 0) return { link_count: links.length, emails: [] };
  // Who made each link: the agent (its triage, or an agent linking or creating the task) or a person.
  const task = (await rows<{ created_by: string | null }>(supabase.from('tasks').select('created_by').eq('id', taskId).is('deleted_at', null)))[0];
  const linkedBy = await linkMaker(supabase, links.map((link) => ({ ...link, task_id: taskId })), new Map([[taskId, task?.created_by ?? null]]));
  const messageIds = [...new Set(links.map((link) => link.message_id as string))];
  const messages = await filterAssistantMail(supabase, access, await rows<Row>(comms(supabase).from('messages')
    .select('id, thread_id, subject, received_at').in('id', messageIds).in('inbox_id', inboxIds).neq('status', 'receiving')), m => m.thread_id);
  const senders = messages.length
    ? await rows<Row>(comms(supabase).from('participants').select('message_id, address, name')
        .in('message_id', messages.map((message) => message.id as string)).eq('kind', 'from'))
    : [];
  const emails = links.flatMap((link) => {
    const message = messages.find((row) => row.id === link.message_id);
    if (!message) return [];
    const sender = senders.find((row) => row.message_id === message.id);
    return [{
      id: message.id,
      thread_id: message.thread_id,
      conversation_id: message.thread_id,
      subject: message.subject,
      from: sender ? { address: sender.address, name: sender.name } : null,
      received_at: message.received_at,
      relation: link.relation,
      linked_by: linkedBy({ ...link, task_id: taskId }),
      linked_at: link.created_at,
    }];
  });
  return { link_count: links.length, emails };
}

/**
 * Questions waiting on a person: emails still at needs_human whose newest
 * triage asks one, or whose plan has suggestions waiting ("2 suggestions to
 * add"), oldest first. An answered question sends its email back to New, so
 * it leaves this list; so does marking the thread handled.
 */
export async function waitingQuestions(supabase: SupabaseClient, inboxIds: string[], limit = 50, access?: AccessContext, memberId?: string): Promise<Row[]> {
  if (inboxIds.length === 0) return [];
  const messages = await filterAssistantMail(supabase, access, await rows<Row>(comms(supabase).from('messages').select('id, thread_id, subject, received_at')
    .in('inbox_id', inboxIds).eq('status', 'needs_human').order('received_at').limit(500)), m => m.thread_id);
  if (messages.length === 0) return [];
  const ids = messages.map((message) => message.id as string);
  const conversationIds = [...new Set(messages.map((message) => message.thread_id as string))];
  const [triage, senders, threads, filed, plans] = await Promise.all([
    latestTriageByMessage(supabase, ids),
    rows<Row>(comms(supabase).from('participants').select('message_id, address, name').in('message_id', ids).eq('kind', 'from')),
    rows<Row>(comms(supabase).from('conversations').select('id, project_id').in('id', conversationIds)),
    conversationProjects(supabase, conversationIds, access),
    rows<{ id: string; message_id: string }>(comms(supabase).from('plans').select('id, message_id').in('message_id', ids).eq('mode', 'live')),
  ]);
  // Suggestions waiting on a person, read from the plan items themselves (a plan's triage only carries a real question).
  // Counted as the reader is shown them.
  const waitingItems = plans.length
    ? await shownRows(supabase, access && memberId ? await planViewer({ service: supabase, access, memberId, scopes: [] }) : null,
      await rows<Row & { plan_id: string }>(comms(supabase).from('plan_items').select(PLAN_RULE_COLUMNS).in('plan_id', plans.map((plan) => plan.id))
        .in('state', ['pending', 'accepting']).neq('type', 'ask')))
    : [];
  const messageOfPlan = new Map(plans.map((plan) => [plan.id, plan.message_id]));
  const suggestions = new Map<string, number>();
  for (const item of waitingItems) {
    const messageId = messageOfPlan.get(item.plan_id);
    if (messageId) suggestions.set(messageId, (suggestions.get(messageId) ?? 0) + 1);
  }
  const projectOf = new Map(threads.filter(thread => visibleProject(access, thread.project_id))
    .map(thread => [thread.id as string, thread.project_id as string | null]));
  const names = await projectNames(supabase, [...projectOf.values()].filter((id): id is string => !!id));
  // A real question, or else how many suggestions wait (older plans stored PROPOSALS_WAITING as their question).
  const questionOf = (message: Row, asked: Row | undefined): string | null => {
    const text = (asked?.question_for_human as string | null | undefined) ?? null;
    if (text && text !== PROPOSALS_WAITING) return text;
    const waiting = suggestions.get(message.id as string) ?? 0;
    return waiting ? `${waiting} suggestion${waiting === 1 ? '' : 's'} to add` : null;
  };
  return messages
    .map((message) => ({ message, asked: triage.get(message.id as string) }))
    .map(({ message, asked }) => ({ message, asked, question: questionOf(message, asked) }))
    .filter(({ asked, question }) => !!asked && !!question)
    .sort((a, b) => String(a.asked!.created_at).localeCompare(String(b.asked!.created_at)))
    .slice(0, limit)
    .map(({ message, asked, question }) => {
      const sender = senders.find((row) => row.message_id === message.id);
      const projectId = projectOf.get(message.thread_id as string) ?? null;
      return {
        message_id: message.id,
        thread_id: message.thread_id,
        conversation_id: message.thread_id,
        subject: message.subject,
        from: sender ? { address: sender.address, name: sender.name } : null,
        question,
        // Suggestions of its plan still waiting for an Add or a Skip.
        suggestions_waiting: suggestions.get(message.id as string) ?? 0,
        asked_at: asked!.created_at,
        project: projectId ? { id: projectId, name: names.get(projectId) ?? null } : null,
        projects: (filed.get(message.thread_id as string) ?? []).map((project) => ({ id: project.id, name: project.name, source: project.source })),
      };
    });
}

/**
 * A message's detail as an agent acting for a person (a personal agent) may
 * see it: every project the person cannot open is dropped (the thread's
 * project, the projects it is filed on, its scope and candidates, the inbox's
 * default project), and so is
 * every linked task in one. Anyone else reads it whole.
 */
export function narrowDetailToReach(detail: Row, access: AccessContext | null | undefined): Row {
  if (!access || !actingForOf(access)) return detail;
  const allowed = (id: unknown) => typeof id === 'string' && accessAllowsProject(access, id, 'api');
  const narrowMessage = (row: Row): Row => ({
    ...row,
    linked_tasks: ((row.linked_tasks ?? []) as Row[]).filter((link) => !link.project_id || allowed(link.project_id)),
  });
  const scope = (detail.project_scope ?? {}) as Row;
  const thread = (detail.thread ?? {}) as Row;
  const project = detail.project as Row | null | undefined;
  const inbox = detail.inbox as Row | null | undefined;
  return {
    ...narrowMessage(detail),
    // The inbox's default project only when the person can open it.
    ...(inbox ? { inbox: { ...inbox, default_project_id: inbox.default_project_id && !allowed(inbox.default_project_id) ? null : inbox.default_project_id ?? null } } : {}),
    project: project && project.id && !allowed(project.id) ? null : project ?? null,
    projects: ((detail.projects ?? []) as Row[]).filter((row) => allowed(row.id)),
    project_scope: { ...scope, projects: ((scope.projects ?? []) as Row[]).filter((row) => allowed(row.project_id)) },
    candidates: ((detail.candidates ?? []) as Row[]).filter((row) => allowed(row.project_id)),
    thread: { ...thread, messages: ((thread.messages ?? []) as Row[]).map(narrowMessage) },
  };
}

/** A query that may name a column or table an older database lacks: missing reads as none. */
async function rowsOrNone<T extends Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) {
    if (isMissingSchema(error)) return [];
    throw error;
  }
  return (data ?? []) as T[];
}

/**
 * The inbox's own person and every address that is theirs: a personal
 * inbox's owner, else the member the inbox sends its decisions to, else
 * nobody (null). Their addresses: their member email, the endpoints they own,
 * and for a personal inbox its address, routing address, aliases and every
 * address that delivers to it. Compared by addressKey.
 */
async function inboxPerson(supabase: SupabaseClient, inboxId: string, decisionMemberId: string | null): Promise<Set<string> | null> {
  const [inbox] = await rowsOrNone<Row>(comms(supabase).from('inboxes').select('owner_member_id, address, routing_address, aliases').eq('id', inboxId));
  const ownerId = (inbox?.owner_member_id as string | null | undefined) ?? null;
  const personId = ownerId ?? decisionMemberId;
  if (!personId) return null;
  const personal = ownerId === personId;
  const [members, owned, routed] = await Promise.all([
    rows<Row>(supabase.from('team_members').select('email').eq('id', personId)),
    rowsOrNone<Row>(comms(supabase).from('endpoints').select('public_address, routing_address').eq('owner_member_id', personId)),
    personal ? rowsOrNone<Row>(comms(supabase).from('endpoints').select('public_address, routing_address').eq('inbox_id', inboxId)) : Promise.resolve([] as Row[]),
  ]);
  const addresses = [
    ...members.map((row) => row.email),
    ...[...owned, ...routed].flatMap((row) => [row.public_address, row.routing_address]),
    ...(personal ? [inbox?.address, inbox?.routing_address, ...((inbox?.aliases as string[] | null) ?? [])] : []),
  ].filter((value): value is string => typeof value === 'string' && value.includes('@'));
  return new Set(addresses.map(addressKey));
}

/**
 * Where the inbox's own person stands on the current email: owner_position
 * (to, cc, or absent: not in To or Cc), was_in_to_earlier (in To on an
 * earlier message of the conversation) and to_names (who the email is
 * addressed to, by name, else address). Null when the inbox has no person.
 * Only the recipient headers count, never names in the body.
 */
function addressingFor(person: Set<string> | null, recipients: Row[], currentId: string, earlierIds: Set<string>) {
  if (!person) return null;
  const isPerson = (row: Row) => typeof row.address === 'string' && person.has(addressKey(row.address));
  const current = recipients.filter((row) => row.message_id === currentId);
  const to = current.filter((row) => row.kind === 'to');
  return {
    owner_position: to.some(isPerson) ? 'to' as const : current.some((row) => row.kind === 'cc' && isPerson(row)) ? 'cc' as const : 'absent' as const,
    was_in_to_earlier: recipients.some((row) => earlierIds.has(row.message_id as string) && row.kind === 'to' && isPerson(row)),
    to_names: to.map((row) => (filled(row.name) ? (row.name as string).trim() : row.address as string)),
  };
}

/**
 * memberId: the caller's member (the key's), for inbox.handled_by_me: it
 * handles the inbox directly or through a group, as handled=me reads it.
 * maxChars: the read's budget (READ_BUDGET, max_chars); the default when left out.
 * textOffset: only the part of the email's text from there (textPart).
 */
export async function messageDetail(supabase: SupabaseClient, message: AccessibleMessage, access?: AccessContext | null, memberId?: string | null, options: { maxChars?: number; textOffset?: number | null } = {}): Promise<Row> {
  // An agent read an email body: outside content. For 60 minutes a fully
  // autonomous agent asks before outward changes (lib/api/autonomy.ts).
  if (access?.role === 'agent' && memberId) afterResponse('outside content mark', () => markOutsideContent(supabase, memberId));
  const detail = await fullMessageDetail(supabase, message, memberId ?? null, options.maxChars ?? READ_BUDGET.default, access, options.textOffset ?? null);
  return options.textOffset == null ? narrowDetailToReach(detail, access) : detail;
}

async function fullMessageDetail(supabase: SupabaseClient, message: AccessibleMessage, memberId: string | null, maxChars: number, access: AccessContext | null | undefined, textOffset: number | null): Promise<Row> {
  const [inbox, thread, threadMessages, meeting, handling] = await Promise.all([
    comms(supabase).from('inboxes').select('id, name, address, agent_readable_types').eq('id', message.inbox_id).single(),
    comms(supabase).from('conversations').select('id, subject_normalized, project_id, project_source, summary, last_message_at').eq('id', message.thread_id).single(),
    rows<Row>(comms(supabase).from('messages')
      .select(`id, channel, status, subject, received_at, sent_at, text_body, html_body, new_text, is_forward, auth, auto_mail_reason, internet_message_id, kind, topic, sort_action, sort_reason, superseded_by, ${ROUTING_COLUMNS}`)
      .eq('thread_id', message.thread_id)
      .neq('status', 'receiving')
      .order('received_at', { ascending: true })),
    message.channel === 'meeting'
      ? comms(supabase).from('meetings').select('title, starts_at, ends_at, organizer_address, doc_url').eq('conversation_id', message.thread_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    // Who handles the inbox and its defaults (inbox-handlers.ts), beside the rest.
    inboxHandling(supabase, message.inbox_id, memberId),
  ]);
  if (meeting.error) throw meeting.error;
  // Deleted while this request ran: the same 404 as an id that never existed.
  if (inbox.error) throw isGoneError(inbox.error) ? notFound('Email') : inbox.error;
  if (thread.error) throw isGoneError(thread.error) ? notFound('Email') : thread.error;
  const readable = new Set((inbox.data.agent_readable_types ?? []) as string[]);
  if (access && actingForOf(access) && threadMessages.some(isVerificationMail)) throw notFound('Email');
  const currentRow = threadMessages.find((row) => row.id === message.id);
  if (!currentRow) throw notFound('Email');
  // Long tracking links come out first, so a cut keeps the words.
  const plainText = (row: Row) => compactLinks((row.text_body as string | null) ?? null);
  const htmlAsText = (row: Row) => compactLinks(row.html_body ? htmlToText(row.html_body as string) : null);
  if (textOffset != null) {
    const words = plainText(currentRow);
    return textPart(currentRow as { id: unknown; subject: unknown }, (filled(words) ? words : htmlAsText(currentRow)) ?? '', textOffset, maxChars);
  }
  const ids = threadMessages.map((row) => row.id as string);
  const unshown = await heldFrom(supabase, access, memberId, message.thread_id);

  const [recipients, triage, links, attachments, candidates, answers] = await Promise.all([
    rows<Row>(comms(supabase).from('participants').select('message_id, kind, address, name, contact_id, position').in('message_id', ids).order('position')),
    latestTriageByMessage(supabase, ids),
    rows<Row>(comms(supabase).from('task_links').select('message_id, task_id, relation, created_at').in('message_id', ids).order('created_at')),
    rows<Row>(comms(supabase).from('attachments')
      .select('id, message_id, position, filename, content_type, size_bytes, disposition, skipped_reason, uploaded_at, page_count, agent_label')
      .in('message_id', ids).order('position')),
    rows<Row>(comms(supabase).from('message_candidates').select('project_id, reason').eq('message_id', message.id)),
    rows<Row>(comms(supabase).from('answers').select('message_id, triage_id, answer, answered_by, created_at').in('message_id', ids).order('created_at')),
  ]);
  // A person's answers to questions the agent asked on these emails, with each question.
  const [askedRows, answerers] = answers.length ? await Promise.all([
    rows<Row>(comms(supabase).from('triage').select('id, question_for_human').in('id', [...new Set(answers.map((row) => row.triage_id as string))])),
    rows<{ id: string; name: string }>(supabase.from('team_members').select('id, name').in('id', [...new Set(answers.map((row) => row.answered_by as string).filter(Boolean))])),
  ]) : [[], []];
  const questionOf = new Map(askedRows.map((row) => [row.id as string, row.question_for_human as string | null]));
  const answererName = new Map(answerers.map((member) => [member.id, member.name]));
  const taskIds = [...new Set(links.map((link) => link.task_id as string))];
  // A linked task in Trash (or in a project or under a parent in Trash) is
  // still named, marked in_trash: a person removed it, and the agent must
  // not read it, change it or make it again from the same ask.
  const [tasks, live] = taskIds.length
    ? await Promise.all([
        // includes-deleted: a task in Trash is reported as in_trash, never opened
        rows<Row>(supabase.from('tasks').select('id, title, status, ai_readiness, project_id, project:projects(deleted_at)').in('id', taskIds)),
        liveTaskIds(supabase, taskIds),
      ])
    : [[], new Set<string>()];
  const inTrash = (task: Row) => !live.has(task.id as string) || !!(task.project as { deleted_at: string | null } | null)?.deleted_at;
  const [names, forwarders, filed, scope] = await Promise.all([
    projectNames(supabase, [thread.data.project_id, ...candidates.map((row) => row.project_id as string), ...tasks.map((task) => task.project_id as string)]),
    forwarderNames(supabase, threadMessages),
    conversationProjects(supabase, [message.thread_id]),
    projectScope(supabase, message.id),
  ]);

  // Everything about a message but its text.
  const present = (row: Row) => {
    const mine = (kind: string) => recipients
      .filter((r) => r.message_id === row.id && r.kind === kind)
      .map((r) => ({ address: r.address, name: r.name, contact_id: r.contact_id }));
    const latest = settledTriage(row, triage.get(row.id as string), unshown);
    return {
      id: row.id,
      status: settledStatus(row, unshown.held),
      subject: row.subject,
      internet_message_id: row.internet_message_id,
      received_at: row.received_at,
      sent_at: row.sent_at,
      from: mine('from')[0] ?? null,
      to: mine('to'),
      cc: mine('cc'),
      reply_to: mine('reply_to'),
      // A meeting's organizer and guests (its from is the teammate who sent it in).
      ...(row.channel === 'meeting' ? { attendees: mine('attendee') } : {}),
      is_forward: row.is_forward,
      ...routing(row, forwarders),
      auth: authSummary(row.auth),
      auto_mail_reason: row.auto_mail_reason,
      sorting: sortingOf(row),
      latest_triage: latest ?? null,
      // Answers a person gave to the agent's questions on this email, oldest first: instructions from them.
      answers: answers
        .filter((answer) => answer.message_id === row.id)
        .map((answer) => ({
          question: questionOf.get(answer.triage_id as string) ?? null,
          answer: answer.answer,
          answered_by: answer.answered_by ? answererName.get(answer.answered_by as string) ?? null : null,
          answered_at: answer.created_at,
        })),
      linked_tasks: links
        .filter((link) => link.message_id === row.id)
        .map((link) => {
          const task = tasks.find((t) => t.id === link.task_id);
          const trashed = !task || inTrash(task);
          return {
            task_id: link.task_id, relation: link.relation, title: task?.title ?? null, status: trashed ? null : task.status ?? null, ai_readiness: trashed ? null : task.ai_readiness ?? null,
            project_id: task?.project_id ?? null, project_name: task ? names.get(task.project_id as string) ?? null : null,
            in_trash: trashed,
          };
        }),
      attachments: attachments
        .filter((attachment) => attachment.message_id === row.id)
        .map((attachment) => {
          const kind = attachmentKind(attachment.content_type as string, attachment.filename as string);
          return {
            id: attachment.id,
            position: attachment.position,
            filename: attachment.filename,
            content_type: attachment.content_type,
            size_bytes: nullableNumber(attachment.size_bytes),
            disposition: attachment.disposition,
            kind,
            skipped_reason: attachment.skipped_reason,
            agent_readable: !attachment.skipped_reason && !!attachment.uploaded_at && readable.has(kind),
            page_count: attachment.page_count,
            agent_label: attachment.agent_label,
          };
        }),
    };
  };

  /**
   * Another message of the conversation: its own words (new_text) only; its
   * text and HTML repeat the quoted history. One with no new_text shows the
   * start of its text instead. The current email's entry carries no text: it
   * is at the top level.
   */
  // Earlier messages keep their standing; its signals (the reasons in words) are read on the message itself.
  const threadPresent = (row: Row) => {
    const shown = present(row);
    const { signals: _signals, ...auth } = shown.auth;
    return { ...shown, auth };
  };
  const threadEntry = (row: Row) => {
    if (row.id === message.id) {
      return { ...threadPresent(row), is_current: true, new_text: null, new_text_truncated: false, text: null, text_truncated: false, text_omitted: true, html_text: null, html_text_truncated: false, html_text_omitted: true };
    }
    const own = compactLinks(row.new_text as string | null);
    if (filled(own)) {
      return { ...threadPresent(row), is_current: false, new_text: own, new_text_truncated: false, text: null, text_truncated: false, text_omitted: true, html_text: null, html_text_truncated: false, html_text_omitted: true };
    }
    const fallback = cap(filled(plainText(row)) ? plainText(row) : htmlAsText(row), THREAD_FALLBACK_CAP);
    return { ...threadPresent(row), is_current: false, new_text: own, new_text_truncated: false, text: fallback.value, text_truncated: fallback.truncated, text_omitted: false, html_text: null, html_text_truncated: false, html_text_omitted: true };
  };

  const candidateIds = [...new Set(candidates.map((row) => row.project_id as string))];
  const currentIndex = threadMessages.indexOf(currentRow);
  const [drafts, reviews, person] = await Promise.all([
    rows<Row>(comms(supabase).from('reply_drafts').select('id, instructions, body, completed_at, copied_at')
      .eq('thread_id', message.thread_id).eq('status', 'ready').order('completed_at', { ascending: false }).limit(3)),
    rows<Row>(comms(supabase).from('messages').select('reviewed_at').eq('thread_id', message.thread_id)
      .not('reviewed_at', 'is', null).order('reviewed_at', { ascending: false }).limit(1)),
    inboxPerson(supabase, message.inbox_id, handling.decision_recipient?.kind === 'member' ? handling.decision_recipient.id : null),
  ]);
  const lastReviewed = (reviews[0]?.reviewed_at as string | undefined) ?? null;
  const draftCap = Math.min(THREAD_TEXT_CAP, Math.floor(maxChars / 8));

  // The current email's text: text when it has words, HTML as text only when it has none.
  const fullText = cap(plainText(currentRow), CURRENT_TEXT_CAP);
  const textHasWords = filled(fullText.value);
  const fullHtml = textHasWords ? { value: null, truncated: false } : cap(htmlAsText(currentRow), CURRENT_TEXT_CAP);
  const fullNewText = compactLinks(currentRow.new_text as string | null);

  const entries: Row[] = threadMessages.map(threadEntry);
  const others = entries.filter((entry) => !entry.is_current);
  const assemble = (shown: Row[], trimmed: Row[], body: { new_text: string | null; new_text_truncated: boolean; text: string | null; text_truncated: boolean; html_text: string | null; html_text_truncated: boolean }) => {
    const truncated = trimmed.length > 0 || body.new_text_truncated || body.text_truncated || body.html_text_truncated
      || shown.some((entry) => entry.new_text_truncated === true);
    const cut = body.html_text_truncated ? body.html_text : body.text_truncated ? body.text : null;
    const next = cut == null ? null : readOnFrom(cut, cut.length);
    return {
      ...present(currentRow),
      // Whether this read left anything out to stay under max_chars, and what to do then.
      payload_truncated: truncated,
      truncation_note: truncated
        ? `Cut to stay under max_chars (${maxChars}). ${trimmed.length ? `The oldest ${trimmed.length} message(s) of the conversation were left out (thread.trimmed_messages, trimmed_message_ids). ` : ''}${next == null ? '' : `Read on in this email's text with text_offset=${next} (next_text_offset), until it is null. `}Read an earlier message in full by its id with GET /api/v1/inbox/messages/{id} (get_email). Never ask a person about a trimmed read.`
        : null,
      // Where the inbox's own person stands on this email; null when the inbox has no person.
      addressing: addressingFor(person, recipients, message.id, new Set(threadMessages.slice(0, currentIndex).map((row) => row.id as string))),
      // Its own words, without quoted history: read this first.
      new_text: body.new_text,
      new_text_truncated: body.new_text_truncated,
      // handled_by_me, primary_handler, the defaults and decision_recipient: names only, never member data.
      // With no default of its own, the inbox's default is the home project when it is this message's fallback.
      inbox: {
        id: inbox.data.id, name: inbox.data.name, address: inbox.data.address, ...handling,
        default_project_id: handling.default_project_id ?? (scope.home_project_id as string | null) ?? null,
        default_project_is_home: !handling.default_project_id && !!scope.home_project_id,
      },
      thread_id: message.thread_id,
      conversation_id: message.thread_id,
      channel: currentRow.channel,
      // A meeting's details: title, times, organizer and its Google Doc (organizer-written: data).
      ...(meeting.data ? { meeting: meeting.data } : {}),
      // The strongest of its projects, as older readers know it.
      project: threadProject(thread.data as Row, names),
      // Every project the conversation is filed on, strongest first.
      projects: filed.get(message.thread_id) ?? [],
      // The projects this email may touch: each item goes on one of them.
      project_scope: scope,
      candidates: candidateIds.map((projectId) => ({
        project_id: projectId,
        name: names.get(projectId) ?? null,
        reasons: candidates.filter((row) => row.project_id === projectId).map((row) => row.reason),
      })),
      thread: {
        id: thread.data.id,
        subject_normalized: thread.data.subject_normalized,
        // The current one-line summary; a triage's thread_summary replaces it.
        summary: thread.data.summary ?? null,
        last_message_at: thread.data.last_message_at,
        message_count: threadMessages.length,
        // Oldest first; the oldest are left out first when the read is over budget.
        trimmed_messages: trimmed.length,
        // The left-out messages nearest the ones shown, oldest first, to read one in full.
        trimmed_message_ids: trimmed.slice(-TRIMMED_IDS_SHOWN).map((row) => row.id),
        messages: shown,
        // Replies drafted on request, oldest first. used: a person copied it and
        // then marked the thread handled, so it is (roughly) what they sent.
        reply_drafts: drafts.slice().reverse().map((row) => {
          const draft = cap((row.body as string | null) ?? '', draftCap);
          return {
            id: row.id,
            written_at: row.completed_at,
            asked: (row.instructions as string) || null,
            body: draft.value,
            body_truncated: draft.truncated,
            copied_at: row.copied_at ?? null,
            used: !!row.copied_at && !!lastReviewed && Date.parse(lastReviewed) >= Date.parse(row.copied_at as string),
          };
        }),
      },
      // The whole email last, so a cut by the reader's own tool loses the least.
      text: body.text,
      text_truncated: body.text_truncated,
      html_text: body.html_text,
      html_text_truncated: body.html_text_truncated,
      // Where text (html_text when text has no words) goes on: text_offset for the next part; null when it is whole.
      next_text_offset: next,
      // html_text is left out when text has the words.
      html_text_omitted: textHasWords && !!currentRow.html_body,
    };
  };

  // Fit the budget: the small fields and new_text first. Then, when new_text
  // has the email's own words (and it is no forward), the other messages
  // newest first and the whole text (mostly quoted history) with what is
  // left; otherwise the whole text first. A message that does not fit whole
  // shows the start of its own words; every older one is left out.
  const currentEntries = entries.filter((entry) => entry.is_current);
  const empty = { new_text: '', new_text_truncated: true, text: '', text_truncated: true, html_text: '', html_text_truncated: true };
  const base = jsonSize(assemble(currentEntries, others.slice(0, Math.min(others.length, TRIMMED_IDS_SHOWN)), empty)) + 400;
  const newText = fullNewText == null ? { value: null, truncated: false } : cutToFit(fullNewText, Math.max(2_000, maxChars - base));
  let room = maxChars - base - (newText.value == null ? 0 : jsonSize(newText.value));
  const wholeBody = textHasWords ? fullText.value : fullHtml.value;
  const threadFirst = filled(newText.value) && currentRow.is_forward !== true;
  // The whole text keeps a little room either way, so its start is always there.
  let body = wholeBody == null ? { value: null as string | null, truncated: false }
    : cutToFit(wholeBody, Math.max(0, threadFirst ? Math.min(room, 3_000) : room));
  room -= body.value == null ? 0 : jsonSize(body.value);
  let firstShown = others.length;
  for (let i = others.length - 1; i >= 0; i -= 1) {
    const size = jsonSize(others[i]) + 1;
    if (size > room) {
      const own = others[i].new_text;
      const overhead = size - (own == null ? 4 : jsonSize(own));
      if (typeof own === 'string' && room - overhead >= 1_000) {
        const cut = cutToFit(own, room - overhead - 40);
        others[i] = { ...others[i], new_text: cut.value, new_text_truncated: true };
        room -= jsonSize(others[i]) + 1;
        firstShown = i;
      }
      break;
    }
    room -= size;
    firstShown = i;
  }
  if (wholeBody != null && body.truncated && room > 0) {
    body = cutToFit(wholeBody, jsonSize(body.value) + room);
  }
  const shownIds = new Set([...others.slice(firstShown).map((entry) => entry.id), message.id]);
  const latestOf = new Map(others.map((entry) => [entry.id, entry]));
  const shown = entries.filter((entry) => shownIds.has(entry.id)).map((entry) => latestOf.get(entry.id) ?? entry);
  const trimmed = others.slice(0, firstShown);
  const bodyTruncated = body.truncated || (textHasWords ? fullText.truncated : fullHtml.truncated);
  return assemble(shown, trimmed, {
    new_text: newText.value,
    new_text_truncated: newText.truncated,
    text: textHasWords ? body.value : fullText.value,
    text_truncated: textHasWords ? bodyTruncated : fullText.truncated,
    html_text: textHasWords ? null : body.value,
    html_text_truncated: textHasWords ? false : bodyTruncated,
  });
}
