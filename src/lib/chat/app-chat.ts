import type { ChatStep } from './steps';
import { z } from 'zod';
import { AGENT_STATE } from '@/lib/agent-state';
import type { AgentTrouble } from '@/lib/agent-trouble';
import type { PlanChangeReceipt } from '@/lib/communications/inbox-types';
import { appChatFilesSchema, type AppChatFileView } from './app-files-shared';

/**
 * In-app chat's vocabulary: a person talks to their own assistant and the
 * company agents they may reach from inside the app, as one more chat
 * channel beside Slack, Telegram and Discord (provider 'app'). Agents hear
 * these messages exactly as any other chat (chat.message, claim, typing,
 * reply). Client-safe: no server code here; lib/chat/app.ts is the server.
 */

/** The provider id the app's own channel goes by on chat messages and connections. */
export const APP_CHAT_PROVIDER = 'app';

/** The longest message a person sends from the app. */
export const APP_CHAT_TEXT_MAX = 8000;

/** How long without the conversation on screen counts as away (the answer also goes to their linked chat, when they asked for that). */
export const APP_CHAT_AWAY_MS = 60_000;

/** Answers forwarded to a person's chat app while away, at most this many an hour: their own budget, apart from question and approval notices. */
export const APP_CHAT_AWAY_HOURLY_LIMIT = 30;

export const isMacPlatform = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * The Ask panel's shortcut: Cmd+J on a Mac; Alt+J elsewhere, since Ctrl+J
 * opens the browser's Downloads on Windows and Linux. The app's own keys
 * ('/', '?', the g sequences) take no modifier, so neither clashes.
 */
export const askShortcut = (mac: boolean) => (mac ? { label: '⌘J', aria: 'Meta+J' } : { label: 'Alt J', aria: 'Alt+J' });
export const isAskShortcut = (event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'code'>, mac: boolean) =>
  event.code === 'KeyJ' && !event.shiftKey && (mac
    ? event.metaKey && !event.ctrlKey && !event.altKey
    : event.altKey && !event.ctrlKey && !event.metaKey);

/** How often an open conversation tells the server it is still on screen. */
export const APP_CHAT_SEEN_EVERY_MS = 30_000;

/** How long one typing call from an agent shows it working in the app, and how often its worker repeats it. */
export const APP_TYPING_LASTS_SECONDS = 10;
export const APP_TYPING_REPEAT_SECONDS = 8;

/** How long after you send the dots show while no agent has picked your message up (a claim or typing shows them at any age). */
export const APP_CHAT_UNCLAIMED_TYPING_MS = 2 * 60_000;

/** Messages per page of a timeline. */
export const APP_CHAT_PAGE = 50;

/** What a message from the app may be about: a task or a project the person can open, or an Inbox conversation (an email or a meeting) they can read. */
export const appChatContextSchema = z.union([
  z.object({ task_id: z.uuid('task_id is a task id') }).strict(),
  z.object({ project_id: z.uuid('project_id is a project id') }).strict(),
  z.object({ conversation_id: z.uuid('conversation_id is an Inbox conversation id') }).strict(),
]);
export type AppChatContextInput = z.infer<typeof appChatContextSchema>;

/**
 * What a person can point a message at with @: a task, project, section or
 * person they can open. An email is only ever what a message is about (its
 * context) or quoted from: there is no @ picker over mail, so no 'inbox' here.
 */
export const APP_CHAT_REF_KINDS = ['task', 'project', 'initiative', 'person'] as const;
export type AppChatRefKind = typeof APP_CHAT_REF_KINDS[number];

/** At most this many things one message points at. */
export const APP_CHAT_REFS_MAX = 5;

/** A name as stored with a message is cut to this many characters (app_context stays small). */
export const APP_CHAT_REF_NAME_MAX = 120;

export const appChatRefSchema = z.object({
  kind: z.enum(APP_CHAT_REF_KINDS, 'kind is task, project, initiative (a project section) or person'),
  id: z.uuid('id is the record\'s id'),
}).strict();
export type AppChatRefInput = z.infer<typeof appChatRefSchema>;

/** The most quotes one message carries. */
export const APP_CHAT_QUOTES_MAX = 5;
/** The longest excerpt a quote carries (a longer selection is cut on a word with "..."). */
export const APP_CHAT_QUOTE_MAX = 1000;

/**
 * One quote in a message as sent: part of a message in this person's
 * conversation with this agent, and the reply tied to it.
 */
export interface AppChatQuote {
  /** A message in this person's conversation with this agent. */
  message_id: string;
  /** Plain text, 1..1000 chars; the source range is its first occurrence. */
  excerpt: string;
  /** The reply tied to this quote, 0..APP_CHAT_TEXT_MAX. */
  note: string;
}
/** One quote taken from an email, a meeting's notes or its transcript, as sent. */
export interface AppChatInboxQuote extends Omit<AppChatQuote, 'message_id'> {
  source: 'inbox';
  /** The Inbox conversation it is in, which this person can read. */
  thread_id: string;
  /** The email (or the meeting's notes or transcript) with those words. */
  message_id: string;
}
/**
 * A quote as shown: who wrote the quoted message (from your side) and their
 * name. message_id is null when it is not a message here: quoted in Telegram
 * or Discord, or (source inbox) in an email, which inbox_message_id names.
 */
export interface AppChatQuoteView extends Omit<AppChatQuote, 'message_id'> {
  message_id: string | null;
  from: 'me' | 'agent' | 'other';
  author: string;
  source?: 'inbox';
  thread_id?: string;
  inbox_message_id?: string;
}

const quoteWords = {
  excerpt: z.string().trim().min(1, 'A quote needs its words').max(APP_CHAT_QUOTE_MAX, `A quote is at most ${APP_CHAT_QUOTE_MAX} characters`),
  note: z.string().trim().max(APP_CHAT_TEXT_MAX, `At most ${APP_CHAT_TEXT_MAX} characters`).default(''),
};
export const appChatQuoteSchema = z.union([
  z.object({ message_id: z.uuid('message_id is a message id'), ...quoteWords }).strict(),
  z.object({
    source: z.literal('inbox'),
    thread_id: z.uuid('thread_id is an Inbox conversation id'),
    message_id: z.uuid('message_id is an Inbox message id'),
    ...quoteWords,
  }).strict(),
]);

/** POST /api/v1/chat/app/messages: a person writes to an agent from the app. */
export const appChatSendSchema = z.object({
  agent_id: z.uuid('agent_id is the agent you write to'),
  text: z.string().trim().max(APP_CHAT_TEXT_MAX, `At most ${APP_CHAT_TEXT_MAX} characters`).default(''),
  context: appChatContextSchema.optional(),
  /** What it points at (@-mentions), each one the sender can open; the first task or project is also its context when context is left out. */
  refs: z.array(appChatRefSchema).max(APP_CHAT_REFS_MAX, `At most ${APP_CHAT_REFS_MAX} things per message`).optional(),
  /** Parts of messages in this conversation (or of emails they can read, source inbox) it quotes, in order, each with the reply tied to it; text is then the general message. */
  quotes: z.array(appChatQuoteSchema).max(APP_CHAT_QUOTES_MAX, `Up to ${APP_CHAT_QUOTES_MAX} quotes per message`).optional(),
  /** Deprecated (use quotes): a message in this conversation it quotes whole. Taken as one quote of the whole message with no reply of its own. */
  quote_of: z.uuid('quote_of is a message id').optional(),
  /** The sender's own id for this message: a retry with the same id is the same message, never a second one. */
  client_id: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, 'client_id is 8 to 64 letters, digits, _ or -').optional(),
  /** Restart an open request with this addition, or send only after a saved reply. */
  interrupt_of: z.uuid().optional(),
  after_reply_to: z.uuid().optional(),
  /** Files uploaded to links from POST /chat/app/uploads, at most 10: text may be empty with them. */
  files: appChatFilesSchema.optional(),
  /** Try again: your earlier message to this agent whose files go again with this one (still stored, or 409 files_gone). */
  retry_of: z.uuid('retry_of is a message id').optional(),
}).strict()
  .refine((body) => !(body.interrupt_of && body.after_reply_to), { message: 'Choose one request to continue', path: ['interrupt_of'] })
  .refine((body) => !(body.interrupt_of || body.after_reply_to) || !!body.client_id, { message: 'A queued message needs a client_id', path: ['client_id'] })
  .refine((body) => body.text.length > 0 || (body.files?.length ?? 0) > 0 || !!body.retry_of || !!body.quotes?.some((quote) => quote.note.length > 0), { message: 'Write a message or attach a file', path: ['text'] })
  .refine((body) => !(body.quotes?.length && body.quote_of), { message: 'Send quotes or quote_of, not both', path: ['quote_of'] })
  .refine((body) => body.text.length + (body.quotes ?? []).reduce((sum, quote) => sum + quote.note.length, 0) <= APP_CHAT_TEXT_MAX, { message: `At most ${APP_CHAT_TEXT_MAX} characters with the replies to quotes`, path: ['text'] })
  .refine((body) => !(body.retry_of && body.files?.length), { message: 'Send files or retry_of, not both', path: ['files'] });
export type AppChatSendInput = z.infer<typeof appChatSendSchema>;

/** PATCH /api/v1/chat/app/settings. */
export const appChatSettingsSchema = z.object({
  away_forward: z.boolean(),
}).strict();
export type AppChatSettingsInput = z.infer<typeof appChatSettingsSchema>;

/** POST /api/v1/chat/app/conversations/{agentId}/read: everything up to now is read; seen_only marks the conversation as on screen without reading. */
export const appChatReadSchema = z.object({
  seen_only: z.boolean().optional(),
}).strict();
export type AppChatReadInput = z.infer<typeof appChatReadSchema>;

/** What a message is about, as it is stored and shown: the name the person saw. */
export interface AppChatContext {
  /** inbox: a conversation in the Inbox; id is the conversation's, name its subject or the meeting's title. */
  kind: 'task' | 'project' | 'inbox';
  id: string;
  name: string;
  /** Where it opens in the app. */
  path: string;
  /** kind inbox: it is a meeting, not an email. */
  meeting?: boolean;
}

/** One thing a message points at, as it is stored and shown: the name the person saw, where it opens, and whether the agent may open it. */
export interface AppChatRef {
  kind: AppChatRefKind;
  id: string;
  name: string;
  path: string;
  /** The agent's own access reaches it (it can read it); false: the agent sees only the name. */
  agent_can_open: boolean;
}

/**
 * A record a person may point at, as the picker and the cards under an
 * answer show it (GET /api/v1/chat/app/refs): only ever one the caller can open.
 */
export interface AppChatRefItem {
  kind: AppChatRefKind;
  id: string;
  name: string;
  /** Where it opens: a task in the project's side panel, a project, a section, a person's page. */
  path: string;
  /** A few words under the name: the task's project, the section's project, the person's role. */
  meta: string | null;
  /** The record's status key (task: backlog, todo, in_progress, in_review, done; project: active, completed, archived; initiative: planned, active, paused, done), or null for a person. */
  status: string | null;
  /** A task's first assignee, or null. */
  assignee: { id: string; name: string; avatar: string | null } | null;
  /** A task's due date (YYYY-MM-DD) or a section's target date, or null. */
  due_date: string | null;
  /** A person's picture, or null. */
  avatar: string | null;
  /** With agent_id: whether that agent may open it; null without one. */
  agent_can_open: boolean | null;
}

/** An agent a person may talk to in the app. */
export interface AppChatAgent {
  id: string;
  name: string;
  avatar: string | null;
  /** One of the eight avatar tones a person chose for their assistant. */
  avatar_tone: number | null;
  /** Their own assistant, or a company agent. */
  kind: 'assistant' | 'company';
  /** What it does, in a few words (its role or template), or null. */
  role: string | null;
  /** How it is right now: ready, working (on a message from this person), paused, on_hold, offline (not connected), not_responding (its last 3 requests went unanswered, or its AI account cannot be used, until it answers again). */
  state: 'ready' | 'working' | 'paused' | 'on_hold' | 'offline' | 'not_responding';
  /** The words for a state that is not ready ("Paused", "Can't answer right now", "AI budget used up"), or null. */
  state_words: string | null;
  /** On hold because an AI budget that covers it is used up this month: what the wait line says and whether the reader may extend it. Null otherwise. */
  budget?: AppChatBudgetWait | null;
  /**
   * It cannot answer until someone reconnects it (never connected, its key
   * ran out, or the service that runs it stopped reporting): the app shows
   * that instead of a message box. Null while messages would only wait
   * (paused, on hold, budget used up, getting ready, not responding).
   */
  unavailable?: AppChatUnavailable | null;
  /** Its AI account cannot be used right now, and why (lib/agent-trouble.ts). Messages are still tried. */
  trouble?: AgentTrouble | null;
}

/** Why an agent cannot answer until it is reconnected. */
export type AppChatUnavailableReason = 'not_connected' | 'key_lapsed' | 'not_reporting';

/** An agent that cannot answer until it is reconnected, as the reader sees it. */
export interface AppChatUnavailable {
  reason: AppChatUnavailableReason;
  /** you: the reader can fix it themselves (at fix_href); admin: someone else fixes it. */
  fixer: 'you' | 'admin';
  /** Where the reader fixes it (fixer you), or null. */
  fix_href: string | null;
}

/**
 * Which can't-connect reason a state is, or null when messages only wait:
 * broken (no key, key lapsed, host silent), or on hold with its host silent.
 * A used-up AI budget stays a wait (it has its own Extend), host or not.
 */
export function unavailableReason(status: { state: string; reason?: string | null; hostDown?: boolean; budget?: unknown } | null | undefined): AppChatUnavailableReason | null {
  if (!status) return null;
  if (status.state === 'broken') {
    if (status.reason === 'no_key') return 'not_connected';
    if (status.reason === 'key_lapsed') return 'key_lapsed';
    return 'not_reporting';
  }
  if (status.state === 'on_hold' && status.hostDown && !status.budget && status.reason !== 'budget_used_up') return 'not_reporting';
  return null;
}

/**
 * Chat held by a used-up AI budget (the agent's own, or its person's), as
 * the reader sees it under their message (ThreadWait, away reason budget).
 */
export interface AppChatBudgetWait {
  /** "This month's AI budget is used up. Olivia has been told." (a company agent: "Atlas's AI budget for this month is used up. ..."); who was told is left out when it is the reader. */
  line: string;
  /** Who was told it ran out, or null. */
  told: { id: string; name: string } | null;
  /** The reader manages AI budgets (agents.budgets): show "Extend by $X". */
  can_extend: boolean;
  /** The one-tap amount: extendStep(base), 25% of the monthly amount rounded to $5, at least $5. */
  extend_step_usd: number;
  /** Whose budget it is (POST /api/workspace/ai-budgets/extend subject_id): the agent itself, or its person. */
  subject_id: string;
  subject_name: string;
}

/** One chat (a person and an agent) in the list. */
export interface AppChatSummary {
  agent: AppChatAgent;
  last_message: { text: string; from: 'me' | 'agent'; at: string; provider: string; status: AppChatMessageView['status'] } | null;
  unread: number;
  read_at: string | null;
}

export type AppChatDelivery = 'sending' | 'sent' | 'failed';

/** One message of a person's timeline with an agent, from any channel. */
export interface AppChatMessageView {
  id: string;
  from: 'me' | 'agent' | 'app';
  text: string;
  at: string;
  /** The channel it went through: app, telegram, slack, discord. */
  provider: string;
  /** For your own message: waiting for the agent, answered, closed without an answer, not sent, or unanswered (no agent answered it in time: try again; a late answer still lands). */
  status: 'waiting' | 'answered' | 'handled' | 'not_sent' | 'unanswered' | null;
  /**
   * For your own message the agent does not have yet, why: held (kept for a
   * paused assistant, sent when it is back) or approval (its managers were
   * asked first: write again once one approves). Null otherwise.
   */
  hold: 'held' | 'approval' | null;
  context: AppChatContext | null;
  /** What your message pointed at (@-mentions), in order; empty when none. */
  refs: AppChatRef[];
  /** The first message yours quotes, or null (kept for older clients: read quotes). */
  quote_of: string | null;
  /** What your message quotes, in order, each with the reply tied to it; text is the general message. Empty when none. */
  quotes: AppChatQuoteView[];
  /** For a line the app said: where it points in the app ({ label, path }), the path on the text's last line; the app shows this link in its place. */
  link?: { label: string; path: string } | null;
  /** For a line the app said: true when it is a new topic's divider (the agent starts fresh from here). */
  topic?: boolean;
  /** The earlier request that this message interrupted. */
  interrupt_of?: string;
  /** For an answer: the message it answers. */
  reply_to: string | null;
  /** The sender's own id, when it sent one: an optimistic message is matched to its saved copy by it. */
  client_id: string | null;
  /** Files with the message: kind, name, mime_type, size and url (a signed link for an hour, or the person's file route). */
  attachments: AppChatFileView[];
  /** Your message's voice notes and audio files as the agent heard them; null when none. Left out by an older server. */
  transcript?: string | null;
  /** An agent's saved answer (live chat): the steps it took, newest 30, and how long it worked; null when not stored. Left out on a database without them. */
  steps?: ChatStep[] | null;
  worked_ms?: number | null;
  /** For an answer: what the agent changed on an email's waiting plan because of the message it answers, each with its Undo. Left out when nothing changed. */
  plan_changes?: PlanChangeReceipt[];
  /** An agent's saved answer (live chat): true when the person stopped it part way; these are the words it had written. Left out on a database without it. */
  stopped?: boolean;
}

/** A person's timeline with one agent. */
export interface AppChatThread {
  agent: AppChatAgent;
  messages: AppChatMessageView[];
  /** Older messages exist before the first one here. */
  has_more: boolean;
  read_at: string | null;
  /** The agent is working on one of your messages right now (it claimed it, or shows typing), until then. */
  working_until: string | null;
  /** When it took the lease it is working under (null when it only shows typing): the Thinking row counts from it. */
  working_since: string | null;
  /** Example questions to start with (the agent's template examples, else by its kind). */
  examples: string[];
  /** Every record this page's messages point at (links and bare ids in their text) that you can open, by id: no per-message lookups. */
  ref_items: Record<string, AppChatRefItem>;
}

/**
 * GET /conversations/{agentId}?since=<at>: what changed since the newest
 * message the client has, to merge into its cached page. A typing-only
 * change answers no messages and a few hundred bytes.
 */
export interface AppChatThreadSince {
  agent: AppChatAgent;
  /** Messages at or after since, oldest first (merge by id); empty when has_gap. */
  messages: AppChatMessageView[];
  /** More changed than one page: reload the page whole instead. */
  has_gap: boolean;
  /** Your own messages of the last day on the newest page, with their status and hold now. */
  statuses: Pick<AppChatMessageView, 'id' | 'status' | 'hold'>[];
  read_at: string | null;
  working_until: string | null;
  /** As on the full page. */
  working_since: string | null;
  /** The records the new messages point at, as on the full page. */
  ref_items: Record<string, AppChatRefItem>;
}

/** A page of the timeline around one message (around=): the message, a few before it, and those after it. */
export interface AppChatAroundPage extends AppChatThread {
  /** Newer messages exist after the last one here (the page does not reach the newest). */
  has_newer: boolean;
}

/** GET /search: up to 30 results to show, and with them every matching message id (up to 500, newest first) and how many match. */
export interface AppChatSearchResult {
  results: AppChatSearchHit[];
  hits: { id: string; at: string; agent_id: string }[];
  total: number;
}

export interface AppChatSearchHit {
  agent: Pick<AppChatAgent, 'id' | 'name' | 'avatar' | 'avatar_tone' | 'kind'>;
  message: Pick<AppChatMessageView, 'id' | 'from' | 'text' | 'at' | 'provider'>;
}

/** A new topic started in a conversation, as Jump to topic lists it. */
export interface AppChatTopic {
  /** The divider's message id. */
  id: string;
  at: string;
  /** The first message after it (yours or the agent's), or null while nothing was said yet. */
  first: Pick<AppChatMessageView, 'id' | 'from' | 'text' | 'at'> | null;
}

/** GET /conversations/{agentId}/topics: the topics, newest first, and where the current one starts. */
export interface AppChatTopics {
  topics: AppChatTopic[];
  current_started_at: string | null;
}

/** POST /conversations/{agentId}/topics: whether a topic started (false: nothing was said since the last one), where it starts, and its divider. */
export interface AppChatTopicStart {
  started: boolean;
  started_at: string | null;
  message: AppChatMessageView | null;
}

/** A conversation quiet this long offers "New topic?" above the message box (never started on its own). */
export const APP_CHAT_TOPIC_QUIET_MS = 7 * 24 * 3600_000;

/** Whether to offer a new topic: the newest message is older than the quiet spell, and it is not already a topic's divider. */
export function offerNewTopic(messages: readonly Pick<AppChatMessageView, 'at' | 'topic'>[], now: number): boolean {
  const last = messages[messages.length - 1];
  if (!last || last.topic) return false;
  return now - Date.parse(last.at) >= APP_CHAT_TOPIC_QUIET_MS;
}

/** Whether a new topic would start now: something was said since the newest divider (or ever). */
export function topicHasMessages(messages: readonly Pick<AppChatMessageView, 'topic'>[]): boolean {
  const last = messages[messages.length - 1];
  return !!last && !last.topic;
}

export interface AppChatSettingsView {
  away_forward: boolean;
  /** Where answers would also go: the chat app the person linked (Telegram, Slack, Discord), or null when none is linked. */
  away_channel: { provider: string; label: string } | null;
}

/** What the person sees when an agent will not take their message, said by the app. */
export const APP_CHAT_WORDS = {
  askFirst: (name: string) => `${name} asks its managers before it helps you. They have been asked: write again once one of them approves.`,
} as const;

/** The words for a page an app line points at; any other page reads "Open". */
export const APP_LINK_LABELS: Record<string, string> = {
  '/assistant': 'Open Your assistant',
  '/ai': 'Open AI',
};

/**
 * A line the app said, as the person reads it: a path on its last line (the
 * page to fix or resume something) leaves the words and becomes a link.
 */
export function noticeParts(text: string): { text: string; link: { label: string; path: string } | null } {
  const trailing = /\n\s*(\/[A-Za-z0-9/_?=&.%-]*)\s*$/.exec(text);
  if (!trailing) return { text, link: null };
  const path = trailing[1];
  return { text: text.slice(0, trailing.index).trimEnd(), link: { label: APP_LINK_LABELS[path.split('?')[0]] ?? 'Open', path } };
}

/** Example prompts by kind when an agent's template has none. */
export const APP_CHAT_DEFAULT_EXAMPLES: Record<AppChatAgent['kind'], string[]> = {
  assistant: ['What should I work on next?', 'Remind me to follow up tomorrow at 9', 'Summarize what changed on my tasks today'],
  company: ['What can you help me with?', 'What are you working on right now?', 'Give me a quick status of my open tasks'],
};

/** "about this task" in words for a chip. */
export const contextLabel = (context: Pick<AppChatContext, 'name'>) => `About: ${context.name}`;

/** Messages from one sender within this long of each other read as one group. */
export const APP_CHAT_GROUP_GAP_MS = 5 * 60_000;

/** One sender's run of messages, under one avatar. */
export interface ChatGroup<M extends Pick<AppChatMessageView, 'from' | 'at'>> {
  key: string;
  from: M['from'];
  /** The day it starts, when it starts a new day (for the day label): YYYY-MM-DD in local time. */
  day: string | null;
  messages: M[];
}

const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Groups a timeline for an IM view: consecutive messages from the same
 * sender within APP_CHAT_GROUP_GAP_MS of each other, on the same day, are
 * one group; a group that starts a new day carries that day. Lines the app
 * itself says always stand alone.
 */
export function groupChatMessages<M extends Pick<AppChatMessageView, 'from' | 'at'> & { id?: string; key?: string }>(messages: readonly M[]): ChatGroup<M>[] {
  const groups: ChatGroup<M>[] = [];
  let lastDay: string | null = null;
  for (const message of messages) {
    const day = localDay(message.at);
    const prev = groups[groups.length - 1];
    const prevMessage = prev?.messages[prev.messages.length - 1];
    const joins = prev && prev.from === message.from && message.from !== 'app' && day === lastDay && prevMessage
      && Date.parse(message.at) - Date.parse(prevMessage.at) <= APP_CHAT_GROUP_GAP_MS;
    if (joins) prev.messages.push(message);
    else groups.push({ key: String(message.id ?? message.key ?? `${message.from}:${message.at}`), from: message.from, day: day !== lastDay ? day : null, messages: [message] });
    lastDay = day;
  }
  return groups;
}

/** The ids of records an answer points at (uuids in its text and links), to show what they are: a question to answer, a task. */
export function idsIn(text: string): string[] {
  return [...new Set(text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)?.map((id) => id.toLowerCase()) ?? [])];
}

/**
 * How your newest message stands with the agent, for the row under it:
 * - typing: the agent holds it or shows typing (any age); or it was just
 *   sent and nobody has picked it up yet, for APP_CHAT_UNCLAIMED_TYPING_MS
 *   (the dots show at once after Send, as in any messaging app, never forever).
 * - away: the agent is paused, on hold, getting ready or offline, or holds it
 *   for a paused assistant: it answers when it is back, and the dots never
 *   claim otherwise. why budget: an AI budget that covers it is used up this
 *   month; it carries the line, who was told and, for someone who manages
 *   budgets, the one-tap Extend (shown even under the app's own line).
 * - unanswered: no agent answered it in time (the server's sweep); Try again.
 * Null when there is nothing to wait for: answered, handled, not sent (the
 * app's own line says why), or the newest message is the agent's.
 */
export type AppChatWait =
  | { kind: 'typing'; claimed: boolean }
  | { kind: 'unanswered' }
  | { kind: 'away'; why: 'paused' | 'on_hold' | 'getting_ready' | 'offline' }
  /** show_line false: the app's own line already says it, right above; show only Extend (can_extend). */
  | { kind: 'away'; why: 'budget'; budget: AppChatBudgetWait; show_line: boolean };

export function chatWait(input: {
  /** The timeline, oldest first, with the outbox's own messages (delivery sending or failed) at the end. */
  messages: readonly (Pick<AppChatMessageView, 'from' | 'status' | 'at'> & { hold?: AppChatMessageView['hold']; delivery?: 'sending' | 'failed' })[];
  /** working_until is live: the agent holds one of yours or shows typing. */
  working: boolean;
  agent: (Pick<AppChatAgent, 'state' | 'state_words'> & { budget?: AppChatBudgetWait | null }) | null;
  now: number;
}): AppChatWait | null {
  const last = [...input.messages].reverse().find((m) => m.from !== 'app');
  const mine = !!last && last.from === 'me' && last.delivery !== 'failed';
  const budget = input.agent?.state === 'on_hold' && input.agent.budget ? input.agent.budget : null;
  const away = (): AppChatWait | null => {
    if (budget) return { kind: 'away', why: 'budget', budget, show_line: !saidAlready };
    switch (input.agent?.state) {
      case 'paused': return { kind: 'away', why: 'paused' };
      case 'on_hold': return { kind: 'away', why: input.agent.state_words === AGENT_STATE.paused.label ? 'on_hold' : 'offline' };
      case 'offline': return { kind: 'away', why: input.agent.state_words === AGENT_STATE.starting.label ? 'getting_ready' : 'offline' };
      default: return null;
    }
  };
  // The app already said why, right under your message: the line would only repeat it
  // (a budget wait with Extend, for someone who manages AI budgets, stays: Extend only, show_line false).
  const saidAlready = input.messages[input.messages.length - 1]?.from === 'app';
  const explained = saidAlready && !budget?.can_extend;
  if (mine && last.hold === 'held') return explained ? null : away() ?? { kind: 'away', why: 'paused' };
  // No agent answered in time: say so (or why, when it is away), with Try again.
  if (mine && last.status === 'unanswered' && !input.working) return away() ?? { kind: 'unanswered' };
  const open = mine && !last.hold && (last.delivery === 'sending' || last.status === 'waiting');
  // Working on a message from another channel (a Telegram DM) shows too.
  if (input.working) return { kind: 'typing', claimed: true };
  if (!open) return null;
  const quiet = away();
  if (quiet) return explained ? null : quiet;
  // Not picked up yet: the dots show for a while after you send, never forever (then it reads Sent).
  return input.now - Date.parse(last.at) < APP_CHAT_UNCLAIMED_TYPING_MS ? { kind: 'typing', claimed: false } : null;
}

/**
 * A message as one line of plain text for a preview (the chat list, the
 * chooser, search): a path on its own last line gone (the app's link),
 * Markdown marks gone (bold, italics, strike, code,
 * headings, quotes, list bullets), links and images as their words, and
 * whitespace collapsed, before any truncating.
 */
export function plainPreview(text: string): string {
  return noticeParts(text).text
    .replace(/```[a-z0-9_-]*\n?([\s\S]*?)```/gi, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}(?:>\s?)+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1$2')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
