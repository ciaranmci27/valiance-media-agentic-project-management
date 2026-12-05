'use client';

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, AtSign } from 'lucide-react';
import { APP_CHAT_QUOTES_MAX, APP_CHAT_REFS_MAX, APP_CHAT_TEXT_MAX, type AppChatAgent, type AppChatRef, type AppChatRefItem } from '@/lib/chat/app-chat';
import { chatMessageFrom, checkChatRefs, goneChatQuotes, searchChatRefs } from '@/lib/chat/app-chat-client';
import {
  DRAFT_SAVE_MS, addQuoteDraft, quoteDraftKey, arrowMove, clearDraft, draftKey, enterAction, mentionAt, readDraft, sendCheck, slashAt, slashMatches, wholeMessageExcerpt, withoutTrigger, writeDraft,
  type AppChatQuoteDraft, type QuoteDraft, type SlashAction,
} from '@/lib/chat/compose';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Popover } from '@/components/ui/Popover';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { UndoLine } from '@/components/ui/UndoLine';
import { RefChip, RefPicker, SlashList, SuggestedChip } from './RefPicker';
import { QuoteDrafts } from './QuoteDrafts';

/**
 * The message box under a conversation. Type @ to point the message at a
 * task, project, initiative or person (a chip above the box, up to 5), or /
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
 * Files: `tray` renders above the box (the attachments tray), `attach` beside
 * it (the paperclip), and `onFiles` hears files pasted or dropped on the
 * composer; without it, both stay the browser's own. `files` says where the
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
  /** A refused message back in the box: its words, quotes with their replies, and chips (what is there now is kept ahead of it). */
  restore: (draft: { text: string; quotes: QuoteDraft[]; refs: AppChatRef[]; lostFiles?: string[] }) => void;
}

/** Words put in the box from outside (a guide's example prompt); n tells one put apart from the next. */
export interface ChatPrefill {
  text: string;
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
}

const toRef = (item: AppChatRefItem | AppChatRef): AppChatRef => ({
  kind: item.kind, id: item.id, name: item.name, path: item.path, agent_can_open: item.agent_can_open !== false,
});
const sameRef = (a: Pick<AppChatRef, 'kind' | 'id'>, b: Pick<AppChatRef, 'kind' | 'id'>) => a.kind === b.kind && a.id === b.id;
const storage = () => { try { return window.localStorage; } catch { return null; } };
/** A touch screen (no hover, a finger): Enter starts a line there. */
const touchScreen = () => typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none) and (pointer: coarse)').matches;
const QUOTE_UNDO_MS = 5000;

/** Where the caret sits inside a textarea, in px from its top left (a mirror of its text up to the caret). */
function caretPoint(box: HTMLTextAreaElement, position: number): { left: number; top: number; height: number } {
  const style = window.getComputedStyle(box);
  const mirror = document.createElement('div');
  for (const prop of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'textTransform', 'wordSpacing'] as const) {
    mirror.style[prop] = style[prop];
  }
  Object.assign(mirror.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: '0', left: '-9999px' });
  mirror.textContent = box.value.slice(0, position);
  const marker = document.createElement('span');
  marker.textContent = '​';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const point = { left: marker.offsetLeft, top: marker.offsetTop - box.scrollTop, height: parseFloat(style.lineHeight) || 20 };
  document.body.removeChild(mirror);
  return point;
}

const MENU_WIDTH = 340;
const FULL_LINE = `Up to ${APP_CHAT_QUOTES_MAX} quotes per message`;

export const Composer = forwardRef<ComposerHandle, {
  agent: AppChatAgent | null;
  /** The signed-in person, for the draft's key. */
  memberId: string | null;
  /** The thread already says the agent is away (the line under your message, or the app's own notice). */
  away: boolean;
  /** Added with the next message from the start (the conversation was opened from it: Ask AI). */
  initialRef?: AppChatRef | null;
  /** The page on screen, offered as a dashed chip. */
  pageRef?: AppChatRef | null;
  /** The person removed the initial one (the panel stops carrying it). */
  onClearContext?: () => void;
  /** Words to put in the box once, over any saved draft's words, for the person to change or send. */
  prefill?: ChatPrefill | null;
  onPrefillUsed?: () => void;
  onSend: (message: ComposerSend) => void;
  /** The chips set now (the empty state's page-aware example). */
  onRefsChange?: (refs: AppChatRef[]) => void;
  autoFocus: boolean;
  /** Above the box: the attachments tray. */
  tray?: ReactNode;
  /** Files pasted or dropped on the composer. */
  onFiles?: (files: File[]) => void;
  /** Beside the box: the paperclip. */
  attach?: ReactNode;
  /** The tray now: files in it, how many are uploaded, and whether any is uploading or failed. */
  files?: { count: number; ready: number; blocked: boolean };
  /** ArrowUp in an empty box with no quotes: focus moves up into the conversation (its newest message). */
  onArrowUpEmpty?: () => void;
}>(function Composer({ agent, memberId, away, initialRef = null, pageRef = null, onClearContext, prefill = null, onPrefillUsed, onSend, onRefsChange, autoFocus, tray, onFiles, attach, files, onArrowUpEmpty }, handle) {
  const agentId = agent?.id ?? null;
  const key = memberId && agentId ? draftKey(memberId, agentId) : null;
  const [text, setText] = useState('');
  const [refs, setRefs] = useState<AppChatRef[]>(() => (initialRef ? [initialRef] : []));
  const [quotes, setQuotes] = useState<QuoteDraft[]>([]);
  const [dropped, setDropped] = useState<AppChatRef[]>([]);
  // Quotes of a restored draft whose words are gone from the conversation, with Undo.
  const [droppedQuotes, setDroppedQuotes] = useState<QuoteDraft[]>([]);
  // A quote just removed, for its Undo line (5 seconds).
  const [removed, setRemoved] = useState<{ quote: QuoteDraft; index: number } | null>(null);
  // One line under the quotes: a sixth refused, or a quote waiting for its reply.
  const [quoteLine, setQuoteLine] = useState<string | null>(null);
  const quoteFields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const quoteCount = useRef(0);
  useLayoutEffect(() => { quoteCount.current = quotes.length; });
  const box = useRef<HTMLTextAreaElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const listId = useId();
  const trimmed = text.trim();

  // ── The draft: restored once per agent, saved a moment after each change, gone on send.
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const [toCheck, setToCheck] = useState<AppChatRef[]>([]);
  const [quotesToCheck, setQuotesToCheck] = useState<QuoteDraft[]>([]);
  // Files the restored draft had: never kept, so the tray says to attach them again.
  const [lostFiles, setLostFiles] = useState(0);
  // Files a refused message had that could not go back in the tray, by name, until files are attached or it is sent.
  const [lostNames, setLostNames] = useState<string[]>([]);
  const [filesSeen, setFilesSeen] = useState(files?.count ?? 0);
  const fileCount = files?.count ?? 0;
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
      const withInitial = initialRef && !draft.refs.some((ref) => sameRef(ref, initialRef)) ? [initialRef, ...draft.refs] : draft.refs;
      setRefs(withInitial.slice(0, APP_CHAT_REFS_MAX));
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
      setRefs((current) => current
        .filter((ref) => !gone.some((g) => sameRef(g, ref)))
        .map((ref) => { const fresh = found.find((item) => sameRef(item, ref)); return fresh ? toRef(fresh) : ref; }));
      if (gone.length) setDropped(gone);
      setToCheck([]);
    }).catch(() => { /* kept as saved; sending says if one is gone */ });
    return () => { live = false; };
  }, [toCheck, agentId]);
  useEffect(() => {
    // A restored quote whose words are no longer in the conversation: taken off quietly, with Undo.
    if (!quotesToCheck.length || !agentId) return;
    let live = true;
    goneChatQuotes(agentId, quotesToCheck).then((gone) => {
      if (!live) return;
      setQuotesToCheck([]);
      if (!gone.length) return;
      const goneKeys = new Set(gone.map(quoteDraftKey));
      setQuotes((current) => current.filter((quote) => !goneKeys.has(quoteDraftKey(quote))));
      setDroppedQuotes(gone);
    }).catch(() => { if (live) setQuotesToCheck([]); });
    return () => { live = false; };
  }, [quotesToCheck, agentId]);
  useEffect(() => {
    if (!key || restoredKey !== key) return;
    const timer = window.setTimeout(() => writeDraft(storage(), key, { text, refs, quotes, files: fileCount || lostFiles }), DRAFT_SAVE_MS);
    return () => window.clearTimeout(timer);
  }, [key, restoredKey, text, refs, quotes, fileCount, lostFiles]);
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), QUOTE_UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [removed]);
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
      setRefs((current) => current.map((ref) => { const fresh = live.find((item) => sameRef(item, ref)); return fresh ? toRef(fresh) : ref; }));
      setPageAccess((current) => ({ ...current, ...Object.fromEntries(live.map((item) => [item.id, item.agent_can_open !== false])) }));
    }).catch(() => { /* the chip shows as it is */ });
  }, [agentId, initialRef, pageRef]);
  const suggestion = pageRef && !refs.some((ref) => sameRef(ref, pageRef)) && refs.length < APP_CHAT_REFS_MAX
    ? { ...pageRef, agent_can_open: pageAccess[pageRef.id] ?? pageRef.agent_can_open }
    : null;

  // ── The @ picker and the / menu.
  const [caret, setCaret] = useState(0);
  const [composing, setComposing] = useState(false);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const mention = composing ? null : mentionAt(text, caret);
  const slash = composing || mention ? null : slashAt(text, caret);
  const triggerStart = mention ? mention.start : slash ? 0 : null;
  const menu: 'mention' | 'slash' | null = triggerStart === null || triggerStart === dismissedAt ? null : mention ? 'mention' : 'slash';
  const menuKey = `${menu}:${mention?.query ?? ''}:${slash?.query ?? ''}`;
  const [activeAt, setActiveAt] = useState({ key: '', index: 0 });
  // The first option is active again whenever the list changes.
  const active = activeAt.key === menuKey ? activeAt.index : 0;
  const setActive = (next: number | ((index: number) => number)) => setActiveAt({ key: menuKey, index: typeof next === 'function' ? next(active) : next });
  const query = mention?.query.trim() ?? '';
  const [found, setFound] = useState<{ q: string; items: AppChatRefItem[] } | null>(null);
  const searchSeq = useRef(0);
  useEffect(() => {
    if (menu !== 'mention') return;
    const seq = ++searchSeq.current;
    const timer = window.setTimeout(() => {
      searchChatRefs(query, agentId)
        .then((items) => { if (seq === searchSeq.current) setFound({ q: query, items }); })
        .catch(() => { if (seq === searchSeq.current) setFound({ q: query, items: [] }); });
    }, query ? 150 : 0);
    return () => window.clearTimeout(timer);
  }, [menu, query, agentId]);
  const options = useMemo(() => (found?.items ?? []).filter((item) => !refs.some((ref) => sameRef(ref, item))), [found, refs]);
  const actions = useMemo(() => (slash ? slashMatches(slash.query) : []), [slash]);
  const count = menu === 'mention' ? options.length : menu === 'slash' ? actions.length : 0;
  // A closed menu opens again for the next @ or /, never for the one closed.
  if (triggerStart === null && dismissedAt !== null) setDismissedAt(null);
  const full = refs.length >= APP_CHAT_REFS_MAX;

  // The menu's anchor: at the caret, kept inside the composer's width.
  const [menuWidth, setMenuWidth] = useState(MENU_WIDTH);
  useLayoutEffect(() => {
    const el = box.current;
    const point = anchor.current;
    const wrap = holder.current;
    if (!menu || !el || !point || !wrap || triggerStart === null) return;
    const at = caretPoint(el, triggerStart);
    const boxRect = el.getBoundingClientRect();
    const wrapRect = wrap.getBoundingClientRect();
    const width = Math.min(MENU_WIDTH, wrapRect.width - 16);
    const left = Math.max(8, Math.min(boxRect.left - wrapRect.left + at.left, wrapRect.width - width - 8));
    point.style.left = `${left}px`;
    point.style.top = `${boxRect.top - wrapRect.top + Math.max(0, at.top)}px`;
    point.style.height = `${at.height}px`;
    setMenuWidth(width);
  }, [menu, triggerStart, text]);

  const place = (next: string, nextCaret: number) => {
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
  }, []);
  const pickRef = (item: AppChatRefItem) => {
    if (!mention) return;
    addRef(toRef(item));
    const next = withoutTrigger(text, mention.start, caret);
    place(next.text, next.caret);
  };
  const pickAction = (action: SlashAction) => {
    if (!slash) return;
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

  /**
   * Focuses field i once the next render is on screen: a quote's reply field
   * (0..count-1) or, past the last quote, the message box.
   */
  const focusField = (index: number, at: 'start' | 'end' | 'keep' = 'keep') => {
    requestAnimationFrame(() => {
      const el = index < quoteCount.current ? quoteFields.current[index] : box.current;
      if (!el) return;
      el.focus();
      if (at !== 'keep') { const position = at === 'start' ? 0 : el.value.length; el.setSelectionRange(position, position); }
    });
  };

  const send = () => {
    if (!agent || files?.blocked) return;
    if (!check.ok) {
      if (check.problem === 'quote_needs_reply') {
        setQuoteLine(check.words);
        const waiting = quotes.findIndex((quote) => !quote.note.trim());
        if (waiting >= 0) focusField(waiting, 'end');
      }
      return;
    }
    onSend({ text: trimmed, refs, quoteOf: null, quotes: quotes.map((quote) => ({ ...quote, note: quote.note.trim() })) });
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
    if (key) clearDraft(storage(), key);
    box.current?.focus();
  };
  /** An example prompt: these words alone, with the chips set; the draft stays. */
  const sendNow = (words: string) => {
    const clean = words.trim();
    if (!clean || clean.length > APP_CHAT_TEXT_MAX || !agent || files?.blocked) return;
    onSend({ text: clean, refs, quoteOf: null, quotes: [] });
    box.current?.focus();
  };

  const addQuote = (input: AppChatQuoteDraft) => {
    const next = addQuoteDraft(quotes, input);
    if (next.result === 'empty') return;
    if (next.result === 'full') { setQuoteLine(FULL_LINE); focusField(quotes.length); return; }
    if (next.result === 'added') { setQuotes(next.list); setQuoteLine(null); }
    focusField(next.index, 'end');
  };
  const removeQuote = (index: number, focus: 'above' | 'none' = 'none') => {
    const quote = quotes[index];
    if (!quote) return;
    setQuotes((current) => current.filter((_, i) => i !== index));
    setRemoved({ quote, index });
    if (quoteLine === FULL_LINE) setQuoteLine(null);
    if (focus === 'above') focusField(index > 0 ? index - 1 : quotes.length - 1, 'end');
  };

  useImperativeHandle(handle, () => ({
    addQuote,
    restore: (draft) => {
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

  useEffect(() => { if (autoFocus) box.current?.focus(); }, [autoFocus, agentId]);
  // Words put in from outside: once the draft is restored (so it does not overwrite them), caret at the end.
  const usedPrefill = useRef<number | null>(null);
  useEffect(() => {
    if (!prefill || usedPrefill.current === prefill.n || !key || restoredKey !== key) return;
    usedPrefill.current = prefill.n;
    // Never replace what the person already wrote: an unsent draft keeps its words and the prompt goes after it.
    const kept = text.trimEnd();
    const next = kept ? `${kept}\n${prefill.text}` : prefill.text;
    setText(next);
    setCaret(next.length);
    requestAnimationFrame(() => {
      const el = box.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.length, next.length);
    });
    onPrefillUsed?.();
  // text is read once, when this prefill is used, not tracked.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, key, restoredKey, onPrefillUsed]);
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
    if (initialRef && sameRef(ref, initialRef)) onClearContext?.();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || composing) return;
    if (menu && count > 0 && !(menu === 'mention' && full)) {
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
    if (event.key === 'ArrowUp' && !text && !quotes.length && onArrowUpEmpty && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // An empty box: up reaches the conversation, as in any chat app (with quotes, up goes to the reply above).
      event.preventDefault();
      onArrowUpEmpty();
      return;
    }
    fieldKeys(quotes.length, event);
  };
  /** Keys every field shares: Enter, Tab and the arrows between fields. */
  const fieldKeys = (index: number, event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = event.currentTarget;
    const enter = enterAction({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }, touchScreen());
    if (enter === 'send') { event.preventDefault(); send(); return; }
    if (enter) return;
    if (!quotes.length) return;
    if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const to = event.shiftKey ? index - 1 : index + 1;
      // Past the first quote or the message box, Tab goes on as usual.
      if (to < 0 || to > quotes.length) return;
      event.preventDefault();
      focusField(to);
      return;
    }
    const move = arrowMove(event.key, { start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0, length: el.value.length });
    if (move === 'prev' && index > 0) { event.preventDefault(); focusField(index - 1, 'end'); }
    else if (move === 'next' && index < quotes.length) { event.preventDefault(); focusField(index + 1, 'start'); }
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

  const quiet = agent && !away && agent.state !== 'ready' && agent.state !== 'working' ? agent.state_words : null;
  const takeFiles = (list: FileList | null | undefined) => {
    const files = list ? [...list] : [];
    if (!onFiles || !files.length) return false;
    onFiles(files);
    return true;
  };

  return (
    <div
      ref={holder}
      className="relative flex-shrink-0 border-t border-white/[0.06] px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5"
      onDragOver={onFiles ? (event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); } : undefined}
      onDrop={onFiles ? (event) => { if (takeFiles(event.dataTransfer.files)) event.preventDefault(); } : undefined}
    >
      <span ref={anchor} aria-hidden="true" className="pointer-events-none absolute w-px" />
      {removed && (
        <UndoLine
          className="mb-2 text-xs"
          onUndo={() => {
            const at = Math.min(removed.index, quotes.length);
            if (quotes.length < APP_CHAT_QUOTES_MAX) {
              setQuotes((current) => [...current.slice(0, at), removed.quote, ...current.slice(at)]);
              focusField(at, 'end');
            }
            setRemoved(null);
          }}
        >
          Quote removed.
        </UndoLine>
      )}
      {droppedQuotes.length > 0 && (
        <UndoLine className="mb-2 text-xs" onUndo={() => { setQuotes((current) => droppedQuotes.reduce((list, quote) => addQuoteDraft(list, quote).list, current)); setDroppedQuotes([]); }}>
          {droppedQuotes.length === 1 ? 'Took off a quote: its words are no longer in this conversation.' : `Took off ${droppedQuotes.length} quotes whose words are no longer in this conversation.`}
        </UndoLine>
      )}
      {dropped.length > 0 && (
        <UndoLine className="mb-2 text-xs" onUndo={() => { dropped.forEach(addRef); setDropped([]); }}>
          {dropped.length === 1 ? `Took off "${dropped[0].name}": you can't open it any more.` : `Took off ${dropped.length} things you can't open any more.`}
        </UndoLine>
      )}
      {lostNames.length > 0 && (
        <p className="mb-2 text-xs text-zinc-400" role="status">
          {lostNames.length === 1 ? `${lostNames[0]} was` : `${lostNames.slice(0, -1).join(', ')} and ${lostNames[lostNames.length - 1]} were`} not kept with your message. Attach {lostNames.length === 1 ? 'it' : 'them'} again to send.
        </p>
      )}
      {lostFiles > 0 && (
        <p className="mb-2 text-xs text-zinc-400" role="status">
          {lostFiles === 1 ? 'The file you attached was' : `The ${lostFiles} files you attached were`} not kept with your draft. Attach {lostFiles === 1 ? 'it' : 'them'} again to send.
        </p>
      )}
      {tray}
      {(refs.length > 0 || suggestion || quiet) && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5" aria-label="What your message is about">
          {refs.map((ref) => <RefChip key={`${ref.kind}:${ref.id}`} item={ref} agentName={agent?.name ?? null} onRemove={() => removeRef(ref)} />)}
          {suggestion && <SuggestedChip item={suggestion} onAdd={() => addRef(suggestion)} />}
          {quiet && agent && <span className="text-xs text-zinc-400">{agent.name}: {quiet.toLowerCase()}. It gets your message when it&apos;s back.</span>}
        </div>
      )}
      <QuoteDrafts
        quotes={quotes}
        onNote={(index, note) => setQuotes((current) => current.map((quote, i) => (i === index ? { ...quote, note } : quote)))}
        onRemove={(index) => removeQuote(index, 'above')}
        onKeyDown={onQuoteKeyDown}
        fieldRef={(index, el) => { quoteFields.current[index] = el; }}
      />
      {quoteLine && <p className="mb-2 text-xs text-zinc-400" role="status">{quoteLine}</p>}
      <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); send(); }}>
        {attach}
        <Textarea
          ref={box}
          aria-label={agent ? `Message ${agent.name}` : 'Message'}
          placeholder={agent ? `Message ${agent.name}` : 'Message'}
          role="combobox"
          aria-expanded={!!menu}
          aria-controls={menu ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={menu && count ? `${listId}-${active}` : undefined}
          value={text}
          onChange={(value) => { setText(value); requestAnimationFrame(syncCaret); }}
          onClick={syncCaret}
          onKeyDown={onKeyDown}
          onPaste={onFiles ? (event) => { if (!event.clipboardData.getData('text') && takeFiles(event.clipboardData.files)) event.preventDefault(); } : undefined}
          rows={1}
          autoResize
          maxHeight={176}
          className="min-w-0 flex-1"
          // 16px on a phone, so Safari never zooms into the box.
          // One line of placeholder, cut with an ellipsis (a long agent name on a phone).
          inputClassName="max-sm:text-base placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap"
          error={tooLong ? (quotes.length ? `At most ${APP_CHAT_TEXT_MAX} characters with the replies to quotes` : `At most ${APP_CHAT_TEXT_MAX} characters`) : undefined}
        />
        <IconButton
          icon={<AtSign />}
          label="Mention a task, project or person"
          className="mb-0.5"
          disabled={full}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const el = box.current;
            const at = el?.selectionStart ?? text.length;
            const needsSpace = at > 0 && !/\s/.test(text[at - 1] ?? '');
            const insert = `${needsSpace ? ' ' : ''}@`;
            place(text.slice(0, at) + insert + text.slice(at), at + insert.length);
          }}
        />
        <Button type="submit" variant="primary" aria-label="Send" disabled={check.problem === 'empty' || tooLong || !agent || !!files?.blocked} className="h-9 w-9 flex-shrink-0 px-0!">
          <ArrowUp size={16} aria-hidden="true" />
        </Button>
      </form>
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

/** IME composition (Japanese, Chinese, Korean) and caret moves by keys: the menus wait for the finished word. */
function CompositionWatcher({ target, onChange, onSelect }: { target: React.RefObject<HTMLTextAreaElement | null>; onChange: (composing: boolean) => void; onSelect: () => void }) {
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const start = () => onChange(true);
    const end = () => { onChange(false); onSelect(); };
    const keyup = (event: KeyboardEvent) => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) onSelect(); };
    el.addEventListener('compositionstart', start);
    el.addEventListener('compositionend', end);
    el.addEventListener('keyup', keyup);
    return () => { el.removeEventListener('compositionstart', start); el.removeEventListener('compositionend', end); el.removeEventListener('keyup', keyup); };
  }, [target, onChange, onSelect]);
  return null;
}
