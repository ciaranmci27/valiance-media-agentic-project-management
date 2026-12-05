'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { MARKDOWN_PROSE, markdownToHtml } from '@/components/ui/Markdown';
import { toast } from '@/components/ui/Toast';
import type { AppChatRefItem, AppChatRefKind } from '@/lib/chat/app-chat';
import { appPathOf, recordOfHref } from '@/lib/chat/chat-ui';
import { COLLAPSED_PX, shouldCollapse } from '@/lib/chat/compose';
import { openLink } from '@/lib/panels';
import { RefIcon, refKindWord } from './RefPicker';
import { refStatus } from './RefCard';
import { openRefRecord, refHref, RefPreview } from './RefPreview';

/**
 * A message's words in a chat bubble. An agent's answer is safe Markdown:
 * - Every link into the app and every bare id of a record the person can
 *   open is a ref pill inside the sentence (DESIGN.md Rule 26): the kind's
 *   icon, a task's status dot, then the agent's words (or, for a bare id or
 *   bare link, the record's name). Each pill carries the words as written in
 *   data-plain, so a quote of a selection over it reads them.
 * - A task or initiative pill opens beside the chat (the panel stack), never
 *   navigating away; a project or person pill opens its preview, where Open
 *   project or Open profile goes there. Hover (after 300ms) or keyboard focus
 *   shows the preview; Cmd/Ctrl-click or a middle click is the browser's new tab.
 * - Links to records the person cannot open read as plain words. Other app
 *   links open in place (openLink); the rest in a new tab, without access
 *   to this page. Links to the install's configured address count as the app's.
 * - Code blocks carry a Copy button; an answer taller than COLLAPSE_AT_PX
 *   folds with a fade and Show more (expanded unfolds it: a search match).
 * Your own words show as typed (plain), folding the same way.
 */

/** Answer prose, a touch tighter inside a bubble. */
const BUBBLE_PROSE = `${MARKDOWN_PROSE} [&_blockquote]:text-zinc-400 [&_pre]:relative [&_pre]:pr-14`;

/** A ref pill (Rule 26): inline, baseline-aligned, never wrapping inside itself. */
const PILL = 'chat-ref inline-flex max-w-[18rem] items-baseline gap-1 whitespace-nowrap rounded-md bg-white/[0.06] px-1.5 py-px align-baseline font-normal text-zinc-100 no-underline transition-colors hover:bg-white/[0.1] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';
const PILL_ICON = 'inline-flex flex-shrink-0 self-center text-zinc-400';
const PILL_TEXT = 'min-w-0 truncate';

const COPY_CLASS = 'absolute right-1.5 top-1.5 rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

const FOLDED = 'overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]';

const HOVER_OPENS_MS = 300;
const HOVER_GRACE_MS = 150;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HAS_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

export async function copyText(text: string, done = 'Copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast('success', done);
  } catch {
    toast('error', 'Could not copy. Select the text and copy it instead.');
  }
}

/** The addresses that are this app: this window's, and the install's configured one (links agents write from emails and other origins). */
export function appOrigins(): string[] {
  const out: string[] = [];
  if (typeof window !== 'undefined') out.push(window.location.origin);
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(configured)) out.push(configured);
  return out;
}

type Preview = { item: AppChatRefItem; anchor: HTMLElement; hover: boolean };

export function ChatMarkdown({ text, plain = false, className = '', refs = null, skip, expanded = false }: {
  text: string;
  /** Your own words: shown as typed (no Markdown), still folding when long. */
  plain?: boolean;
  className?: string;
  /** The records this message names that the person can open, by id (live status included). */
  refs?: Readonly<Record<string, AppChatRefItem>> | null;
  /** Ids shown another way (an open question's card): never a pill. */
  skip?: ReadonlySet<string>;
  /** Unfold a long answer (a search match or a quote's source is in it). */
  expanded?: boolean;
}) {
  const html = useMemo(() => (plain ? '' : markdownToHtml(text)), [text, plain]);
  // One object per html: React writes innerHTML again whenever this object changes, which would wipe the pills drawn below.
  const inner = useMemo(() => ({ __html: html }), [html]);
  const body = useRef<HTMLDivElement>(null);
  const sprites = useRef<HTMLSpanElement>(null);
  const [tall, setTall] = useState(false);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const hasRefs = !!refs && Object.keys(refs).length > 0;

  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (!plain) {
      // Decorated from the sanitized HTML every time (the names or statuses may have changed).
      if (el.dataset.decorated) el.innerHTML = html;
      decorate(el, refs ?? {}, skip, sprites.current);
      el.dataset.decorated = '1';
    }
    setTall(shouldCollapse(el.scrollHeight));
  }, [html, text, plain, refs, skip]);

  // ── The preview: hover after a moment, keyboard focus at once, leave with a little grace.
  const timer = useRef<number | null>(null);
  const hovered = useRef<HTMLElement | null>(null);
  const clearTimer = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; };
  useEffect(() => clearTimer, []);
  const pillOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLAnchorElement>('a[data-ref-id]') : null);
  const itemOf = (pill: HTMLElement) => refs?.[pill.dataset.refId ?? ''] ?? null;
  const closePreview = useCallback(() => { clearTimer(); setPreview(null); }, []);
  const leaveSoon = () => {
    clearTimer();
    timer.current = window.setTimeout(() => setPreview((current) => (current?.hover ? null : current)), HOVER_GRACE_MS);
  };

  const onClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const copy = target.closest('[data-copy-code]');
    if (copy) {
      event.preventDefault();
      const code = copy.parentElement?.querySelector('code')?.textContent ?? '';
      void copyText(code, 'Code copied');
      return;
    }
    const anchor = target.closest('a');
    if (!anchor || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    const pill = pillOf(anchor);
    const item = pill ? itemOf(pill) : null;
    if (pill && item) {
      event.preventDefault();
      clearTimer();
      if (openRefRecord(item)) { setPreview(null); return; }
      setPreview({ item, anchor: pill, hover: false });
      return;
    }
    const path = appPathOf(anchor.getAttribute('href') ?? '', appOrigins());
    if (!path) return;
    event.preventDefault();
    openLink(path);
  };
  const onPointerOver = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    const pill = pillOf(event.target);
    if (!pill) return;
    const item = itemOf(pill);
    if (!item || (hovered.current === pill && timer.current)) return;
    hovered.current = pill;
    clearTimer();
    if (preview?.anchor === pill) return;
    timer.current = window.setTimeout(() => setPreview((current) => (current && !current.hover ? current : { item, anchor: pill, hover: true })), HOVER_OPENS_MS);
  };
  const onPointerOut = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    const pill = pillOf(event.target);
    if (!pill || pill.contains(event.relatedTarget as Node | null)) return;
    hovered.current = null;
    leaveSoon();
  };
  const onFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const pill = pillOf(event.target);
    if (!pill || !pill.matches(':focus-visible')) return;
    const item = itemOf(pill);
    if (item) { clearTimer(); setPreview({ item, anchor: pill, hover: true }); }
  };
  const onBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    if (pillOf(event.target) && preview?.hover) leaveSoon();
  };

  const folded = tall && !open && !expanded;
  return (
    <div className={className}>
      {plain ? (
        <div ref={body} data-chat-body="" className={`whitespace-pre-wrap break-words ${folded ? FOLDED : ''}`} style={folded ? { maxHeight: COLLAPSED_PX } : undefined}>{text}</div>
      ) : (
        <div
          ref={body}
          data-chat-body=""
          className={`${BUBBLE_PROSE} text-zinc-200 ${folded ? FOLDED : ''}`}
          style={folded ? { maxHeight: COLLAPSED_PX } : undefined}
          onClick={onClick}
          onPointerOver={hasRefs ? onPointerOver : undefined}
          onPointerOut={hasRefs ? onPointerOut : undefined}
          onFocus={hasRefs ? onFocus : undefined}
          onBlur={hasRefs ? onBlur : undefined}
          dangerouslySetInnerHTML={inner}
        />
      )}
      {hasRefs && (
        // The kinds' icons, drawn once by React and copied into the pills.
        <span ref={sprites} hidden>
          {(['task', 'project', 'initiative', 'person'] as const).map((kind) => (
            <span key={kind} data-kind={kind}><RefIcon kind={kind} size={12} /></span>
          ))}
        </span>
      )}
      {tall && !expanded && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="mt-1 inline-flex items-center gap-1 rounded px-1 text-xs font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
      {preview && (
        <RefPreview
          item={preview.item}
          anchor={preview.anchor}
          onClose={closePreview}
          onPointerEnter={clearTimer}
          onPointerLeave={() => { if (preview.hover) leaveSoon(); }}
        />
      )}
    </div>
  );
}

/**
 * Turns the sanitized answer into what the bubble shows: app links in
 * place, ref pills for records the person can open (links and bare ids),
 * plain words for app records they cannot, Copy on code blocks.
 */
function decorate(el: HTMLElement, refs: Readonly<Record<string, AppChatRefItem>>, skip: ReadonlySet<string> | undefined, sprites: HTMLElement | null) {
  const origins = appOrigins();
  const icon = (kind: AppChatRefKind) => sprites?.querySelector(`[data-kind="${kind}"] svg`)?.cloneNode(true) ?? null;
  for (const a of [...el.querySelectorAll<HTMLAnchorElement>('a[href]')]) {
    const href = a.getAttribute('href') ?? '';
    const path = appPathOf(href, origins);
    if (!path) continue;
    a.setAttribute('href', path);
    a.removeAttribute('target');
    a.removeAttribute('rel');
    const record = recordOfHref(path, origins);
    if (!record) continue;
    const item = skip?.has(record.id) ? null : refs[record.id];
    const words = a.textContent ?? '';
    if (!item) {
      // A record the person cannot open (or shown as a question card): its words, not a link.
      a.replaceWith(document.createTextNode(words));
      continue;
    }
    // A bare link (autolinked, or its own words) shows the record's name but quotes as the URL it is in the message (quotePlainText keeps it).
    const bare = words.trim() === href.trim() || words.trim() === path || /^https?:\/\//i.test(words.trim());
    makePill(a, item, words, bare ? null : words, icon(item.kind));
  }
  // Bare ids of records the person can open, outside links and code.
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('a, code, pre') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const texts: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (HAS_UUID.test(node.nodeValue ?? '')) texts.push(node as Text);
  for (const node of texts) {
    const value = node.nodeValue ?? '';
    const parts: (string | Node)[] = [];
    let last = 0;
    for (const match of value.matchAll(UUID_RE)) {
      const id = match[0].toLowerCase();
      const item = skip?.has(id) ? null : refs[id];
      if (!item) continue;
      parts.push(value.slice(last, match.index));
      const a = document.createElement('a');
      a.setAttribute('href', refHref(item));
      makePill(a, item, match[0], null, icon(item.kind));
      parts.push(a);
      last = (match.index ?? 0) + match[0].length;
    }
    if (!last) continue;
    parts.push(value.slice(last));
    node.replaceWith(...parts.filter((part) => part !== ''));
  }
  for (const pre of el.querySelectorAll('pre')) {
    if (pre.querySelector('[data-copy-code]')) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.copyCode = '';
    button.className = COPY_CLASS;
    button.textContent = 'Copy';
    button.setAttribute('aria-label', 'Copy code');
    pre.appendChild(button);
  }
}

/** One anchor as a ref pill: icon, a task's status dot, then the words (or the record's name). */
function makePill(a: HTMLAnchorElement, item: AppChatRefItem, plainWords: string, shown: string | null, icon: Node | null) {
  a.className = PILL;
  a.dataset.refId = item.id;
  a.dataset.refKind = item.kind;
  a.dataset.plain = plainWords;
  const label = shown?.trim() || item.name;
  a.setAttribute('aria-label', `${refKindWord(item.kind)}: ${label}`);
  a.replaceChildren();
  if (icon) {
    const box = document.createElement('span');
    box.className = PILL_ICON;
    box.setAttribute('aria-hidden', 'true');
    box.appendChild(icon);
    a.appendChild(box);
  }
  if (item.kind === 'task') {
    const dot = document.createElement('span');
    dot.className = 'chat-ref-dot';
    dot.dataset.tone = refStatus(item.status)?.tone ?? 'neutral';
    dot.setAttribute('aria-hidden', 'true');
    a.appendChild(dot);
  }
  const words = document.createElement('span');
  words.className = PILL_TEXT;
  if (label) words.textContent = label;
  else words.className = 'chat-ref-pending';
  a.appendChild(words);
}
