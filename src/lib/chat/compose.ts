import { APP_CHAT_REFS_MAX, idsIn, type AppChatRef, type AppChatRefKind } from './app-chat';

/**
 * The composer's rules, client-safe and pure so they are tested on their own:
 * when typing opens the @ picker or the / menu, how a quote reads, when a long
 * answer folds, and how a draft per agent is kept in the browser.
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
  id: 'summarize' | 'create_task' | 'reminder' | 'next';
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
];

/** The quick actions matching what follows the /, in their order. */
export function slashMatches(query: string): SlashAction[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SLASH_ACTIONS];
  return SLASH_ACTIONS.filter((action) => action.label.toLowerCase().split(/\s+/).some((word) => word.startsWith(q)) || action.label.toLowerCase().includes(q));
}

// ── Quotes ───────────────────────────────────────────────────────────────

/** How much of a message a quote carries. */
export const QUOTE_MAX = 300;

/**
 * A message quoted at the top of a reply: its first QUOTE_MAX characters as
 * Markdown quote lines ("> "), cut on a word with "..." when longer, then a
 * blank line for the reply.
 */
export function quoteBlock(text: string): string {
  const flat = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  let cut = flat;
  if (flat.length > QUOTE_MAX) {
    const head = flat.slice(0, QUOTE_MAX);
    const space = head.lastIndexOf(' ');
    cut = `${(space > QUOTE_MAX * 0.6 ? head.slice(0, space) : head).trimEnd()}...`;
  }
  return `${cut.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')}\n\n`;
}

// ── Long answers ─────────────────────────────────────────────────────────

/** A bubble taller than this folds, with a fade and Show more. */
export const COLLAPSE_AT_PX = 480;
/** How tall a folded bubble stays. */
export const COLLAPSED_PX = 320;
/** Fold only when it saves real room: a bubble just over the line shows whole. */
export const shouldCollapse = (height: number) => height > COLLAPSE_AT_PX;

// ── Drafts ───────────────────────────────────────────────────────────────

export interface ChatDraft {
  text: string;
  refs: AppChatRef[];
  /** How many files were attached when it was saved. The files themselves are never kept in a draft: they are attached again. */
  files?: number;
}

export const DRAFT_SAVE_MS = 300;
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
    return text.trim() || refs.length || files ? { text, refs, ...(files ? { files } : {}) } : null;
  } catch {
    return null;
  }
}

/** Saves the draft, or removes it when empty; storage that is full or off is ignored. */
export function writeDraft(store: DraftStore | null | undefined, key: string, draft: ChatDraft): void {
  try {
    if (!store) return;
    if (!draft.text.trim() && draft.refs.length === 0 && !draft.files) store.removeItem(key);
    else store.setItem(key, JSON.stringify({ text: draft.text, refs: draft.refs, ...(draft.files ? { files: draft.files } : {}) }));
  } catch {
    // Private mode or a full store: the draft lives only on screen.
  }
}

export function clearDraft(store: DraftStore | null | undefined, key: string): void {
  try { store?.removeItem(key); } catch { /* nothing to clear */ }
}

// ── What an answer points at ─────────────────────────────────────────────

/** The most cards under one answer; the rest read "and N more". */
export const REF_CARDS_MAX = 3;

/**
 * The records an answer points at, in order, for the cards under it: the
 * app's own links (a task, project or initiative path, with this origin or
 * none) and bare ids. Links name what they are; a bare id is looked up.
 */
export function refIdsIn(text: string): string[] {
  const out: string[] = [];
  const push = (id: string) => { const lower = id.toLowerCase(); if (!out.includes(lower)) out.push(lower); };
  const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const links = new RegExp(`/projects/(${uuid})(?:/tasks/(${uuid})|/initiatives/(${uuid})|\\?(?:[^\\s)]*&)?task=(${uuid}))?`, 'gi');
  for (const match of text.matchAll(links)) push(match[2] ?? match[3] ?? match[4] ?? match[1]);
  for (const id of idsIn(text)) push(id);
  return out;
}
