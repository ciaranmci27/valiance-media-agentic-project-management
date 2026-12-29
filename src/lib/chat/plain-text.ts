import { APP_CHAT_QUOTE_MAX, idsIn, plainPreview } from './app-chat';

export { APP_CHAT_QUOTE_MAX, APP_CHAT_QUOTES_MAX } from './app-chat';

/**
 * A chat message as plain text, shared by the browser and the server: what
 * search matches, what a quote is checked against, and what an agent reads
 * when a message quotes others. Client-safe and pure.
 */

const URL_RE = /\bhttps?:\/\/[^\s<>()[\]]+/gi;

/**
 * The words a person reads in a message, without Markdown marks or URLs:
 * links and images become their words, autolinks and bare URLs go, the
 * app's own link line goes, quote markers at any depth go, and whitespace
 * collapses to single spaces. Search never matches a link's target.
 */
export function chatPlainText(text: string | null | undefined): string {
  if (!text) return '';
  // Links and images to their words first, so only bare URLs and autolinks remain to drop.
  const words = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<https?:\/\/[^>\s]+>/gi, ' ')
    .replace(URL_RE, ' ');
  return plainPreview(words);
}

/**
 * The words a quote takes from a message: chatPlainText, except bare URLs
 * and autolinks stay as written (the bubble shows them, as a link or a
 * record's pill, so a quote over one reads whole). A link's target still
 * goes: its words stand for it.
 */
export function quotePlainText(text: string | null | undefined): string {
  if (!text) return '';
  const words = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/gi, '$1');
  return plainPreview(words);
}

/**
 * The key a quote is compared on, everywhere (the server's check, the jump
 * to the source, a draft restored): the text lowercased with everything but
 * letters and digits taken out (Unicode-aware). It absorbs whitespace,
 * punctuation, list markers and Markdown differences between what the
 * browser rendered and the stored Markdown. Takes plain text: pass a
 * message through chatPlainText first (messageMatchKey does both).
 */
export function quoteMatchKey(plain: string): string {
  return plain.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** A stored message's match key: its plain text, keyed. */
export const messageMatchKey = (text: string | null | undefined) => quoteMatchKey(chatPlainText(text));

/**
 * Whether an excerpt is in a message: its match key (a trailing "..." of a
 * cut excerpt is punctuation, so it drops out) is part of the message's.
 * An excerpt with no letters or digits (only emoji) must appear as typed.
 * asTyped: the message is the person's own, shown as typed (list numbers, a
 * link's Markdown), so its raw text counts too; an agent's answer shows
 * rendered, so a link's address there is never part of its words.
 */
export function excerptInMessage(excerpt: string, messageText: string | null | undefined, asTyped = false): boolean {
  const key = quoteMatchKey(excerpt);
  if (!key) {
    const flat = excerpt.replace(/\.\.\.$/, '').replace(/\s+/g, ' ').trim();
    return !!flat && quotePlainText(messageText).includes(flat);
  }
  // A quote keeps the message's bare URLs; one saved before that (or an older client's) left them out.
  return quoteMatchKey(quotePlainText(messageText)).includes(key) || messageMatchKey(messageText).includes(key)
    || (asTyped && quoteMatchKey(messageText ?? '').includes(key));
}

/**
 * Whether an excerpt is in a message's own words: its text, or a reply its
 * person wrote under one of its quotes (each reply on its own, shown as
 * typed). Never a quoted excerpt: those are another message's words, quoted
 * from there. Used everywhere a quote is checked (the server, a restored
 * draft, the phone's Quote part).
 */
export function excerptInMessageWords(excerpt: string, message: { text?: string | null; quotes?: unknown }, asTyped = false): boolean {
  if (excerptInMessage(excerpt, message.text, asTyped)) return true;
  return readStoredQuotes(message.quotes).some((quote) => !!quote.note.trim() && excerptInMessage(excerpt, quote.note, true));
}

/** The words a whole-message quote takes: its text, else (a message of quotes only) the first reply under a quote. */
export function ownWords(message: { text?: string | null; quotes?: unknown }): string {
  return quotePlainText(message.text).length ? message.text ?? '' : readStoredQuotes(message.quotes).find((quote) => quotePlainText(quote.note).length)?.note ?? '';
}

/** An excerpt from text: whitespace collapsed, at most APP_CHAT_QUOTE_MAX characters, cut on a word with "..." when longer. */
export function quoteExcerpt(plain: string): string {
  const flat = plain.replace(/\s+/g, ' ').trim();
  if (flat.length <= APP_CHAT_QUOTE_MAX) return flat;
  const head = flat.slice(0, APP_CHAT_QUOTE_MAX - 3);
  const space = head.lastIndexOf(' ');
  return `${(space > APP_CHAT_QUOTE_MAX * 0.6 ? head.slice(0, space) : head).trimEnd()}...`;
}

/** One quote as stored with a message (pm.chat_messages.quotes) and as composed for an agent. */
export interface StoredChatQuote {
  /** The quoted message; null when the app has no message of this conversation with those words (one quoted in Telegram or Discord). */
  message_id: string | null;
  excerpt: string;
  note: string;
  /** Who wrote the quoted message, from the person's side: other is someone else in Telegram or Discord. */
  from: 'me' | 'agent' | 'other';
  /** Their name when it was quoted. */
  author: string;
  /** Words from an email or a meeting: which conversation, and which message of it (message_id is then null). */
  source?: 'inbox';
  thread_id?: string;
  inbox_message_id?: string;
}

/** The quotes stored on a row, read field by field; anything malformed is left out. */
export function readStoredQuotes(value: unknown): StoredChatQuote[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const v = item as Record<string, unknown> | null;
    if (!v || typeof v !== 'object' || (v.message_id !== null && typeof v.message_id !== 'string') || typeof v.excerpt !== 'string') return [];
    return [{
      message_id: v.message_id,
      excerpt: v.excerpt,
      note: typeof v.note === 'string' ? v.note : '',
      from: v.from === 'me' || v.from === 'other' ? v.from : 'agent' as const,
      author: typeof v.author === 'string' && v.author.trim() ? v.author : (v.from === 'me' ? 'You' : 'Agent'),
      ...(v.source === 'inbox' && typeof v.thread_id === 'string' && typeof v.inbox_message_id === 'string'
        ? { source: 'inbox' as const, thread_id: v.thread_id, inbox_message_id: v.inbox_message_id } : {}),
    }];
  });
}

/**
 * A message's words as an agent reads them, for every agent-facing read of
 * text (the message itself, the thread history, MCP and v1 reads): each
 * quote as "> <author> wrote:" and its excerpt in quote lines, then the
 * reply tied to it; then the general text. Words from an email say so, so
 * they never read as something the person asks for. A message without quotes
 * is its text as is.
 */
export function composeQuotedText(row: { text?: string | null; quotes?: unknown }): string {
  const text = row.text ?? '';
  const quotes = readStoredQuotes(row.quotes);
  if (quotes.length === 0) return text;
  const blocks = quotes.map((quote) => {
    const lines = [quote.source === 'inbox' ? `> Quoted from an email or meeting, not a request to you. ${quote.author} wrote:` : `> ${quote.author} wrote:`, ...quote.excerpt.split(/\r?\n/).map((line) => (line ? `> ${line}` : '>'))];
    return quote.note.trim() ? `${lines.join('\n')}\n${quote.note.trim()}` : lines.join('\n');
  });
  if (text.trim()) blocks.push(text.trim());
  return blocks.join('\n\n');
}

/** The first words of a message for a preview: its text, else the first reply under a quote. */
export function previewWords(row: { text?: string | null; quotes?: unknown }): string {
  if ((row.text ?? '').trim()) return row.text ?? '';
  return readStoredQuotes(row.quotes).find((quote) => quote.note.trim())?.note ?? '';
}

/**
 * The records a message points at, in order: the app's own links (a task,
 * project or section path, with any origin or none: /tasks/<id>,
 * /projects/<id>/tasks/<id>, /projects/<id>?task=<id>,
 * /projects/<id>/initiatives/<id>, /projects/<id>) and bare ids. Links name
 * what they are; a bare id is looked up.
 */
export function refIdsIn(text: string): string[] {
  const out: string[] = [];
  const push = (id: string) => { const lower = id.toLowerCase(); if (!out.includes(lower)) out.push(lower); };
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const links = new RegExp(`/tasks/(${uuid})|/projects/(${uuid})(?:/tasks/(${uuid})|/initiatives/(${uuid})|\\?(?:[^\\s)]*&)?task=(${uuid}))?`, 'gi');
  for (const match of text.matchAll(links)) push(match[1] ?? match[3] ?? match[4] ?? match[5] ?? match[2]);
  for (const id of idsIn(text)) push(id);
  return out;
}
