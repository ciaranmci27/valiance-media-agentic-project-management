/**
 * One plan per conversation, as its card, the list's peek and the chat show
 * it: everything still waiting on any of its emails, in one place, whichever
 * email raised it. Pure, so the server, the browser and demo mode agree.
 */
import type { InboxMessage, InboxPlan, InboxPlanItem, InboxReplyPoint, InboxThreadDetail, InboxThreadSummary, InboxTriage } from './inbox-types';
import { asksDecision } from './inbox-decisions';
import { planItemKind } from './plan-item-kinds';

/** Lines a person ticks and approves. A question and a reply owed show apart; filing says itself once it is done. */
export const isPlanLine = (item: Pick<InboxPlanItem, 'type'>): boolean => !planItemKind(item.type).apart;
const waits = (item: InboxPlanItem) => item.state === 'pending' || item.state === 'accepting';
const applied = (item: InboxPlanItem) => item.state === 'accepted' || item.state === 'done';

/** A line and, under it, its steps. */
export interface PlanLine { item: InboxPlanItem; steps: InboxPlanItem[] }

export interface LivePlan {
  /** What the agent made of the conversation, from its newest reading. */
  summary: string | null;
  at: string | null;
  agent: { id: string; name: string } | null;
  triage: InboxTriage | null;
  /** The plan changed since it was first made: a newer email, or somebody asked in the chat. */
  updated: boolean;
  /** What waits to be approved, in the order the emails raised it. */
  waiting: PlanLine[];
  /** How many of those a person ticks, steps included. */
  count: number;
  /** Approved, or applied on its own. */
  added: InboxPlanItem[];
  /** Set aside when the conversation was marked done. */
  left: InboxPlanItem[];
  failed: InboxPlanItem[];
  /** What they asked that nobody answered: the newest first. */
  asked: InboxReplyPoint[];
  /** The email whose question the agent waits on. */
  questionOn: string | null;
  riskyAsk: boolean;
}

/** Every reading of an email, oldest first: the plans it was planned with before, then the one it has now. */
export function plansOf(plan: InboxPlan | null | undefined): InboxPlan[] {
  return plan ? [...plansOf(plan.earlier), plan] : [];
}

/** An email's items: what still waits from its earlier plans, then everything of the one it has now. */
function allItems(plan: InboxPlan): InboxPlanItem[] {
  return [...plansOf(plan.earlier).flatMap((earlier) => earlier.items).filter(waits), ...plan.items];
}

/** What still waits to be approved on the conversation, whichever of its plans holds it, once each. */
export function waitingLines(messages: readonly Pick<InboxMessage, 'plan'>[]): InboxPlanItem[] {
  const waiting = messages.flatMap((message) => (message.plan ? allItems(message.plan) : [])).filter((item) => waits(item) && isPlanLine(item));
  return [...new Map(waiting.map((item) => [item.id, item])).values()];
}

/** Lines with their steps under them; a step whose task is not among them stands on its own. */
export function planLines(items: readonly InboxPlanItem[]): PlanLine[] {
  const ids = new Set(items.map((item) => item.id));
  const under = (item: InboxPlanItem) => !!item.parent_item_id && ids.has(item.parent_item_id);
  return items.filter((item) => !under(item)).map((item) => ({ item, steps: items.filter((step) => step.parent_item_id === item.id) }));
}

/** The newest email whose question the agent still waits on a person for. */
export function openQuestion<M extends Pick<InboxMessage, 'status' | 'triage' | 'answer' | 'reviewed_at'>>(messages: readonly M[]): M | null {
  return messages.findLast((message) => message.status === 'needs_human' && !!message.triage && asksDecision(message.triage) && !message.answer && !message.reviewed_at) ?? null;
}

/** What they asked a person that nobody answered: the newest first. */
export function openReplies(messages: readonly Pick<InboxMessage, 'reply_points'>[]): InboxReplyPoint[] {
  return messages.flatMap((message) => message.reply_points ?? []).filter((point) => point.state === 'open' && !point.to_agent).reverse();
}

export function livePlan(detail: InboxThreadDetail): LivePlan {
  const plans = detail.messages.filter((message) => !!message.plan);
  const seen = new Set<string>();
  const items = plans.flatMap((message) => allItems(message.plan!)).filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
  const lines = items.filter(isPlanLine);
  const read = [...detail.messages].reverse().find((message) => !!message.triage) ?? null;
  const triage = read?.triage ?? null;
  const waiting = lines.filter(waits);
  const first = plans[0];
  const newest = plans[plans.length - 1];
  return {
    summary: newest?.plan?.summary || triage?.summary || null,
    at: newest?.plan?.created_at ?? triage?.created_at ?? null,
    agent: triage?.member ?? detail.inbox.handler,
    triage,
    // Only while something waits: an approved plan has nothing to say "Updated" about.
    updated: waiting.length > 0 && (waiting.some((item) => item.from_chat) || (!!first && first !== newest && plans.slice(0, -1).some((message) => message.plan!.items.some(isPlanLine)))),
    waiting: planLines(waiting),
    count: waiting.length,
    added: lines.filter(applied),
    left: lines.filter((item) => item.state === 'dismissed'),
    failed: lines.filter((item) => item.state === 'failed'),
    asked: openReplies(detail.messages),
    questionOn: openQuestion(detail.messages)?.id ?? null,
    riskyAsk: plans.some((message) => !!message.plan!.risky_ask),
  };
}

/**
 * What a conversation waits for, in the order a person would settle it. Null
 * when it waits for nobody. The list's pill, the card's buttons and the jump
 * button all say the same thing.
 */
export type ConversationStatus = 'question' | 'plan' | 'reply' | 'reply_needed' | 'unread' | null;

export function conversationStatus(thread: Pick<InboxThreadSummary,
  'needs_you' | 'needs_reply' | 'draft_ready' | 'suggestion_count' | 'question' | 'impostor' | 'unread' | 'reviewed' | 'place' | 'state' | 'waits_on_you'>): ConversationStatus {
  if (thread.reviewed && !thread.draft_ready) return null;
  if (thread.question || (thread.impostor && thread.waits_on_you)) return 'question';
  if (thread.suggestion_count > 0) return 'plan';
  if (thread.draft_ready) return 'reply';
  if (thread.needs_reply) return 'reply_needed';
  if (thread.unread) return 'unread';
  return thread.needs_you ? 'question' : null;
}
