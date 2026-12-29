'use client';

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowUp, AtSign, Loader2, Paperclip, Plus, Slash, Square } from 'lucide-react';
import { APP_CHAT_QUOTES_MAX, APP_CHAT_REFS_MAX, APP_CHAT_TEXT_MAX, isMacPlatform, type AppChatAgent, type AppChatContext, type AppChatRef, type AppChatRefItem } from '@/lib/chat/app-chat';
import { askAbout, chatMessageFrom, checkChatRefs, emailContext, goneChatQuotes, removeAskContext, type AskAbout, type AskQuote } from '@/lib/chat/app-chat-client';
import {
  DRAFT_SAVE_MS, addQuoteDraft, quoteDraftKey, arrowMove, clearDraft, draftKey, enterAction, isNewTopicCommand, readDraft, sendCheck, wholeMessageExcerpt, withAskContext, withoutTrigger, writeDraft,
  type AppChatQuoteDraft, type QuoteDraft, type SlashAction,
} from '@/lib/chat/compose';
import { Button } from '@/components/ui/Button';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { fieldChrome } from '@/components/ui/inputs/_shared';
import { Popover } from '@/components/ui/Popover';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { Tooltip } from '@/components/ui/Tooltip';
import { UndoLine } from '@/components/ui/UndoLine';
import { RefChip, RefPicker, SlashList, SuggestedChip } from './RefPicker';
import { QuoteDrafts } from './QuoteDrafts';
import { ComposerShortcuts } from './ComposerShortcuts';
import { useDictation } from './useDictation';
import { useMedia } from '@/lib/use-media';
import type { QueueEdit } from './ChatQueue';
import type { LiveStop } from './LiveReply';
import { awayLine } from './chat-ui';
import { CompositionWatcher, sameRef, useRefMenu } from './useRefMenu';

/**
 * The message box under a conversation. Type @ to point the message at a
 * task, project, section or person (a chip above the box, up to 5), or /
 * at the start for a quick action whose words you can still edit. The page
 * on screen is offered as a dashed chip ("Add"), or already added when the
 * conversation was opened from it (Ask AI). Each chip says when the agent
 * can't open it. Quotes (part of a message, or all of it) wait above the box
 * as bubbles, up to 5, each with its own reply field: what you write there
 * is tied to that quote (QuoteDrafts). What you type, point at and quote is
 * kept per agent in this browser until you send it. Enter sends from any
 * field and Shift+Enter starts a line; on a touch screen Enter starts a line
 * and Send sends. Tab and the arrows at a field's edge move between fields.
 *
 * About an email (`about`: the one open in the Inbox) it carries that email
 * as a chip which follows it. Words picked there wait as a quote with no
 * reply field, since the message says what to do with them, and a row of
 * small suggestions above sends one of them with the quote in a tap. A phone
 * keeps its keyboard down for these: it would cover them.
 *
 * One rounded box: the text field on top, and a row inside it with + (Attach
 * a file, Mention, Quick action), what the message is about (its chips and
 * the page's Add chip), voice typing when available, and Send. During a live reply Send
 * becomes Stop. Enter or Queue adds a follow-up. The field grows
 * up to 176px. When the agent cannot answer now, one quiet line above the
 * box says how it is (awayLine: Paused, On hold, Offline...), the only place
 * the conversation says it.
 *
 * Files: `tray` renders above the box (the attachments tray), `attach` is the
 * hidden file field and `onAttach` opens it (the + menu's Attach a file), and
 * `onFiles` hears files pasted or dropped on the composer; without it, both
 * stay the browser's own. `files` says where the
 * tray stands: a message may be files alone, and Send waits while any
 * upload runs or failed. A draft keeps only how many files there were,
 * never the files, and says so when it comes back without them.
 */

/**
 * What the thread can do to the composer (stable: the message actions, the
 * selection Quote button and the Quote part sheet call these).
 * - addQuote: a quote bubble above the box for part of a message (a
 *   selection) or all of it, focused on its reply field. The excerpt is
 *   plain text (whitespace is collapsed and it is cut at 1,000 characters
 *   on a word with "..."); author is the name shown for the agent's
 *   messages (yours read "You"). The same words of the same message again
 *   focus the bubble already there; a sixth says "Up to 5 quotes per
 *   message" and is not added.
 * - quote: the whole message (sugar for addQuote with its plain text); from
 *   defaults to what the loaded thread says (else the agent), author to the
 *   agent's name.
 * - sendNow: sends these words now with the chips set (an example prompt);
 *   the draft and its quotes stay.
 * - focus: the general message box.
 */
export interface ComposerHandle {
  addQuote: (quote: AppChatQuoteDraft) => void;
  quote: (message: { id: string; text: string; from?: 'me' | 'agent'; author?: string }) => void;
  sendNow: (text: string) => void;
  focus: () => void;
  editingQueue: boolean;
  holdDraft: () => void;
  /** A refused message back in the box: its words, quotes with their replies, and chips (what is there now is kept ahead of it). */
  restore: (draft: { text: string; quotes: QuoteDraft[]; refs: AppChatRef[]; lostFiles?: string[] }) => void;
}

/** Words put in the box from outside (a guide's example prompt), or picked in an email with what could be asked about them; n tells one put apart from the next. */
export interface ChatPrefill {
  text: string;
  quote?: AskQuote;
  ideas?: string[];
  n: number;
}

export interface ComposerSend {
  /** The general message (the replies tied to quotes are in quotes). */
  text: string;
  refs: AppChatRef[];
  /** Deprecated: always null now; pass quotes to sendAppChat. */
  quoteOf: string | null;
  /** What it quotes, in order, each with its reply trimmed. Empty when none. */
  quotes: QuoteDraft[];
  /** The email it is about, or null. */
  context: AppChatContext | null;
}

/** Whether a keyboard comes with focus. On a touch screen it slides up over what the box is about. */
export const canHover = () => window.matchMedia('(hover: hover)').matches;

const toRef = (item: AppChatRefItem | AppChatRef): AppChatRef => ({
  kind: item.kind, id: item.id, name: item.name, path: item.path, agent_can_open: item.agent_can_open !== false,
});
const storage = () => { try { return window.localStorage; } catch { return null; } };
const QUOTE_UNDO_MS = 5000;
/** One suggestion. On a touch screen it is taller, and its reach fills the gap to the next row (44px). */
const IDEA = 'relative block max-w-full rounded-full border border-white/[0.09] px-2.5 py-1 text-xs text-zinc-300 transition-colors after:absolute after:inset-x-0 after:-inset-y-px hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 pointer-coarse:px-3 pointer-coarse:py-2 pointer-coarse:after:-inset-y-1.5';

const FULL_LINE = `Up to ${APP_CHAT_QUOTES_MAX} quotes per message`;
/** Says what the box can do, so nothing else has to. */
const PLACEHOLDER = 'Ask anything · @ to mention · / for actions';
/** A phone has no room for the hints; the + menu offers both. */
const SHORT_PLACEHOLDER = 'Ask anything';
const EMAIL_PLACEHOLDER = 'Ask, change or add something';
const CITED_PLACEHOLDER = 'What should I do with this?';
const NARROW = '(max-width: 479px)';
const narrowSubscribe = (change: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
};
const isNarrow = () => window.matchMedia(NARROW).matches;
const notNarrow = () => false;

// One set of controls, separate state for a queued edit. In particular a
// late quote or reference check must still update the draft it checked.
function useFields(initialRef: AppChatRef | null) {
  return {
    text: useState(''),
    refs: useState<AppChatRef[]>(() => initialRef ? [initialRef] : []),
    quotes: useState<QuoteDraft[]>([]),
    removed: useState<{ quote: QuoteDraft; index: number } | null>(null),
    line: useState<string | null>(null),
    caret: useState(0),
  };
}

export const Composer = forwardRef<ComposerHandle, {
  onScreen: boolean;
  agent: AppChatAgent | null;
  assistantActions?: readonly string[];
  liveStop: LiveStop | null;
  queue: ReactNode;
  queueing: boolean;
  canInterrupt: boolean;
  edit: QueueEdit | null;
  draftFileCount: number;
  /** The signed-in person, for the draft's key. */
  memberId: string | null;
  /** Added with the next message from the start (the conversation was opened from it: Ask AI). */
  initialRef?: AppChatRef | null;
  /** The page on screen, offered as a dashed chip. */
  pageRef?: AppChatRef | null;
  /** The email open beside the chat, which goes with each message, and what a tap could ask about it. */
  about: AskAbout | null;
  /** The newest message was not about that email. */
  aboutIsNew: boolean;
  /** The agent is on a message now. */
  working: boolean;
  /** Voice typing is offered where the browser has it. */
  canDictate: boolean;
  /** The person removed the initial one (the panel stops carrying it). */
  onClearContext?: () => void;
  /** Words to append to the saved draft once, for the person to change or send. */
  prefill?: ChatPrefill | null;
  onPrefillUsed?: () => void;
  onSend: (message: ComposerSend, interrupt?: boolean) => boolean;
  /** The chips set now (the empty state's page-aware example). */
  onRefsChange?: (refs: AppChatRef[]) => void;
  autoFocus: boolean;
  /** Above the box: the attachments tray. */
  tray?: ReactNode;
  /** Files pasted or dropped on the composer. */
  onFiles?: (files: File[]) => void;
  /** The hidden file field the + menu's Attach a file opens (onAttach). */
  attach?: ReactNode;
  onAttach?: () => void;
  /** The tray now: files in it, how many are uploaded, and whether any is uploading or failed. */
  files?: { count: number; ready: number; blocked: boolean };
  /** ArrowUp in an empty box with no quotes: focus moves up into the conversation (its newest message). */
  onArrowUpEmpty?: () => void;
  /** Starts a new topic (/new, or New topic in the / menu); left out while the topic is still empty, so /new does nothing. */
  onNewTopic?: () => void;
}>(function Composer({ onScreen, agent, assistantActions, liveStop, queue, queueing, canInterrupt, edit, draftFileCount, memberId, initialRef = null, pageRef = null, about, aboutIsNew, working, canDictate, onClearContext, prefill = null, onPrefillUsed, onSend, onRefsChange, autoFocus, tray, onFiles, attach, onAttach, files, onArrowUpEmpty, onNewTopic }, handle) {
  const [pendingStop, setPendingStop] = useState<string | null>(null);
  const stopping = liveStop && (liveStop.stopping || pendingStop === liveStop.key);
  const stopLabel = stopping ? 'Stopping' : `Stop ${agent?.name ?? 'the agent'}'s answer`;
  const touch = useMedia('(hover: none) and (pointer: coarse)');
  const narrow = useSyncExternalStore(narrowSubscribe, isNarrow, notNarrow);
  const agentId = agent?.id ?? null;
  const key = memberId && agentId ? draftKey(memberId, agentId) : null;
  const draft = useFields(initialRef);
  const queued = useFields(null);
  const { text: [text, setText], refs: [refs, setRefs], quotes: [quotes, setQuotes],
    removed: [removed, setRemoved], line: [quoteLine, setQuoteLine], caret: [caret, setCaret] } = edit ? queued : draft;
  const [draftText] = draft.text;
  const [draftRefs, setDraftRefs] = draft.refs;
  const [draftQuotes, setDraftQuotes] = draft.quotes;
  const [dropped, setDropped] = useState<AppChatRef[]>([]);
  const [droppedQuotes, setDroppedQuotes] = useState<QuoteDraft[]>([]);
  const editId = edit?.item.clientId ?? null;
  // A queued message keeps the email it was written about, whichever is open now.
  const emailAbout: AppChatContext | null = edit ? (edit.item.context?.kind === 'inbox' ? edit.item.context : null) : about && emailContext(about.email);
  // What could be asked about the words picked in an email.
  const [citedIdeas, setCitedIdeas] = useState<string[]>([]);
  // The words picked in that email. Others wait for their own to be open again, or for Send.
  const cited = quotes.filter((quote) => quote.source === 'inbox' && (!emailAbout || quote.thread_id === emailAbout.id));
  const ideas = edit || working ? [] : cited.length ? (citedIdeas.length ? citedIdeas : about?.ideas ?? []) : aboutIsNew ? about?.ideas ?? [] : [];
  const [loadedEdit, setLoadedEdit] = useState<string | null>(null);
  if (editId !== loadedEdit) {
    setLoadedEdit(editId);
    if (edit) {
      setText(edit.item.text);
      setCaret(edit.item.text.length);
      setRefs(edit.item.refs);
      setQuotes(edit.item.quotes ?? []);
      setRemoved(null);
      setQuoteLine(null);
    }
  }
  const quoteFields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const quoteCount = useRef(0);
  useLayoutEffect(() => { quoteCount.current = quotes.length; });
  const box = useRef<HTMLTextAreaElement>(null);
  const dictation = useDictation({
    box, memberId, text, setText, setCaret,
    scope: canDictate && onScreen && key ? `${key}:${editId ?? 'draft'}` : null,
  });
  const holder = useRef<HTMLDivElement>(null);
  const selection = useRef<{ start: number; end: number; direction: 'forward' | 'backward' | 'none'; scroll: number } | null>(null);
  useLayoutEffect(() => {
    const field = box.current;
    if (!field || !selection.current) return;
    field.focus({ preventScroll: true });
    if (editId) {
      field.setSelectionRange(field.value.length, field.value.length);
    } else {
      const { start, end, direction, scroll } = selection.current;
      field.setSelectionRange(start, end, direction);
      field.scrollTop = scroll;
      selection.current = null;
    }
  }, [editId]);
  const listId = useId();
  const hintId = useId();
  const trimmed = text.trim();

  // ── The draft: restored once per agent, saved a moment after each change, gone on send.
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  // Opening another record in an already docked conversation, or learning
  // the assistant can read the record after its permissions load.
  const [lastContext, setLastContext] = useState(initialRef);
  if (initialRef !== lastContext) {
    setLastContext(initialRef);
    if (initialRef) setDraftRefs(current => withAskContext(current, initialRef));
  }
  const [toCheck, setToCheck] = useState<AppChatRef[]>([]);
  const [quotesToCheck, setQuotesToCheck] = useState<QuoteDraft[]>([]);
  // Files the restored draft had: never kept, so the tray says to attach them again.
  const [lostFiles, setLostFiles] = useState(0);
  // Files a refused message had that could not go back in the tray, by name, until files are attached or it is sent.
  const [lostNames, setLostNames] = useState<string[]>([]);
  const [filesSeen, setFilesSeen] = useState(draftFileCount);
  const fileCount = draftFileCount;
  if (key && restoredKey !== key) {
    setRestoredKey(key);
    const draft = readDraft(storage(), key);
    setLostFiles(draft?.files && fileCount === 0 ? draft.files : 0);
    // Quotes belong to one conversation: never carried to another agent's.
    setQuotes(draft?.quotes ?? []);
    setQuotesToCheck(draft?.quotes ?? []);
    setRemoved(null);
    setQuoteLine(null);
    setDroppedQuotes([]);
    if (draft) {
      setText(draft.text);
      setRefs(withAskContext(draft.refs, initialRef));
      setToCheck(draft.refs);
    }
  }
  useEffect(() => {
    // What was saved may be gone or closed to you since: dropped quietly, with Undo.
    if (!toCheck.length) return;
    let live = true;
    checkChatRefs(toCheck.map((ref) => ref.id), agentId).then((found) => {
      if (!live) return;
      const gone = toCheck.filter((ref) => !found.some((item) => sameRef(item, ref)));
      setDraftRefs((current) => current
        .filter((ref) => !gone.some((g) => sameRef(g, ref)))
        .map((ref) => { const fresh = found.find((item) => sameRef(item, ref)); return fresh ? toRef(fresh) : ref; }));
      if (gone.length) setDropped(gone);
      setToCheck([]);
    }).catch(() => { /* kept as saved; sending says if one is gone */ });
    return () => { live = false; };
  }, [toCheck, agentId, setDraftRefs]);
  useEffect(() => {
    // A restored quote whose words are no longer in the conversation: taken off quietly, with Undo.
    if (!quotesToCheck.length || !agentId) return;
    let live = true;
    goneChatQuotes(agentId, quotesToCheck).then((gone) => {
      if (!live) return;
      setQuotesToCheck([]);
      if (!gone.length) return;
      const goneKeys = new Set(gone.map(quoteDraftKey));
      setDraftQuotes((current) => current.filter((quote) => !goneKeys.has(quoteDraftKey(quote))));
      setDroppedQuotes(gone);
    }).catch(() => { if (live) setQuotesToCheck([]); });
    return () => { live = false; };
  }, [quotesToCheck, agentId, setDraftQuotes]);
  // Keep typing debounced, but save the last edit when the chooser, another chat or navigation removes this box.
  const pendingDraft = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const flush = () => pendingDraft.current?.();
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [key]);
  useLayoutEffect(() => {
    if (!key || restoredKey !== key) return;
    const save = () => {
      if (pendingDraft.current !== save) return;
      pendingDraft.current = null;
      writeDraft(storage(), key, { text: draftText, refs: draftRefs, quotes: draftQuotes, files: fileCount || lostFiles });
    };
    pendingDraft.current = save;
    const timer = window.setTimeout(save, DRAFT_SAVE_MS);
    return () => window.clearTimeout(timer);
  }, [key, restoredKey, draftText, draftRefs, draftQuotes, fileCount, lostFiles]);
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), QUOTE_UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [removed, setRemoved]);
  if (lostFiles && fileCount > 0) setLostFiles(0);
  if (fileCount !== filesSeen) {
    setFilesSeen(fileCount);
    if (fileCount > filesSeen && lostNames.length) setLostNames([]);
  }
  useEffect(() => { onRefsChange?.(refs); }, [refs, onRefsChange]);

  // A chip from the page or Ask AI: whether this agent may open it.
  const checked = useRef(new Set<string>());
  const [pageAccess, setPageAccess] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const unchecked = [initialRef, pageRef].filter((ref): ref is AppChatRef => !!ref && !checked.current.has(`${agentId}:${ref.id}`));
    if (!agentId || !unchecked.length) return;
    unchecked.forEach((ref) => checked.current.add(`${agentId}:${ref.id}`));
    checkChatRefs(unchecked.map((ref) => ref.id), agentId).then((live) => {
      setDraftRefs((current) => current.map((ref) => { const fresh = live.find((item) => sameRef(item, ref)); return fresh ? toRef(fresh) : ref; }));
      setPageAccess((current) => ({ ...current, ...Object.fromEntries(live.map((item) => [item.id, item.agent_can_open !== false])) }));
    }).catch(() => { /* the chip shows as it is */ });
  }, [agentId, initialRef, pageRef, setDraftRefs]);
  const suggestion = pageRef && !refs.some((ref) => sameRef(ref, pageRef)) && refs.length < APP_CHAT_REFS_MAX
    ? { ...pageRef, agent_can_open: pageAccess[pageRef.id] ?? pageRef.agent_can_open }
    : null;

  // ── The @ picker and the / menu.
  const [composing, setComposing] = useState(false);
  const { anchor, mention, slash, hasActions, triggerStart, menu, active, setActive, setDismissedAt, query, found, options, actions, count, full, menuWidth } = useRefMenu({
    text, caret, composing: composing || dictation.listening, refs, agentId, box, holder, assistantActions, newTopic: !!onNewTopic,
  });

  const place = (next: string, nextCaret: number) => {
    dictation.close();
    setText(next);
    setCaret(nextCaret);
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextCaret, nextCaret);
    });
  };
  const addRef = useCallback((ref: AppChatRef) => {
    setRefs((current) => (current.some((r) => sameRef(r, ref)) || current.length >= APP_CHAT_REFS_MAX ? current : [...current, ref]));
  }, [setRefs]);
  const pickRef = (item: AppChatRefItem) => {
    if (!mention) return;
    addRef(toRef(item));
    const next = withoutTrigger(text, mention.start, caret);
    place(next.text, next.caret);
  };
  const pickAction = (action: SlashAction) => {
    if (!slash) return;
    if (action.id === 'new_topic') {
      // Not words: the /word typed goes, and the topic starts.
      const next = withoutTrigger(text, 0, caret);
      place(next.text.replace(/^\s+/, ''), 0);
      onNewTopic?.();
      return;
    }
    const about = refs.find((ref) => ref.kind === 'task' || ref.kind === 'project') ?? (action.wantsPage ? suggestion : null);
    if (action.wantsPage && suggestion && !refs.some((ref) => ref.kind === 'task' || ref.kind === 'project')) addRef(suggestion);
    const words = action.words(about ? `"${about.name}"` : null);
    const rest = text.slice(caret).replace(/^\s+/, '');
    const next = rest ? `${words}${words.endsWith(' ') ? '' : ' '}${rest}` : words;
    place(next, words.length);
  };

  const withFiles = (files?.ready ?? 0) > 0;
  const check = sendCheck({ text, quotes, files: withFiles });
  const tooLong = check.problem === 'too_long';
  // A quote waiting for its reply says so once Send is tried, and stops saying it once it can go.
  if (quoteLine && quoteLine !== FULL_LINE && check.problem !== 'quote_needs_reply') setQuoteLine(null);

  /** The fields top to bottom: the reply under each quote, then the message box. An email's quote has none. */
  const fields = [...quotes.flatMap((quote, index) => (quote.source === 'inbox' ? [] : [index])), quotes.length];
  const fieldBeside = (index: number, by: 1 | -1): number | undefined => fields[fields.indexOf(index) + by];
  const focusBox = () => { if (canHover()) focusField(quotes.length); };
  /**
   * Focuses field i once the next render is on screen: a quote's reply field
   * (0..count-1) or, past the last quote, the message box.
   */
  const focusField = (index: number, at: 'start' | 'end' | 'keep' = 'keep') => {
    requestAnimationFrame(() => {
      const el = (index < quoteCount.current && quoteFields.current[index]) || box.current;
      if (!el) return;
      el.focus();
      if (at !== 'keep') { const position = at === 'start' ? 0 : el.value.length; el.setSelectionRange(position, position); }
    });
  };

  const send = (interrupt = false) => {
    if (!agent || files?.blocked) return;
    dictation.close();
    // /new sent alone starts a new topic (with nothing said since the last one, nothing happens); it is never a message.
    if (!edit && isNewTopicCommand(trimmed) && !quotes.length && !(files?.count ?? 0)) {
      onNewTopic?.();
      setText('');
      setCaret(0);
      if (key) { pendingDraft.current = null; clearDraft(storage(), key); }
      box.current?.focus();
      return;
    }
    if (!check.ok) {
      if (check.problem === 'quote_needs_reply') {
        setQuoteLine(check.words);
        const waiting = quotes.findIndex((quote) => !quote.note.trim());
        if (waiting >= 0) focusField(waiting, 'end');
      }
      return;
    }
    if (!onSend({ text: trimmed, refs, quoteOf: null, quotes: quotes.map((quote) => ({ ...quote, note: quote.note.trim() })), context: emailAbout }, interrupt)) return;
    if (edit) return;
    setText('');
    setCaret(0);
    setQuotes([]);
    setRemoved(null);
    setQuoteLine(null);
    setDroppedQuotes([]);
    // Chips go with the message they were for; the page on screen is offered again.
    setRefs([]);
    setDropped([]);
    setLostFiles(0);
    setLostNames([]);
    if (key) { pendingDraft.current = null; clearDraft(storage(), key); }
    box.current?.focus();
  };
  /** An example prompt: these words alone, with the chips set; the draft stays. */
  const sendNow = (words: string) => {
    const clean = words.trim();
    if (edit || !clean || clean.length > APP_CHAT_TEXT_MAX || !agent || files?.blocked) return;
    onSend({ text: clean, refs, quoteOf: null, quotes: [], context: emailAbout });
    box.current?.focus();
  };
  /** A suggestion: its words with what was picked in the email. What is typed, mentioned or quoted from the chat stays for the next message. */
  const sendIdea = (words: string) => {
    if (!agent || files?.blocked || !onSend({ text: words, refs: [], quoteOf: null, quotes: cited, context: emailAbout })) return;
    setQuotes((current) => current.filter((quote) => !cited.includes(quote)));
    setRemoved(null);
    focusBox();
  };

  const addQuote = (input: AppChatQuoteDraft) => {
    const next = addQuoteDraft(quotes, input);
    if (next.result === 'empty') return;
    const picked = input.source === 'inbox';
    if (next.result === 'full') { setQuoteLine(FULL_LINE); if (picked) focusBox(); else focusField(quotes.length); return; }
    setQuotes(next.list);
    setQuoteLine(null);
    if (picked) focusBox();
    else focusField(next.index, 'end');
  };
  const removeQuote = (index: number, focus: 'above' | 'none' = 'none') => {
    const quote = quotes[index];
    if (!quote) return;
    setQuotes((current) => current.filter((_, i) => i !== index));
    setRemoved({ quote, index });
    if (quoteLine === FULL_LINE) setQuoteLine(null);
    if (quote.source === 'inbox') focusBox();
    else if (focus === 'above') focusField(fieldBeside(index, -1) ?? quotes.length - 1, 'end');
  };

  useImperativeHandle(handle, () => ({
    addQuote,
    editingQueue: !!edit,
    holdDraft() {
      dictation.close();
      const field = box.current;
      if (field) selection.current = { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection, scroll: field.scrollTop };
      if (key) writeDraft(storage(), key, { text, refs, quotes, files: fileCount || lostFiles });
    },
    restore: (draft) => {
      dictation.close();
      setText((current) => (current.trim() ? `${current.trimEnd()}\n${draft.text}` : draft.text));
      setRefs((current) => [...current, ...draft.refs.filter((ref) => !current.some((r) => sameRef(r, ref)))].slice(0, APP_CHAT_REFS_MAX));
      setQuotes((current) => {
        const keys = new Set(current.map(quoteDraftKey));
        return [...current, ...draft.quotes.filter((quote) => !keys.has(quoteDraftKey(quote)))].slice(0, APP_CHAT_QUOTES_MAX);
      });
      setQuoteLine(null);
      setLostNames(draft.lostFiles ?? []);
      requestAnimationFrame(() => box.current?.focus());
    },
    quote: (message) => {
      // Who wrote it: as given, else as the thread on screen says, else the agent.
      const from = message.from ?? (agentId ? chatMessageFrom(agentId, message.id) : null) ?? 'agent';
      addQuote({ message_id: message.id, excerpt: wholeMessageExcerpt(message.text), from, author: message.author ?? (from === 'me' ? 'You' : agent?.name ?? 'Agent') });
    },
    sendNow,
    focus: () => box.current?.focus(),
  }));

  useEffect(() => { if (autoFocus && (!askAbout() || canHover())) box.current?.focus(); }, [autoFocus, agentId]);
  // Words put in from outside: once the draft is restored (so it does not overwrite them), caret at the end.
  const usedPrefill = useRef<number | null>(null);
  useEffect(() => {
    if (edit || !prefill || usedPrefill.current === prefill.n || !key || restoredKey !== key) return;
    usedPrefill.current = prefill.n;
    if (prefill.quote) {
      addQuote({ source: 'inbox', from: 'other', ...prefill.quote });
      setCitedIdeas(prefill.ideas ?? []);
    }
    if (!prefill.text) { onPrefillUsed?.(); return; }
    // Never replace what the person already wrote: an unsent draft keeps its words and the prompt goes after it.
    const kept = text.trimEnd();
    const next = kept ? `${kept}\n${prefill.text}` : prefill.text;
    dictation.close();
    setText(next);
    setCaret(next.length);
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
    onPrefillUsed?.();
  // The text and quotes are read once, when this prefill is used, not tracked.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, key, restoredKey, onPrefillUsed, edit]);
  // The "New messages" button sits just above the composer, whatever its height.
  useLayoutEffect(() => {
    const el = holder.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const parent = el.parentElement;
    const observer = new ResizeObserver(() => parent?.style.setProperty('--composer-height', `${el.offsetHeight}px`));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const removeRef = (ref: AppChatRef) => {
    setRefs((current) => current.filter((r) => !sameRef(r, ref)));
    if (!edit && initialRef && sameRef(ref, initialRef)) onClearContext?.();
  };

  const picking = !!menu && count > 0 && !(menu === 'mention' && full);
  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || composing) return;
    if (picking) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : count - 1)) % count);
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        if (menu === 'mention') pickRef(options[active] ?? options[0]);
        else pickAction(actions[active] ?? actions[0]);
        return;
      }
    }
    if (event.key === 'Escape' && menu && !event.defaultPrevented) {
      event.preventDefault();
      setDismissedAt(triggerStart);
      return;
    }
    if (event.key === 'Backspace' && !text && refs.length && box.current?.selectionStart === 0) {
      // An empty box: Backspace takes the last chip off, as in any chat app.
      removeRef(refs[refs.length - 1]);
      return;
    }
    if (event.key === 'ArrowUp' && !text && fields.length === 1 && onArrowUpEmpty && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // An empty box: up reaches the conversation, as in any chat app (with replies to quotes, up goes to the one above).
      event.preventDefault();
      onArrowUpEmpty();
      return;
    }
    fieldKeys(quotes.length, event);
  };
  /** Keys every field shares: Enter, Tab and the arrows between fields. */
  const fieldKeys = (index: number, event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    const interrupt = (event.metaKey || event.ctrlKey) && !event.altKey;
    const enter = enterAction({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }, touch && !interrupt);
    if (enter === 'send') {
      event.preventDefault();
      if (!event.repeat) send(interrupt);
      return;
    }
    if (enter) return;
    if (fields.length === 1) return;
    if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const to = fieldBeside(index, event.shiftKey ? -1 : 1);
      // Past the first reply or the message box, Tab goes on as usual.
      if (to === undefined) return;
      event.preventDefault();
      focusField(to);
      return;
    }
    const move = arrowMove(event.key, { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0, length: el.value.length });
    const to = move && fieldBeside(index, move === 'prev' ? -1 : 1);
    if (typeof to === 'number') { event.preventDefault(); focusField(to, move === 'prev' ? 'end' : 'start'); }
  };
  const onQuoteKeyDown = (index: number, event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || composing) return;
    if (event.key === 'Backspace' && !event.currentTarget.value) {
      // An empty reply: Backspace takes its quote off (Undo above the box), focus to the field above.
      event.preventDefault();
      removeQuote(index, 'above');
      return;
    }
    fieldKeys(index, event);
  };
  const syncCaret = () => { const el = box.current; if (el) setCaret(el.selectionStart ?? el.value.length); };

  // Paused, on hold, getting ready or offline: said once, here.
  const quiet = !!agent && agent.state !== 'ready' && agent.state !== 'working';
  const insertMention = () => {
    const el = box.current;
    const at = el?.selectionStart ?? text.length;
    const needsSpace = at > 0 && !/\s/.test(text[at - 1] ?? '');
    const insert = `${needsSpace ? ' ' : ''}@`;
    place(text.slice(0, at) + insert + text.slice(at), at + insert.length);
  };
  const shortcuts = <ComposerShortcuts holder={holder} hintId={hintId} touch={touch} picking={picking} editing={!!edit} queueing={queueing} canInterrupt={canInterrupt} />;
  const queueHint = canInterrupt ? `Enter to queue · ${isMacPlatform() ? '⌘' : 'Ctrl+'}Enter to send now` : 'Enter to queue';
  const canSend = !(check.problem === 'empty' || tooLong || !agent || !!files?.blocked);
  const saveEdit = edit && (
    <Button type="submit" size="sm" disabled={!canSend} onPointerDown={event => event.preventDefault()}>Save</Button>
  );
  const more: RowAction[] = [
    ...(onAttach ? [{ label: 'Attach a file', icon: <Paperclip size={14} aria-hidden="true" className="text-zinc-400" />, onClick: onAttach }] : []),
    ...(full ? [] : [{ label: 'Mention', icon: <AtSign size={14} aria-hidden="true" className="text-zinc-400" />, onClick: insertMention }]),
    // A quick action starts the message: / goes first and its menu opens (what is written stays after the action's words).
    ...(!hasActions || text.startsWith('/') ? [] : [{ label: 'Quick action', icon: <Slash size={14} aria-hidden="true" className="text-zinc-400" />, onClick: () => place(`/${text}`, 1) }]),
  ];
  const takeFiles = (list: FileList | null | undefined) => {
    const files = list ? [...list] : [];
    if (!onFiles || !files.length) return false;
    onFiles(files);
    return true;
  };

  return (
    <div
      ref={holder}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        // The words picked in an email go first; the next Escape closes the chat.
        const picked = quotes.findLastIndex((quote) => quote.source === 'inbox');
        if (!dictation.open && !edit && picked < 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (dictation.open) dictation.cancel();
        else if (edit) edit.cancel();
        else removeQuote(picked);
      }}
      className="chat-composer relative flex-shrink-0 px-4 pt-3 sm:px-5"
      onDragOver={onFiles ? (event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); } : undefined}
      onDrop={onFiles ? (event) => { if (takeFiles(event.dataTransfer.files)) event.preventDefault(); } : undefined}
    >
      {/* The old caret position can sit below the input after the queue shrinks. */}
      {menu && <span ref={anchor} aria-hidden="true" className="pointer-events-none absolute w-px" />}
      <div className="min-h-0 overflow-y-auto overscroll-contain">
        {queue && <div hidden={!!edit} className="mb-2">{queue}</div>}
        {removed && (
          <UndoLine
            className="mb-2 text-xs"
            onUndo={() => {
              const at = Math.min(removed.index, quotes.length);
              if (quotes.length < APP_CHAT_QUOTES_MAX) {
                setQuotes((current) => [...current.slice(0, at), removed.quote, ...current.slice(at)]);
                if (removed.quote.source === 'inbox') focusBox();
                else focusField(at, 'end');
              }
              setRemoved(null);
            }}
          >
            Quote removed.
          </UndoLine>
        )}
        {!edit && droppedQuotes.length > 0 && (
          <UndoLine className="mb-2 text-xs" onUndo={() => { setQuotes((current) => droppedQuotes.reduce((list, quote) => addQuoteDraft(list, quote).list, current)); setDroppedQuotes([]); }}>
            {droppedQuotes.length === 1 ? 'Took off a quote: its words are no longer in this conversation.' : `Took off ${droppedQuotes.length} quotes whose words are no longer in this conversation.`}
          </UndoLine>
        )}
        {!edit && dropped.length > 0 && (
          <UndoLine className="mb-2 text-xs" onUndo={() => { dropped.forEach(addRef); setDropped([]); }}>
            {dropped.length === 1 ? `Took off "${dropped[0].name}": you can't open it any more.` : `Took off ${dropped.length} things you can't open any more.`}
          </UndoLine>
        )}
        {!edit && onAttach && lostNames.length > 0 && (
          <p className="mb-2 text-xs text-zinc-400" role="status">
            {lostNames.length === 1 ? `${lostNames[0]} was` : `${lostNames.slice(0, -1).join(', ')} and ${lostNames[lostNames.length - 1]} were`} not kept with your message. Attach {lostNames.length === 1 ? 'it' : 'them'} again to send.
          </p>
        )}
        {!edit && onAttach && lostFiles > 0 && (
          <p className="mb-2 text-xs text-zinc-400" role="status">
            {lostFiles === 1 ? 'The file you attached was' : `The ${lostFiles} files you attached were`} not kept with your draft. Attach {lostFiles === 1 ? 'it' : 'them'} again to send.
          </p>
        )}
        {tray}
        {quiet && agent && <p className="mb-2 px-1 text-xs text-zinc-400">{awayLine(agent)}</p>}
        {ideas.length > 0 && (
          <ul aria-label="Suggestions" className="mb-2 flex flex-wrap gap-1.5 pointer-coarse:gap-y-2.5">
            {ideas.map((idea) => (
              <li key={idea} className="min-w-0">
                <button type="button" onClick={() => sendIdea(idea)} className={IDEA}><span className="block truncate">{idea}</span></button>
              </li>
            ))}
          </ul>
        )}
        <QuoteDrafts
          quotes={quotes}
          onNote={(index, note) => setQuotes((current) => current.map((quote, i) => (i === index ? { ...quote, note } : quote)))}
          onRemove={(index) => removeQuote(index, 'above')}
          onKeyDown={onQuoteKeyDown}
          fieldRef={(index, el) => { quoteFields.current[index] = el; }}
        />
        {quoteLine && <p className="mb-2 text-xs text-zinc-400" role="status">{quoteLine}</p>}
      </div>
      <form
        className={`flex cursor-text flex-col ${fieldChrome(tooLong ? "too long" : undefined)} rounded-2xl!`}
        onSubmit={(event) => { event.preventDefault(); send(); }}
        // Any click on the box's empty space (beside the + or Send, the padding) puts the caret in the
        // message, at the end; clicks on its controls and fields keep doing their own thing.
        onClick={(event) => {
          const field = box.current;
          if (!field || (event.target as HTMLElement).closest('button, a, input, textarea, select, [role="button"], [role="menuitem"], [role="tooltip"], [contenteditable="true"]')) return;
          if (window.getSelection()?.toString()) return;
          field.focus();
          field.setSelectionRange(field.value.length, field.value.length);
        }}
      >
        {edit && (
          <div className="flex items-center justify-between gap-2 pl-3.5 pr-2 pt-1 text-xs text-zinc-400">
            <span role="status">Editing queued message {edit.index + 1} of {edit.count}</span>
            <Button type="button" variant="ghost" size="sm" onClick={edit.cancel}>Cancel</Button>
          </div>
        )}
        {attach}
        {dictation.notice}
        <Textarea
          aria-describedby={hintId}
          ref={box}
          aria-label={edit ? 'Edit queued message' : agent ? `Message ${agent.name}` : 'Message'}
          placeholder={cited.length ? CITED_PLACEHOLDER : emailAbout ? EMAIL_PLACEHOLDER : narrow || !hasActions ? SHORT_PLACEHOLDER : PLACEHOLDER}
          role="combobox"
          aria-expanded={!!menu}
          aria-controls={menu ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={menu && count ? `${listId}-${active}` : undefined}
          value={text}
          onChange={(value) => { dictation.close(); setText(value); requestAnimationFrame(syncCaret); }}
          onClick={syncCaret}
          onKeyDown={onKeyDown}
          onPaste={onFiles ? (event) => { if (!event.clipboardData.getData('text') && takeFiles(event.clipboardData.files)) event.preventDefault(); } : undefined}
          rows={1}
          autoResize
          maxHeight={176}
          className="min-w-0 [&>p]:px-3.5 [&>p]:pb-1"
          // The box draws the border; the field is bare inside it. 16px on a phone, so Safari never zooms into it.
          // One line of placeholder, cut with an ellipsis on a narrow screen.
          inputClassName="border-0! bg-transparent! ring-0! rounded-none! px-3.5! pt-3! pb-1! motion-safe:transition-[height] motion-safe:duration-150 max-sm:text-base placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap"
          error={tooLong ? (quotes.length ? `At most ${APP_CHAT_TEXT_MAX} characters with the replies to quotes` : `At most ${APP_CHAT_TEXT_MAX} characters`) : undefined}
        />
        <div className="flex min-w-0 items-end gap-1.5 px-2 pb-2">
          <RowActionsMenu actions={more} label="Add to your message" icon={<Plus size={16} aria-hidden="true" />} triggerClassName="flex-shrink-0" />
          {touch && shortcuts}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 py-0.5" data-chat-context="" aria-label="What your message is about">
            {emailAbout && <RefChip item={{ ...emailAbout, agent_can_open: true }} agentName={agent?.name ?? null} onRemove={edit ? undefined : () => { removeAskContext(); focusBox(); }} />}
            {refs.map((ref) => <RefChip key={`${ref.kind}:${ref.id}`} item={ref} agentName={agent?.name ?? null} onRemove={() => removeRef(ref)} />)}
            {suggestion && <SuggestedChip item={suggestion} onAdd={() => addRef(suggestion)} />}
          </div>
          {!edit && liveStop && canSend && (
            <Tooltip content={queueHint} className="shrink-0">
              <Button type="submit" variant="secondary" size="sm" className="shrink-0 rounded-full!" onPointerDown={event => event.preventDefault()}>
                Queue
              </Button>
            </Tooltip>
          )}
          {liveStop && saveEdit}
          {dictation.button}
          {!liveStop && saveEdit}
          {(!edit || liveStop) && (
            <Tooltip content={stopLabel} disabled={!liveStop || !!stopping} className="shrink-0">
              <Button
                key={liveStop?.key ?? 'send'}
                type={liveStop ? 'button' : 'submit'}
                variant="primary"
                aria-label={liveStop ? stopLabel : queueing ? 'Queue' : 'Send'}
                disabled={liveStop ? !!stopping : !canSend}
                onClick={liveStop ? async () => {
                  setPendingStop(liveStop.key);
                  try { await liveStop.stop(); }
                  finally { setPendingStop(key => key === liveStop.key ? null : key); }
                } : undefined}
                className="h-8 w-8 flex-shrink-0 rounded-full! px-0! transition-[opacity,background-color,box-shadow] duration-200 ease-out"
                // Pressing Send never takes focus from the field, so a phone keeps its keyboard up between messages.
                onPointerDown={(event) => event.preventDefault()}
                onMouseDown={(event) => event.preventDefault()}
              >
                {stopping ? <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden="true" />
                  : liveStop ? <Square size={14} className="fill-current" aria-hidden="true" />
                    : <ArrowUp size={16} aria-hidden="true" />}
              </Button>
            </Tooltip>
          )}
        </div>
      </form>
      {!touch && shortcuts}
      <CompositionWatcher target={box} onChange={setComposing} onSelect={syncCaret} />
      <Popover
        anchorRef={anchor}
        open={!!menu}
        onClose={() => setDismissedAt(triggerStart)}
        align="start"
        width={menuWidth}
        gap={4}
        className="rounded-lg border border-white/10 bg-surface-overlay shadow-[var(--shadow-overlay)]"
      >
        {menu === 'mention' && (
          <RefPicker
            listId={listId}
            items={options}
            loading={found?.q !== query}
            query={query}
            active={active}
            full={full}
            agentName={agent?.name ?? null}
            onPick={pickRef}
            onHover={setActive}
          />
        )}
        {menu === 'slash' && <SlashList listId={listId} actions={actions} active={active} onPick={pickAction} onHover={setActive} />}
      </Popover>
    </div>
  );
});
