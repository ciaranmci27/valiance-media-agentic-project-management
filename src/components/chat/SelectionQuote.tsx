'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Quote } from 'lucide-react';
import { quoteExcerpt } from '@/lib/chat/plain-text';
import type { AppChatQuoteDraft } from '@/lib/chat/compose';
import { Tooltip } from '@/components/ui/Tooltip';

/**
 * Select words in a message to quote them (Quote, DESIGN.md Rule 21): while the
 * selection lies inside one message's own words, a small Quote button (the
 * overlay surface, solid on hover too, so it stays readable over the
 * selection; IconButton height) grows in just above the end of it, inside
 * the thread. Click it or press Q (no modifier, not typing in a field): the
 * words become a quote bubble above the message box, its reply field
 * focused. The key is named to screen readers (aria-keyshortcuts) and in the
 * button's tooltip after a moment, never on the button itself. No button for a selection across two messages, inside
 * a quote block, on a line the app said or on a message still sending.
 *
 * The excerpt is what the person read, as the server compares it: a ref
 * link counts as its words as written (data-plain), the Copy button of a
 * code block and words only a screen reader hears are left out, and blocks
 * are kept apart by line breaks.
 */

const BUTTON_W = 80;
const BUTTON_H = 32;

/** The quotable words of a selection in a message, as plain text (whitespace collapsed, cut at the excerpt limit). */
export function selectionExcerpt(range: Range): string {
  const box = document.createElement('div');
  box.appendChild(range.cloneContents());
  box.querySelectorAll('[data-copy-code], .sr-only, [hidden]').forEach((node) => node.remove());
  box.querySelectorAll<HTMLElement>('[data-plain]').forEach((node) => node.replaceWith(document.createTextNode(node.dataset.plain ?? '')));
  box.querySelectorAll('br').forEach((node) => node.replaceWith(document.createTextNode('\n')));
  box.querySelectorAll('p, li, pre, h1, h2, h3, h4, h5, h6, tr, blockquote, div').forEach((node) => node.append(document.createTextNode('\n')));
  return quoteExcerpt(box.textContent ?? '');
}

const typing = (el: Element | null) => !!el && (el.matches('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));

export function SelectionQuote({ container, scroller, agentName, onQuote }: {
  /** The thread's box (positioned): the button stays inside it. */
  container: RefObject<HTMLElement | null>;
  /** The message list: only selections inside it count. */
  scroller: RefObject<HTMLElement | null>;
  agentName: string;
  onQuote: (quote: AppChatQuoteDraft) => void;
}) {
  const [spot, setSpot] = useState<{ left: number; top: number; quote: AppChatQuoteDraft } | null>(null);
  const spotRef = useRef(spot);
  useEffect(() => { spotRef.current = spot; }, [spot]);

  useEffect(() => {
    const measure = () => {
    const box = container.current;
    const list = scroller.current;
    const selection = typeof document !== 'undefined' ? document.getSelection() : null;
    if (!box || !list || !selection || selection.isCollapsed || !selection.rangeCount) { setSpot(null); return; }
    const range = selection.getRangeAt(0);
    const startEl = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
    const endEl = range.endContainer instanceof Element ? range.endContainer : range.endContainer.parentElement;
    const area = startEl?.closest('[data-quotable]');
    if (!area || !list.contains(area) || !endEl || !area.contains(endEl) || startEl?.closest('[data-quote-block]') || endEl.closest('[data-quote-block]')) { setSpot(null); return; }
    const message = area.closest<HTMLElement>('[data-message-id]');
    if (!message || message.dataset.pending !== undefined || message.dataset.from === 'app') { setSpot(null); return; }
    const excerpt = selectionExcerpt(range);
    if (!excerpt) { setSpot(null); return; }
    const rects = range.getClientRects();
    const end = rects[rects.length - 1] ?? range.getBoundingClientRect();
    const outer = box.getBoundingClientRect();
    const view = list.getBoundingClientRect();
    // Off the visible list (scrolled away): no button.
    if (end.bottom < view.top || end.top > view.bottom) { setSpot(null); return; }
    const left = Math.max(8, Math.min(end.right - outer.left - BUTTON_W / 2, outer.width - BUTTON_W - 8));
    const above = end.top - outer.top - BUTTON_H - 6;
    const top = above >= view.top - outer.top + 4 ? above : end.bottom - outer.top + 6;
    const from = message.dataset.from === 'me' ? 'me' : 'agent';
    setSpot({ left, top, quote: { message_id: message.dataset.messageId!, excerpt, from, author: from === 'me' ? 'You' : agentName } });
    };
    let frame = 0;
    const later = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    document.addEventListener('selectionchange', later);
    const list = scroller.current;
    list?.addEventListener('scroll', later, { passive: true });
    window.addEventListener('resize', later);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', later);
      list?.removeEventListener('scroll', later);
      window.removeEventListener('resize', later);
    };
  }, [container, scroller, agentName]);

  const quote = useCallback(() => {
    const current = spotRef.current;
    if (!current) return;
    onQuote(current.quote);
    document.getSelection()?.removeAllRanges();
    setSpot(null);
  }, [onQuote]);

  // Q quotes the selection while the button shows (not while typing in a field).
  useEffect(() => {
    if (!spot) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'q' || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || typing(document.activeElement)) return;
      event.preventDefault();
      quote();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [spot, quote]);

  if (!spot) return null;
  return (
    <div className="chat-quote-in absolute z-10" style={{ left: spot.left, top: spot.top }}>
      <Tooltip content={<span className="inline-flex items-center gap-2">Quote the selected words <kbd className="font-sans text-zinc-400">Q</kbd></span>} delay={700}>
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.preventDefault()}
          onClick={quote}
          aria-label="Quote the selected words"
          aria-keyshortcuts="Q"
          // The overlay surface stays under the hover tint, so the button never turns see-through over the selection.
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-surface-overlay px-2.5 text-xs font-medium text-zinc-100 shadow-[var(--shadow-overlay)] ring-1 ring-inset ring-white/[0.1] transition-colors hover:bg-[linear-gradient(rgba(var(--ink),0.07),rgba(var(--ink),0.07))] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <Quote size={13} aria-hidden="true" className="text-zinc-400" />
          Quote
        </button>
      </Tooltip>
    </div>
  );
}
