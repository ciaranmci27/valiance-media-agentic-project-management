import { filterAssistantMail, isVerificationMail } from '@/lib/communications/assistant-mail';
import { inboxSortingReport } from './inbox-sorting-status';
import { readIn } from './read-in';
import { heldForOthers, inboxAgentName, messagesOfPlans, syncWaitingNotification, waitsForSomeone, type PlanMessage } from './plans';
import { PLAN_RULE_COLUMNS, planViewer, withheldIds } from './plan-permissions';
import { isPlanLine, waitingLines } from './live-plan';
import { agentToAsk } from './inbox-ask';
import { habitQuestion } from './inbox-habits';
import { isMissingSchema } from './inbox-handlers';
import { wakeInboxAgent } from './inbox-wake';
import { sortIssue } from './inbox-waiting';
import { asksDecision } from './inbox-decisions';
import { impostorOf, threadImpostor } from './impostor';
import { unreadNotice } from './unread';
import { statesOf } from '@/lib/api/assistant';
import { realMessageId } from '@/lib/communications/email/message-ids';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { forgetStoredAnswers } from './requeued';
import { linkMaker } from './link-maker';
import { API_ENDPOINT_PERMISSION_SET, hasPermission, isModuleEnabled, type AccessChannel, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { accessAllows, accessAllowsEntity, accessAllowsProject, apiKeyAllows } from '@/lib/api/access';
import { canSeeReminder, type ReminderRow } from '@/lib/api/reminders';
import { fetchAllRows } from '@/lib/supabase/fetch-all';
import { getActorClient } from '@/lib/api/supabase-service';
import { DEFAULT_ITEM_COLOR } from '@/lib/brand';
import { domainOf, normalizeAddress, organizationalDomain } from './email/addresses';
import { attachmentKind } from './attachments';
import { normalizeContentId } from './email/display';
import { inboxMailHost } from './email/mail-host';
import { isPublicEmailDomain, validateClientDomain } from './email/public-domains';
import type { CandidateReason } from './mapping';
import { attentionCounts, CODE_PIN_MINUTES, codeIn, draftWaiting, matchesSearch, snippetOf, tabCounts, threadFlags, threadInTab, threadPlace, waitingOf, waitsOnYou, type DraftState, type InboxAttention, type MessageState, type ThreadFlags, type WaitingThread } from './inbox-view';
import type { MailKind, MailTopic } from './sorting';
import { inboxDisplayName, isAgentChoice, meetingPackageOf, MEETING_PACKAGE_LABELS, type InboxFilter } from './inbox-types';
import type {
  InboxAttachment, InboxCandidate, InboxChannel, InboxMeeting, InboxMeetingSummary, InboxReminder, InboxSorting, TaskLinkRelation, InboxLinkedTask, InboxMessage, InboxPerson, InboxSummary, InboxTab,
  InboxLatestCode, InboxThreadDetail, InboxThreadList, InboxThreadSummary, MessageStatus, ProjectSource, RememberableSender, RoutingBasis,
  SetThreadProjectRequest, SetThreadProjectResult, TaskSourceEmails, ThreadProject, TriageOutcome, TrustLevel,
  InboxPlan, InboxPlanItem, InboxReplyPoint, InboxSortingState, PlanItemChange, InboxQuestion, SenderWarning, MeetingHandledMessage, ThreadHandledResult, ThreadHandledUndo, UnreadNotice,
} from './inbox-types';
import { senderCheckOf, senderWarning, standingOf } from './sender-standing';
import type { TriageCategory } from './outreach';
import { comms } from '@/lib/communications/db';
import { actingForOf, askedInboxOf, inboxGroupsApplied, inboxLinks, inboxOwnerOf, inboxOwners, isMissingColumn, ownerColumnRead, ownersReadPersonalInboxes, readableInboxIdsFor, readsInbox, triagesInbox, type InboxReader, type InboxTriager } from './inbox-visibility';
import { memoized } from '@/lib/api/request-memo';
import { afterResponseOrNow } from '@/lib/api/after-response';
import { pmStorage } from '@/lib/supabase/storage';
import { BUCKETS } from '@/lib/supabase/schema';

/**
 * The Inbox for people signed in to the app (session routes). Reads use the
 * service client, scoped here the way RLS scopes them (can_read_inbox, in
 * inbox-visibility.ts): shared inboxes by inbound_email.manage or a grant
 * with inbound_email.read, personal ones by their owner and the people they
 * shared them with. Reading is read only: the human actions (set or
 * confirm a thread's project and remember the sender or domain, rule 7; mark
 * handled; send back to the agent) need inbound_email.triage or
 * inbound_email.manage. Names from projects the member cannot reach (the
 * thread's project, candidates, linked tasks) are never returned. Nothing
 * here sends, replies to or forwards email, and nothing deletes a message or
 * a file.
 */

export class InboxError extends Error {
  /** reason: a stable word for the API's error details (lib/api/inbox-api.ts); the app shows the message. */
  constructor(public status: number, message: string, public reason?: string) {
    super(message);
  }
}

export interface InboxContext {
  service: SupabaseClient;
  access: AccessContext;
  memberId: string;
  /**
   * Through the API (lib/api/inbox-api.ts): the key's scopes. Left out in the
   * app (session routes). With them every rule here is read on the api
   * channel, as the other inbox API routes read it.
   */
  scopes?: string[];
}

/** The channel a request came in on: the app, or a key. */
export function inboxChannel(ctx: InboxContext): AccessChannel {
  return ctx.scopes ? 'api' : 'app';
}

/**
 * Whether the member may do this. In the app: their app grant. Through the
 * API: their api grant, and the key's scope when it is a permission a key
 * carries (every API scope, inbound_email.manage and inbound_email.personal
 * included since 20261204700000). A permission no key carries is the
 * member's alone.
 */
export function inboxAllows(ctx: InboxContext, permission: PermissionKey): boolean {
  if (!ctx.scopes) return accessAllows(ctx.access, permission, 'app');
  if (API_ENDPOINT_PERMISSION_SET.has(permission)) return apiKeyAllows(ctx.access, ctx.scopes, permission);
  return accessAllows(ctx.access, permission, 'api');
}

/** Whether the member reaches a project, on the request's channel. */
export function inboxReaches(ctx: InboxContext, projectId: string): boolean {
  return accessAllowsProject(ctx.access, projectId, inboxChannel(ctx));
}

/**
 * Who writes, for the team log: in the app the member's actor client;
 * through the API the key's (already ctx.service, logged as the key's member).
 */
export function inboxActor(ctx: InboxContext): SupabaseClient {
  return ctx.scopes ? ctx.service : getActorClient(ctx.memberId, 'app');
}

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertId(value: string | null | undefined, name = 'id'): string {
  if (!value || !UUID.test(value)) throw new InboxError(400, `${name} must be a UUID`);
  return value.toLowerCase();
}

export async function one<T extends Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T | null> {
  const { data, error } = await query;
  if (error) throw error;
  return (data as T | null) ?? null;
}

export async function many<T extends Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

/**
 * May open the Inbox at all: shared inbox reading or managing, or a personal
 * inbox of their own (inbound_email.personal is an app permission on either
 * channel, as inbox-visibility reads it). Which inboxes is readableInboxIds.
 */
export function canReadInbox(ctx: InboxContext): boolean {
  return inboxAllows(ctx, 'inbound_email.read') || inboxAllows(ctx, 'inbound_email.manage') || accessAllows(ctx.access, 'inbound_email.personal', 'app');
}

/**
 * Could act on some inbox at all: triage or manage (shared inboxes), or a
 * personal inbox of their own. Which threads is per inbox (loadTriageableThread).
 */
export function canTriageInbox(ctx: InboxContext): boolean {
  // Through the API a key acts on no inbox without the triage scope, its member's own personal inbox included.
  if (ctx.scopes && !ctx.scopes.includes('inbound_email.triage')) return false;
  return inboxAllows(ctx, 'inbound_email.triage') || inboxAllows(ctx, 'inbound_email.manage') || accessAllows(ctx.access, 'inbound_email.personal', 'app');
}

const TRIAGE_DENIED = 'Viewing this inbox is read only. Acting on its email needs permission to triage inbox email, or it being your own inbox.';

export function canManageInboxes(ctx: InboxContext): boolean {
  return inboxAllows(ctx, 'inbound_email.manage');
}

/**
 * Reads what only inbox managers see (inbox settings, sender rules): the
 * member manages inboxes, and a key carries inbound_email.manage or, as
 * before it was a key scope, inbound_email.read. Writes need the manage
 * scope itself (canManageInboxes).
 */
export function managesInboxesForRead(ctx: InboxContext): boolean {
  if (!ctx.scopes) return accessAllows(ctx.access, 'inbound_email.manage', 'app');
  return accessAllows(ctx.access, 'inbound_email.manage', 'api')
    && (ctx.scopes.includes('inbound_email.manage') || ctx.scopes.includes('inbound_email.read'));
}

/**
 * Receiving setup (Settings > Email > Mail server): the relay domain and the
 * workspace's own sender rules. inbound_email.setup, in the app or on the key
 * and its member (20261205200000_email_groups.sql).
 */
export function holdsEmailSetup(ctx: InboxContext): boolean {
  return ctx.scopes ? apiKeyAllows(ctx.access, ctx.scopes, 'inbound_email.setup') : accessAllows(ctx.access, 'inbound_email.setup', 'app');
}

/** Sender rules apply to every inbox, so seeing and changing them takes managing inboxes. */
export function assertCanManageInboxes(ctx: InboxContext) {
  if (!canManageInboxes(ctx)) throw new InboxError(403, 'Sender rules apply to every inbox, so they need permission to manage inboxes.');
}

/** What a project the member cannot reach is called instead of its name. */
export const OTHER_PROJECT_LABEL = 'Another project';

function isPerson(access: AccessContext): boolean {
  return access.role !== 'agent';
}

/** The inboxes this member reads, in the app or through a key (mirrors communications.can_read_inbox). */
export async function readableInboxIds(ctx: InboxContext): Promise<string[]> {
  return readableInboxIdsFor(ctx.service, ctx.memberId, ctx.access, inboxChannel(ctx));
}

async function teamMembers(service: SupabaseClient, ids: (string | null | undefined)[]): Promise<{ id: string; name: string; role: string }[]> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  return unique.length ? many<{ id: string; name: string; role: string }>(service.from('team_members').select('id, name, role').in('id', unique)) : [];
}

async function memberNames(service: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  return new Map((await teamMembers(service, ids)).map((row) => [row.id, row.name]));
}

/** Names of the given projects the member can reach; the rest are left out. */
async function projectNames(ctx: InboxContext, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id && inboxReaches(ctx, id)))];
  if (unique.length === 0) return new Map();
  const found = await readIn<{ id: string; name: string }>(unique, (chunk, from, to, count) =>
    ctxSelect(ctx.service, 'projects', 'id, name', count).in('id', chunk).order('id').range(from, to));
  return new Map(found.map((row) => [row.id, row.name]));
}

/** The thread's project name, or a neutral label when the member cannot reach the project. */
function projectLabel(ctx: InboxContext, names: Map<string, string>, id: string): string {
  if (!inboxReaches(ctx, id)) return OTHER_PROJECT_LABEL;
  return names.get(id) ?? 'Project';
}

/** How strongly a project is known, as communications.project_source_rank orders it. */
const SOURCE_RANK: Record<ProjectSource, number> = { person: 1, address: 2, mapped: 3, inferred: 4, guessed: 5 };

/**
 * Every project each thread is filed on, strongest first, named as the member
 * may see them.
 */
async function threadProjects(ctx: InboxContext, threadIds: string[]): Promise<Map<string, ThreadProject[]>> {
  const byThread = new Map<string, ThreadProject[]>();
  if (threadIds.length === 0) return byThread;
  const filed = await readIn<{ conversation_id: string; project_id: string; source: ProjectSource; created_at: string }>(
    [...new Set(threadIds)], (chunk, from, to, count) =>
      ctxSelect(comms(ctx.service), 'conversation_projects', 'conversation_id, project_id, source, created_at', count)
        .in('conversation_id', chunk).order('conversation_id').order('project_id').range(from, to));
  const names = await projectNames(ctx, filed.map((row) => row.project_id));
  filed.sort((a, b) => (SOURCE_RANK[a.source] - SOURCE_RANK[b.source]) || a.created_at.localeCompare(b.created_at) || a.project_id.localeCompare(b.project_id));
  for (const row of filed) {
    const list = byThread.get(row.conversation_id) ?? [];
    list.push({
      id: row.project_id,
      name: projectLabel(ctx, names, row.project_id),
      source: row.source,
    });
    byThread.set(row.conversation_id, list);
  }
  return byThread;
}

/** A public table (service) or a communications one (comms(service)). */
export function ctxSelect(service: SupabaseClient | ReturnType<typeof comms>, table: string, columns: string, count: 'exact' | undefined) {
  // trash-checked: callers name the table; project names for email history include projects in Trash.
  return (service as SupabaseClient).from(table).select(columns, count ? { count } : undefined);
}

async function inboxSummaries(ctx: InboxContext, ids: string[]): Promise<InboxSummary[]> {
  const { service } = ctx;
  if (ids.length === 0) return [];
  // Before the 1.6.0 migration there is no owner column: every inbox is shared.
  const inboxes = (await ownerColumnRead<{ id: string; name: string; address: string; enabled: boolean; handler_member_id: string | null; owner_member_id?: string | null }[] | null>(
    () => comms(service).from('inboxes').select('id, name, address, enabled, handler_member_id, owner_member_id').in('id', ids).order('name'),
    () => comms(service).from('inboxes').select('id, name, address, enabled, handler_member_id').in('id', ids).order('name'),
  )) ?? [];
  const [names, sorting] = await Promise.all([
    memberNames(service, inboxes.flatMap((inbox) => [inbox.handler_member_id, inbox.owner_member_id])),
    inboxSortingReport(ctx, inboxes, 'summary'),
  ]);
  return inboxes.map((inbox) => ({
    id: inbox.id,
    name: inbox.name,
    address: inbox.address,
    enabled: inbox.enabled,
    sorting_state: sorting.states?.get(inbox.id),
    handler: inbox.handler_member_id ? { id: inbox.handler_member_id, name: names.get(inbox.handler_member_id) ?? 'Agent' } : null,
    owner: inbox.owner_member_id ? { id: inbox.owner_member_id, name: names.get(inbox.owner_member_id) ?? 'A former teammate' } : null,
  }));
}

function trustOf(auth: unknown): TrustLevel {
  const trust = (auth as Row | null)?.trust;
  return trust === 'trusted' || trust === 'untrusted' ? trust : 'unknown';
}

function latestTriage<T extends { message_id: string; created_at: string; id: string }>(rows: T[]): Map<string, T> {
  const sorted = [...rows].sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1));
  const latest = new Map<string, T>();
  for (const row of sorted) if (!latest.has(row.message_id)) latest.set(row.message_id, row);
  return latest;
}

export interface ThreadRow {
  id: string;
  inbox_id: string;
  channel: InboxChannel;
  subject_normalized: string;
  project_id: string | null;
  project_source: ProjectSource | null;
  /** Read for thread detail only. */
  summary?: string | null;
  last_message_at: string;
  /** Read for the list and the thread itself. */
  muted_at?: string | null;
  reply_drafts?: DraftState[];
}

interface StateMessageRow {
  id: string;
  thread_id: string;
  status: MessageStatus | 'receiving';
  subject: string;
  received_at: string;
  auth: unknown;
  reviewed_at: string | null;
  reviewed_by?: string | null;
  routing_basis: RoutingBasis | null;
  original_from_address: string | null;
  original_from_name: string | null;
  /** The teammate who forwarded it (read for the list). */
  forwarded_by_member_id?: string | null;
  kind: MailKind | null;
  topic: MailTopic | null;
  /** Missing on a database before 20261228204500_inbox_assistant.sql. */
  replied_at?: string | null;
  requeued_at?: string | null;
}

const ROUTING_COLUMNS = 'routing_basis, original_from_address, original_from_name';

/** Who a message is from, as people read it: the original sender of a teammate's forward, else its From. */
function shownSender(
  row: object,
  from: { name: string; address: string } | null | undefined,
): { name: string; address: string } | null {
  const message = row as Partial<Pick<StateMessageRow, 'routing_basis' | 'original_from_address' | 'original_from_name'>>;
  if (message.routing_basis === 'forwarded_original' && typeof message.original_from_address === 'string') {
    return { name: message.original_from_name ?? '', address: message.original_from_address };
  }
  return from ?? null;
}

interface TriageStateRow {
  id: string; message_id: string; outcome: TriageOutcome; urgent: boolean; category: TriageCategory | null; created_at: string;
  /** The plan it came with; null for the older triage. */
  plan_id?: string | null;
  question_for_human?: string | null; questions?: InboxQuestion[] | null;
}

/** A reply somebody waits on a person for. */
interface OwedReply extends Row { id: string; conversation_id: string; message_id: string | null; who: string; what: string; created_at: string }

/**
 * A thread's emails as the shared rules read them (inbox-view.ts), oldest
 * first: each with its newest triage, whether it was ever read as work, and,
 * once a plan read it, whether a reply it raised is still owed.
 */
function messageStates(messages: readonly Omit<StateMessageRow, 'subject' | 'thread_id'>[], triage: readonly TriageStateRow[], owed: readonly OwedReply[]): MessageState[] {
  const latest = latestTriage([...triage]);
  const of = (wanted: (row: TriageStateRow) => boolean) => new Set(triage.filter(wanted).map((row) => row.message_id));
  // Every triage counts for these two, not only the latest: once read as work, a thread is never FYI.
  const everWork = of((row) => row.category === 'work');
  const planned = of((row) => !!row.plan_id);
  const owedOn = new Set(owed.map((point) => point.message_id));
  return messages.map((message) => {
    const row = latest.get(message.id);
    return {
      status: message.status as MessageStatus,
      reviewed_at: message.reviewed_at,
      outcome: row?.outcome ?? null,
      urgent: !!row?.urgent,
      trust: trustOf(message.auth),
      standing: standingOf(message.auth).standing,
      kind: message.kind,
      topic: message.topic,
      category: row?.category ?? null,
      ever_work: everWork.has(message.id),
      replied_at: message.replied_at ?? null,
      ...(planned.has(message.id) ? { reply_open: owedOn.has(message.id) } : {}),
    };
  });
}

/** A written draft still waits on a person: an agent settling earlier mail is nobody replying. */
function draftWaitsOn(thread: ThreadRow, messages: readonly Pick<StateMessageRow, 'received_at' | 'reviewed_at' | 'reviewed_by'>[], agents: ReadonlySet<string>): boolean {
  return draftWaiting(thread.reply_drafts, messages.map((message) => ({
    received_at: message.received_at,
    reviewed_at: message.reviewed_at,
    reviewed_by_person: !!message.reviewed_by && !agents.has(message.reviewed_by),
  })));
}

/** An email as this viewer reads it: one that needs a person only for lines they are not shown (heldForOthers) is settled to them. */
const asViewed = <M extends Pick<StateMessageRow, 'id' | 'status'>>(message: M, held: ReadonlySet<string>): M =>
  (held.has(message.id) && message.status === 'needs_human' ? { ...message, status: 'handled' } : message);

/** The older triage's question, still waiting on a person: a plan's is an item of its own. */
const asksByTriage = (message: Pick<StateMessageRow, 'status' | 'reviewed_at'>, triage: TriageStateRow | undefined): boolean =>
  message.status === 'needs_human' && !message.reviewed_at && !!triage && !triage.plan_id
    && asksDecision({ question_for_human: triage.question_for_human ?? null, questions: triage.questions ?? null });

/** A file somebody sent, rather than a picture inside the email's text. */
const isFile = (file: { disposition: string | null; content_id: string | null }): boolean => file.disposition !== 'inline' || !file.content_id;

/** A thread as the overdue rule reads it. */
interface UnreadThread { id: string; inbox_id: string; muted_at?: string | null; messages: Pick<StateMessageRow, 'status' | 'kind' | 'topic' | 'received_at' | 'requeued_at'>[] }

/** The email of a thread that has waited longest for an agent that should have read it by now (unread.ts). */
function longestUnread(thread: UnreadThread, sorting: InboxSortingState | undefined, agent?: Parameters<typeof unreadNotice>[0]['agent']): UnreadNotice | null {
  return thread.messages
    .map((message) => unreadNotice({ ...message, muted: !!thread.muted_at, sorting_state: sorting, agent }))
    .filter((notice): notice is UnreadNotice => !!notice)
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since))[0] ?? null;
}

/**
 * Which of these threads an agent should have read by now, with why it did
 * not. Whose agent it is, and how that agent is doing, is read only when some
 * email has waited that long (rare), once for all of them.
 */
async function unreadThreads(ctx: InboxContext, threads: UnreadThread[], known?: Promise<InboxSummary[]>): Promise<Map<string, UnreadNotice>> {
  const waited = threads.filter((thread) => longestUnread(thread, 'configured'));
  if (!waited.length) return new Map();
  // A person's key is told what the app says; for an agent's there is no sorting state to go by.
  const inboxes = known && !ctx.scopes ? await known : await inboxSummaries({ ...ctx, scopes: undefined }, [...new Set(waited.map((thread) => thread.inbox_id))]);
  const byId = new Map(inboxes.map((inbox) => [inbox.id, inbox]));
  const unread = waited.filter((thread) => longestUnread(thread, byId.get(thread.inbox_id)?.sorting_state));
  if (!unread.length) return new Map();
  const of = (pick: (inbox: InboxSummary) => string | undefined) => [...new Set(unread.map((thread) => pick(byId.get(thread.inbox_id)!)).filter((id): id is string => !!id))];
  const [handlers, owners] = [of((inbox) => inbox.handler?.id), of((inbox) => inbox.owner?.id)];
  const either = [...(handlers.length ? [`id.in.(${handlers.join(',')})`] : []), ...(owners.length ? [`delegate_of.in.(${owners.join(',')})`] : [])];
  const agents = either.length
    ? await many<{ id: string; delegate_of: string | null }>(ctx.service.from('team_members').select('id, status, suspended_by, suspended_at, delegate_of, created_at')
      .eq('role', 'agent').or(either.join(',')).order('created_at'))
    : [];
  const states = agents.length ? await statesOf(ctx.service, agents) : new Map<string, null>();
  return new Map(unread.flatMap((thread) => {
    const inbox = byId.get(thread.inbox_id)!;
    // A shared inbox's agent is its handler; a personal one's, its person's own assistant.
    const agent = agents.find((row) => row.id === inbox.handler?.id) ?? agents.find((row) => !!inbox.owner && row.delegate_of === inbox.owner.id);
    const notice = longestUnread(thread, inbox.sorting_state, agent ? states.get(agent.id) : null);
    return notice ? [[thread.id, notice] as const] : [];
  }));
}

/** An email as the impostor rule reads it: its stored check, who wrote it, and whether its plan says it asks for something risky. */
interface CheckedEmail { id: string; auth: unknown; sender: { name: string; address: string } | null }

/**
 * The emails whose newest plan says they ask for something risky, read only
 * for those it decides: an impostor sign, and no risky words of their own.
 */
async function riskyPlans(service: SupabaseClient, messages: CheckedEmail[]): Promise<Set<string>> {
  const ids = messages.filter((message) => impostorOf({ ...message, plan_risky_ask: true }) && !impostorOf(message)).map((message) => message.id);
  if (!ids.length) return new Set();
  try {
    const plans = await many<{ message_id: string; risky_ask: boolean }>(comms(service).from('plans').select('message_id, risky_ask')
      .in('message_id', ids).eq('mode', 'live').order('created_at', { ascending: false }));
    return new Set(ids.filter((id) => plans.find((plan) => plan.message_id === id)?.risky_ask));
  } catch (error) {
    if (!isMissingColumn(error)) throw error;
    return new Set();
  }
}

/** communications.meetings as the Inbox reads it. */
interface MeetingRow {
  title: string;
  starts_at: string | null;
  ends_at: string | null;
  organizer_address: string | null;
  doc_url: string | null;
  dismissed_at: string | null;
  dismissed_by: string | null;
}

const MEETING_COLUMNS = 'title, starts_at, ends_at, organizer_address, doc_url, dismissed_at, dismissed_by';

/** An embedded meeting: an object from PostgREST (one to one), a one-row list from simpler readers. */
function embeddedMeeting(value: unknown): MeetingRow | null {
  const row = Array.isArray(value) ? value[0] : value;
  return row && typeof row === 'object' ? row as MeetingRow : null;
}

/** A meeting as a list row and the thread header show it. */
function meetingSummary(row: MeetingRow, names: Map<string, string>, organizerName = ''): InboxMeetingSummary {
  return {
    title: row.title,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    organizer: row.organizer_address ? { address: row.organizer_address, name: organizerName } : null,
    doc_url: row.doc_url,
    dismissed: row.dismissed_at
      ? { at: row.dismissed_at, by: row.dismissed_by ? { id: row.dismissed_by, name: names.get(row.dismissed_by) ?? 'Someone' } : null }
      : null,
  };
}

/** What a meeting holds, in a line: "Transcript and Gemini's notes". */
function meetingPackagesLine(subjects: string[]): string {
  const kinds = new Set(subjects.map(meetingPackageOf));
  const labels = (['transcript', 'notes'] as const).filter((kind) => kinds.has(kind)).map((kind) => MEETING_PACKAGE_LABELS[kind]);
  return labels.length ? labels.join(' and ') : 'Meeting notes';
}

interface ThreadEntry {
  thread: ThreadRow;
  meeting: MeetingRow | null;
  messages: StateMessageRow[];
  flags: ThreadFlags;
  sender: { name: string; address: string } | null;
  senders: { name: string; address: string }[];
  /** The red pill when a message in it is suspicious. */
  warning: SenderWarning | null;
  /** Each email with who wrote it, for the impostor rule. */
  checked: CheckedEmail[];
  /** The files sent in it, a file a reply sent again (the same bytes) once. */
  files: string[];
  /** The newest thing they asked that nobody answered. */
  asked: { who: string; what: string } | null;
  /** The older triage asked a person something and nobody answered. */
  asksPerson: boolean;
}

type FileRow = { id: string; sha256: string | null; filename: string | null; disposition: string | null; content_id: string | null };

/**
 * An email's newer marks, on a database that may not have them yet: when a
 * person said they replied (20261228204500_inbox_assistant.sql), and when it
 * last went back to the agent (20261125000200_followups.sql).
 */
async function readMarked<T>(read: (marks: string) => Promise<T>): Promise<T> {
  for (const marks of ['requeued_at, replied_at, ', 'requeued_at, ']) {
    try {
      return await read(marks);
    } catch (error) {
      if (!isMissingColumn(error)) throw error;
    }
  }
  return read('');
}

/** Every thread in the given inboxes with its messages' states, newest activity first. */
async function loadThreadEntries(service: SupabaseClient, inboxIds: string[], projectId: string | null, access: AccessContext, heldRead: Promise<ReadonlySet<string>>): Promise<ThreadEntry[]> {
  if (inboxIds.length === 0) return [];
  type MessageRow = StateMessageRow & Row & { triage: TriageStateRow[]; from_participant: { address: string; name: string }[]; attachments?: FileRow[] };
  const readMessages = (marks: string) => readIn<MessageRow>(inboxIds, (chunk, from, to, count) =>
    ctxSelect(comms(service), 'messages', `id, thread_id, status, subject, received_at, auth, reviewed_at, reviewed_by, kind, topic, forwarded_by_member_id, ${marks}${ROUTING_COLUMNS}, `
      + 'triage(id, message_id, outcome, urgent, category, plan_id, question_for_human, questions, created_at), attachments(id, sha256, filename, disposition, content_id), '
      + 'from_participant:participants(address, name)', count)
      .in('inbox_id', chunk).neq('status', 'receiving').eq('from_participant.kind', 'from').order('id').range(from, to));
  // One round: threads and their emails both read by inbox, each email with
  // its triage, its From and its files in the same request.
  const [onProject, threadRows, allMessages, owed, members, held] = await Promise.all([
    // A project's threads: every thread filed on it, whatever else it is filed on.
    projectId
      ? many<{ conversation_id: string }>(comms(service).from('conversation_projects').select('conversation_id').eq('project_id', projectId))
        .then((rows) => new Set(rows.map((row) => row.conversation_id)))
      : Promise.resolve(null),
    // A meeting's own row and the thread's reply drafts ride along, so the list stays four rounds.
    readIn<ThreadRow & Row & { meeting?: unknown }>(inboxIds, (chunk, from, to, count) =>
      ctxSelect(comms(service), 'conversations', `id, inbox_id, channel, subject_normalized, project_id, project_source, summary, last_message_at, muted_at, meeting:meetings(${MEETING_COLUMNS}), reply_drafts(status, copied_at, created_at, completed_at)`, count)
        .in('inbox_id', chunk).order('id').range(from, to)),
    readMarked(readMessages),
    // Every reply owed by a person at once: few are at any time.
    fetchAllRows<OwedReply>((from, to, count) =>
      ctxSelect(comms(service), 'reply_points', 'id, conversation_id, message_id, who, what, created_at', count)
        .eq('state', 'open').eq('to_agent', false).order('created_at').order('id').range(from, to) as PromiseLike<{ data: OwedReply[] | null; error: unknown; count?: number | null }>),
    // The team, in the same round: agents (an agent settling earlier mail is not a person marking the thread
    // handled, so a ready draft stays), and the names of teammates who forwarded mail, as the thread names them.
    many<{ id: string; name: string; role: string }>(service.from('team_members').select('id, name, role')),
    heldRead,
  ]);
  const messageRows = allMessages.map((message) => asViewed(message, held));
  const agentIds = new Set(members.filter((member) => member.role === 'agent').map((member) => member.id));
  const memberName = new Map(members.map((member) => [member.id, member.name]));
  const threads = await filterAssistantMail(service, access, threadRows.filter((thread) => !onProject || onProject.has(thread.id)), t => t.id);
  if (threads.length === 0) return [];
  const threadIds = new Set(threads.map((thread) => thread.id));
  const messages = messageRows.filter((message) => threadIds.has(message.thread_id));
  const triage = messages.flatMap((message) => message.triage ?? []);
  const senders = messages.flatMap((message) => (message.from_participant ?? []).slice(0, 1).map((from) => ({ message_id: message.id, ...from })));
  const latest = latestTriage(triage);
  const fromByMessage = new Map(senders.map((row) => [row.message_id, { name: row.name, address: row.address }]));
  const senderByMessage = new Map(messages.map((message) => [message.id, shownSender(message, fromByMessage.get(message.id))]));
  // Search also finds a forward by the teammate who sent it on.
  const forwarderByMessage = new Map(messages
    .filter((message) => message.routing_basis === 'forwarded_original')
    .map((message) => [message.id, fromByMessage.get(message.id)]));
  const byThread = new Map<string, StateMessageRow[]>();
  for (const message of messages) {
    const list = byThread.get(message.thread_id) ?? [];
    list.push(message);
    byThread.set(message.thread_id, list);
  }
  const owedByThread = new Map<string, OwedReply[]>();
  for (const point of owed) owedByThread.set(point.conversation_id, [...(owedByThread.get(point.conversation_id) ?? []), point]);
  const entries: ThreadEntry[] = [];
  for (const thread of threads) {
    const list = (byThread.get(thread.id) ?? []).sort((a, b) => (a.received_at < b.received_at ? -1 : a.received_at > b.received_at ? 1 : 0));
    if (list.length === 0) continue;
    const replies = owedByThread.get(thread.id) ?? [];
    const newestReply = replies[replies.length - 1];
    const files = (list as MessageRow[]).flatMap((message) => message.attachments ?? []).filter(isFile);
    const threadSenders = list.flatMap((message) => [senderByMessage.get(message.id), forwarderByMessage.get(message.id)])
      .filter((s): s is { name: string; address: string } => !!s);
    entries.push({
      thread,
      meeting: thread.channel === 'meeting' ? embeddedMeeting((thread as { meeting?: unknown }).meeting) : null,
      messages: list,
      flags: threadFlags(messageStates(list, (list as MessageRow[]).flatMap((message) => message.triage ?? []), replies), {
        meeting: thread.channel === 'meeting',
        has_files: files.length > 0,
        draft_ready: draftWaitsOn(thread, list, agentIds),
      }),
      sender: senderByMessage.get(list[list.length - 1].id) ?? null,
      senders: threadSenders,
      // The outer From is what was checked, so it is the one named; on a teammate's forward, as the forwarder (the thread's words).
      warning: senderWarning(list.map((message) => ({
        sender: fromByMessage.get(message.id) ?? null,
        original: message.routing_basis === 'forwarded_original' ? senderByMessage.get(message.id) ?? null : null,
        forwarder: message.routing_basis !== 'sender' && message.forwarded_by_member_id ? memberName.get(message.forwarded_by_member_id) ?? null : null,
        ...standingOf(message.auth),
      }))),
      checked: list.map((message) => ({ id: message.id, auth: message.auth, sender: senderByMessage.get(message.id) ?? null })),
      files: [...new Map(files.map((file) => [file.sha256 ?? file.id, file.filename ?? ''])).values()],
      asked: newestReply ? { who: newestReply.who, what: newestReply.what } : null,
      asksPerson: list.some((message) => asksByTriage(message, latest.get(message.id))),
    });
  }
  return entries.sort((a, b) => (a.thread.last_message_at < b.thread.last_message_at ? 1 : a.thread.last_message_at > b.thread.last_message_at ? -1 : 0));
}

export interface ThreadListFilters {
  inboxId: string | null;
  projectId: string | null;
  /** Only threads with an email linked to this task. */
  taskId?: string | null;
  tab: InboxTab;
  /** Within the view: only threads in this state (needs_you, needs_reply, new, handled, unassigned), or of this kind (meetings, attachments). */
  state?: InboxFilter | null;
  search: string;
  limit: number;
  offset: number;
}

interface EmailReminderRow extends Row {
  id: string;
  source_message_id: string;
  title: string;
  remind_on: string | null;
  status: 'open' | 'done';
  task_id: string | null;
  project_id: string | null;
  owner_id: string;
  created_by: string | null;
  created_at: string;
}

/**
 * Reminders that came from these emails, seen the way the app shows a
 * reminder anywhere else: a standalone one only to its owner or writer, one
 * on a project to whoever can open the project, and none whose task or
 * project is in the trash.
 */
async function emailReminders(ctx: InboxContext, messageIds: string[], openOnly: boolean): Promise<EmailReminderRow[]> {
  if (messageIds.length === 0) return [];
  const rows = await readIn<EmailReminderRow>(messageIds, (chunk, from, to, count) => {
    const query = ctxSelect(ctx.service, 'reminders', 'id, source_message_id, title, remind_on, status, task_id, project_id, owner_id, created_by, created_at', count)
      .in('source_message_id', chunk).is('deleted_at', null);
    return (openOnly ? query.eq('status', 'open') : query).order('id').range(from, to);
  });
  if (rows.length === 0) return [];
  const taskIds = [...new Set(rows.map((row) => row.task_id).filter((id): id is string => !!id))];
  const projectIds = [...new Set(rows.map((row) => row.project_id).filter((id): id is string => !!id))];
  const [liveTasks, liveProjects] = await Promise.all([
    taskIds.length ? readIn<{ id: string }>(taskIds, (chunk, from, to, count) =>
      ctxSelect(ctx.service, 'tasks', 'id', count).in('id', chunk).is('deleted_at', null).order('id').range(from, to)) : Promise.resolve([]),
    projectIds.length ? readIn<{ id: string }>(projectIds, (chunk, from, to, count) =>
      ctxSelect(ctx.service, 'projects', 'id', count).in('id', chunk).is('deleted_at', null).order('id').range(from, to)) : Promise.resolve([]),
  ]);
  const taskLive = new Set(liveTasks.map((row) => row.id));
  const projectLive = new Set(liveProjects.map((row) => row.id));
  return rows.filter((row) => {
    if (row.task_id && !taskLive.has(row.task_id)) return false;
    if (row.project_id && !projectLive.has(row.project_id)) return false;
    const mine = row.owner_id === ctx.memberId || row.created_by === ctx.memberId;
    return row.project_id ? mine || inboxReaches(ctx, row.project_id) : mine;
  });
}

/** What a page of list rows shows beyond the thread: snippets, why a quiet one needs nothing, linked tasks and open reminders. */
async function pageDetails(ctx: InboxContext, page: ThreadEntry[]) {
  const latestIds = page.map((entry) => entry.messages[entry.messages.length - 1].id);
  const pageMessageIds = page.flatMap((entry) => entry.messages.map((message) => message.id));
  const [bodies, risky, { links, liveTaskIds }, openReminders] = await Promise.all([
    readIn<QuietFacts & Row & { id: string; new_text: string | null; text_body: string | null }>(latestIds, (chunk, from, to, count) =>
      ctxSelect(comms(ctx.service), 'messages', 'id, new_text, text_body, sort_reason, triage(id, message_id, outcome, summary, created_at)', count).in('id', chunk).order('id').range(from, to)),
    riskyPlans(ctx.service, page.flatMap((entry) => entry.checked)),
    (async () => {
      const links = await readIn<{ id: string; message_id: string; task_id: string }>(pageMessageIds, (chunk, from, to, count) =>
        ctxSelect(comms(ctx.service), 'task_links', 'id, message_id, task_id', count).in('message_id', chunk).order('id').range(from, to));
      // Counts only cover tasks the member can open and that are not in the trash.
      const linkedTaskIds = [...new Set(links.map((link) => link.task_id))];
      const liveTasks = linkedTaskIds.length
        ? (await readIn<{ id: string; project_id: string }>(linkedTaskIds, (chunk, from, to, count) =>
            ctxSelect(ctx.service, 'tasks', 'id, project_id', count).in('id', chunk).is('deleted_at', null).order('id').range(from, to)))
            .filter((task) => inboxReaches(ctx, task.project_id))
        : [];
      return { links, liveTaskIds: new Set(liveTasks.map((task) => task.id)) };
    })(),
    // The open reminders these emails set, the same ones the thread shows.
    emailReminders(ctx, pageMessageIds, true),
  ]);
  return { bodies, risky, links, liveTaskIds, openReminders };
}

/** What says why an email needs nothing: how it was sorted, or what the agent made of it. */
interface QuietFacts { sort_reason: string | null; triage: { id: string; message_id: string; outcome: string; summary: string | null; created_at: string }[] }

/** Why a quiet conversation needs nothing, in a line; null while something in it waits, or when nobody said. */
function quietReason(newest: QuietFacts | undefined, waiting: WaitingThread, flags: ThreadFlags): string | null {
  if (!newest || waitsOnYou(waiting) || flags.has_new || waiting.suggestion_count > 0) return null;
  const read = latestTriage(newest.triage ?? []).values().next().value;
  // Sorted away from the Inbox, the sorting says why; in the Inbox it only says how it was read.
  const why = (read?.outcome === 'no_action' ? read.summary : null) ?? (waiting.in_inbox ? null : newest.sort_reason);
  return why ? snippetOf(why, 200) : null;
}

/**
 * What still waits on a person of the agent's plans, per conversation, as the
 * thread shows it: how many suggestions (a reply the agent noted is owed is
 * not one), and whether it asked a question. Read for every thread at once
 * (few wait at any time), so the waiting rule sees them all.
 */
async function waitingItems(ctx: InboxContext): Promise<Pick<WaitingContext, 'suggestions' | 'questions'> & { held: Set<string> }> {
  type Waiting = Row & { id: string; conversation_id: string; type: string };
  const { service } = ctx;
  const viewer = await planViewer(ctx);
  const all = await fetchAllRows<Waiting>((from, to, count) =>
    ctxSelect(comms(service), 'plan_items', viewer ? PLAN_RULE_COLUMNS : 'id, conversation_id, type', count)
      .eq('mode', 'live').in('state', ['pending', 'accepting']).order('id').range(from, to) as PromiseLike<{ data: Waiting[] | null; error: unknown; count?: number | null }>);
  // Only what this person may use is counted, and an email held by the rest alone waits for others.
  const withheld = await withheldIds(service, viewer, all);
  const rows = all.filter((row) => !withheld.has(row.id));
  const held = await heldForOthers(service, all, withheld);
  const suggestions = new Map<string, number>();
  for (const row of rows.filter(isPlanLine)) suggestions.set(row.conversation_id, (suggestions.get(row.conversation_id) ?? 0) + 1);
  return { suggestions, questions: new Set(rows.filter((row) => row.type === 'ask').map((row) => row.conversation_id)), held };
}

/** What the waiting rule reads beyond each thread's emails: what waits of its plans, mail nobody read, and the inboxes this member acts on. */
interface WaitingContext {
  suggestions: Map<string, number>;
  /** Conversations whose plan asks a person something. */
  questions: Set<string>;
  /** Mail an agent should have read by now. */
  unread: Map<string, UnreadNotice>;
  /** Inboxes the member triages: only there may they confirm a project. */
  triaged: Set<string>;
}

/** Resolve list and badge access from one snapshot of the inboxes and memberships. */
async function waitingScope(ctx: InboxContext) {
  const [{ reader, triager }, inboxes] = await Promise.all([inboxRoles(ctx), inboxOwners(ctx.service)]);
  const policy = reader.manage && reader.owner && inboxes.some(row => row.owner_member_id)
    ? { ...reader, ownersReadPersonal: await ownersReadPersonalInboxes(ctx.service) }
    : reader;
  const visible = inboxes.filter(row => readsInbox(row, policy));
  const triaged = new Set(canTriageInbox(ctx) ? visible.filter(row => triagesInbox(row, triager)).map(row => row.id) : []);
  return { readable: visible.map(row => row.id), triaged };
}

/** The threads, and what the waiting rule reads beside them. */
async function threadsWaiting(ctx: InboxContext, scope: string[], projectId: string | null, triaged: Set<string>, inboxes?: Promise<InboxSummary[]>): Promise<{ entries: ThreadEntry[]; context: WaitingContext }> {
  const waiting = waitingItems(ctx);
  const [entries, { held: _held, ...items }] = await Promise.all([loadThreadEntries(ctx.service, scope, projectId, ctx.access, waiting.then((read) => read.held)), waiting]);
  const unread = await unreadThreads(ctx, entries.map(({ thread, messages }) => ({ id: thread.id, inbox_id: thread.inbox_id, muted_at: thread.muted_at, messages })), inboxes);
  return { entries, context: { ...items, unread, triaged } };
}

/** A thread as the one waiting rule (waitsOnYou) reads it for this member. */
function entryWaiting(entry: ThreadEntry, context: WaitingContext): WaitingThread {
  return waitingOf(entry.flags, {
    suggestion_count: context.suggestions.get(entry.thread.id) ?? 0,
    confirm_project: isAgentChoice(entry.thread.project_source) && context.triaged.has(entry.thread.inbox_id),
    unread: context.unread.has(entry.thread.id),
  });
}

/**
 * A search word as one quoted full-text prefix: "roof" finds "roofing", and
 * acme.com, dana@acme.com, INV-2041 or 3.5k stay whole, so Postgres splits
 * them exactly as it split the stored text. Quotes and backslashes are escaped.
 */
function bodyQuery(word: string): string | null {
  if (!/[\p{L}\p{N}]/u.test(word)) return null;
  return `'${word.toLowerCase().replace(/\\/g, '\\\\').replace(/'/g, "''")}':*`;
}

/** The shortest word searched in email text: shorter ones match nearly every email. */
const BODY_WORD_MIN = 3;

/**
 * For each search word of three letters or more, the threads with an email
 * whose text holds it (as a prefix). One indexed read per word, all at once
 * (pm.inbox_body_search, 20261212150000_inbox_body_search.sql).
 */
async function bodyMatches(service: SupabaseClient, inboxIds: string[], search: string): Promise<Map<string, Set<string>>> {
  const words = [...new Set(search.toLowerCase().split(/\s+/).filter((word) => word.length >= BODY_WORD_MIN))];
  const matches = new Map<string, Set<string>>();
  if (!inboxIds.length) return matches;
  await Promise.all(words.map(async (word) => {
    const query = bodyQuery(word);
    if (!query) return;
    const { data, error } = await comms(service).rpc('inbox_body_search', { p_inbox_ids: inboxIds, p_query: query });
    if (error) throw new InboxError(500, error.message);
    matches.set(word, new Set((data as string[] | null) ?? []));
  }));
  return matches;
}

/** Every word of the search is in the thread's own words, or (three letters or more) in its emails' text. */
function matchesThread(search: string, haystack: readonly (string | null | undefined)[], body: Map<string, Set<string>>, threadId: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((word) => matchesSearch(word, haystack) || !!body.get(word)?.has(threadId));
}

export async function listThreads(ctx: InboxContext, filters: ThreadListFilters): Promise<InboxThreadList> {
  if (!canReadInbox(ctx)) throw new InboxError(403, 'Forbidden');
  const { readable, triaged } = await waitingScope(ctx);
  const inboxId = filters.inboxId ? assertId(filters.inboxId, 'inbox_id') : null;
  const projectId = filters.projectId ? assertId(filters.projectId, 'project_id') : null;
  if (inboxId && !readable.includes(inboxId)) throw new InboxError(403, 'You cannot read this inbox');
  const scope = inboxId ? [inboxId] : readable;
  // The inbox names (with their handlers) are read alongside and awaited only once needed.
  const inboxesRead = inboxSummaries(ctx, readable);
  inboxesRead.catch(() => undefined);
  const search = filters.search.trim();
  // Read alongside the threads: what the waiting rule needs, and a search's matches in email text.
  const [{ entries, context: waitingRead }, bodyRead] = await Promise.all([
    threadsWaiting(ctx, scope, projectId, triaged, inboxesRead),
    search ? bodyMatches(ctx.service, scope, search) : Promise.resolve(new Map<string, Set<string>>()),
  ]);
  // The inbox for one task: threads with any email linked to it.
  let taskThreads: Set<string> | null = null;
  if (filters.taskId) {
    const taskId = assertId(filters.taskId, 'task_id');
    const linked = await many<{ message_id: string }>(comms(ctx.service).from('task_links').select('message_id').eq('task_id', taskId));
    const messageIds = new Set(linked.map((link) => link.message_id));
    taskThreads = new Set(entries.filter((entry) => entry.messages.some((message) => messageIds.has(message.id))).map((entry) => entry.thread.id));
  }
  const inTask = taskThreads ? entries.filter((entry) => taskThreads!.has(entry.thread.id)) : entries;
  // A search matches the projects threads are filed on, so it reads them for every
  // thread first; the plain list reads them for its page only, alongside the rest.
  // Only reachable project names: search must not reveal another project's threads either.
  const [searchFiled, searchInboxes] = search
    ? await Promise.all([threadProjects(ctx, inTask.map((entry) => entry.thread.id)), inboxesRead])
    : [null, null];
  const searchInboxNames = new Map((searchInboxes ?? []).map((inbox) => [inbox.id, inbox.name]));
  // Subject, sender, project, inbox, file names and the agent's summary; words of three letters or more also the emails' text.
  const searched = searchFiled
    ? inTask.filter((entry) => matchesThread(search, [
        ...entry.messages.map((message) => message.subject),
        ...entry.senders.flatMap((sender) => [sender.name, sender.address]),
        ...(searchFiled.get(entry.thread.id) ?? []).filter((project) => inboxReaches(ctx, project.id)).map((project) => project.name),
        searchInboxNames.get(entry.thread.inbox_id),
        entry.thread.summary,
        entry.meeting?.title,
        ...entry.files,
      ], bodyRead, entry.thread.id))
    : inTask;
  const counts = tabCounts(searched.map((entry) => ({ flags: entry.flags, project_id: entry.thread.project_id })));
  const state = filters.state ?? null;
  const waiting = new Map(searched.map((entry) => [entry.thread.id, entryWaiting(entry, waitingRead)]));
  const waits = (entry: ThreadEntry) => waitsOnYou(waiting.get(entry.thread.id)!);
  // What waits on the reader comes first, newest first; then the rest, newest first (entries come newest first).
  const inTab = searched
    .filter((entry) => threadInTab(entry.flags, entry.thread.project_id, filters.tab)
      && (!state || threadInTab(entry.flags, entry.thread.project_id, state)))
    .sort((a, b) => Number(waits(b)) - Number(waits(a)));
  const waitingCount = inTab.filter(waits).length;
  const page = inTab.slice(filters.offset, filters.offset + filters.limit);

  const [inboxes, names, filed, latestCode, { bodies, risky, links, liveTaskIds, openReminders }, dismissers] = await Promise.all([
    inboxesRead,
    projectNames(ctx, page.map((entry) => entry.thread.project_id)),
    searchFiled ?? threadProjects(ctx, page.map((entry) => entry.thread.id)),
    // A search or a task looks for something else; the pinned code is for the plain list.
    actingForOf(ctx.access) || search || filters.taskId ? null : freshCode(ctx, inTask),
    pageDetails(ctx, page),
    memberNames(ctx.service, page.map((entry) => entry.meeting?.dismissed_by)),
  ]);
  const inboxNames = new Map(inboxes.map((inbox) => [inbox.id, inboxDisplayName(inbox, ctx.memberId)]));
  const bodyById = new Map(bodies.map((row) => [row.id, row]));
  const threads: InboxThreadSummary[] = page.map((entry) => {
    const latest = entry.messages[entry.messages.length - 1];
    const body = bodyById.get(latest.id);
    const ids = new Set(entry.messages.map((message) => message.id));
    const meeting = entry.meeting ? meetingSummary(entry.meeting, dismissers) : null;
    return {
      id: entry.thread.id,
      inbox_id: entry.thread.inbox_id,
      inbox_name: inboxNames.get(entry.thread.inbox_id) ?? '',
      channel: entry.thread.channel ?? 'email',
      meeting,
      // A meeting is known by its title; its packages' subjects repeat it.
      subject: meeting?.title || latest.subject || entry.thread.subject_normalized || '',
      project: entry.thread.project_id && entry.thread.project_source
        ? { id: entry.thread.project_id, name: projectLabel(ctx, names, entry.thread.project_id), source: entry.thread.project_source }
        : null,
      projects: filed.get(entry.thread.id) ?? [],
      last_message_at: entry.thread.last_message_at,
      message_count: entry.messages.length,
      sender: entry.sender,
      // A meeting's text describes its packages; what it holds says more.
      snippet: entry.thread.channel === 'meeting'
        ? meetingPackagesLine(entry.messages.map((message) => message.subject))
        : snippetOf(body?.new_text || body?.text_body),
      state: entry.flags.state,
      needs_you: entry.flags.needs_you,
      needs_reply: entry.flags.needs_reply,
      has_new: entry.flags.has_new,
      urgent: entry.flags.urgent,
      untrusted: entry.flags.untrusted,
      standing: entry.flags.standing,
      sender_warning: entry.warning,
      draft_ready: entry.flags.draft_ready,
      impostor: threadImpostor(entry.checked.map((message) => ({ ...message, plan_risky_ask: risky.has(message.id) }))),
      unread: waitingRead.unread.get(entry.thread.id) ?? null,
      quiet_reason: quietReason(body, waiting.get(entry.thread.id)!, entry.flags),
      asked: entry.asked,
      question: entry.asksPerson || waitingRead.questions.has(entry.thread.id),
      attachment_count: entry.files.length,
      summary: entry.thread.summary ?? null,
      ...(() => {
        const taskIds = new Set(links.filter((link) => ids.has(link.message_id) && liveTaskIds.has(link.task_id)).map((link) => link.task_id));
        return { task_count: taskIds.size, reminder_count: openReminders.filter((reminder) => ids.has(reminder.source_message_id)).length };
      })(),
      suggestion_count: waiting.get(entry.thread.id)!.suggestion_count,
      confirm_project: waiting.get(entry.thread.id)!.confirm_project,
      reviewed: entry.flags.reviewed,
      can_triage: waitingRead.triaged.has(entry.thread.inbox_id),
      waits_on_you: waits(entry),
      place: threadPlace(entry.flags),
    };
  });
  // Members always know when Owners can read personal inboxes: one line on the Inbox while it is on.
  const ownersReadPersonal = inboxes.some((inbox) => inbox.owner) ? await ownersReadPersonalInboxes(ctx.service) : false;
  return { inboxes, threads, total: inTab.length, counts, latest_code: latestCode, owners_read_personal: ownersReadPersonal, waiting: waitingCount };
}

/** The newest one-time code that arrived in the last CODE_PIN_MINUTES, with the code read from it. */
async function freshCode(ctx: InboxContext, entries: ThreadEntry[]): Promise<InboxLatestCode | null> {
  const since = new Date(Date.now() - CODE_PIN_MINUTES * 60_000).toISOString();
  const newest = entries
    .filter((entry) => entry.flags.code)
    .map((entry) => ({ entry, message: entry.messages[entry.messages.length - 1] }))
    .filter(({ message }) => message.received_at >= since)
    .sort((a, b) => (a.message.received_at < b.message.received_at ? 1 : -1))[0];
  if (!newest) return null;
  const body = await one<{ new_text: string | null; text_body: string | null }>(comms(ctx.service).from('messages')
    .select('new_text, text_body').eq('id', newest.message.id).maybeSingle());
  return {
    thread_id: newest.entry.thread.id,
    sender: newest.entry.sender,
    code: codeIn(newest.message.subject ?? '', body?.new_text || body?.text_body),
    received_at: newest.message.received_at,
  };
}

/**
 * Senders of these filtered pitches who pitched before (another email the
 * agent read as outreach) and have no rule filtering them yet: a person is
 * offered to always filter them.
 */
async function repeatPitchSenders(service: SupabaseClient, pitches: { id: string; address: string }[]): Promise<Set<string>> {
  const addresses = [...new Set(pitches.map((pitch) => pitch.address).filter(Boolean))];
  if (addresses.length === 0) return new Set();
  const own = new Set(pitches.map((pitch) => pitch.id));
  const [fromRows, rules] = await Promise.all([
    many<{ message_id: string; address: string }>(comms(service).from('participants').select('message_id, address').eq('kind', 'from').in('address', addresses)),
    many<{ match_value: string }>(comms(service).from('sender_rules').select('match_value')
      .eq('match_kind', 'address').in('match_value', addresses).eq('action', 'ignore').is('topic', null).is('disabled_at', null)),
  ]);
  const others = fromRows.filter((row) => !own.has(row.message_id));
  if (others.length === 0) return new Set();
  const pitched = await many<{ message_id: string }>(comms(service).from('triage').select('message_id')
    .in('message_id', [...new Set(others.map((row) => row.message_id))]).eq('category', 'outreach'));
  const pitchedIds = new Set(pitched.map((row) => row.message_id));
  const filtered = new Set(rules.map((rule) => rule.match_value));
  return new Set(others.filter((row) => pitchedIds.has(row.message_id) && !filtered.has(row.address)).map((row) => row.address));
}

/** Threads waiting on a person, by how badly, across every inbox the member reads (the sidebar badge). */
export async function attentionCount(ctx: InboxContext): Promise<InboxAttention> {
  if (!canReadInbox(ctx)) return attentionCounts([]);
  const { readable, triaged } = await waitingScope(ctx);
  const { entries, context } = await threadsWaiting(ctx, readable, null, triaged);
  return attentionCounts(entries.map((entry) => entryWaiting(entry, context)));
}

export async function loadReadableThread(ctx: InboxContext, threadId: string): Promise<ThreadRow> {
  if (!canReadInbox(ctx)) throw new InboxError(403, 'Forbidden');
  const id = assertId(threadId, 'thread id');
  const thread = await one<ThreadRow & Row>(comms(ctx.service).from('conversations')
    .select('id, inbox_id, channel, subject_normalized, project_id, project_source, summary, last_message_at, muted_at, reply_drafts(status, copied_at, created_at, completed_at)').eq('id', id).maybeSingle());
  // An inbox the member cannot read looks like no thread at all.
  if (!thread || !(await inboxStanding(ctx, thread.inbox_id)).reads) throw new InboxError(404, 'Thread not found');
  if (!(await filterAssistantMail(ctx.service, ctx.access, [thread], t => t.id)).length) throw new InboxError(404, 'Thread not found');
  return thread;
}

/**
 * A thread to act on (file it, mark it handled, send it back, settle the
 * agent's work): readable, and in an inbox the member triages
 * (inbox-visibility.ts: a shared inbox with triage or manage, their own
 * personal inbox, or one shared with them while they hold triage). Unreadable
 * is 404, as for reading; readable but not theirs to act on is 403.
 */
export async function loadTriageableThread(ctx: InboxContext, threadId: string): Promise<ThreadRow> {
  if (!canTriageInbox(ctx)) throw new InboxError(403, TRIAGE_DENIED);
  const thread = await loadReadableThread(ctx, threadId);
  if (!(await inboxStanding(ctx, thread.inbox_id)).triages) throw new InboxError(403, TRIAGE_DENIED);
  return thread;
}

/**
 * The same check by the inbox alone, for work whose thread is already known
 * from its own row (a plan item's message): readable (else 404 Thread not
 * found) and the member's to act on (else 403). Asked again in the same
 * request (a bulk action), it reads nothing.
 */
export async function assertTriagesInbox(ctx: InboxContext, inboxId: string): Promise<void> {
  if (!canTriageInbox(ctx)) throw new InboxError(403, TRIAGE_DENIED);
  if (!canReadInbox(ctx)) throw new InboxError(403, 'Forbidden');
  const standing = await inboxStanding(ctx, inboxId);
  if (!standing.reads) throw new InboxError(404, 'Thread not found');
  if (!standing.triages) throw new InboxError(403, TRIAGE_DENIED);
}

/**
 * The member as a reader and a triager on the request's channel, read once
 * per request (lib/api/request-memo.ts): their inbox links (one read for
 * both), and whether shared inboxes are groups yet when they manage inboxes.
 * Mirrors readableInboxIdsFor and memberTriagesInbox (inbox-visibility.ts).
 */
async function inboxRoles(ctx: InboxContext): Promise<{ reader: InboxReader; triager: InboxTriager }> {
  const channel = inboxChannel(ctx);
  return memoized(`inbox-roles:${ctx.memberId}:${channel}`, async () => {
    const manage = hasPermission(ctx.access, 'inbound_email.manage', channel);
    const triage = hasPermission(ctx.access, 'inbound_email.triage', channel);
    const moduleOn = isModuleEnabled(ctx.access, 'inbox');
    const onlyOwnedBy = actingForOf(ctx.access);
    const asked = askedInboxOf(ctx.access);
    // Whoever triages or manages acts on every shared inbox they read; only someone without either needs their handler roles.
    const [links, applied] = await Promise.all([
      inboxLinks(ctx.service, ctx.memberId, { handles: !(manage || triage), personId: onlyOwnedBy }),
      manage ? inboxGroupsApplied(ctx.service) : Promise.resolve(true),
    ]);
    return {
      reader: {
        memberId: ctx.memberId, moduleOn, manage,
        sharedGrants: channel === 'api' || hasPermission(ctx.access, 'inbound_email.read', 'app'),
        // Read only when it decides (a personal inbox, below).
        ownersReadPersonal: false,
        owner: ctx.access.role === 'owner',
        manageReadsShared: !applied,
        granted: links.granted,
        onlyOwnedBy, asked: asked.reads,
      },
      triager: {
        memberId: ctx.memberId, moduleOn, manage, triage,
        personal: hasPermission(ctx.access, 'inbound_email.personal', 'app'),
        granted: links.granted, handles: links.handles, onlyOwnedBy, asked: asked.triages,
      },
    };
  });
}

/** Whether the member reads an inbox, and acts on it, once per inbox per request. */
async function inboxStanding(ctx: InboxContext, inboxId: string): Promise<{ reads: boolean; triages: boolean }> {
  return memoized(`inbox-standing:${ctx.memberId}:${inboxChannel(ctx)}:${inboxId}`, async () => {
    const [owner, { reader, triager }] = await Promise.all([
      memoized(`inbox-owner:${inboxId}`, () => inboxOwnerOf(ctx.service, inboxId)),
      inboxRoles(ctx),
    ]);
    if (owner === undefined || !reader.moduleOn) return { reads: false, triages: false };
    const inbox = { id: inboxId, owner_member_id: owner };
    let reads = readsInbox(inbox, reader);
    // Owners read personal inboxes under the workspace switch: only then does it decide.
    if (!reads && owner && reader.manage) {
      reads = readsInbox(inbox, { ...reader, ownersReadPersonal: await memoized('owners-read-personal', () => ownersReadPersonalInboxes(ctx.service)) });
    }
    return { reads, triages: reads && triagesInbox(inbox, triager) };
  });
}

/** Ours, never remembered as a client's: the team's, the inboxes', your addresses, and any address on one of your domains. */
export async function ownAddresses(service: SupabaseClient): Promise<Pick<Set<string>, 'has'>> {
  const [members, inboxes, yours, domains] = await Promise.all([
    many<{ email: string | null }>(service.from('team_members').select('email')),
    many<{ address: string; routing_address: string }>(comms(service).from('inboxes').select('address, routing_address')),
    many<{ routing_address: string | null; public_address: string | null }>(comms(service).from('endpoints').select('routing_address, public_address')),
    many<{ domain: string }>(comms(service).from('own_domains').select('domain')),
  ]);
  const ownDomains = new Set(domains.map((row) => row.domain));
  const own = new Set<string>();
  for (const member of members) if (member.email) own.add(member.email.trim().toLowerCase());
  for (const inbox of inboxes) { own.add(inbox.address); own.add(inbox.routing_address); }
  // Your addresses: most have no relay address of their own.
  for (const row of yours) { if (row.routing_address) own.add(row.routing_address); if (row.public_address) own.add(row.public_address); }
  return { has: (address: string) => own.has(address) || ownDomains.has(address.slice(address.lastIndexOf('@') + 1)) };
}

async function rememberableSenders(service: SupabaseClient, people: { address: string; name: string }[]): Promise<RememberableSender[]> {
  const own = await ownAddresses(service);
  const seen = new Map<string, string>();
  // Newest first, so the latest client sender leads.
  for (const person of [...people].reverse()) {
    if (own.has(person.address) || seen.has(person.address)) continue;
    seen.set(person.address, person.name);
  }
  const addresses = [...seen.keys()];
  if (addresses.length === 0) return [];
  const domains = [...new Set(addresses.flatMap((address) => [domainOf(address), organizationalDomain(domainOf(address))]))];
  const [contactRows, domainRows, senderRows] = await Promise.all([
    many<{ contact_id: string; email: string }>(service.from('contact_emails').select('contact_id, email').in('email', addresses)),
    many<{ domain: string; project_id: string }>(comms(service).from('client_domains').select('domain, project_id').in('domain', domains)),
    many<{ address: string; project_id: string }>(comms(service).from('client_addresses').select('address, project_id').in('address', addresses)),
  ]);
  const contactIds = [...new Set(contactRows.map((row) => row.contact_id))];
  const links = contactIds.length
    ? await many<{ contact_id: string; project_id: string }>(service.from('project_contacts').select('contact_id, project_id').in('contact_id', contactIds))
    : [];
  return addresses.map((address) => {
    const host = domainOf(address);
    const org = organizationalDomain(host);
    const mine = contactRows.filter((row) => row.email === address).map((row) => row.contact_id);
    return {
      address,
      name: seen.get(address) ?? '',
      domain: org,
      domain_is_public: isPublicEmailDomain(host) || isPublicEmailDomain(org),
      contact_ids: mine,
      mapped_project_ids: [...new Set([
        ...links.filter((link) => mine.includes(link.contact_id)).map((link) => link.project_id),
        ...senderRows.filter((row) => row.address === address).map((row) => row.project_id),
      ])],
      domain_project_ids: [...new Set(domainRows.filter((row) => row.domain === host || row.domain === org).map((row) => row.project_id))],
    };
  });
}

export async function threadDetail(ctx: InboxContext, threadId: string): Promise<InboxThreadDetail> {
  const thread = await loadReadableThread(ctx, threadId);
  const service = ctx.service;
  const read = (marks: string) => many<Row & StateMessageRow>(comms(service).from('messages')
    .select(`id, channel, status, subject, received_at, sent_at, text_body, html_body, new_text, is_forward, internet_message_id, auth, auto_mail_reason, kind, topic, sort_action, sort_reason, sender_rule_id, superseded_by, reviewed_at, reviewed_by, forwarded_by_member_id, ${marks}${ROUTING_COLUMNS}`)
    .eq('thread_id', thread.id).neq('status', 'receiving').order('received_at', { ascending: true }).order('id'));
  const [stored, plans] = await Promise.all([readMarked(read), threadPlans(ctx, thread.id)]);
  const messages = stored.map((message) => asViewed(message, plans.held));
  if (actingForOf(ctx.access) && messages.some(isVerificationMail)) throw new InboxError(404, 'Thread not found');
  const ids = messages.map((message) => message.id as string);
  const [inbox] = await inboxSummaries(ctx, [thread.inbox_id]);
  // Looked up alongside the reads below; a slow DNS answer is just "not known".
  const mailHost = inbox?.address ? inboxMailHost(inbox.address) : Promise.resolve(null);
  const [recipients, attachments, triageRows, links, candidates, reminderRows, answerRows, meetingRow] = await Promise.all([
    readIn<Row & { message_id: string; kind: string; address: string; name: string; contact_id: string | null; position: number }>(ids, (chunk, from, to, count) =>
      ctxSelect(comms(service), 'participants', 'id, message_id, kind, address, name, contact_id, position', count).in('message_id', chunk).order('id').range(from, to)),
    readIn<Row>(ids, (chunk, from, to, count) =>
      ctxSelect(comms(service), 'attachments', 'id, message_id, position, filename, content_type, size_bytes, sha256, skipped_reason, uploaded_at, agent_label, content_id', count)
        .in('message_id', chunk).order('id').range(from, to)),
    readIn<Row & TriageStateRow & { summary: string }>(ids, (chunk, from, to, count) =>
      ctxSelect(comms(service), 'triage', 'id, message_id, member_id, plan_id, outcome, urgent, summary, question_for_human, questions, suggested_reply, category, created_at', count)
        .in('message_id', chunk).order('id').range(from, to)),
    readIn<Row & { message_id: string; task_id: string }>(ids, (chunk, from, to, count) =>
      ctxSelect(comms(service), 'task_links', 'id, message_id, task_id, relation, triage_id, linked_by, created_at', count).in('message_id', chunk).order('id').range(from, to)),
    readIn<Row & { message_id: string; project_id: string; reason: CandidateReason }>(ids, (chunk, from, to, count) =>
      ctxSelect(comms(service), 'message_candidates', 'message_id, project_id, reason', count).in('message_id', chunk).order('message_id').order('project_id').order('reason').range(from, to)),
    emailReminders(ctx, ids, false),
    readIn<{ id: string; message_id: string; triage_id: string; answer: string; answered_by: string | null; created_at: string }>(ids, (chunk, from, to, count) =>
      ctxSelect(comms(service), 'answers', 'id, message_id, triage_id, answer, answered_by, created_at', count).in('message_id', chunk).order('id').range(from, to)),
    thread.channel === 'meeting'
      ? one<MeetingRow & Row>(comms(service).from('meetings').select(MEETING_COLUMNS).eq('conversation_id', thread.id).maybeSingle())
      : Promise.resolve(null),
  ]);
  const latest = latestTriage(triageRows);
  // Who sent each email, as sorting saw it: a teammate's forward by its original sender.
  const senderAddress = (row: Row): string => ((row.routing_basis === 'forwarded_original' && row.original_from_address)
    || recipients.find((r) => r.message_id === row.id && r.kind === 'from')?.address || '') as string;
  const repeatPitchers = await repeatPitchSenders(service, messages
    .filter((row) => row.status === 'ignored' && latest.get(row.id as string)?.category === 'outreach')
    .map((row) => ({ id: row.id as string, address: senderAddress(row) })));
  const taskIds = [...new Set([...links.map((link) => link.task_id), ...plans.taskIds])];
  const tasks = taskIds.length
    ? await readIn<PlanTask & { created_by: string | null }>(taskIds, (chunk, from, to, count) =>
        ctxSelect(service, 'tasks', `${PLAN_TASK_COLUMNS}, created_by`, count).in('id', chunk).is('deleted_at', null).order('id').range(from, to))
    : [];
  const linkedBy = await linkMaker(service, links, new Map(tasks.map((task) => [task.id, task.created_by])));
  const [names, team, filed, taskFacts, unread] = await Promise.all([
    projectNames(ctx, [thread.project_id, ...candidates.map((row) => row.project_id), ...tasks.map((task) => task.project_id), ...plans.projectIds]),
    teamMembers(service, [
      ...[...latest.values()].map((row) => row.member_id as string | null),
      ...messages.map((row) => row.reviewed_by as string | null),
      ...messages.map((row) => row.forwarded_by_member_id as string | null),
      ...answerRows.map((row) => row.answered_by),
      ...messages.map((row) => senderCheckOf(row.auth)?.by),
      meetingRow?.dismissed_by,
      ...plans.memberIds,
    ]),
    threadProjects(ctx, [thread.id]),
    planTaskFacts(ctx, plans.items, tasks),
    unreadThreads(ctx, [{ id: thread.id, inbox_id: thread.inbox_id, muted_at: thread.muted_at, messages }], inbox ? Promise.resolve([inbox]) : undefined),
  ]);
  const people = new Map(team.map((member) => [member.id, member.name]));

  const peopleOf = (messageId: string, kind: string): InboxPerson[] => recipients
    .filter((row) => row.message_id === messageId && row.kind === kind)
    .sort((a, b) => a.position - b.position)
    .map((row) => ({ address: row.address, name: row.name, contact_id: row.contact_id }));

  const presented: InboxMessage[] = messages.map((row) => {
    const id = row.id as string;
    const triageRow = latest.get(id);
    const auth = (row.auth ?? {}) as Row;
    const status = row.status as MessageStatus;
    const check = senderCheckOf(auth);
    const memberId = (triageRow?.member_id as string | null) ?? null;
    const reviewedBy = (row.reviewed_by as string | null) ?? null;
    const forwardedBy = (row.forwarded_by_member_id as string | null) ?? null;
    const basis = ((row.routing_basis as RoutingBasis | null) ?? 'sender');
    const channel = (row.channel as InboxChannel | null) ?? 'email';
    return {
      id,
      channel,
      meeting_package: channel === 'meeting' ? meetingPackageOf(row.subject as string) : null,
      status,
      subject: (row.subject as string) ?? '',
      internet_message_id: realMessageId(row.internet_message_id as string | null),
      received_at: row.received_at as string,
      sent_at: (row.sent_at as string | null) ?? null,
      from: peopleOf(id, 'from')[0] ?? null,
      to: peopleOf(id, 'to'),
      cc: peopleOf(id, 'cc'),
      is_forward: Boolean(row.is_forward),
      routing_basis: basis,
      forwarded_by: forwardedBy && basis !== 'sender' ? { member_id: forwardedBy, name: people.get(forwardedBy) ?? 'A teammate' } : null,
      original_sender: basis === 'forwarded_original' ? shownSender(row, null) : null,
      trust: {
        level: trustOf(auth),
        reason: (auth.reason as string | null) ?? null,
        spf: (auth.spf as string | null) ?? null,
        dkim: (auth.dkim as string | null) ?? null,
        dmarc: (auth.dmarc as string | null) ?? null,
        ...standingOf(auth),
        check: check ? { verdict: check.verdict, by: people.get(check.by) ?? 'Someone', at: check.at } : null,
      },
      auto_mail_reason: (row.auto_mail_reason as string | null) ?? null,
      sorting: row.kind ? {
        kind: row.kind as InboxSorting['kind'],
        topic: (row.topic as InboxSorting['topic']) ?? null,
        action: (row.sort_action as InboxSorting['action']) ?? null,
        reason: (row.sort_reason as string | null) ?? null,
        rule_id: (row.sender_rule_id as string | null) ?? null,
        superseded_by: (row.superseded_by as string | null) ?? null,
      } : null,
      new_text: (row.new_text as string | null) ?? null,
      text_body: (row.text_body as string | null) ?? null,
      html_body: (row.html_body as string | null) ?? null,
      attachments: attachments
        .filter((attachment) => attachment.message_id === id)
        .sort((a, b) => Number(a.position) - Number(b.position))
        .map((attachment): InboxAttachment => ({
          id: attachment.id as string,
          filename: (attachment.filename as string) || 'attachment',
          content_type: attachment.content_type as string,
          size_bytes: attachment.size_bytes == null ? null : Number(attachment.size_bytes),
          kind: attachmentKind(attachment.content_type as string, attachment.filename as string),
          available: !attachment.skipped_reason && !!attachment.uploaded_at,
          skipped_reason: (attachment.skipped_reason as string | null) ?? null,
          agent_label: (attachment.agent_label as string | null) ?? null,
          content_id: attachment.content_id ? normalizeContentId(attachment.content_id as string) : null,
          sha256: (attachment.sha256 as string | null) ?? null,
        })),
      triage: triageRow ? {
        id: triageRow.id,
        outcome: plans.held.has(id) && triageRow.outcome === 'needs_human'
          ? (plans.points.some((point) => point.message_id === id && point.state === 'open' && !point.to_agent) ? 'needs_reply' : 'no_action')
          : triageRow.outcome as TriageOutcome,
        urgent: Boolean(triageRow.urgent),
        // A plan's triage carries the plan's own summary.
        summary: triageRow.plan_id && plans.partial.has(triageRow.plan_id) ? '' : triageRow.summary as string,
        // One the agent took back asks nothing any more.
        question_for_human: plans.askWithdrawn(triageRow.plan_id) ? null : triageRow.question_for_human ?? null,
        questions: plans.askWithdrawn(triageRow.plan_id) ? null : triageRow.questions ?? null,
        suggested_reply: (triageRow.suggested_reply as string | null) ?? null,
        category: (triageRow.category as TriageCategory | null) ?? null,
        member: memberId ? { id: memberId, name: people.get(memberId) ?? 'Agent' } : null,
        created_at: triageRow.created_at,
      } : null,
      // The newest answer to the question this triage asked.
      answer: (() => {
        const answer = answerRows
          .filter((row) => row.message_id === id && row.triage_id === triageRow?.id)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        return answer ? {
          text: answer.answer,
          by: answer.answered_by ? { id: answer.answered_by, name: people.get(answer.answered_by) ?? 'Someone' } : null,
          at: answer.created_at,
        } : null;
      })(),
      // A trashed task drops off the thread until it is restored.
      linked_tasks: links
        .filter((link) => link.message_id === id && tasks.some((t) => t.id === link.task_id))
        .map((link): InboxLinkedTask => {
          const task = tasks.find((t) => t.id === link.task_id);
          // A task in a project the member cannot reach keeps its ids, never its title or status.
          const visible = !!task && inboxReaches(ctx, task.project_id);
          return {
            task_id: link.task_id,
            relation: link.relation as TaskLinkRelation,
            by: linkedBy(link),
            title: visible ? task.title : null,
            status: visible ? task.status : null,
            project_id: task?.project_id ?? null,
            project_name: task ? projectLabel(ctx, names, task.project_id) : null,
          };
        }),
      reminders: reminderRows
        .filter((reminder) => reminder.source_message_id === id)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
        .map((reminder): InboxReminder => ({
          id: reminder.id,
          title: reminder.title as string,
          remind_on: reminder.remind_on ? String(reminder.remind_on).slice(0, 10) : null,
          status: reminder.status as 'open' | 'done',
          task_id: (reminder.task_id as string | null) ?? null,
          mine: reminder.owner_id === ctx.memberId,
          created_by: reminder.created_by ?? null,
        })),
      plan: plans.forMessage(id, (projectId) => projectLabel(ctx, names, projectId), (taskId) => {
        const task = tasks.find((t) => t.id === taskId);
        return task && inboxReaches(ctx, task.project_id) ? task.title : null;
      }, {
        task: (taskId) => tasks.some((t) => t.id === taskId && t.status === 'done'),
        reminder: (reminderId) => reminderRows.some((r) => r.id === reminderId && r.status === 'done'),
      }, { member: (memberId) => people.get(memberId) ?? null, taskNow: (taskId) => tasks.find((t) => t.id === taskId && inboxReaches(ctx, t.project_id)), ...taskFacts }),
      reply_points: plans.points.filter((point) => point.message_id === id).map((point): InboxReplyPoint => ({
        id: point.id, who: point.who, what: point.what, kind: point.kind, by_when: point.by_when, urgent: point.urgent,
        to_agent: point.to_agent, note: point.note, state: point.state,
      })),
      reviewed_at: (row.reviewed_at as string | null) ?? null,
      ...(row.replied_at ? { replied_at: row.replied_at } : {}),
      reviewed_by: reviewedBy ? { id: reviewedBy, name: people.get(reviewedBy) ?? 'Someone' } : null,
      repeat_pitch: repeatPitchers.has(senderAddress(row)),
    };
  });

  const candidateList: InboxCandidate[] = [...new Set(candidates.map((row) => row.project_id))].map((projectId) => ({
    project_id: projectId,
    name: names.get(projectId) ?? null,
    reasons: [...new Set(candidates.filter((row) => row.project_id === projectId).map((row) => row.reason))],
  }));
  const flags = threadFlags(messageStates(messages, triageRows, plans.points.filter((point) => point.state === 'open' && !point.to_agent)), {
    draft_ready: draftWaitsOn(thread, messages, new Set(team.filter((member) => member.role === 'agent').map((member) => member.id))),
    meeting: thread.channel === 'meeting',
  });
  const latestMessage = presented[presented.length - 1];
  // Everyone invited, once each, organizer first, named where any package names them.
  let meeting: InboxMeeting | null = null;
  if (meetingRow) {
    const seen = new Map<string, string>();
    for (const row of recipients.filter((r) => r.kind === 'attendee').sort((a, b) => a.position - b.position)) {
      if (!seen.get(row.address)) seen.set(row.address, row.name ?? '');
    }
    const organizer = meetingRow.organizer_address;
    const attendees = [...seen.entries()].map(([address, name]) => ({ address, name }))
      .sort((a, b) => Number(b.address === organizer) - Number(a.address === organizer));
    meeting = { ...meetingSummary(meetingRow, people, organizer ? seen.get(organizer) ?? '' : ''), attendees };
  }
  // The thread's actions show only where the viewer may act on this inbox (inbox-visibility.ts).
  const canTriage = canTriageInbox(ctx) && (await inboxStanding(ctx, thread.inbox_id)).triages;
  const waiting = waitingOf(flags, {
    suggestion_count: waitingLines(presented).length, confirm_project: canTriage && isAgentChoice(thread.project_source), unread: unread.has(thread.id),
  });
  const newest = messages[messages.length - 1];
  const readBy = [...messages].reverse().map((row) => latest.get(row.id)?.member_id as string | null | undefined).find(Boolean);
  const [asks, habit] = await Promise.all([
    agentToAsk(ctx, [readBy, inbox?.handler?.id]),
    // Asked in the app, of the person whose choices they were.
    canTriage && !ctx.scopes && thread.project_id ? habitQuestion(ctx, thread.id, thread.project_id).catch((error) => {
      // Before 20261228204500_inbox_assistant.sql there is nowhere to keep the answer, so nothing is asked.
      if (!isMissingSchema(error)) throw error;
      return null;
    }) : null,
  ]);
  return {
    place: threadPlace(flags),
    impostor: threadImpostor(messages.map((row) => ({
      auth: row.auth, sender: shownSender(row, peopleOf(row.id, 'from')[0]), plan_risky_ask: plans.riskyAsk(row.id),
    }))),
    unread: unread.get(thread.id) ?? null,
    quiet_reason: quietReason(newest && {
      sort_reason: (newest.sort_reason as string | null) ?? null, triage: triageRows.filter((row) => row.message_id === newest.id),
    }, waiting, flags),
    ask_agent: asks,
    habit,
    can_triage: canTriage,
    mail_host: await mailHost,
    id: thread.id,
    inbox: inbox ?? { id: thread.inbox_id, name: 'Inbox', address: '', enabled: true, handler: null, owner: null },
    channel: thread.channel ?? 'email',
    meeting,
    subject: meeting?.title || latestMessage?.subject || thread.subject_normalized || '',
    project: thread.project_id && thread.project_source
      ? {
          id: thread.project_id,
          name: projectLabel(ctx, names, thread.project_id),
          source: thread.project_source,
        }
      : null,
    projects: filed.get(thread.id) ?? [],
    state: flags.state,
    urgent: flags.urgent,
    untrusted: flags.untrusted,
    standing: flags.standing,
    sender_warning: senderWarning(presented.map((message) => ({
      sender: message.from,
      original: message.routing_basis === 'forwarded_original' ? message.original_sender : null,
      forwarder: message.forwarded_by?.name,
      ...standingOf(message.trust),
    }))),
    candidates: candidateList,
    messages: presented,
    // A teammate's forward offers the original sender, never the teammate.
    summary: thread.summary ?? null,
    senders: await rememberableSenders(service, presented
      .map((message) => message.original_sender ?? message.from)
      .filter((from): from is { name: string; address: string } => !!from)),
  };
}

/**
 * A short-lived link to one stored attachment: a one-minute download, or
 * with `inline` a five-minute link that opens in the browser (images in an
 * email's HTML, the attachment preview).
 */
export async function attachmentDownloadUrl(ctx: InboxContext, attachmentId: string, options: { inline?: boolean } = {}): Promise<{ url: string; filename: string; expires_in: number }> {
  // Inline only for what the Inbox shows (images, PDFs, text): never a sender's HTML or SVG.
  if (!canReadInbox(ctx)) throw new InboxError(403, 'Forbidden');
  const id = assertId(attachmentId, 'attachment id');
  const attachment = await one<{ id: string; message_id: string; filename: string; content_type: string; storage_path: string | null; uploaded_at: string | null; skipped_reason: string | null }>(
    comms(ctx.service).from('attachments').select('id, message_id, filename, content_type, storage_path, uploaded_at, skipped_reason').eq('id', id).maybeSingle());
  const message = attachment
    ? await one<{ inbox_id: string; status: string }>(comms(ctx.service).from('messages').select('inbox_id, status').eq('id', attachment.message_id).maybeSingle())
    : null;
  if (!attachment || !message || message.status === 'receiving' || !(await readableInboxIds(ctx)).includes(message.inbox_id)) {
    throw new InboxError(404, 'Attachment not found');
  }
  if (options.inline && attachmentKind(attachment.content_type, attachment.filename) === 'other') {
    throw new InboxError(415, 'This file cannot be opened in the browser. Download it instead.');
  }
  if (attachment.skipped_reason || !attachment.storage_path || !attachment.uploaded_at) {
    throw new InboxError(409, 'This file was not stored (it was over the size limit), so there is nothing to download.');
  }
  const expiresIn = options.inline ? 300 : 60;
  const { data, error } = await pmStorage(ctx.service).from(BUCKETS.inboundEmail)
    .createSignedUrl(attachment.storage_path, expiresIn, options.inline ? undefined : { download: attachment.filename || true });
  if (error || !data?.signedUrl) throw new InboxError(502, 'Could not create a download link');
  return { url: data.signedUrl, filename: attachment.filename, expires_in: expiresIn };
}

/**
 * Add a project to the thread beside the others (adding a guessed one
 * confirms it), as the person's (source "person"), and optionally remember
 * the sender (the person becomes a contact on each chosen project) or the
 * sender's domain (a client domain on each chosen project). Taking a project
 * off is removeThreadProject, with its checks. Rule 7: only people create
 * mappings, and only for a sender of this thread. Everything is checked
 * before anything is written.
 */
export async function setThreadProject(
  ctx: InboxContext,
  threadId: string,
  request: SetThreadProjectRequest,
): Promise<SetThreadProjectResult> {
  const thread = await loadTriageableThread(ctx, threadId);
  const projectId = assertId(request.project_id, 'project_id');
  const rememberSender = request.remember_sender ?? null;
  const rememberDomain = request.remember_domain ?? null;
  const allProjectIds = [...new Set([projectId, ...(rememberSender?.project_ids ?? []), ...(rememberDomain?.project_ids ?? [])])].map((id) => assertId(id, 'project_id'));
  for (const id of allProjectIds) {
    if (!inboxReaches(ctx, id)) throw new InboxError(403, 'You cannot assign email to that project');
  }
  const projects = await many<{ id: string; name: string }>(ctx.service.from('projects').select('id, name').in('id', allProjectIds).is('deleted_at', null));
  if (projects.length !== allProjectIds.length) throw new InboxError(404, 'Project not found');

  let sender: RememberableSender | null = null;
  let domain: string | null = null;
  if (rememberSender || rememberDomain) {
    if (!isPerson(ctx.access)) throw new InboxError(403, 'Only a person can remember a sender or domain');
    const threadMessages = await many<{ id: string } & Row>(comms(ctx.service).from('messages')
      .select(`id, ${ROUTING_COLUMNS}`).eq('thread_id', thread.id).neq('status', 'receiving').order('received_at'));
    const messageIds = threadMessages.map((m) => m.id);
    const fromRows = messageIds.length
      ? await many<{ message_id: string; address: string; name: string }>(comms(ctx.service).from('participants')
          .select('message_id, address, name').eq('kind', 'from').in('message_id', messageIds))
      : [];
    // Oldest first, as rememberableSenders expects; a teammate's forward offers its original sender.
    const shown = threadMessages
      .map((message) => shownSender(message, fromRows.find((row) => row.message_id === message.id)))
      .filter((person): person is { name: string; address: string } => !!person);
    const senders = await rememberableSenders(ctx.service, shown);
    if (rememberSender) {
      if (!inboxAllows(ctx, 'contacts.manage')) throw new InboxError(403, 'Remembering a sender needs permission to manage contacts');
      const address = normalizeAddress(rememberSender.address);
      sender = senders.find((candidate) => candidate.address === address) ?? null;
      if (!sender) throw new InboxError(422, 'That address did not send email in this thread');
    }
    if (rememberDomain) {
      if (!inboxAllows(ctx, 'contacts.manage') && !inboxAllows(ctx, 'inbound_email.manage')) {
        throw new InboxError(403, 'Remembering a domain needs permission to manage contacts');
      }
      const valid = validateClientDomain(rememberDomain.domain);
      if (!valid.ok) throw new InboxError(422, valid.error);
      if (!senders.some((candidate) => candidate.domain === valid.domain || domainOf(candidate.address) === valid.domain)) {
        throw new InboxError(422, 'That domain did not send email in this thread');
      }
      domain = valid.domain;
    }
  }

  let rememberedSender: SetThreadProjectResult['remembered_sender'] = null;
  if (sender && rememberSender) {
    // A project that already has the address as a client email address
    // already maps it: nothing to link there, and no contact is needed for it.
    const asClientAddress = new Set((await many<{ project_id: string }>(comms(ctx.service).from('client_addresses')
      .select('project_id').eq('address', sender.address))).map((row) => row.project_id));
    const wanted = [...new Set(rememberSender.project_ids)].filter((id) => !asClientAddress.has(id));
    let contactId = sender.contact_ids[0] ?? null;
    let created = false;
    if (!contactId && wanted.length > 0) {
      const contact = await one<{ id: string }>(ctx.service.from('contacts').insert({
        name: sender.name.trim() || sender.address.split('@')[0],
        email: sender.address,
        color: DEFAULT_ITEM_COLOR,
        created_by: ctx.memberId,
      }).select('id').single());
      if (!contact) throw new InboxError(500, 'Could not create the contact');
      contactId = contact.id;
      created = true;
    }
    const linked: string[] = [];
    const existing = sender.contact_ids.length
      ? await many<{ contact_id: string; project_id: string }>(ctx.service.from('project_contacts').select('contact_id, project_id').in('contact_id', sender.contact_ids))
      : [];
    for (const id of contactId ? wanted : []) {
      // Any contact with this address already on the project maps it.
      if (existing.some((link) => link.project_id === id)) continue;
      const { error } = await ctx.service.from('project_contacts').insert({ project_id: id, contact_id: contactId as string, role: 'Client', is_primary_client: false });
      if (error) throw error;
      linked.push(id);
    }
    rememberedSender = { contact_id: contactId, created_contact: created, linked_project_ids: linked };
  }

  let rememberedDomain: SetThreadProjectResult['remembered_domain'] = null;
  if (domain && rememberDomain) {
    const existing = await many<{ project_id: string }>(comms(ctx.service).from('client_domains').select('project_id').eq('domain', domain));
    const added: string[] = [];
    for (const id of [...new Set(rememberDomain.project_ids)]) {
      if (existing.some((row) => row.project_id === id)) continue;
      const { error } = await comms(ctx.service).from('client_domains').insert({ domain, project_id: id, created_by: ctx.memberId });
      if (error) throw error;
      added.push(id);
    }
    rememberedDomain = { domain, added_project_ids: added };
  }

  const { error } = await comms(ctx.service).rpc('add_conversation_project', { p_conversation_id: thread.id, p_project_id: projectId, p_member_id: ctx.memberId });
  if (error) throw error;
  const project: ThreadProject = { id: projectId, name: projects.find((p) => p.id === projectId)?.name ?? 'Project', source: 'person' };
  return { project, remembered_sender: rememberedSender, remembered_domain: rememberedDomain };
}

/**
 * A person takes a project off the thread. Refused (409) while one of its
 * emails is linked to a task on that project: unlink or move the task first.
 */
export async function removeThreadProject(ctx: InboxContext, threadId: string, projectId: string): Promise<{ removed: boolean }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const id = assertId(projectId, 'project_id');
  if (!inboxReaches(ctx, id)) throw new InboxError(403, 'You cannot change email on that project');
  const { data, error } = await comms(ctx.service).rpc('remove_conversation_project', { p_conversation_id: thread.id, p_project_id: id });
  if (error) {
    if ((error.message ?? '').includes('EMAIL_PROJECT_HAS_TASKS')) {
      throw new InboxError(409, 'A task on that project is linked to this thread. Unlink the task, or move it, first.');
    }
    throw error;
  }
  return { removed: data === true };
}

/** What a suggestion the conversation still waits on needs to be set aside, and which email raised it. */
interface WaitingItem extends Row { id: string; type: string; result: Row | null; plan: { message_id: string } | { message_id: string }[] }

const messageOfItem = (item: Pick<WaitingItem, 'plan'>): string => (Array.isArray(item.plan) ? item.plan[0] : item.plan).message_id;

/** Writes each item's own `fields`, one update per distinct change, only while it is still as `only` says. Answers the ids it changed. */
async function updateItems(ctx: InboxContext, changes: { id: string; fields: Row }[], only: { state: string; mine?: boolean }): Promise<string[]> {
  const groups = new Map<string, { fields: Row; ids: string[] }>();
  for (const { id, fields } of changes) {
    const key = JSON.stringify(fields);
    groups.set(key, { fields, ids: [...(groups.get(key)?.ids ?? []), id] });
  }
  const done = await Promise.all([...groups.values()].map(({ fields, ids }) => {
    const query = comms(ctx.service).from('plan_items').update(fields).in('id', ids).eq('state', only.state);
    return many<{ id: string }>((only.mine ? query.eq('resolved_by', ctx.memberId) : query).select('id'));
  }));
  return done.flat().map((row) => row.id);
}

/** The "needs you" notifications of these emails follow what still waits on them, once the answer is out. Bookkeeping only: the change itself stands. */
export async function syncWaitingOn(ctx: InboxContext, inboxId: string, messageIds: string[]): Promise<void> {
  const ids = [...new Set(messageIds)];
  if (!ids.length) return;
  await afterResponseOrNow('inbox: notification sync', async () => {
    const [messages, agentName] = await Promise.all([
      many<PlanMessage & Row>(comms(ctx.service).from('messages').select('id, thread_id, inbox_id, subject, channel').in('id', ids)),
      inboxAgentName(ctx.service, inboxId),
    ]);
    for (const message of messages) await syncWaitingNotification(ctx.service, message, agentName);
  });
}

/** The person's own open "Reply to ..." reminders these emails set, closed as theirs. Answers the ones it closed. */
export async function closeReplyReminders(ctx: InboxContext, messageIds: string[], at: string): Promise<{ id: string; title: string }[]> {
  // The same open reminders the thread shows (none on a task or project in Trash).
  const replies = (await emailReminders(ctx, messageIds, true))
    .filter((row) => row.owner_id === ctx.memberId && /^reply to /i.test(String(row.title)));
  if (!replies.length) return [];
  return many<{ id: string; title: string }>(inboxActor(ctx).from('reminders')
    .update({ status: 'done', completed_at: at, completed_by: ctx.memberId })
    .in('id', replies.map((row) => row.id)).eq('status', 'open').is('deleted_at', null).select('id, title'));
}

/** Those of these reminders this person closed, on these emails, open again. Answers how many. */
export async function reopenReplyReminders(ctx: InboxContext, messageIds: string[], reminderIds: string[]): Promise<number> {
  if (!reminderIds.length) return 0;
  return (await many<{ id: string }>(inboxActor(ctx).from('reminders')
    .update({ status: 'open', completed_at: null, completed_by: null })
    .in('id', reminderIds).in('source_message_id', messageIds).eq('status', 'done').eq('completed_by', ctx.memberId).is('deleted_at', null)
    .select('id'))).length;
}

/** These replies owed, open again where this person closed them (`anyones`: whoever did). Answers the emails they are on. */
export async function reopenReplyPoints(ctx: InboxContext, threadId: string, pointIds: string[], { anyones = false }: { anyones?: boolean } = {}): Promise<string[]> {
  if (!pointIds.length) return [];
  const query = comms(ctx.service).from('reply_points').update({ state: 'open', resolved_by: null, resolved_at: null })
    .in('id', pointIds).eq('conversation_id', threadId).eq('state', 'resolved');
  const rows = await many<{ message_id: string | null }>((anyones ? query : query.eq('resolved_by', ctx.memberId)).select('message_id'));
  return rows.map((row) => row.message_id).filter((id): id is string => !!id);
}

/**
 * A person is done with the thread, for the whole team: what waited on the
 * agent or on a person becomes handled, every message counts as reviewed
 * (which clears Needs reply), and everything the agent still waited on is set
 * aside: its suggestions and its question (dismissed, marked with_done, so
 * Undo and Reopen know which ones), and the replies it noted are owed.
 * Auto-mail stays ignored. The person's own open "Reply to ..." reminders its
 * emails set close (as theirs, in the team log); every other reminder stays,
 * and so does anyone else's. One being approved at this moment goes through.
 * A line this person is not shown (plan-permissions.ts) stays for the
 * teammates who may use it: its email is done for this person and goes on
 * waiting for them. One nobody else may use just stays unseen.
 * `replies: false` leaves the replies owed and the reminders alone (a
 * meeting's "Nothing to do", whose receipt has no place for them).
 */
export async function markThreadHandled(
  ctx: InboxContext,
  threadId: string,
  { replies = true }: { replies?: boolean } = {},
): Promise<ThreadHandledResult & { undo: Required<ThreadHandledUndo> }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const now = new Date().toISOString();
  const db = comms(ctx.service);
  // How everything was, so Undo puts back exactly what this changes.
  const [all, pending] = await Promise.all([
    many<{ id: string; status: StateMessageRow['status']; reviewed_at: string | null }>(db.from('messages').select('id, status, reviewed_at').eq('thread_id', thread.id)),
    many<WaitingItem>(db.from('plan_items').select(`${PLAN_RULE_COLUMNS}, result, plan:plans!inner(message_id)`)
      .eq('conversation_id', thread.id).eq('mode', 'live').eq('state', 'pending')),
  ]);
  // What this person is not shown waits on for whoever may use it, and keeps its email waiting for them.
  const withheld = await withheldIds(ctx.service, await planViewer(ctx), pending);
  const waiting = pending.filter((item) => !withheld.has(item.id));
  const [kept, held] = await Promise.all([
    waitsForSomeone(ctx.service, thread.inbox_id, pending.filter((item) => withheld.has(item.id))), heldForOthers(ctx.service, pending, withheld),
  ]);
  const keptOn = new Set(kept.map(messageOfItem));
  const open = all.filter((row) => ['new', 'needs_human', 'handled'].includes(row.status) && keptOn.has(row.id)).map((row) => row.id);
  const handling = db.from('messages').update({ status: 'handled' }).eq('thread_id', thread.id).in('status', ['new', 'needs_human']);
  const [setAside, points, handled] = await Promise.all([
    updateItems(ctx, waiting.map((item) => ({
      id: item.id, fields: { state: 'dismissed', resolved_by: ctx.memberId, resolved_at: now, result: { ...item.result, with_done: true } },
    })), { state: 'pending' }),
    replies
      ? many<{ id: string; message_id: string | null }>(db.from('reply_points').update({ state: 'resolved', resolved_by: ctx.memberId, resolved_at: now })
        .eq('conversation_id', thread.id).eq('state', 'open').select('id, message_id'))
      : Promise.resolve([]),
    many<{ id: string }>((open.length ? handling.not('id', 'in', `(${open.join(',')})`) : handling).select('id')),
  ]);
  const reviewing = db.from('messages').update({ reviewed_at: now, reviewed_by: ctx.memberId }).eq('thread_id', thread.id).eq('status', 'handled').is('reviewed_at', null);
  const reviewed = (await Promise.all([
    many<{ id: string }>((open.length ? reviewing.not('id', 'in', `(${open.join(',')})`) : reviewing).select('id')),
    ...(open.length ? [many<{ id: string }>(db.from('messages').update({ status: 'needs_human', reviewed_at: now, reviewed_by: ctx.memberId })
      .in('id', open).in('status', ['new', 'needs_human', 'handled']).select('id'))] : []),
  ])).flat();
  const changed = new Set([...handled, ...reviewed].map((row) => row.id));
  const messages: MeetingHandledMessage[] = all.filter((row) => changed.has(row.id))
    .map((row) => ({ id: row.id, status: asViewed(row, held).status as MeetingHandledMessage['status'], unreviewed: !row.reviewed_at }));
  const closed = replies ? await closeReplyReminders(ctx, all.map((row) => row.id), now) : [];
  const aside = waiting.filter((item) => setAside.includes(item.id));
  await syncWaitingOn(ctx, thread.inbox_id, [
    ...aside.map(messageOfItem), ...points.map((point) => point.message_id).filter((id): id is string => !!id),
  ]);
  return {
    handled: handled.length + all.filter((row) => open.includes(row.id) && ['new', 'needs_human'].includes(asViewed(row, held).status)).length,
    reviewed: reviewed.length,
    closed_reminders: closed.map((row) => row.title),
    suggestions_left: aside.filter(isPlanLine).length,
    undo: {
      messages, reminders: closed.map((row) => row.id),
      suggestions: aside.map((item) => item.id), reply_points: points.map((point) => point.id),
    },
  };
}

/** Mark handled's receipt, sent back to undo it (the app and the API). One from before Done set anything aside has no suggestions or replies in it. */
export const handledUndoSchema = z.object({
  messages: z.array(z.object({
    id: z.string(),
    status: z.enum(['new', 'needs_human', 'handled']),
    unreviewed: z.boolean(),
  })).max(500),
  reminders: z.array(z.string()).max(500),
  suggestions: z.array(z.string()).max(500).optional(),
  reply_points: z.array(z.string()).max(500).optional(),
});

/**
 * Puts these suggestions Done set aside back to waiting. One question waits
 * on a conversation at a time, so an old one stays aside when the agent asked
 * another since.
 */
async function bringBack(ctx: InboxContext, items: WaitingItem[]): Promise<WaitingItem[]> {
  const back = (item: WaitingItem) => {
    const { with_done: _aside, ...result } = item.result ?? {};
    return { id: item.id, fields: { state: 'pending', resolved_by: null, resolved_at: null, result } };
  };
  const [questions, lines] = [items.filter((item) => item.type === 'ask'), items.filter((item) => item.type !== 'ask')];
  const ids = await updateItems(ctx, lines.map(back), { state: 'dismissed' });
  for (const question of questions) {
    try {
      ids.push(...await updateItems(ctx, [back(question)], { state: 'dismissed' }));
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
    }
  }
  return items.filter((item) => ids.includes(item.id));
}

/**
 * Undo Mark handled with its receipt: each email goes back to how it was
 * (its status, and unreviewed when it had not been), the suggestions, the
 * question and the replies it set aside wait again, and the person's own
 * "Reply to" reminders it closed open again. Only what is still as Mark
 * handled left it changes: an email someone reviewed or the agent planned
 * since, a suggestion skipped on its own, or a reminder done by someone else,
 * stays.
 */
export async function undoThreadHandled(ctx: InboxContext, threadId: string, undo: ThreadHandledUndo): Promise<{ reopened: number; reminders: number; suggestions: number }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const db = comms(ctx.service);
  const messages = undo.messages.map((message) => {
    if (!['new', 'needs_human', 'handled'].includes(message.status)) throw new InboxError(422, 'An email can only go back to New, Decision needed or Handled');
    return { ...message, id: assertId(message.id, 'message id') };
  });
  const reminderIds = [...new Set(undo.reminders)].map((id) => assertId(id, 'reminder id'));
  const itemIds = [...new Set(undo.suggestions ?? [])].map((id) => assertId(id, 'suggestion id'));
  const pointIds = [...new Set(undo.reply_points ?? [])].map((id) => assertId(id, 'reply id'));
  const [threadMessages, items, points] = await Promise.all([
    messages.length || reminderIds.length
      ? many<{ id: string }>(db.from('messages').select('id').eq('thread_id', thread.id)).then((rows) => new Set(rows.map((row) => row.id)))
      : new Set<string>(),
    itemIds.length
      ? many<WaitingItem & { state: string; resolved_by: string | null }>(db.from('plan_items')
        .select('id, type, state, resolved_by, result, plan:plans!inner(message_id)').in('id', itemIds).eq('conversation_id', thread.id).eq('mode', 'live'))
      : [],
    pointIds.length ? many<{ id: string }>(db.from('reply_points').select('id').in('id', pointIds).eq('conversation_id', thread.id)) : [],
  ]);
  if (messages.some((message) => !threadMessages.has(message.id))) throw new InboxError(422, 'Those emails are not in this conversation');
  if (items.length !== itemIds.length) throw new InboxError(422, 'Those suggestions are not in this conversation');
  if (points.length !== pointIds.length) throw new InboxError(422, 'Those replies are not in this conversation');
  const broughtBack = await bringBack(ctx, items.filter((item) => item.state === 'dismissed' && item.resolved_by === ctx.memberId && !!item.result?.with_done));
  const owedOn = await reopenReplyPoints(ctx, thread.id, pointIds);
  let reopened = 0;
  // One write per kind of change: at most four.
  const groups = new Map<string, string[]>();
  for (const message of messages) {
    const key = `${message.status}:${message.unreviewed}`;
    groups.set(key, [...(groups.get(key) ?? []), message.id]);
  }
  for (const [key, ids] of groups) {
    const [status, unreviewed] = key.split(':');
    const rows = await many<{ id: string }>(db.from('messages')
      .update({ status, ...(unreviewed === 'true' ? { reviewed_at: null, reviewed_by: null } : {}) })
      .in('id', ids).eq('thread_id', thread.id).eq('status', 'handled').eq('reviewed_by', ctx.memberId).select('id'));
    // One still waiting for a teammate's lines (markThreadHandled) goes on waiting for them.
    const waits = await many<{ id: string }>(db.from('messages')
      .update({ ...(status === 'new' ? { status } : {}), reviewed_at: null, reviewed_by: null })
      .in('id', unreviewed === 'true' ? ids.filter((id) => !rows.some((row) => row.id === id)) : []).eq('thread_id', thread.id).eq('status', 'needs_human').eq('reviewed_by', ctx.memberId).select('id'));
    reopened += rows.length + waits.length;
  }
  const reminders = await reopenReplyReminders(ctx, [...threadMessages], reminderIds);
  await syncWaitingOn(ctx, thread.inbox_id, [...broughtBack.map(messageOfItem), ...owedOn]);
  return { reopened, reminders, suggestions: broughtBack.filter(isPlanLine).length };
}

/**
 * Reopen a handled thread, without Mark handled's receipt (a thread opened
 * already handled, or handled by someone else): its newest handled email
 * waits on a person again, unreviewed, so the thread needs you, and what the
 * last Done set aside waits with it: its suggestions, the question and the
 * replies owed, so the plan is whole. Nothing else changes: the other emails,
 * and any reminder that closed, stay as they are. 409 while something in it
 * already waits, or when nothing in it is handled.
 */
export async function reopenThread(ctx: InboxContext, threadId: string): Promise<{ message_id: string; suggestions: string[] }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const db = comms(ctx.service);
  const [messages, aside, closed] = await Promise.all([
    many<{ id: string; status: string; reviewed_at: string | null }>(db.from('messages')
      .select('id, status, reviewed_at').eq('thread_id', thread.id).in('status', ['new', 'needs_human', 'handled'])
      .order('received_at', { ascending: false }).order('id', { ascending: false })),
    many<WaitingItem & { resolved_at: string }>(db.from('plan_items').select('id, type, result, resolved_at, plan:plans!inner(message_id)')
      .eq('conversation_id', thread.id).eq('mode', 'live').eq('state', 'dismissed').contains('result', { with_done: true }).order('resolved_at', { ascending: false })),
    many<{ id: string; resolved_at: string | null }>(db.from('reply_points').select('id, resolved_at').eq('conversation_id', thread.id).eq('state', 'resolved')),
  ]);
  // Done for somebody, though it still waits for a teammate's lines: nothing in it waits on them.
  const settled = (message: { status: string; reviewed_at: string | null }) => message.status === 'handled' || (message.status === 'needs_human' && !!message.reviewed_at);
  if (messages.some((message) => !settled(message))) throw new InboxError(409, 'It already waits on someone');
  const target = messages[0];
  if (!target) throw new InboxError(409, 'Nothing in it is handled');
  const rows = await many<{ id: string }>(db.from('messages')
    .update({ status: 'needs_human', reviewed_at: null, reviewed_by: null }).eq('id', target.id).eq('status', target.status).select('id'));
  if (!rows.length) throw new InboxError(409, 'It changed just now. Open it again to see where it stands.');
  // Everything one Done settles carries one moment, so what an earlier Done left, or a person closed on its own, stays.
  const done = aside[0]?.resolved_at ?? target.reviewed_at;
  const then = (row: { resolved_at: string | null }) => !!done && !!row.resolved_at && Date.parse(row.resolved_at) === Date.parse(done);
  const broughtBack = await bringBack(ctx, aside.filter(then));
  const owedOn = await reopenReplyPoints(ctx, thread.id, closed.filter(then).map((row) => row.id), { anyones: true });
  if (thread.channel === 'meeting') {
    const { error } = await db.from('meetings').update({ dismissed_at: null, dismissed_by: null }).eq('conversation_id', thread.id).not('dismissed_at', 'is', null);
    if (error) throw error;
  }
  await syncWaitingOn(ctx, thread.inbox_id, [...broughtBack.map(messageOfItem), ...owedOn]);
  return { message_id: target.id, suggestions: broughtBack.filter(isPlanLine).map((item) => item.id) };
}

/**
 * The last reply a person owed on the conversation was settled: Needs reply
 * clears with it, on mail the older triage read too (its replies are not
 * listed one by one). Does nothing while another is still open.
 */
export async function settleReplyIfDone(ctx: InboxContext, conversationId: string): Promise<void> {
  const db = comms(ctx.service);
  const open = await many<{ id: string }>(db.from('reply_points').select('id').eq('conversation_id', conversationId).eq('state', 'open').eq('to_agent', false).limit(1));
  if (open.length) return;
  const { error } = await db.from('messages').update({ replied_at: new Date().toISOString(), replied_by: ctx.memberId })
    .eq('thread_id', conversationId).eq('status', 'handled').is('reviewed_at', null).is('replied_at', null);
  // Before 20261228204500_inbox_assistant.sql there is nowhere to say it: the reply itself is settled all the same.
  if (error && !isMissingColumn(error)) throw error;
}

/**
 * Back to the agent: the message (the newest one by default) is New again and
 * she plans it again, from the thread as it is now (its projects, its tasks).
 * Her earlier plans for it are superseded: what still waited on a person
 * (suggestions, and the conversation's open question, so a fresh plan may
 * ask its own) settles as expired with result.superseded, so nothing shows
 * as pending and the bell clears. What already applied stays; the new plan
 * reads it in its context, marked superseded. Going back to New stamps
 * requeued_at (a trigger), which the signal's plans_newest_queued_at wakes on.
 */
export async function sendBackToAgent(ctx: InboxContext, threadId: string, messageId: string | null): Promise<{ message_id: string; superseded: number }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const messages = await many<{ id: string; status: string }>(comms(ctx.service).from('messages')
    .select('id, status').eq('thread_id', thread.id).neq('status', 'receiving').order('received_at', { ascending: false }).order('id', { ascending: false }));
  const target = messageId ? messages.find((message) => message.id === assertId(messageId, 'message_id')) : messages[0];
  if (!target) throw new InboxError(404, 'Message not found');
  if (target.status === 'new') throw new InboxError(409, 'It is already waiting for the agent');
  const superseded = await supersedeWaitingItems(ctx, thread, target.id);
  await backToNew(ctx, thread.inbox_id, target.id);
  return { message_id: target.id, superseded: superseded.length };
}

/** The email is New again, so the agent reads it once more, and is told to. */
async function backToNew(ctx: InboxContext, inboxId: string, messageId: string): Promise<void> {
  const { error } = await comms(ctx.service).from('messages')
    .update({ status: 'new', reviewed_at: null, reviewed_by: null }).eq('id', messageId).neq('status', 'receiving');
  if (error) throw error;
  await forgetStoredAnswers(ctx.service, messageId);
  await afterResponseOrNow('inbox: wake the agent', () => wakeInboxAgent(ctx.service, inboxId, 'plan'));
}

/** The reasons no agent reads an inbox at all: someone has to set one up first. */
const NOBODY_READS: readonly (InboxSortingState | undefined)[] = ['off', 'missing_access', 'missing_handler', 'no_assistant', 'no_handler'];

/**
 * "Make a plan": the agent reads the conversation's newest email now, whether
 * it never did, read it as nothing to do, or the conversation is done. One
 * already waiting for it goes to the front (requeued_at: the queue then skips
 * the quiet wait), so asking twice is asking once. A muted conversation is
 * not muted any more: the agent leaves those alone. Refused (409) only when no
 * agent reads this inbox, with why.
 */
export async function planNow(ctx: InboxContext, threadId: string): Promise<{ message_id: string }> {
  const thread = await loadTriageableThread(ctx, threadId);
  // The state is the inbox's own, so a person's key is told what the app would say.
  const [inbox] = await inboxSummaries({ ...ctx, scopes: undefined }, [thread.inbox_id]);
  if (NOBODY_READS.includes(inbox?.sorting_state)) throw new InboxError(409, sortIssue(inbox.sorting_state)!.message, inbox.sorting_state);
  const target = await one<{ id: string; status: string }>(comms(ctx.service).from('messages')
    .select('id, status').eq('thread_id', thread.id).neq('status', 'receiving').order('received_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (!target) throw new InboxError(404, 'Message not found');
  const { error } = await comms(ctx.service).from('conversations').update({ muted_at: null, muted_by: null }).eq('id', thread.id).not('muted_at', 'is', null);
  if (error) throw error;
  if (target.status === 'new') {
    // Only going back to New stamps requeued_at (a trigger). By way of "needs a person", so a request
    // cut short in between leaves the email in front of someone; one the agent read just now is left alone.
    const { data, error: claimError } = await comms(ctx.service).from('messages').update({ status: 'needs_human' }).eq('id', target.id).eq('status', 'new').select('id');
    if (claimError) throw claimError;
    if (!data?.length) return { message_id: target.id };
  } else await supersedeWaitingItems(ctx, thread, target.id);
  await backToNew(ctx, thread.inbox_id, target.id);
  return { message_id: target.id };
}

/** Settles what the message's live plans (and the conversation's open question) still waited on. */
async function supersedeWaitingItems(ctx: InboxContext, thread: ThreadRow, messageId: string): Promise<string[]> {
  const plans = await many<{ id: string }>(comms(ctx.service).from('plans').select('id').eq('message_id', messageId).eq('mode', 'live'));
  const now = new Date().toISOString();
  const settle = { state: 'expired', resolved_by: ctx.memberId, resolved_at: now, result: { superseded: { reason: 'sent_back', at: now, by: ctx.memberId } } };
  const [items, asks] = await Promise.all([
    plans.length
      ? many<{ id: string; plan_id: string }>(comms(ctx.service).from('plan_items').update(settle)
        .in('plan_id', plans.map((plan) => plan.id)).eq('state', 'pending').select('id, plan_id'))
      : Promise.resolve([] as { id: string; plan_id: string }[]),
    many<{ id: string; plan_id: string }>(comms(ctx.service).from('plan_items').update(settle)
      .eq('conversation_id', thread.id).eq('mode', 'live').eq('type', 'ask').eq('state', 'pending').select('id, plan_id')),
  ]);
  const settled = [...items, ...asks];
  await syncWaitingOn(ctx, thread.inbox_id, await messagesOfPlans(ctx.service, [...new Set(settled.map((item) => item.plan_id))]));
  return [...new Set(settled.map((item) => item.id))];
}

/**
 * A person answers the agent's question on an email (the newest one whose
 * latest triage asks, by default): the answer is kept against that triage
 * and the email goes back to New, so the agent acts on it at once (stamping
 * requeued_at, as a send back does).
 */
export async function answerAgentQuestion(ctx: InboxContext, threadId: string, messageId: string | null, answer: string): Promise<{ message_id: string }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const messages = await many<{ id: string; status: string }>(comms(ctx.service).from('messages')
    .select('id, status').eq('thread_id', thread.id).neq('status', 'receiving').order('received_at', { ascending: false }).order('id', { ascending: false }));
  const ids = messages.map((message) => message.id);
  const triage = ids.length ? latestTriage(await many<Row & { id: string; message_id: string; created_at: string }>(comms(ctx.service).from('triage')
    .select('id, message_id, question_for_human, created_at').in('message_id', ids))) : new Map();
  const asking = (id: string) => !!triage.get(id)?.question_for_human;
  const target = messageId ? messages.find((message) => message.id === assertId(messageId, 'message_id')) : messages.find((message) => asking(message.id));
  if (!target || !asking(target.id)) throw new InboxError(404, 'No question to answer on this email');
  if (target.status === 'new') throw new InboxError(409, 'It is already waiting for the agent');
  const { error: answerError } = await comms(ctx.service).from('answers')
    .insert({ message_id: target.id, triage_id: triage.get(target.id)!.id, answer, answered_by: ctx.memberId });
  if (answerError) throw answerError;
  await backToNew(ctx, thread.inbox_id, target.id);
  // A plan's open question on the conversation is answered. Bookkeeping only:
  // the answer is stored and with the agent whatever happens here.
  try {
    const { error: askError } = await comms(ctx.service).from('plan_items')
      .update({ state: 'accepted', resolved_by: ctx.memberId, resolved_at: new Date().toISOString(), result: { answer } })
      .eq('conversation_id', thread.id).eq('type', 'ask').eq('state', 'pending').eq('mode', 'live');
    if (askError) throw askError;
    await syncWaitingOn(ctx, thread.inbox_id, [target.id]);
  } catch (bookkeeping) {
    console.error('[inbox] answer: plan bookkeeping failed:', bookkeeping);
  }
  return { message_id: target.id };
}

/** What a plan item does, in a line. */
/** What an item would add, in full, for a person deciding on it: null when it adds no words. */
function planItemBody(item: Row): string | null {
  const payload = (item.payload ?? {}) as Row;
  const text = item.type === 'comment' ? payload.text
    : item.type === 'create_task' ? payload.description
    : item.type === 'add_reminder' ? payload.notes
    : null;
  return typeof text === 'string' && text.trim() ? text.trim() : null;
}

function planItemLabel(item: Row, project: (id: string) => string | null, task: (id: string) => string | null, target: string | null): string {
  const payload = (item.payload ?? {}) as Row;
  const taskName = item.task_id ? task(item.task_id as string) ?? 'a task' : 'a task';
  const projectName = item.project_id ? project(item.project_id as string) ?? 'a project' : 'a project';
  switch (item.type) {
    case 'create_task': return payload.parent_task_id
      ? `New subtask of ${task(payload.parent_task_id as string) ?? 'a task'}: ${payload.title}`
      : `New task: ${payload.title}`;
    case 'update_task': {
      const changes = Object.keys((payload.changes ?? {}) as Row).map((key) => (key === 'due_date' ? 'due date' : key === 'project_id' ? 'project' : key.replace('_', ' ')));
      return `Change ${changes.join(' and ')} on ${taskName}`;
    }
    case 'comment': return `Comment on ${taskName}`;
    case 'attach_file': return `Files on ${taskName}`;
    case 'add_reminder': return `Reminder: ${payload.title}${payload.remind_on ? ` (${payload.remind_on})` : ''}`;
    case 'update_reminder': {
      const verb = payload.remind_on !== undefined || payload.remind_at !== undefined ? 'Move' : 'Change';
      return target ? `${verb} reminder: ${target}` : `${verb} a reminder`;
    }
    case 'complete_reminder': return target ? `Tick off reminder: ${target}` : 'Tick off a reminder';
    case 'link_task': return `Link ${taskName}`;
    case 'file_project': return `File on ${projectName}`;
    case 'reply_owed': return `Reply owed to ${payload.who}: ${payload.what}`;
    case 'revert_item': return 'Undo an earlier item';
    case 'mute_conversation': return 'Mute this conversation';
    case 'add_context': return `Note for ${projectName}: ${payload.content}`;
    case 'propose_mapping': return `Remember ${payload.address ?? payload.domain} for ${projectName}`;
    case 'create_lead': return `New lead: ${payload.name}`;
    case 'create_contact': return `New contact: ${payload.name}`;
    case 'log_interaction': return target ? `Note on lead ${target}: ${payload.title}` : `Lead note: ${payload.title}`;
    case 'ask': return String(payload.question ?? 'A question');
    default: return String(item.type);
  }
}

/** The columns of a plan item a person sees (the thread, and the answer to acting on one). */
export const PLAN_ITEM_VIEW_COLUMNS = 'id, plan_id, position, type, intent, decision, decision_reason, state, payload, evidence, project_id, task_id, error, result';

/** What a plan item's card needs beyond its own row: the other items of its plan, and member names. */
interface PlanItemLookups {
  /** The item at this position of the plan, when read. */
  sibling: (planId: string, position: number) => Row | undefined;
  member: (id: string) => string | null;
  /** A task as it is now, when read and within reach: what a change moves from, and what its details show. */
  taskNow?: (id: string) => PlanTask | undefined;
  /** The reminder or lead it changes, by name, when within reach. */
  target?: (item: Row) => string | null;
  /** A section, by name, when within reach. */
  section: (id: string) => { id: string; name: string } | null;
  /** Who has a task. */
  assignees: (taskId: string) => { id: string; name: string }[];
}

/** A task a plan item works on. */
interface PlanTask extends Row { id: string; title: string; status: string; project_id: string; due_date: string | null; priority: string | null; initiative_id?: string | null }
const PLAN_TASK_COLUMNS = 'id, title, status, project_id, due_date, priority, initiative_id';

/** Items about an existing task, whose details say how it stands. */
const aboutTask = (item: Row) => ['update_task', 'comment'].includes(item.type as string) && typeof item.task_id === 'string';

/** The sections and people the items' tasks are with: one read each, for all of them. */
async function planTaskFacts(ctx: InboxContext, items: Row[], tasks: PlanTask[]): Promise<Pick<PlanItemLookups, 'section' | 'assignees'>> {
  const on = tasks.filter((task) => inboxReaches(ctx, task.project_id) && items.some((item) => aboutTask(item) && item.task_id === task.id));
  const sectionIds = [...new Set([...on.map((task) => task.initiative_id), ...items.map((item) => (item.type === 'create_task' ? ((item.payload ?? {}) as Row).section_id : null))]
    .filter((id): id is string => typeof id === 'string'))];
  const [sections, assigned] = await Promise.all([
    sectionIds.length ? many<{ id: string; name: string; project_id: string }>(ctx.service.from('initiatives').select('id, name, project_id').in('id', sectionIds).is('deleted_at', null)) : [],
    on.length ? many<{ task_id: string; member: { id: string; name: string } | { id: string; name: string }[] | null }>(ctx.service.from('task_assignees')
      .select('task_id, member:team_members(id, name)').in('task_id', on.map((task) => task.id))) : [],
  ]);
  return {
    section: (id) => {
      const found = sections.find((row) => row.id === id && inboxReaches(ctx, row.project_id));
      return found ? { id: found.id, name: found.name } : null;
    },
    assignees: (taskId) => assigned.filter((row) => row.task_id === taskId).flatMap((row) => row.member ?? []).map(({ id, name }) => ({ id, name })),
  };
}

/** The reminder or lead a plan item changes. */
function reminderOf(item: Row): string | null {
  const id = ((item.payload ?? {}) as Row).reminder_id;
  return ['update_reminder', 'complete_reminder'].includes(item.type as string) && typeof id === 'string' ? id : null;
}
function leadOf(item: Row): string | null {
  const id = ((item.payload ?? {}) as Row).lead_id;
  return item.type === 'log_interaction' && typeof id === 'string' ? id : null;
}

/**
 * The names of the reminders and leads these items change. One the viewer
 * could not open themselves (someone's private reminder, another person's
 * lead, one in Trash) gets no name.
 */
async function planTargets(ctx: InboxContext, items: Row[]): Promise<NonNullable<PlanItemLookups['target']>> {
  const some = (ids: (string | null)[]) => [...new Set(ids.filter((id): id is string => !!id))];
  // In the app reminders need no permission of their own; a key needs its scope.
  const reminderIds = !ctx.scopes || inboxAllows(ctx, 'reminders.manage_own') ? some(items.map(reminderOf)) : [];
  const leadIds = inboxAllows(ctx, 'leads.read') ? some(items.map(leadOf)) : [];
  const names = new Map<string, string>();
  await Promise.all([
    reminderIds.length ? many<Row & ReminderRow & { title: string; task: { deleted_at: string | null } | null; project: { deleted_at: string | null } | null }>(ctx.service.from('reminders')
      .select('id, title, owner_id, created_by, project_id, task_id, remind_on, remind_at, status, task:tasks(deleted_at), project:projects(deleted_at)')
      .in('id', reminderIds).is('deleted_at', null)).then((rows) => {
        for (const row of rows) {
          // The app shows someone their own and those on projects they open; a key also those it wrote.
          const seen = ctx.scopes ? canSeeReminder(ctx.access, ctx.memberId, row)
            : row.owner_id === ctx.memberId || (!!row.project_id && inboxReaches(ctx, row.project_id));
          if (seen && !row.task?.deleted_at && !row.project?.deleted_at) names.set(row.id, row.title);
        }
      }) : null,
    leadIds.length ? many<{ id: string; name: string }>(ctx.service.from('leads').select('id, name').in('id', leadIds).is('deleted_at', null))
      .then((rows) => Promise.all(rows.map(async (row) => {
        // Acting for a person, the agent's own assignments are no reach of theirs.
        const seen = ctx.access.principal_id ? accessAllows(ctx.access, 'leads.read_all', inboxChannel(ctx))
          : await accessAllowsEntity(ctx.service, ctx.access, ctx.memberId, 'lead', row.id, inboxChannel(ctx));
        if (seen) names.set(row.id, row.name);
      }))) : null,
  ]);
  return (item) => names.get(reminderOf(item) ?? leadOf(item) ?? '') ?? null;
}

/** A change's project, named: the projects a suggestion would move a task to. */
function changedProjectIds(items: Row[]): string[] {
  return items.flatMap((item) => {
    const to = (((item.payload ?? {}) as Row).changes as Row | undefined)?.project_id;
    return item.type === 'update_task' && typeof to === 'string' ? [to] : [];
  });
}

const textOf = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const dayOf = (value: unknown): string | null => (typeof value === 'string' && value ? value.slice(0, 10) : null);

/** What a line's details show of the task it would make, or of the one it is about: priority and section, who has it, where it stands. */
function taskDetails(item: Row, lookups: PlanItemLookups): Partial<InboxPlanItem> {
  if (item.type === 'create_task') {
    const { priority, section_id: section } = (item.payload ?? {}) as Row;
    return { priority: typeof priority === 'string' ? priority : null, section: typeof section === 'string' ? lookups.section(section) : null };
  }
  const now = aboutTask(item) ? lookups.taskNow?.(item.task_id as string) : undefined;
  return now ? {
    priority: now.priority, section: now.initiative_id ? lookups.section(now.initiative_id) : null,
    target_assignees: lookups.assignees(now.id), target_status: now.status,
  } : {};
}

/**
 * What a suggestion does, in the words its row needs beyond its label: each
 * field it changes from and to, how many files, who a lead is, and whether it
 * went back to the agent with the email.
 */
function presentChange(item: Row, project: (id: string) => string | null, task: (id: string) => string | null, lookups: PlanItemLookups): Partial<InboxPlanItem> {
  const payload = (item.payload ?? {}) as Row;
  const superseded = ((item.result ?? {}) as Row).superseded as Row | undefined;
  const sentBack = {
    ...(item.state === 'expired' && superseded?.reason === 'sent_back' ? { sent_back: true } : {}),
    ...(item.state === 'expired' && superseded?.reason === 'updated' ? { replaced: true } : {}),
    ...(((item.result ?? {}) as Row).from_chat ? { from_chat: true } : {}),
    ...taskDetails(item, lookups),
    // The task it works on, by name: null when it is out of reach.
    ...(['update_task', 'comment', 'attach_file', 'link_task'].includes(item.type as string) && typeof item.task_id === 'string' ? { target_title: task(item.task_id) } : {}),
  };
  switch (item.type) {
    case 'update_task': {
      const changes = (payload.changes ?? {}) as Row;
      // While it waits (or failed, for Retry), it moves from the task as it is now. Once applied, from what
      // the apply recorded (result.before); a change that never applied does not know what it would have moved from.
      const open = ['pending', 'accepting', 'failed'].includes(item.state as string);
      const before = open ? null : ((item.result ?? {}) as Row).before as Row | undefined;
      const now = open && typeof item.task_id === 'string' ? lookups.taskNow?.(item.task_id) : undefined;
      const from = (key: 'due_date' | 'priority' | 'project_id', shown: (value: unknown) => string | null): { from?: string | null } => {
        if (open) {
          if (key === 'project_id') return typeof item.project_id === 'string' ? { from: shown(item.project_id) } : {};
          return now ? { from: shown(now[key]) } : {};
        }
        return before && key in before ? { from: shown(before[key]) } : {};
      };
      const list: PlanItemChange[] = [];
      if (changes.due_date !== undefined) list.push({ field: 'due_date', ...from('due_date', dayOf), to: dayOf(changes.due_date) });
      if (typeof changes.priority === 'string') list.push({ field: 'priority', ...from('priority', (value) => (typeof value === 'string' ? value : null)), to: changes.priority });
      if (typeof changes.project_id === 'string') {
        list.push({ field: 'project', ...from('project_id', (value) => (typeof value === 'string' ? project(value) : null)), to: project(changes.project_id) });
      }
      if (typeof changes.status === 'string') list.push({ field: 'status', to: changes.status });
      if (typeof changes.description === 'string') list.push({ field: 'description', to: null });
      return { ...sentBack, changes: list };
    }
    case 'update_reminder': {
      const list: PlanItemChange[] = [];
      if (payload.remind_on !== undefined) list.push({ field: 'remind_on', to: dayOf(payload.remind_on) });
      if (payload.remind_at !== undefined) list.push({ field: 'remind_at', to: typeof payload.remind_at === 'string' ? payload.remind_at.slice(0, 5) : null });
      if (typeof payload.title === 'string') list.push({ field: 'title', to: payload.title });
      if (typeof payload.notes === 'string') list.push({ field: 'notes', to: null });
      return { ...sentBack, changes: list };
    }
    case 'create_task':
      // Suggested as a subtask of an open task: which one, so Change can keep it or move it.
      return typeof payload.parent_task_id === 'string' ? { ...sentBack, under_task: { id: payload.parent_task_id, title: task(payload.parent_task_id) } } : sentBack;
    case 'attach_file':
      return { ...sentBack, file_count: Array.isArray(payload.attachment_ids) ? payload.attachment_ids.length : 0 };
    case 'create_contact':
      return { ...sentBack, contact: { name: String(payload.name ?? ''), email: textOf(payload.email), company: textOf(payload.company) } };
    case 'create_lead':
      return { ...sentBack, lead: { name: String(payload.name ?? ''), company: textOf(payload.company) } };
    case 'add_reminder':
      return { ...sentBack, remind_at: typeof payload.remind_at === 'string' ? payload.remind_at.slice(0, 5) : null };
    default:
      return sentBack;
  }
}

/** A group's piece: its parent item's id and title. A new task the agent suggests for someone: who. */
function groupAndAssignee(item: Row, lookups: PlanItemLookups): Pick<InboxPlanItem, 'parent_item_id' | 'parent_title' | 'suggested_assignee'> {
  if (item.type !== 'create_task') return {};
  const payload = (item.payload ?? {}) as Row;
  const parent = typeof payload.parent_item === 'number' ? lookups.sibling(item.plan_id as string, payload.parent_item) : undefined;
  const assignee = typeof payload.suggested_assignee_id === 'string' ? payload.suggested_assignee_id : null;
  const name = assignee ? lookups.member(assignee) : null;
  return {
    ...(parent ? { parent_item_id: parent.id as string, parent_title: String(((parent.payload ?? {}) as Row).title ?? '') || null } : {}),
    ...(assignee && name ? { suggested_assignee: { id: assignee, name } } : {}),
  };
}

/** One plan item as the thread shows it. */
function presentPlanItem(item: Row, project: (id: string) => string | null, task: (id: string) => string | null,
  done: { task: (id: string) => boolean; reminder: (id: string) => boolean }, lookups: PlanItemLookups): InboxPlanItem {
  return {
    id: item.id as string,
    type: item.type as string,
    intent: item.intent as string,
    decision: item.decision as InboxPlanItem['decision'],
    decision_reason: (item.decision_reason as string | null) ?? null,
    state: item.state as InboxPlanItem['state'],
    label: planItemLabel(item, project, task, lookups.target?.(item) ?? null),
    evidence: (item.evidence as string | null) ?? null,
    project_id: (item.project_id as string | null) ?? null,
    project_name: item.project_id ? project(item.project_id as string) : null,
    task_id: (item.task_id as string | null) ?? null,
    error: (item.error as string | null) ?? null,
    body: planItemBody(item),
    // What Change edits before adding: a suggested task's title and due date, a reminder's title.
    ...(item.type === 'create_task' || item.type === 'add_reminder' ? {
      title: (((item.payload ?? {}) as Row).title as string | undefined) ?? null,
      ...(item.type === 'create_task' ? { due_date: (((item.payload ?? {}) as Row).due_date as string | null | undefined) ?? null } : {}),
      ...(item.type === 'add_reminder' ? { remind_on: (((item.payload ?? {}) as Row).remind_on as string | null | undefined) ?? null } : {}),
    } : {}),
    // What it made, finished since: a done task or reminder is not one to wave off.
    ...(['done', 'accepted'].includes(item.state as string) && (item.type === 'create_task' || item.type === 'add_reminder') ? {
      target_done: item.type === 'create_task'
        ? !!item.task_id && done.task(item.task_id as string)
        : typeof ((item.result ?? {}) as Row).reminder_id === 'string' && done.reminder(((item.result ?? {}) as Row).reminder_id as string),
    } : {}),
    ...groupAndAssignee(item, lookups),
    ...presentChange(item, project, task, lookups),
  };
}

/** Who the agent suggests the plan items' new tasks for. */
function suggestedAssignees(items: Row[]): string[] {
  return items.flatMap((item) => {
    const id = ((item.payload ?? {}) as Row).suggested_assignee_id;
    return item.type === 'create_task' && typeof id === 'string' ? [id] : [];
  });
}

/**
 * Plan items as the thread shows them (the same shape threadDetail returns),
 * from rows read with PLAN_ITEM_VIEW_COLUMNS: what an action answers so the
 * screen patches its copy instead of reading the thread again. Names of
 * projects and tasks the member cannot reach are left out, as there.
 * freshTasks: tasks this request just made (open, so never done), which
 * are not read back.
 */
export async function presentPlanItems(ctx: InboxContext, rows: Row[], options: { freshTasks?: ReadonlySet<string> } = {}): Promise<InboxPlanItem[]> {
  const fresh = options.freshTasks ?? new Set<string>();
  const taskIds = [...new Set(rows.flatMap((item) => [item.task_id, ((item.payload ?? {}) as Row).parent_task_id] as unknown[])
    .filter((id): id is string => typeof id === 'string' && !!id && !fresh.has(id)))];
  const reminderIds = [...new Set(rows.filter((item) => item.type === 'add_reminder' && ['done', 'accepted'].includes(item.state as string))
    .map((item) => ((item.result ?? {}) as Row).reminder_id).filter((id): id is string => typeof id === 'string'))];
  const [tasks, reminders] = await Promise.all([
    taskIds.length ? many<PlanTask>(ctx.service.from('tasks').select(PLAN_TASK_COLUMNS).in('id', taskIds).is('deleted_at', null)) : Promise.resolve([]),
    reminderIds.length ? many<{ id: string; status: string }>(ctx.service.from('reminders').select('id, status').in('id', reminderIds).is('deleted_at', null)) : Promise.resolve([]),
  ]);
  // A group's pieces name their parent item: read the parents not among the rows.
  const wanted = rows.flatMap((item) => {
    const parent = ((item.payload ?? {}) as Row).parent_item;
    return item.type === 'create_task' && typeof parent === 'number' && typeof item.plan_id === 'string'
      && !rows.some((row) => row.plan_id === item.plan_id && row.position === parent) ? [{ plan: item.plan_id, position: parent }] : [];
  });
  const [names, people, parents, target, taskFacts] = await Promise.all([
    projectNames(ctx, [...rows.map((item) => item.project_id as string | null), ...changedProjectIds(rows)]),
    memberNames(ctx.service, suggestedAssignees(rows)),
    wanted.length
      ? many<Row>(comms(ctx.service).from('plan_items').select('id, plan_id, position, payload')
        .in('plan_id', [...new Set(wanted.map((w) => w.plan))]).in('position', [...new Set(wanted.map((w) => w.position))]))
      : Promise.resolve([] as Row[]),
    planTargets(ctx, rows),
    planTaskFacts(ctx, rows, tasks),
  ]);
  const known = [...rows, ...parents];
  return rows.map((item) => presentPlanItem(item, (projectId) => projectLabel(ctx, names, projectId), (taskId) => {
    const found = tasks.find((t) => t.id === taskId);
    return found && inboxReaches(ctx, found.project_id) ? found.title : null;
  }, {
    task: (taskId) => tasks.some((t) => t.id === taskId && t.status === 'done'),
    reminder: (reminderId) => reminders.some((r) => r.id === reminderId && r.status === 'done'),
  }, {
    sibling: (planId, position) => known.find((row) => row.plan_id === planId && row.position === position),
    member: (id) => people.get(id) ?? null,
    taskNow: (taskId) => tasks.find((t) => t.id === taskId && inboxReaches(ctx, t.project_id)),
    target,
    ...taskFacts,
  }));
}

type PlanRow = { id: string; message_id: string; status: InboxPlan['status']; created_at: string; summary: string | null; risky_ask?: boolean };
type ItemRow = Row & { id: string; plan_id: string; position: number; type: string; state: string };

/**
 * The live plans of a thread's messages, the newest of each first: with it the
 * one before it (the reply it replaced, when the message was planned again),
 * and every older one something still waits on, so nothing that waits is ever
 * out of sight. Beside them the thread's open and settled replies owed.
 */
async function threadPlans(ctx: InboxContext, threadId: string) {
  const db = comms(ctx.service);
  const readPlans = (columns: string) => many<PlanRow>(db.from('plans').select(columns).eq('conversation_id', threadId).eq('mode', 'live').order('created_at', { ascending: false }));
  const planColumns = 'id, message_id, status, created_at, summary';
  const [plans, all, points] = await Promise.all([
    readPlans(`${planColumns}, risky_ask`).catch((error) => {
      if (!isMissingColumn(error)) throw error;
      return readPlans(planColumns);
    }),
    many<ItemRow>(db.from('plan_items').select(`conversation_id, ${PLAN_ITEM_VIEW_COLUMNS}`).eq('conversation_id', threadId).eq('mode', 'live').order('position')),
    many<Row & InboxReplyPoint & OwedReply>(db.from('reply_points')
      .select('id, conversation_id, message_id, who, what, kind, by_when, urgent, to_agent, note, state, created_at').eq('conversation_id', threadId).order('created_at')),
  ]);
  // What this person may not use never leaves the server, nor that it is there.
  const withheld = await withheldIds(ctx.service, await planViewer(ctx), all);
  const items = all.filter((item) => !withheld.has(item.id));
  // Its summary speaks of the whole plan: one that holds a line they are not shown goes unsaid with it.
  const partial = new Set(all.filter((item) => withheld.has(item.id)).map((item) => item.plan_id));
  const held = await heldForOthers(ctx.service, all.filter((item) => ['pending', 'accepting'].includes(item.state)), withheld);
  const waits = new Set(items.filter((item) => ['pending', 'accepting'].includes(item.state)).map((item) => item.plan_id));
  /** The plans a message shows, newest first. */
  const shownOf = (messageId: string) => plans.filter((plan) => plan.message_id === messageId).filter((plan, index) => index < 2 || waits.has(plan.id));
  const shown = new Set(plans.flatMap((plan) => shownOf(plan.message_id)).map((plan) => plan.id));
  const shownItems = items.filter((item) => shown.has(item.plan_id));
  const target = await planTargets(ctx, shownItems);
  return {
    items: shownItems,
    /** Emails that need a person only for what this one is not shown. */
    held,
    /** Plans with a line they are not shown. */
    partial,
    taskIds: shownItems.flatMap((item) => [item.task_id, ((item.payload ?? {}) as Row).parent_task_id] as (string | null | undefined)[])
      .filter((id): id is string => typeof id === 'string' && !!id),
    projectIds: [...shownItems.map((item) => item.project_id as string | null).filter((id): id is string => !!id), ...changedProjectIds(shownItems)],
    memberIds: suggestedAssignees(shownItems),
    points,
    riskyAsk: (messageId: string) => !!plans.find((plan) => plan.message_id === messageId)?.risky_ask,
    /** The question this plan asked was taken back, or lapsed. */
    askWithdrawn: (planId: string | null | undefined) => !!planId && items.some((item) => item.plan_id === planId && item.type === 'ask' && item.state === 'expired'),
    forMessage(messageId: string, project: (id: string) => string | null, task: (id: string) => string | null,
      done: { task: (id: string) => boolean; reminder: (id: string) => boolean }, facts: Pick<PlanItemLookups, 'member' | 'taskNow' | 'section' | 'assignees'>): InboxPlan | null {
      const lookups: PlanItemLookups = {
        ...facts, target, sibling: (planId, position) => shownItems.find((item) => item.plan_id === planId && item.position === position),
      };
      return shownOf(messageId).reduceRight<InboxPlan | null>((earlier, plan) => ({
        id: plan.id,
        status: plan.status,
        created_at: plan.created_at,
        summary: partial.has(plan.id) ? null : plan.summary,
        ...(plan.risky_ask ? { risky_ask: true } : {}),
        items: shownItems.filter((item) => item.plan_id === plan.id && item.type !== 'ask').map((item) => presentPlanItem(item, project, task, done, lookups)),
        ...(earlier ? { earlier } : {}),
      }), null);
    },
  };
}

/** The emails a task came from. link_count covers every link, readable or not. */
export async function taskSourceEmails(ctx: InboxContext, taskId: string): Promise<TaskSourceEmails> {
  const id = assertId(taskId, 'task id');
  const task = await one<{ id: string; project_id: string; created_by: string | null }>(ctx.service.from('tasks').select('id, project_id, created_by').eq('id', id).is('deleted_at', null).maybeSingle());
  if (!task || !inboxReaches(ctx, task.project_id)) throw new InboxError(404, 'Task not found');
  const links = await many<{ message_id: string; relation: TaskLinkRelation; triage_id: string | null; linked_by: string | null; created_at: string }>(comms(ctx.service).from('task_links')
    .select('message_id, relation, triage_id, linked_by, created_at').eq('task_id', id).order('created_at'));
  if (links.length === 0 || !canReadInbox(ctx)) return { link_count: links.length, emails: [] };
  const readable = new Set(await readableInboxIds(ctx));
  const messageIds = [...new Set(links.map((link) => link.message_id))];
  const messages = (await many<{ id: string; thread_id: string; inbox_id: string; channel: InboxChannel | null; subject: string; received_at: string; status: string }>(comms(ctx.service).from('messages')
    .select('id, thread_id, inbox_id, channel, subject, received_at, status').in('id', messageIds)))
    .filter((message) => readable.has(message.inbox_id) && message.status !== 'receiving');
  const meetingThreads = [...new Set(messages.filter((m) => m.channel === 'meeting').map((m) => m.thread_id))];
  const [senders, meetings] = await Promise.all([
    messages.length
      ? many<{ message_id: string; address: string; name: string }>(comms(ctx.service).from('participants')
          .select('message_id, address, name').eq('kind', 'from').in('message_id', messages.map((m) => m.id)))
      : Promise.resolve([]),
    meetingThreads.length
      ? many<{ conversation_id: string; title: string; starts_at: string | null }>(comms(ctx.service).from('meetings')
          .select('conversation_id, title, starts_at').in('conversation_id', meetingThreads))
      : Promise.resolve([]),
  ]);
  const linkedBy = await linkMaker(ctx.service, links.map((link) => ({ ...link, task_id: id })), new Map([[id, task.created_by]]));
  const emails = links
    .map((link) => {
      const message = messages.find((m) => m.id === link.message_id);
      if (!message) return null;
      const sender = senders.find((row) => row.message_id === message.id);
      return {
        message_id: message.id,
        thread_id: message.thread_id,
        inbox_id: message.inbox_id,
        channel: message.channel ?? 'email',
        meeting_title: message.channel === 'meeting' ? meetings.find((m) => m.conversation_id === message.thread_id)?.title ?? 'Meeting' : null,
        meeting_starts_at: message.channel === 'meeting' ? meetings.find((m) => m.conversation_id === message.thread_id)?.starts_at ?? null : null,
        subject: message.subject,
        from: sender ? { name: sender.name, address: sender.address } : null,
        received_at: message.received_at,
        relation: link.relation,
        by: linkedBy({ ...link, task_id: id }),
        linked_at: link.created_at,
        linked_by: link.linked_by,
      };
    })
    .filter((email): email is NonNullable<typeof email> => !!email);
  return { link_count: links.length, emails };
}
