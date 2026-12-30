import type { InboxTab, InboxTabCounts, MessageStatus, ThreadState, TriageOutcome, TrustLevel } from './inbox-types';
import type { MailKind, MailTopic } from './sorting';
import type { TriageCategory } from './outreach';
import { INBOX_FILTERS, INBOX_TABS, type InboxFilter } from './inbox-types';
import { worstStanding, type SenderStanding } from './sender-standing';

/**
 * How a thread reads in the Inbox, from its messages. Pure, so the session
 * routes and demo mode answer the same way. A message counts toward:
 * - Needs you: the agent (or an untrusted sender) put it at needs_human.
 * - Needs reply: something they wait for an answer on is still open (the
 *   replies owed its plan noted; for mail the older triage read, its outcome
 *   says so), and nobody replied to it (replied_at) or marked it done
 *   (reviewed_at). A message sent back to the agent waits as New.
 * - New: the agent has not triaged it yet.
 * A thread whose every message was filtered as auto-mail is Ignored; the rest
 * are Handled.
 *
 * Apart from its state, a thread is an Update when it is only machine mail
 * (notifications, marketing) that asks nothing of a person: nothing needs
 * you or a reply, nothing urgent, and nothing about money, an account
 * problem or security. Updates stay out of the Inbox view, like Filtered.
 * Mail from before sorting (no kind) always counts as the Inbox.
 *
 * A thread is FYI when the agent read its latest email as needing nothing
 * (category fyi), nothing waits on anyone, and no triage of any email in it
 * ever read it as work: a real conversation that was work stays in the
 * Inbox as handled, whatever its latest email says. It is Codes when every
 * email in it is a one-time code. Filtered holds the rest of the filtered mail.
 *
 * A reply draft that is written and not yet copied keeps its thread in the
 * Inbox (never FYI, Updates or Filtered) until someone copies it.
 */

export interface MessageState {
  status: MessageStatus;
  reviewed_at: string | null;
  outcome: TriageOutcome | null;
  urgent: boolean;
  trust: TrustLevel;
  /** Who the sender is to us; left out (demo, older callers): verified when trusted, else unverified. */
  standing?: SenderStanding;
  /** How sorting saw it; absent or null for mail from before sorting. */
  kind?: MailKind | null;
  topic?: MailTopic | null;
  /** What the agent's latest triage read it as. */
  category?: TriageCategory | null;
  /** Any triage of it, not only the latest, read it as work. */
  ever_work?: boolean;
  /** When a person said they answered it from their own mail. */
  replied_at?: string | null;
  /**
   * A plan read it: whether anything it noted they wait on a person for is
   * still open. Left out when no plan did; then the outcome decides.
   */
  reply_open?: boolean;
}

/** What a thread holds beyond its messages. */
export interface ThreadExtras {
  /** Its newest reply draft is written and nobody has copied it yet. */
  draft_ready?: boolean;
  /** It is a meeting, not an email conversation. */
  meeting?: boolean;
  /** It has files (an image shown inside an email's text is not one). */
  has_files?: boolean;
}

export interface ThreadFlags {
  state: ThreadState;
  needs_you: boolean;
  needs_reply: boolean;
  has_new: boolean;
  urgent: boolean;
  untrusted: boolean;
  /** The worst sender standing among its messages. */
  standing: SenderStanding;
  /** Only machine mail that asks nothing of anyone: the Updates view. */
  update: boolean;
  /** A conversation the agent read as needing nothing: the FYI view. */
  fyi: boolean;
  /** Only one-time codes: the Codes view. */
  code: boolean;
  /** A written reply draft waits to be copied: it keeps the thread in the Inbox. */
  draft_ready: boolean;
  /** A person marked every email in it handled (reviewed_at), since the newest arrived. */
  reviewed: boolean;
  /** A meeting: the Meetings filter. */
  meeting: boolean;
  /** Has files: the With attachments filter. */
  has_files: boolean;
}

const ALWAYS_INBOX_TOPICS: readonly (MailTopic | null | undefined)[] = ['money', 'account_risk', 'security'];

export function messageNeedsReply(message: MessageState): boolean {
  if (message.reviewed_at || message.status === 'new' || message.status === 'ignored') return false;
  // "I replied" closes every reply owed, so one that is open was asked since.
  if (message.reply_open || message.replied_at) return !!message.reply_open;
  return message.reply_open === undefined && message.outcome === 'needs_reply';
}

/**
 * The messages of a thread that still wait for a reply, oldest first in,
 * oldest first out. A plan says what is still owed on the whole conversation,
 * so mail the older triage read before it stops counting: only what the plan
 * left open does.
 */
export function messagesNeedingReply<M extends MessageState>(messages: readonly M[]): M[] {
  const planned = messages.findLastIndex((message) => message.reply_open !== undefined && message.status !== 'new');
  return messages.filter((message, index) => messageNeedsReply(message) && (message.reply_open !== undefined || index > planned));
}

/** Messages oldest first: FYI reads the latest one. */
export function threadFlags(messages: readonly MessageState[], extras: ThreadExtras = {}): ThreadFlags {
  const draftReady = !!extras.draft_ready;
  const needsYou = messages.some((message) => message.status === 'needs_human');
  const owed = messagesNeedingReply(messages);
  const needsReply = owed.length > 0;
  const hasNew = messages.some((message) => message.status === 'new');
  const allIgnored = messages.length > 0 && messages.every((message) => message.status === 'ignored');
  const state: ThreadState = needsYou ? 'needs_you' : hasNew ? 'new' : needsReply ? 'needs_reply' : allIgnored ? 'ignored' : 'handled';
  const urgent = messages.some((message) => message.urgent && (message.status === 'needs_human' || owed.includes(message)));
  const shown = messages.filter((message) => message.status !== 'ignored');
  const update = !draftReady && !needsYou && !needsReply && !urgent && shown.length > 0
    && shown.every((message) => (message.kind === 'notification' || message.kind === 'marketing') && !ALWAYS_INBOX_TOPICS.includes(message.topic));
  // Once work, never FYI: a closing "thanks" or a re-read as settled leaves it in the Inbox as handled.
  const wasWork = shown.some((message) => message.ever_work || message.category === 'work');
  const fyi = !draftReady && !needsYou && !needsReply && !hasNew && !urgent && !update && !wasWork
    && shown.length > 0 && shown[shown.length - 1].category === 'fyi';
  return {
    state,
    needs_you: needsYou,
    needs_reply: needsReply,
    has_new: hasNew,
    // Urgent only while it waits on a person.
    urgent,
    untrusted: messages.some((message) => message.trust === 'untrusted'),
    standing: worstStanding(messages.map((message) => message.standing ?? (message.trust === 'trusted' ? 'verified' : 'unverified'))),
    update,
    fyi,
    code: messages.length > 0 && messages.every((message) => message.topic === 'code'),
    draft_ready: draftReady,
    // Done by somebody who could not see all that waits on it: it still needs whoever can.
    reviewed: shown.length > 0 && shown.every((message) => !!message.reviewed_at && message.status !== 'needs_human'),
    meeting: !!extras.meeting,
    has_files: !!extras.has_files,
  };
}

function inInbox(flags: ThreadFlags): boolean {
  // A draft waiting to be copied is the person's next step, wherever the mail was sorted.
  if (flags.draft_ready) return true;
  return flags.state !== 'ignored' && !flags.update && !flags.fyi;
}

export function threadInTab(flags: ThreadFlags, projectId: string | null, tab: InboxTab): boolean {
  switch (tab) {
    // The Inbox is what a person should see: FYI, Updates, Codes and Filtered wait in their own views.
    case 'all': return inInbox(flags);
    case 'fyi': return flags.state !== 'ignored' && flags.fyi;
    case 'updates': return flags.state !== 'ignored' && flags.update;
    case 'codes': return flags.code;
    case 'ignored': return flags.state === 'ignored' && !flags.code && !flags.draft_ready;
    // Every thread, wherever it was sorted: for finding an email.
    case 'everything': return true;
    // What waits on someone shows wherever it lives.
    case 'needs_you': return flags.needs_you;
    case 'needs_reply': return flags.needs_reply;
    case 'new': return flags.has_new && !flags.code;
    case 'handled': return flags.state === 'handled' && inInbox(flags);
    // Auto-mail is noise, not a mapping gap.
    case 'unassigned': return !projectId && inInbox(flags);
    // What it is, wherever it was sorted: a view narrows them further.
    case 'meetings': return flags.meeting;
    case 'attachments': return flags.has_files;
  }
}

export function tabCounts(threads: readonly { flags: ThreadFlags; project_id: string | null }[]): InboxTabCounts {
  const counts = Object.fromEntries(INBOX_TABS.map((tab) => [tab, 0])) as InboxTabCounts;
  for (const thread of threads) {
    for (const tab of INBOX_TABS) if (threadInTab(thread.flags, thread.project_id, tab)) counts[tab]++;
  }
  return counts;
}

/**
 * What decides whether a thread waits on the person looking at it: its
 * flags, the agent's suggestions still waiting for a person, and an
 * agent-chosen project this person may confirm. A list row (InboxThreadSummary)
 * carries every field, so the list, the server and the badge read the same.
 */
export interface WaitingThread {
  state: ThreadState;
  needs_you: boolean;
  needs_reply: boolean;
  draft_ready: boolean;
  urgent: boolean;
  /** The agent's suggestions still waiting for a person to add or skip. */
  suggestion_count: number;
  /** Filed on a project the agent chose, and this person may confirm it. */
  confirm_project: boolean;
  /** A person marked it handled since its newest email: suggestions and the project wait on nobody. */
  reviewed: boolean;
  /** It shows in the Inbox view (not FYI, Updates, Codes or Filtered), where the Needs you group is. */
  in_inbox: boolean;
  /** An agent should have read it by now and has not (unread.ts). Left out: nothing is overdue. */
  unread?: boolean;
}

/**
 * The one rule for "waits on you": the sidebar badge counts these threads,
 * the Inbox's Needs you group holds them and their rows are bold. A thread
 * waits on you while
 * - the agent (or an untrusted sender) needs a decision from a person
 *   (needs_you, which a pending suggestion or question also sets),
 * - a reply is owed by a person, or a written reply draft waits to be copied,
 * - or, while it is in the Inbox view and until someone marks it handled,
 *   suggestions wait to be added or skipped, or the agent's choice of
 *   project waits for this person to confirm it.
 * New mail waits on the agent, not on a person, until it is overdue (unread:
 * the agent should have read it by now); handled and filtered mail waits on
 * nobody.
 */
export function waitsOnYou(thread: WaitingThread): boolean {
  if (thread.needs_you || thread.needs_reply || thread.draft_ready) return true;
  // New mail waits on the agent, until it should have been read; filtered mail and mail a person marked handled wait on nobody.
  if (thread.state === 'new') return !!thread.unread && thread.in_inbox;
  if (thread.state === 'ignored' || thread.reviewed) return false;
  // Left in FYI or Updates, suggestions and a guessed project wait for when someone opens it, not on the badge.
  if (!thread.in_inbox) return false;
  return thread.suggestion_count > 0 || thread.confirm_project;
}

/**
 * How badly a thread needs a person: urgent (red), a decision only they can
 * make (amber), or a reply to send (neutral). Null when nothing waits.
 */
export type AttentionLevel = 'urgent' | 'decide' | 'reply';

export function attentionLevel(thread: WaitingThread): AttentionLevel | null {
  if (!waitsOnYou(thread)) return null;
  if (thread.urgent) return 'urgent';
  if (thread.needs_you) return 'decide';
  if (thread.needs_reply || thread.draft_ready) return 'reply';
  // Suggestions to add or skip, a project to confirm, mail nobody read: decisions too.
  return 'decide';
}

/** The sidebar badge: how many threads wait, by how badly. */
export interface InboxAttention {
  total: number;
  urgent: number;
  decide: number;
  reply: number;
}

export function attentionCounts(threads: readonly WaitingThread[]): InboxAttention {
  const counts: InboxAttention = { total: 0, urgent: 0, decide: 0, reply: 0 };
  for (const thread of threads) {
    const level = attentionLevel(thread);
    if (!level) continue;
    counts.total++;
    counts[level]++;
  }
  return counts;
}

/** A thread's flags as the waiting rule reads them, with what the list knows beside them. */
export function waitingOf(flags: ThreadFlags, extras: { suggestion_count?: number; confirm_project?: boolean; unread?: boolean } = {}): WaitingThread {
  return {
    state: flags.state,
    needs_you: flags.needs_you,
    needs_reply: flags.needs_reply,
    draft_ready: flags.draft_ready,
    urgent: flags.urgent,
    suggestion_count: extras.suggestion_count ?? 0,
    confirm_project: extras.confirm_project ?? false,
    reviewed: flags.reviewed,
    in_inbox: threadInTab(flags, null, 'all'),
    unread: extras.unread ?? false,
  };
}

/**
 * The view a thread lives in, wherever a search found it: the Inbox, FYI,
 * Updates, Codes or Filtered. Each thread is in exactly one.
 */
export type InboxPlace = 'all' | 'fyi' | 'updates' | 'codes' | 'ignored';

export function threadPlace(flags: ThreadFlags): InboxPlace {
  if (threadInTab(flags, null, 'all')) return 'all';
  if (flags.code) return 'codes';
  if (flags.state === 'ignored') return 'ignored';
  if (flags.update) return 'updates';
  return 'fyi';
}

/** How long the newest one-time code stays pinned at the top of the Inbox. */
export const CODE_PIN_MINUTES = 10;

// "807155 is your verification code", "G-482913 is your Google verification code".
const CODE_IN_SUBJECT = /\b([A-Z]{1,3}-)?\d{4,8}\b/;
// "Your code is: 4KQ-92B", "verification code 448193".
const CODE_IN_TEXT = /\b(?:code|passcode|otp)\b(?:\s+is)?\s*:?\s*([A-Z0-9]{2,5}-?[A-Z0-9]{2,6})\b/i;

/** The code itself, from the subject or else the opening text; null when neither shows one. */
export function codeIn(subject: string, text: string | null | undefined): string | null {
  const fromSubject = subject.match(CODE_IN_SUBJECT)?.[0];
  if (fromSubject) return fromSubject;
  const fromText = (text ?? '').slice(0, 1000).match(CODE_IN_TEXT)?.[1];
  return fromText && /\d/.test(fromText) ? fromText : null;
}

/** Every word of the query appears somewhere in the haystack (case-insensitive). */
export function matchesSearch(query: string, haystack: readonly (string | null | undefined)[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text = haystack.filter(Boolean).join(' \u0001 ').toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * A one-line preview of a message body: no web links (tracking URLs would
 * fill it) and none of the invisible padding newsletters put after their
 * preview text.
 */
export function snippetOf(text: string | null | undefined, limit = 160): string {
  const flat = (text ?? '')
    .replace(/[(<[]?https?:\/\/[^\s<>()[\]]+[)>\]]?/gi, ' ')
    .replace(/[͏­​-‏⁠﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).trimEnd()}…` : flat;
}

/** A reply draft as the Inbox list reads it. */
export interface DraftState {
  status: string;
  copied_at: string | null;
  created_at: string;
  completed_at: string | null;
}

/** An email of the thread, as far as its draft is concerned. */
export interface DraftThreadMessage {
  received_at: string;
  reviewed_at: string | null;
  /** A person, not an agent, marked it handled (an agent settling earlier mail is not someone replying). */
  reviewed_by_person: boolean;
}

/**
 * The thread's newest draft still waits on a person: it is written, nobody
 * has copied it, no email came in after it was written (the thread view folds
 * it then, as written before the newest email), and nobody marked the thread
 * handled after it was written (they may have written their own reply).
 */
export function draftWaiting(drafts: readonly DraftState[] | null | undefined, messages: readonly DraftThreadMessage[]): boolean {
  const newest = [...(drafts ?? [])].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  if (!newest || newest.status !== 'ready' || newest.copied_at || !newest.completed_at) return false;
  const written = Date.parse(newest.completed_at);
  const overtaken = messages.some((message) => Date.parse(message.received_at) > written);
  const handledSince = messages.some((message) => message.reviewed_by_person && !!message.reviewed_at && Date.parse(message.reviewed_at) >= written);
  return !overtaken && !handledSince;
}

export function isInboxTab(value: string | null | undefined): value is InboxTab {
  return !!value && (INBOX_TABS as readonly string[]).includes(value);
}

export function isInboxFilter(value: string | null | undefined): value is InboxFilter {
  return !!value && (INBOX_FILTERS as readonly string[]).includes(value);
}
