/**
 * Mail an agent should have read by now and did not. It waits on a person
 * ("Not read for 5 h"), with why, in the agent's own words. Said only when an
 * agent is set to read the inbox: one a person reads themselves, or whose
 * sorting is off, has nothing overdue. Pure and client-safe.
 */
import type { AssistantStatus } from '@/lib/assistant';
import type { InboxSortingState, UnreadNotice } from './inbox-types';
import type { MailKind, MailTopic } from './sorting';

/** An agent reads new mail within minutes; past this something is holding it. */
export const UNREAD_AFTER_MINUTES = 30;
/** Older mail is history: an update or a new agent never floods Needs you with it. */
export const UNREAD_WITHIN_DAYS = 7;

/** Mail that never needs a person, read or not: a code is never read at all, the rest only says that something happened. */
const QUIET_TOPICS: readonly MailTopic[] = ['code', 'receipt', 'calendar', 'survey', 'newsletter', 'promotion'];

export interface UnreadFacts {
  /** messages.status: only a new one waits to be read. */
  status: string;
  kind: MailKind | null;
  topic: MailTopic | null;
  received_at: string;
  /** When a person last sent it back to the agent (messages.requeued_at): the wait counts from there. */
  requeued_at?: string | null;
  /** The conversation is muted (conversations.muted_at): the agent leaves it alone. */
  muted: boolean;
  /** Whether an agent reads this inbox, as the inbox summary says it (inbox-sorting-status.ts). */
  sorting_state: InboxSortingState | undefined;
  /** The state of the agent that reads it (statesOf), when known, and since when. Left out: it says only that it has not read it. */
  agent?: (AssistantStatus & { since?: string | null }) | null;
}

/** Why the agent did not get to it, in its own words. */
function reasonOf(agent: UnreadFacts['agent'], since: number): string {
  const paused = agent && (agent.state === 'paused' || (agent.state === 'on_hold' && agent.reason !== 'budget_used_up'));
  if (paused) {
    // It came in before the pause: then the pause is why it still waits, not why it was missed.
    const early = !!agent.since && Date.parse(agent.since) > since;
    return early ? 'I haven\'t read this one. I\'m paused.' : 'I haven\'t read this one. It came in while I was paused.';
  }
  if (agent?.state === 'on_hold') return 'I haven\'t read this one. My AI budget for this month is used up.';
  if (agent?.state === 'broken') {
    return agent.reason === 'offline' ? 'I haven\'t read this one. I\'m offline.' : 'I haven\'t read this one. I can\'t connect to your workspace.';
  }
  return 'I haven\'t read this one yet.';
}

export function unreadNotice(facts: UnreadFacts, now: number | Date = Date.now()): UnreadNotice | null {
  if (facts.status !== 'new' || facts.muted) return null;
  if (facts.sorting_state !== 'configured' && facts.sorting_state !== 'unavailable') return null;
  // Assistants turned off for the workspace is a choice, like sorting turned off.
  if (facts.agent?.state === 'on_hold' && facts.agent.reason === 'assistants_off') return null;
  if (facts.kind === 'marketing' || (facts.topic && QUIET_TOPICS.includes(facts.topic))) return null;
  const since = facts.requeued_at ?? facts.received_at;
  const from = Date.parse(since);
  const waited = Number(now) - from;
  if (!(waited > UNREAD_AFTER_MINUTES * 60_000 && waited < UNREAD_WITHIN_DAYS * 86_400_000)) return null;
  return { since, reason: reasonOf(facts.agent, from) };
}
