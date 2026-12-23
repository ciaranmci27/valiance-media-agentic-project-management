'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { AppChatQuoteView } from '@/lib/chat/app-chat';

/**
 * The quotes of a sent message, top to bottom (DESIGN.md Rule 25): each a
 * quote block (the brand bar, who wrote it, the excerpt clamped to three
 * lines with More) and then the reply tied to it as ordinary message text.
 * The general text follows, drawn by the bubble. Clicking a block jumps to
 * the words it came from and lights them up; when that message is gone
 * (retention) the block says so and stops being a button. One quoted in
 * Telegram or Discord that is not a message here only shows its words.
 *
 * Blocks carry data-quote-block: a selection inside one offers no Quote
 * (quote the source instead). Replies carry data-search-text, so search
 * lights up a match in them, and data-quotable: a reply is the message's own
 * words, so it can be quoted in turn (the server checks it the same way).
 */
export function MessageQuotes({ quotes, onJump, quotable = false }: {
  quotes: readonly AppChatQuoteView[];
  /** The message is saved and can be quoted: its replies take a selection's Quote button. */
  quotable?: boolean;
  /** Brings the source into view and lights up the words; false when the message is no longer there. */
  onJump: (quote: AppChatQuoteView) => Promise<boolean>;
}) {
  if (!quotes.length) return null;
  return (
    <div className="space-y-1.5">
      {quotes.map((quote, index) => (
        <div key={`${quote.message_id}:${index}`}>
          <QuoteBlock quote={quote} onJump={onJump} />
          {quote.note && <p data-search-text="" data-quotable={quotable ? '' : undefined} className="mt-1 whitespace-pre-wrap break-words">{quote.note}</p>}
        </div>
      ))}
    </div>
  );
}

function QuoteBlock({ quote, onJump }: { quote: AppChatQuoteView; onJump: (quote: AppChatQuoteView) => Promise<boolean> }) {
  const author = quote.from === 'me' ? 'You' : quote.author;
  const words = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const el = words.current;
    if (el && !open) setCut(el.scrollHeight > el.clientHeight + 1);
  }, [open, quote.excerpt]);

  const jump = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await onJump(quote))) setGone(true);
    } finally {
      setBusy(false);
    }
  };

  const excerpt = <span ref={words} className={`block whitespace-pre-wrap break-words text-xs text-zinc-300 ${open ? '' : 'line-clamp-3'}`}>{quote.excerpt}</span>;

  return (
    <div data-quote-block="" className="relative rounded-lg bg-white/[0.08] py-1.5 pr-2 pl-3.5 text-left">
      <span aria-hidden="true" className="absolute inset-y-2 left-1.5 w-[3px] rounded-full bg-brand-500" />
      {gone ? (
        <>
          <span className="block text-[11px] text-zinc-400">{author}</span>
          <span className="block text-xs text-zinc-500">Message no longer available</span>
        </>
      ) : quote.message_id === null ? (
        <>
          <span className="block text-[11px] text-zinc-400">{author}</span>
          {excerpt}
        </>
      ) : (
        <button
          type="button"
          onClick={() => void jump()}
          aria-label={`Quote from ${author}: ${quote.excerpt}. Show the message`}
          className="block w-full rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span className="block text-[11px] text-zinc-400">{author}</span>
          {excerpt}
        </button>
      )}
      {!gone && (cut || open) && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="rounded px-0.5 text-[11px] font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {open ? 'Less' : 'More'}
        </button>
      )}
    </div>
  );
}
