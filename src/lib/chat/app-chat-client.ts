'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { setReadData, peekRead } from '@/lib/query-cache';
import { cancel, dismissFailure, enqueue, outboxEntries, registerOutboxKind, retry, useOutboxKind, type OutboxEntry } from '@/lib/action-outbox';
import { appChatThreadRead as liveThreadRead, appChatUnreadRead, appChatsRead as liveChatsRead, APP_CHAT_TABLES } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { announceInboxChange, inboxClient } from '@/lib/communications/inbox-client';
import { returnToQueue } from './chat-queue-store';
import { chatTimings } from './chat-timings';
import { quotesToSend, type InboxQuoteDraft, type QuoteDraft } from './compose';
import { demoChatsRead, demoRefs, demoSend, demoThreadRead, isDemoAgent } from './demo-chat';
import { undoablePlanChanges } from './chat-ui';
import { excerptInMessageWords } from './plain-text';
import type { AppChatContext, AppChatMessageView, AppChatRef, AppChatRefItem, AppChatSendInput, AppChatThread, AppChatTopicStart, AppChatTopics } from './app-chat';
import type { AppChatFileInput, AppChatFileView } from './app-files-shared';

/**
 * In-app chat in the browser: opening the Ask panel from anywhere, and the
 * outbox (a message shows at once, Sending, then Sent once the server has
 * it, or Not sent with Retry). The outbox is shared by the panel and the
 * full page, so a message sent in one shows in the other. Reads come from
 * lib/reads (the one cache), refreshed by live sync. The demo's agents
 * (lib/chat/demo-chat.ts) talk in this browser alone: everything here
 * answers for them without a request.
 */

// ── The conversations ────────────────────────────────────────────────────

/** Everyone this person may ask. */
export const chatsRead = (isDemo: boolean) => (isDemo ? demoChatsRead : liveChatsRead(false));
/** The conversation with one agent. */
export const chatThreadRead = (agentId: string, watchAgent = false) => (isDemoAgent(agentId) ? demoThreadRead(agentId) : liveThreadRead(agentId, watchAgent));

// ── Opening the panel ────────────────────────────────────────────────────

export const OPEN_ASK_EVENT = 'pm:open-ask';

/** An email or a meeting open in the Inbox, as the chat is told about it. */
export interface AskEmail {
  kind: 'inbox';
  /** The Inbox conversation. */
  id: string;
  /** Its subject, or the meeting's title. */
  name: string;
  meeting?: boolean;
  /** Whose email it is, for the words before anything is said ("I have David Park's email open"). */
  from?: string | null;
}

/** Words picked in it. */
export type AskQuote = Pick<InboxQuoteDraft, 'thread_id' | 'message_id' | 'excerpt' | 'author'>;

export interface OpenAskDetail {
  /** Open this agent's conversation; left out, the last one (or the assistant). */
  agentId?: string | null;
  /** What it is about: a task, a project or an email. Left out, the page's own (what is on screen). */
  context?: { kind: 'task' | 'project'; id: string; name: string } | AskEmail | null;
  /** Words picked in the email: they wait above the message box, and nothing already typed goes. */
  quote?: AskQuote;
  /** What a tap could ask about the quote (or, without one, about the email). */
  ideas?: string[];
  /** Open on the agent chooser (with agentId, or the current agent, picked out), as a task's Ask AI does. */
  choose?: boolean;
  /** Words already in the message box (a guide's example prompt), for the person to change or send. */
  text?: string;
}

/** Opens the Ask panel over the current page. */
export function openAsk(detail: OpenAskDetail = {}) {
  window.dispatchEvent(new CustomEvent<OpenAskDetail>(OPEN_ASK_EVENT, { detail }));
}

// ── The email the chat is about ──────────────────────────────────────────

/** The email open beside the chat, and what a tap could ask about it. */
export interface AskAbout { email: AskEmail; ideas: string[] }

let about: AskAbout | null = null;
/** The email a person took off with its X: it stays off until another one opens, or they ask about it again. */
let takenOff: string | null = null;
const aboutListeners = new Set<() => void>();
const onAbout = (listener: () => void) => { aboutListeners.add(listener); return () => { aboutListeners.delete(listener); }; };
function putAbout(next: AskAbout | null, off: string | null) {
  if (off === takenOff && JSON.stringify(next) === JSON.stringify(about)) return;
  about = next;
  takenOff = off;
  for (const listener of aboutListeners) listener();
}

/**
 * The Inbox says which email is on screen, so the chat follows it; null when
 * none is. Never opens the chat and never touches what somebody typed.
 */
export function setAskContext(email: AskEmail | null, ideas: string[] = []) {
  putAbout(email && { email, ideas }, email && email.id !== takenOff ? null : takenOff);
}
/** Asked from the email itself: it is what the chat is about, even when it was taken off before. */
export function askAboutEmail(email: AskEmail, ideas?: string[]) {
  putAbout({ email, ideas: ideas ?? (about?.email.id === email.id ? about.ideas : []) }, null);
}
export const removeAskContext = () => putAbout(about, about?.email.id ?? null);

/** What the next message is about, or null when no email is open or it was taken off. */
export const askAbout = () => (about && about.email.id !== takenOff ? about : null);
export const useAskAbout = () => useSyncExternalStore(onAbout, askAbout, () => null);
/** Whether this email is the one on screen, taken off or not. */
export const emailOnScreen = (threadId: string) => about?.email.id === threadId;
export const useEmailOnScreen = (threadId: string) => useSyncExternalStore(onAbout, () => emailOnScreen(threadId), () => false);

/** Whether any email that can be asked about is on screen: its card has Ask, so the floating button steps aside. */
export const useAnyEmailOnScreen = () => useSyncExternalStore(onAbout, () => !!about, () => false);

export const emailPath = (threadId: string) => `/inbox?thread=${encodeURIComponent(threadId)}`;
/** The email as a message carries it. */
export const emailContext = (email: AskEmail): AppChatContext => ({ kind: 'inbox', id: email.id, name: email.name, path: emailPath(email.id), ...(email.meeting ? { meeting: true } : {}) });

// ── The plan an answer changed ───────────────────────────────────────────

/** Asks the open email to bring its plan into view and light up these lines. */
export const SHOW_PLAN_EVENT = 'pm:show-plan';
export interface ShowPlanDetail {
  threadId: string;
  ids: string[];
  /** Somebody pressed See the plan, so focus goes there too. False when an answer lights it up by itself: they may be typing the next message. */
  asked: boolean;
}
export function showPlan(threadId: string, ids: string[], asked = false) {
  window.dispatchEvent(new CustomEvent<ShowPlanDetail>(SHOW_PLAN_EVENT, { detail: { threadId, ids, asked } }));
}

/**
 * Takes back what an answer changed on the plan, the newest change first.
 * Each shows as undone the moment it is, so a later one that fails leaves
 * the truth on screen. Throws with the reason.
 */
export async function undoPlanChanges(agentId: string, message: Pick<AppChatMessageView, 'id' | 'plan_changes'>): Promise<void> {
  const inbox = inboxClient(isDemoAgent(agentId));
  try {
    for (const change of undoablePlanChanges(message).reverse()) {
      const undone = await inbox.undoPlanChange(change.id);
      const read = chatThreadRead(agentId);
      if (peekRead(read)) setReadData<AppChatThread>(read, (thread) => ({
        ...thread!,
        messages: thread!.messages.map((row) => (row.id === message.id
          ? { ...row, plan_changes: row.plan_changes?.map((one) => (one.id === change.id ? undone : one)) }
          : row)),
      }));
    }
  } finally {
    // No thread named: the open email has not read its plan again yet, and has to.
    announceInboxChange();
  }
}

// ── The outbox ───────────────────────────────────────────────────────────

/**
 * Messages go through the app's one action outbox (lib/action-outbox.ts):
 * saved in this browser before they are sent, so a message typed and sent
 * just before the tab closes still arrives (on the next load), sent again
 * with the same client_id when the connection drops (the server keeps one).
 */

export interface OutboxItem {
  clientId: string;
  agentId: string;
  text: string;
  context: AppChatContext | null;
  /** What it points at (@-mentions and the page chip), shown on it at once. */
  refs: AppChatRef[];
  /** Deprecated (older saved entries and the files retry): the message it quotes whole. New sends carry quotes. */
  quoteOf: string | null;
  /** What it quotes, in order, each with the reply tied to it (shown on it at once; sent as the server's quotes). */
  quotes?: QuoteDraft[];
  at: string;
  state: 'sending' | 'failed';
  error?: string;
  /** For a failed one: the server's HTTP status (0 when it never got there), for sendFailure. */
  status?: number;
  /** Files uploaded for it, and how they look until it is saved (local previews). */
  files?: AppChatFileInput[];
  previews?: AppChatFileView[];
  /** Try again on a message with files: that message, whose stored files go again. */
  retryOf?: string;
  /** An explicit Send now is being applied to this request. */
  interruptOf?: string;
  /** Keep an interrupted follow-up in its original position until accepted. */
  queueIndex?: number;
  memberId?: string;
}

const CHAT_KIND = 'app-chat';
const CHAT_URL = '/api/workspace/app-chat/messages';
export type ChatMeta = Omit<OutboxItem, 'state' | 'error' | 'status'>;

const metaOf = (entry: OutboxEntry) => entry.meta as unknown as ChatMeta;

/** This agent's messages not yet saved, oldest first. */
export function useOutbox(agentId: string | null): OutboxItem[] {
  const entries = useOutboxKind(CHAT_KIND);
  return useMemo(() => (agentId ? entries
    .filter((entry) => metaOf(entry)?.agentId === agentId)
    .map((entry): OutboxItem => ({ ...metaOf(entry), state: entry.state === 'failed' ? 'failed' : 'sending', ...(entry.error ? { error: entry.error } : {}), ...(entry.state === 'failed' ? { status: entry.status ?? 0 } : {}) }))
    : []), [entries, agentId]);
}

/** Included synchronously, even before React has painted the first Enter. */
export function pendingChat(agentId: string) {
  return outboxEntries().filter(entry => entry.kind === CHAT_KIND && metaOf(entry)?.agentId === agentId)
    .map(entry => ({ clientId: metaOf(entry).clientId, state: entry.state === 'failed' ? 'failed' as const : 'sending' as const }));
}

const newClientId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '') : `${Date.now()}${Math.random().toString(36).slice(2)}`);

/** Puts a saved message into the cached thread, so it shows Sent without waiting for the refresh. */
function placeSaved(agentId: string, message: AppChatMessageView) {
  const read = chatThreadRead(agentId);
  if (!peekRead(read)) return;
  setReadData<AppChatThread>(read, (thread) => (thread && !thread.messages.some((m) => m.id === message.id)
    ? { ...thread, messages: [...thread.messages, message] }
    : thread!));
}

registerOutboxKind(CHAT_KIND, {
  handled(entry, message) {
    const item = metaOf(entry);
    if (item?.memberId) returnToQueue(item.memberId, { ...item, interruptOf: undefined }, message || 'Conversation changed');
  },
  done: (entry, data) => {
    const item = metaOf(entry);
    const sent = data as { message?: AppChatMessageView } | null;
    if (!item || !sent?.message) return;
    chatTimings.ack(item.clientId, sent.message.id, performance.now());
    // Its photos keep their local previews until the thread brings their links.
    placeSaved(item.agentId, { ...sent.message, attachments: sent.message.attachments.map((file) => (file.url ? file : { ...file, url: item.previews?.[file.index]?.url ?? null })) });
  },
});

function bodyOf(item: ChatMeta): AppChatSendInput {
  return {
    agent_id: item.agentId, text: item.text, client_id: item.clientId,
    ...(item.refs.length ? { refs: item.refs.map((ref) => ({ kind: ref.kind, id: ref.id })) } : {}),
    // With refs, the server takes the first task or project as the context too; an email is never a ref, so it always goes as the context.
    ...(item.context?.kind === 'inbox' ? { context: { conversation_id: item.context.id } }
      : item.context && !item.refs.length ? { context: item.context.kind === 'task' ? { task_id: item.context.id } : { project_id: item.context.id } } : {}),
    // The server takes quotes or quote_of, never both.
    ...(item.quotes?.length
      ? { quotes: quotesToSend(item.quotes) }
      : item.quoteOf ? { quote_of: item.quoteOf } : {}),
    ...(item.files?.length ? { files: item.files } : item.retryOf ? { retry_of: item.retryOf } : {}),
  };
}

/** Freeze the text, selected sources and uploads together, even when waiting. */
export function makeChatMessage(agentId: string, text: string, context: AppChatContext | null, extra: { refs?: AppChatRef[]; quoteOf?: string | null; quotes?: QuoteDraft[]; files?: AppChatFileInput[]; previews?: AppChatFileView[]; retryOf?: string } = {}): ChatMeta {
  const refs = extra.refs ?? [];
  // The context shown on it at once: the email it is about, else the first task or project it points at, else the one given.
  const first = refs.find((ref) => ref.kind === 'task' || ref.kind === 'project');
  const shown: AppChatContext | null = first && context?.kind !== 'inbox' ? { kind: first.kind as 'task' | 'project', id: first.id, name: first.name, path: first.path } : context;
  return { clientId: newClientId(), agentId, text, context: shown, refs, quoteOf: extra.quotes?.length ? null : extra.quoteOf ?? null, at: new Date().toISOString(),
    ...(extra.quotes?.length ? { quotes: extra.quotes.map((quote) => ({ ...quote, note: quote.note.trim() })) } : {}),
    ...(extra.files?.length ? { files: extra.files, previews: extra.previews ?? [] } : {}),
    ...(extra.retryOf ? { retryOf: extra.retryOf, previews: extra.previews ?? [] } : {}) };
}

export function postChatMessage(member: string, draft: ChatMeta, guard: Pick<AppChatSendInput, 'interrupt_of' | 'after_reply_to'> = {}) {
  const item = { ...draft, memberId: member, interruptOf: guard.interrupt_of, at: new Date().toISOString() };
  if (isDemoAgent(item.agentId)) { demoSend(item); return; }
  // Shown inline as Not sent when refused, so no toast while this screen waits on it.
  if (!document.hidden) chatTimings.send(item.clientId, performance.now());
  enqueue({ kind: CHAT_KIND, action: 'send', targets: [item.clientId], url: CHAT_URL, body: { ...bodyOf(item), ...guard }, tables: [...APP_CHAT_TABLES], label: 'Message', silent: true, meta: item as unknown as Record<string, unknown> });
}

const entryOf = (clientId: string) => outboxEntries().find((entry) => entry.kind === CHAT_KIND && metaOf(entry)?.clientId === clientId);

/** Tries a message that was not sent again, with the same client id, so it is never sent twice. */
export function retryAppChat(clientId: string): void {
  const entry = entryOf(clientId);
  if (entry) {
    if (!document.hidden) chatTimings.send(clientId, performance.now());
    void retry(entry.key);
  }
}

/** A message the server refused, taken back out of the thread to edit: its words, quotes and chips. Null when it is gone. */
export function takeBackAppChat(clientId: string): Pick<OutboxItem, 'text' | 'refs' | 'quotes' | 'files' | 'previews' | 'retryOf'> | null {
  const entry = entryOf(clientId);
  const item = entry ? metaOf(entry) : null;
  if (!entry || !item) return null;
  discardAppChat(clientId);
  return { text: item.text, refs: item.refs, quotes: item.quotes ?? [], files: item.files, previews: item.previews, retryOf: item.retryOf };
}

/** Drops a message that was not sent. */
export function discardAppChat(clientId: string): void {
  const entry = entryOf(clientId);
  if (!entry) return;
  if (entry.state === 'failed') dismissFailure(entry.key);
  else cancel(entry.key);
}

// ── Read state ───────────────────────────────────────────────────────────

/** Marks the conversation read (or only on screen), and clears its unread count everywhere at once. */
export async function markAppChatRead(agentId: string, seenOnly = false): Promise<void> {
  // The demo keeps no read state: its answers only ever arrive while the conversation is open.
  if (isDemoAgent(agentId)) return;
  if (!seenOnly) {
    setReadData(chatsRead(false), (chats) => (chats ?? []).map((chat) => (chat.agent.id === agentId ? { ...chat, unread: 0 } : chat)));
    const unread = peekRead(appChatUnreadRead(false));
    if (unread && unread.agents.includes(agentId)) {
      const left = unread.agents.filter((id) => id !== agentId);
      setReadData(appChatUnreadRead(false), () => ({ ...unread, agents: left, unread: left.length ? unread.unread : 0 }));
    }
  }
  try {
    await workspaceApi(`/api/workspace/app-chat/conversations/${agentId}/read`, { method: 'POST', body: seenOnly ? { seen_only: true } : {} });
  } catch {
    // Read state is a convenience: the next refresh puts it right.
  }
}

// ── Topics ───────────────────────────────────────────────────────────────

/** Starts a new topic with the agent: its divider shows at once (live sync brings the rest). Throws when the server refuses. */
export async function startAppChatTopic(agentId: string): Promise<AppChatTopicStart> {
  const result = await workspaceApi<AppChatTopicStart>(`/api/workspace/app-chat/conversations/${agentId}/topics`, { method: 'POST', body: {} });
  if (result.message) placeSaved(agentId, result.message);
  return result;
}

/** The conversation's topics, newest first (Jump to topic). */
export function listAppChatTopics(agentId: string): Promise<AppChatTopics> {
  return workspaceApi<AppChatTopics>(`/api/workspace/app-chat/conversations/${agentId}/topics`);
}

// ── Things to point at ───────────────────────────────────────────────────

/** Searches what the person may point a message at (q empty: recent ones); with agentId, each says whether that agent may open it. */
export async function searchChatRefs(q: string, agentId: string | null): Promise<AppChatRefItem[]> {
  if (isDemoAgent(agentId)) return demoRefs({ q });
  const params = new URLSearchParams({ q });
  if (agentId) params.set('agent_id', agentId);
  const data = await workspaceApi<{ results: AppChatRefItem[] }>(`/api/workspace/app-chat/refs?${params}`);
  return data.results;
}

/** These records as the person may open them now, each with whether the agent may (a chip from the page, a restored draft); the rest are left out. */
export async function checkChatRefs(ids: readonly string[], agentId: string | null): Promise<AppChatRefItem[]> {
  if (!ids.length) return [];
  if (isDemoAgent(agentId)) return demoRefs({ ids });
  const params = new URLSearchParams({ ids: ids.slice(0, 20).join(',') });
  if (agentId) params.set('agent_id', agentId);
  const data = await workspaceApi<{ results: AppChatRefItem[] }>(`/api/workspace/app-chat/refs?${params}`);
  return data.results;
}

// ── Quotes in a draft ────────────────────────────────────────────────────

/** What a quote is checked against: a message's text and the replies under its quotes. */
type OwnWords = { text: string; quotes?: unknown };

/** Who wrote a message on screen in this conversation (the thread in the cache), or null when it is not loaded. */
export function chatMessageFrom(agentId: string, messageId: string): 'me' | 'agent' | null {
  const from = peekRead(chatThreadRead(agentId))?.messages.find((message) => message.id === messageId)?.from;
  return from === 'me' || from === 'agent' ? from : null;
}

/**
 * The quotes of a restored draft whose words are no longer in this
 * conversation (the message is gone, emptied by retention, or not yours):
 * checked against the thread on screen first, then one read around each
 * message that is not loaded. A read that fails keeps the quote (sending
 * says if it is gone), and so does an email's: it is not in this conversation.
 */
export async function goneChatQuotes<T extends Pick<QuoteDraft, 'message_id' | 'excerpt' | 'source'>>(agentId: string, drafts: readonly T[]): Promise<T[]> {
  const quotes = drafts.filter((quote) => quote.source !== 'inbox');
  const loaded = new Map<string, OwnWords>((peekRead(chatThreadRead(agentId))?.messages ?? []).map((message) => [message.id.toLowerCase(), message]));
  // The demo keeps its whole conversation on screen: what is not there is gone.
  if (isDemoAgent(agentId)) return quotes.filter((quote) => !loaded.has(quote.message_id.toLowerCase()));
  const ids = [...new Set(quotes.map((quote) => quote.message_id.toLowerCase()))].filter((id) => !loaded.has(id));
  const fetched = new Map<string, OwnWords | null>();
  await Promise.all(ids.map(async (id) => {
    try {
      const page = await workspaceApi<AppChatThread>(`/api/workspace/app-chat/conversations/${agentId}?around=${encodeURIComponent(id)}`);
      fetched.set(id, page.messages.find((message) => message.id.toLowerCase() === id) ?? null);
    } catch (error) {
      if ((error as { status?: number })?.status === 404) fetched.set(id, null);
    }
  }));
  return quotes.filter((quote) => {
    const id = quote.message_id.toLowerCase();
    const message = loaded.has(id) ? loaded.get(id) : fetched.get(id);
    if (message === undefined) return false;
    // Your own messages show as typed, so their raw text counts too; a reply under one of its quotes is its words as well.
    return message === null || !excerptInMessageWords(quote.excerpt, message, (quote as { from?: string }).from === 'me');
  });
}
