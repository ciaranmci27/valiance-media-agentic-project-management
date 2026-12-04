'use client';

import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, AtSign } from 'lucide-react';
import { APP_CHAT_REFS_MAX, APP_CHAT_TEXT_MAX, type AppChatAgent, type AppChatRef, type AppChatRefItem } from '@/lib/chat/app-chat';
import { checkChatRefs, searchChatRefs } from '@/lib/chat/app-chat-client';
import {
  DRAFT_SAVE_MS, clearDraft, draftKey, mentionAt, quoteBlock, readDraft, slashAt, slashMatches, withoutTrigger, writeDraft,
  type SlashAction,
} from '@/lib/chat/compose';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Popover } from '@/components/ui/Popover';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { UndoLine } from '@/components/ui/UndoLine';
import { RefChip, RefPicker, SlashList, SuggestedChip } from './RefPicker';

/**
 * The message box under a conversation. Type @ to point the message at a
 * task, project, initiative or person (a chip above the box, up to 5), or /
 * at the start for a quick action whose words you can still edit. The page
 * on screen is offered as a dashed chip ("Add"), or already added when the
 * conversation was opened from it (Ask AI). Each chip says when the agent
 * can't open it. What you type and point at is kept per agent in this
 * browser until you send it. Enter sends, Shift+Enter starts a new line.
 *
 * Files: `tray` renders above the box (the attachments tray), `attach` beside
 * it (the paperclip), and `onFiles` hears files pasted or dropped on the
 * composer; without it, both stay the browser's own. `files` says where the
 * tray stands: a message may be files alone, and Send waits while any
 * upload runs or failed. A draft keeps only how many files there were,
 * never the files, and says so when it comes back without them.
 */

export interface ComposerHandle {
  /** Quotes a message at the top of the box and focuses it. */
  quote: (message: { id: string; text: string }) => void;
  /** Sends these words now with the chips set (an example prompt). */
  sendNow: (text: string) => void;
  focus: () => void;
}

export interface ComposerSend {
  text: string;
  refs: AppChatRef[];
  quoteOf: string | null;
}

const toRef = (item: AppChatRefItem | AppChatRef): AppChatRef => ({
  kind: item.kind, id: item.id, name: item.name, path: item.path, agent_can_open: item.agent_can_open !== false,
});
const sameRef = (a: Pick<AppChatRef, 'kind' | 'id'>, b: Pick<AppChatRef, 'kind' | 'id'>) => a.kind === b.kind && a.id === b.id;
const storage = () => { try { return window.localStorage; } catch { return null; } };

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
}>(function Composer({ agent, memberId, away, initialRef = null, pageRef = null, onClearContext, onSend, onRefsChange, autoFocus, tray, onFiles, attach, files }, handle) {
  const agentId = agent?.id ?? null;
  const key = memberId && agentId ? draftKey(memberId, agentId) : null;
  const [text, setText] = useState('');
  const [refs, setRefs] = useState<AppChatRef[]>(() => (initialRef ? [initialRef] : []));
  const [quoteOf, setQuoteOf] = useState<string | null>(null);
  const [dropped, setDropped] = useState<AppChatRef[]>([]);
  const box = useRef<HTMLTextAreaElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const listId = useId();
  const trimmed = text.trim();
  const tooLong = trimmed.length > APP_CHAT_TEXT_MAX;

  // ── The draft: restored once per agent, saved a moment after each change, gone on send.
  const [restoredKey, setRestoredKey] = useState<string | null>(null);
  const [toCheck, setToCheck] = useState<AppChatRef[]>([]);
  // Files the restored draft had: never kept, so the tray says to attach them again.
  const [lostFiles, setLostFiles] = useState(0);
  const fileCount = files?.count ?? 0;
  if (key && restoredKey !== key) {
    setRestoredKey(key);
    const draft = readDraft(storage(), key);
    setLostFiles(draft?.files && fileCount === 0 ? draft.files : 0);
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
    if (!key || restoredKey !== key) return;
    const timer = window.setTimeout(() => writeDraft(storage(), key, { text, refs, files: fileCount || lostFiles }), DRAFT_SAVE_MS);
    return () => window.clearTimeout(timer);
  }, [key, restoredKey, text, refs, fileCount, lostFiles]);
  if (lostFiles && fileCount > 0) setLostFiles(0);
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
  const send = (words = trimmed) => {
    const clean = words.trim();
    if ((!clean && !withFiles) || clean.length > APP_CHAT_TEXT_MAX || !agent || files?.blocked) return;
    // The quote went with the words only while they still start with it.
    onSend({ text: clean, refs, quoteOf: quoteOf && clean.startsWith('>') ? quoteOf : null });
    if (words === trimmed) {
      setText('');
      setCaret(0);
      setQuoteOf(null);
      // Chips go with the message they were for; the page on screen is offered again.
      setRefs([]);
      setDropped([]);
      setLostFiles(0);
      if (key) clearDraft(storage(), key);
    }
    box.current?.focus();
  };

  useImperativeHandle(handle, () => ({
    quote: (message) => {
      const block = quoteBlock(message.text);
      const next = `${block}${text.replace(/^(>.*\n)+\n?/, '')}`;
      setQuoteOf(message.id);
      place(next, next.length);
    },
    sendNow: (words) => send(words),
    focus: () => box.current?.focus(),
  }));

  useEffect(() => { if (autoFocus) box.current?.focus(); }, [autoFocus, agentId]);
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
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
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
      {dropped.length > 0 && (
        <UndoLine className="mb-2 text-xs" onUndo={() => { dropped.forEach(addRef); setDropped([]); }}>
          {dropped.length === 1 ? `Took off "${dropped[0].name}": you can't open it any more.` : `Took off ${dropped.length} things you can't open any more.`}
        </UndoLine>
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
          inputClassName="max-sm:text-base"
          error={tooLong ? `At most ${APP_CHAT_TEXT_MAX} characters` : undefined}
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
        <Button type="submit" variant="primary" aria-label="Send" disabled={(!trimmed && !withFiles) || tooLong || !agent || !!files?.blocked} className="h-9 w-9 flex-shrink-0 px-0!">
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
