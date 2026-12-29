import { APP_CHAT_QUOTES_MAX, APP_CHAT_REFS_MAX, APP_CHAT_TEXT_MAX, type AppChatInboxQuote, type AppChatQuote, type AppChatQuoteView, type AppChatRef, type AppChatRefKind } from './app-chat';
import { APP_CHAT_QUOTE_MAX, quoteExcerpt, quoteMatchKey, quotePlainText } from './plain-text';

/**
 * The composer's rules, client-safe and pure so they are tested on their own:
 * when typing opens the @ picker or the / menu, the quotes above the box and
 * when a message may go, what Enter does, when a long answer folds, and how a
 * draft per agent is kept in the browser.
 */

// ── Triggers ─────────────────────────────────────────────────────────────

/** The longest @ search: past this, it is not a mention any more. */
export const MENTION_QUERY_MAX = 40;

/**
 * An @ mention being typed, ending at the caret: its start (the @) and the
 * words after it. Null when the caret is not in one. The @ must start the
 * text or follow a space, a line break or an opening bracket, so an email
 * address (ana@acme.test) never opens the picker. The words may hold up to
 * two spaces (a full name), never a line break, and never start with a space.
 */
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  const prev = at === 0 ? '' : before[at - 1];
  if (prev && !/[\s([{"']/.test(prev)) return null;
  const query = before.slice(at + 1);
  if (query.length > MENTION_QUERY_MAX || /[\n\r@]/.test(query) || /^\s/.test(query)) return null;
  if ((query.match(/\s/g) ?? []).length > 2 || /\s{2}/.test(query)) return null;
  return { start: at, query };
}

/** A / quick action being typed: only at the very start of the message, one word, caret right after it. */
export function slashAt(text: string, caret: number): { query: string } | null {
  if (!text.startsWith('/')) return null;
  const before = text.slice(0, caret);
  if (/\s/.test(before)) return null;
  return { query: before.slice(1) };
}

/** The text with the typed trigger (from start to the caret) taken out, and where the caret goes. */
export function withoutTrigger(text: string, start: number, caret: number): { text: string; caret: number } {
  const after = text.slice(caret);
  const head = text.slice(0, start);
  // One space between what was before and after, never two.
  const joined = head.endsWith(' ') && after.startsWith(' ') ? head + after.slice(1) : head + after;
  return { text: joined, caret: start };
}

// ── Quick actions ────────────────────────────────────────────────────────

export interface SlashAction {
  id: 'summarize' | 'create_task' | 'reminder' | 'next' | 'new_topic';
  label: string;
  /** The words put in the box, editable before sending. */
  words: (about: string | null) => string;
  /** It reads best with what is on screen attached (the page's task or project). */
  wantsPage: boolean;
}

export const SLASH_ACTIONS: readonly SlashAction[] = [
  { id: 'summarize', label: 'Summarize this', words: (about) => (about ? `Summarize ${about} for me: where it stands, what changed lately and what is next.` : 'Summarize where my work stands: what changed lately and what is next.'), wantsPage: true },
  { id: 'create_task', label: 'Create a task from this', words: (about) => (about ? `Create a task from ${about}: ` : 'Create a task: '), wantsPage: true },
  { id: 'reminder', label: 'Set a reminder', words: () => 'Remind me to ', wantsPage: true },
  { id: 'next', label: 'What should I work on next', words: () => 'What should I work on next?', wantsPage: false },
  // Not words to send: starts a new topic (the agent starts fresh). The same as typing /new and sending it.
  { id: 'new_topic', label: 'New topic', words: () => '', wantsPage: false },
];

/** The quick actions matching what follows the /, in their order. New topic only while one can start (something was said since the last). /new names it first. */
export function slashMatches(query: string, options: { newTopic?: boolean; assistantActions?: readonly string[] } = {}): SlashAction[] {
  const q = query.trim().toLowerCase();
  const { assistantActions } = options;
  const offered = SLASH_ACTIONS.filter(({ id }) => {
    if (id === 'new_topic') return options.newTopic;
    if (!assistantActions) return true; // Company agent.
    if (id === 'create_task') return assistantActions.includes('tasks.create');
    if (id === 'reminder') return assistantActions.includes('reminders.create');
    if (id === 'next') return assistantActions.includes('tasks.read');
    return id === 'summarize' && (assistantActions.includes('tasks.read') || assistantActions.includes('projects.read'));
  });
  if (!q) return offered;
  const found = offered.filter((action) => action.label.toLowerCase().split(/\s+/).some((word) => word.startsWith(q)) || action.label.toLowerCase().includes(q));
  return 'new'.startsWith(q) ? [...found.filter((action) => action.id === 'new_topic'), ...found.filter((action) => action.id !== 'new_topic')] : found;
}

/** "/new" sent alone: a new topic, never a message (Telegram may add the bot's name: /new@acme_bot). The app, the API and every chat app read it the same. */
export function isNewTopicCommand(text: string): boolean {
  return /^\/new(@[A-Za-z0-9_.-]+)?$/i.test(text.trim());
}

/**
 * In a personal DM on a chat app: /new, or a message that is exactly "new
 * topic" (any case, an optional full stop), since Slack keeps anything
 * starting with / for its own commands.
 */
export function isNewTopicMessage(text: string): boolean {
  return isNewTopicCommand(text) || /^new topic\.?$/i.test(text.trim());
}

// ── Quotes ───────────────────────────────────────────────────────────────

/** Part of a message in this conversation (or all of it), who wrote it, and the reply tied to it. */
export type ChatQuoteDraft = AppChatQuote & { source?: undefined; from: 'me' | 'agent'; author: string };
/** Words picked in an email or a meeting. It has no reply of its own: the message says what to do with it. */
export type InboxQuoteDraft = AppChatInboxQuote & { from: 'other'; author: string };
/**
 * A quote waiting in the composer. Sent as the server's `quotes`
 * (quotesToSend); from and author are only for showing it.
 */
export type QuoteDraft = ChatQuoteDraft | InboxQuoteDraft;

type WithNoteLater<T> = T extends unknown ? Omit<T, 'note'> & { note?: string } : never;
/** A quote to add: the excerpt as selected (or a whole message's text through wholeMessageExcerpt); note starts empty. */
export type AppChatQuoteDraft = WithNoteLater<QuoteDraft>;

/**
 * What a quote is told apart by: where it is from and its words (by match
 * key, so spacing and punctuation don't make a second one). An email's is
 * its conversation: the same words quoted again further down it are the same.
 */
export const quoteDraftKey = (quote: { source?: 'inbox'; thread_id?: string; message_id: string; excerpt: string }) =>
  `${(quote.source === 'inbox' ? quote.thread_id ?? '' : quote.message_id).toLowerCase()}:${quoteMatchKey(quote.excerpt) || quote.excerpt.trim()}`;

/** A whole message as a quote's excerpt: its plain text (no Markdown, links as their words), cut like any selection. */
export const wholeMessageExcerpt = (text: string) => quoteExcerpt(quotePlainText(text));

/**
 * Adds a quote at the end, in the order added: the same words of the same
 * message again are not added twice (exists, with where it is), the same
 * words of the same email take the place of the ones waiting, and a sixth
 * is refused (full). The excerpt is whitespace collapsed and capped.
 */
export function addQuoteDraft(list: readonly QuoteDraft[], input: AppChatQuoteDraft): { list: QuoteDraft[]; result: 'added' | 'exists' | 'full' | 'empty'; index: number } {
  const excerpt = quoteExcerpt(input.excerpt);
  if (!excerpt) return { list: [...list], result: 'empty', index: -1 };
  const quote: QuoteDraft = { ...input, excerpt, note: input.note ?? '' };
  const key = quoteDraftKey(quote);
  const at = list.findIndex((waiting) => quoteDraftKey(waiting) === key);
  if (at >= 0) return { list: quote.source === 'inbox' ? list.with(at, quote) : [...list], result: 'exists', index: at };
  if (list.length >= APP_CHAT_QUOTES_MAX) return { list: [...list], result: 'full', index: -1 };
  return { list: [...list, quote], result: 'added', index: list.length };
}

/** The quotes as the server takes them: in order, each reply trimmed. */
export const quotesToSend = (list: readonly QuoteDraft[]): (AppChatQuote | AppChatInboxQuote)[] => list.map((quote) => ({
  ...(quote.source === 'inbox' ? { source: quote.source, thread_id: quote.thread_id } : {}),
  message_id: quote.message_id, excerpt: quote.excerpt, note: quote.note.trim(),
}));

/** The quotes of a message still on its way, as the thread shows saved ones: an email's words are no message here. */
export const quotesAsShown = (list: readonly QuoteDraft[]): AppChatQuoteView[] => list.map((quote) => (quote.source === 'inbox'
  ? { source: quote.source, thread_id: quote.thread_id, inbox_message_id: quote.message_id, message_id: null, excerpt: quote.excerpt, note: quote.note, from: quote.from, author: quote.author }
  : quote));

/** A shown quote as one that can be sent again, or null for one the server takes only as words (made in Telegram or Discord). */
export function quoteToResend(quote: AppChatQuoteView): QuoteDraft | null {
  const { excerpt, note, author, message_id, thread_id, inbox_message_id } = quote;
  if (quote.source === 'inbox') return thread_id && inbox_message_id ? { source: 'inbox', thread_id, message_id: inbox_message_id, excerpt, note, from: 'other', author } : null;
  return message_id !== null && quote.from !== 'other' ? { message_id, excerpt, note, from: quote.from, author } : null;
}

/**
 * Whether the message may go now, and if not, the one line that says why:
 * words in any field or a file make a message; a quote with no reply of its
 * own goes only with general words (else "Write a reply to the quote, or
 * remove it"), an email's always with words; the general words and the
 * replies together stay under the text limit.
 */
export function sendCheck(input: { text: string; quotes: readonly Pick<QuoteDraft, 'note' | 'source'>[]; files: boolean }): { ok: boolean; problem: 'empty' | 'quote_needs_reply' | 'too_long' | null; words: string } {
  const text = input.text.trim();
  // An email's quote has no reply field to fill in: without other words, there is simply nothing to send yet.
  const notes = input.quotes.filter((quote) => quote.source !== 'inbox').map((quote) => quote.note.trim());
  const length = text.length + notes.reduce((sum, note) => sum + note.length, 0);
  if (length > APP_CHAT_TEXT_MAX) return { ok: false, problem: 'too_long', words: '' };
  if (!text && notes.some((note) => !note)) {
    return { ok: false, problem: 'quote_needs_reply', words: notes.length === 1 ? 'Write a reply to the quote, or remove it' : 'Write a reply to each quote, or remove the ones without' };
  }
  if (!text && !notes.some(Boolean) && !input.files) return { ok: false, problem: 'empty', words: '' };
  return { ok: true, problem: null, words: '' };
}

// ── Keys ─────────────────────────────────────────────────────────────────

/**
 * What Enter does in a composer field: on a pointer screen Enter sends and
 * Shift+Enter starts a line; on a touch screen (no hover, coarse pointer)
 * Enter starts a line and the Send button sends. Nothing while an IME is
 * composing a word.
 */
export function enterAction(event: { key: string; shiftKey: boolean; isComposing?: boolean }, touch: boolean): 'send' | 'newline' | null {
  if (event.key !== 'Enter' || event.isComposing) return null;
  return event.shiftKey || touch ? 'newline' : 'send';
}

/**
 * Moving between the composer's fields with the arrows: ArrowUp at the very
 * start of a field goes to the field above (caret at its end), ArrowDown at
 * the very end to the field below (caret at its start). A selection never moves.
 */
export function arrowMove(key: string, field: { start: number; end: number; length: number }): 'prev' | 'next' | null {
  if (field.start !== field.end) return null;
  if (key === 'ArrowUp' && field.start === 0) return 'prev';
  if (key === 'ArrowDown' && field.end === field.length) return 'next';
  return null;
}

// ── Long answers ─────────────────────────────────────────────────────────

/** A folded message is never shorter than this, however small the thread. */
export const COLLAPSED_PX = 320;
/** A fold that would hide this much or less is not worth a Show more: the message shows whole. */
export const FOLD_SLACK_PX = 120;
/** How tall a long message folds to: 60% of the thread's full height (composer included), never under COLLAPSED_PX. */
export const foldHeight = (visible: number) => Math.max(COLLAPSED_PX, Math.round(visible * 0.6));
/** A message folds, with a fade and Show more, only when the fold would hide more than FOLD_SLACK_PX of it. */
export const shouldCollapse = (height: number, visible: number) => height > foldHeight(visible) + FOLD_SLACK_PX;

// ── Drafts ───────────────────────────────────────────────────────────────

export interface ChatDraft {
  text: string;
  refs: AppChatRef[];
  /** The quotes above the box, each with the reply written under it so far. */
  quotes?: QuoteDraft[];
  /** How many files were attached when it was saved. The files themselves are never kept in a draft: they are attached again. */
  files?: number;
}

export const DRAFT_SAVE_MS = 300;
/** An Ask shortcut never replaces an existing attachment, even at the limit. */
export function withAskContext(refs: AppChatRef[], context: AppChatRef | null): AppChatRef[] {
  if (!context || refs.length >= APP_CHAT_REFS_MAX || refs.some(ref => ref.id === context.id && ref.kind === context.kind)) return refs;
  return [context, ...refs];
}

export const draftKey = (memberId: string, agentId: string) => `chat-draft:${memberId}:${agentId}`;

type DraftStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const KINDS: readonly AppChatRefKind[] = ['task', 'project', 'initiative', 'person'];

/** The saved draft, or null; anything unreadable reads as no draft (and never throws). */
export function readDraft(store: DraftStore | null | undefined, key: string): ChatDraft | null {
  try {
    const raw = store?.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<ChatDraft>;
    const text = typeof value.text === 'string' ? value.text : '';
    const refs = Array.isArray(value.refs)
      ? value.refs.filter((ref): ref is AppChatRef => !!ref && KINDS.includes(ref.kind) && typeof ref.id === 'string' && typeof ref.name === 'string')
        .slice(0, APP_CHAT_REFS_MAX)
        .map((ref) => ({ kind: ref.kind, id: ref.id, name: ref.name, path: typeof ref.path === 'string' ? ref.path : '', agent_can_open: ref.agent_can_open !== false }))
      : [];
    const files = typeof value.files === 'number' && value.files > 0 ? Math.min(Math.floor(value.files), 10) : 0;
    const quotes = Array.isArray(value.quotes)
      ? value.quotes.filter((quote): quote is QuoteDraft => !!quote && typeof quote.message_id === 'string' && typeof quote.excerpt === 'string' && !!quote.excerpt.trim()
        && quote.excerpt.length <= APP_CHAT_QUOTE_MAX && typeof quote.author === 'string'
        && (quote.source === 'inbox' ? typeof quote.thread_id === 'string' : quote.from === 'me' || quote.from === 'agent'))
        .slice(0, APP_CHAT_QUOTES_MAX)
        .map((quote): QuoteDraft => {
          const words = { message_id: quote.message_id, excerpt: quote.excerpt, note: typeof quote.note === 'string' ? quote.note : '' };
          return quote.source === 'inbox'
            ? { source: 'inbox', thread_id: quote.thread_id, ...words, from: 'other', author: quote.author }
            : { ...words, from: quote.from, author: quote.author };
        })
      : [];
    return text.trim() || refs.length || files || quotes.length ? { text, refs, ...(quotes.length ? { quotes } : {}), ...(files ? { files } : {}) } : null;
  } catch {
    return null;
  }
}

/** Saves the draft, or removes it when empty; storage that is full or off is ignored. */
export function writeDraft(store: DraftStore | null | undefined, key: string, draft: ChatDraft): void {
  try {
    if (!store) return;
    const quotes = draft.quotes ?? [];
    if (!draft.text.trim() && draft.refs.length === 0 && !draft.files && quotes.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify({ text: draft.text, refs: draft.refs, ...(quotes.length ? { quotes } : {}), ...(draft.files ? { files: draft.files } : {}) }));
  } catch {
    // Private mode or a full store: the draft lives only on screen.
  }
}

export function clearDraft(store: DraftStore | null | undefined, key: string): void {
  try { store?.removeItem(key); } catch { /* nothing to clear */ }
}

// ── What an answer points at ─────────────────────────────────────────────

/** Moved to plain-text.ts (shared with the server); kept here for the callers that import it from the composer. */
export { refIdsIn } from './plain-text';
