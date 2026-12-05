'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Quote } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { MARKDOWN_PROSE, markdownToHtml } from '@/components/ui/Markdown';
import { quoteExcerpt } from '@/lib/chat/plain-text';
import type { AppChatQuoteDraft } from '@/lib/chat/compose';

/**
 * "Quote part" on a touch screen (DESIGN.md Rule 25): one message in a sheet
 * from the bottom where the phone's own text selection works (the thread's
 * long press opens the action sheet instead), and a bar with Cancel and
 * "Quote selection", off until some of its words are selected. The words
 * selected become a quote bubble above the message box (ComposerHandle.addQuote).
 * Escape or a tap outside closes it; focus stays inside while it is open.
 *
 * Opened by the long-press sheet's "Quote part" (MessageActions).
 */
export function QuoteReaderSheet({ message, onQuote, onClose }: {
  /** The message: its id, its Markdown, and who wrote it (author is shown for the agent; yours read "You"). */
  message: { id: string; text: string; from: 'me' | 'agent'; author: string };
  /** The selection as a quote; the sheet closes after. Pass the composer's addQuote. */
  onQuote: (quote: AppChatQuoteDraft) => void;
  onClose: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const html = useMemo(() => markdownToHtml(message.text), [message.text]);
  // One object per html: a new one makes React write innerHTML again, which drops the selection being made.
  const inner = useMemo(() => ({ __html: html }), [html]);
  const [selected, setSelected] = useState('');
  // The finger that opened it lifts over the sheet: that lift must not close it.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReady(true), 350);
    return () => window.clearTimeout(timer);
  }, []);

  // What is selected inside the message. A tap on the bar can clear the
  // page's selection before its click: only a collapse inside the message
  // (a tap on its words) clears it here.
  useEffect(() => {
    const onChange = () => {
      const selection = document.getSelection();
      const root = body.current;
      if (!selection || !root) return;
      const inside = (node: Node | null) => !!node && root.contains(node);
      if (selection.isCollapsed || !selection.rangeCount) {
        if (inside(selection.anchorNode)) setSelected('');
        return;
      }
      const range = selection.getRangeAt(0);
      if (!inside(range.commonAncestorContainer)) { setSelected(''); return; }
      setSelected(quoteExcerpt(selection.toString()));
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, []);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    sheet.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      if (event.key !== 'Tab' || !sheet.current) return;
      // Focus stays in the sheet while it is open.
      const items = [...sheet.current.querySelectorAll<HTMLElement>('button:not([disabled])')];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === sheet.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); previous?.focus?.(); };
  }, [onClose]);

  const quote = () => {
    if (!selected) return;
    onQuote({ message_id: message.id, excerpt: selected, from: message.from, author: message.author });
    document.getSelection()?.removeAllRanges();
    onClose();
  };
  const author = message.from === 'me' ? 'You' : message.author;

  return createPortal(
    <div className="fixed inset-0 z-(--z-sheet) flex items-end justify-center" role="presentation">
      <div className="absolute inset-0 animate-fadeIn bg-black/40" onClick={() => { if (ready) onClose(); }} aria-hidden="true" />
      <div
        ref={sheet}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Quote part of a message"
        className="chat-sheet-in relative flex max-h-[85dvh] w-full max-w-md flex-col rounded-t-2xl bg-surface-overlay pt-2 shadow-[var(--shadow-overlay)] focus:outline-none"
      >
        <div className="mx-auto mb-3 h-1 w-9 flex-shrink-0 rounded-full bg-white/[0.16]" aria-hidden="true" />
        <p className="px-5 text-xs text-zinc-400">{author}: select the words to quote</p>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-2 pb-4">
          <div
            ref={body}
            className={`${MARKDOWN_PROSE} select-text [-webkit-touch-callout:default] [&_a]:pointer-events-none`}
            // Links read as words here: a tap selects, never leaves.
            onClick={(event) => event.preventDefault()}
            dangerouslySetInnerHTML={inner}
          />
        </div>
        <div className="flex flex-shrink-0 items-center justify-end gap-2 border-t border-white/[0.06] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <Button variant="ghost" onClick={() => { if (ready) onClose(); }}>Cancel</Button>
          <Button
            variant="primary"
            icon={<Quote size={14} aria-hidden="true" />}
            disabled={!selected}
            // Keeps the selection: the press must not clear it before the click.
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={quote}
          >
            Quote selection
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
