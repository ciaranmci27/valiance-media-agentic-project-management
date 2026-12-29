'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { quoteDraftKey, type QuoteDraft } from '@/lib/chat/compose';
import { IconButton } from '@/components/ui/IconButton';
import { Textarea } from '@/components/ui/inputs/Textarea';

/**
 * The quotes waiting above the message box (DESIGN.md Rule 25), in the order
 * added: each a bubble with a brand bar, who wrote it, its words (two lines,
 * one on a phone, with More) and its own reply field, so what you write is
 * tied to that quote. Words picked in an email have no reply field: the
 * message itself says what to do with them. The area scrolls on its own past 40% of the screen, so
 * the message box and Send never scroll away. Keys (Enter, arrows, Backspace
 * in an empty reply) are the composer's: it hears them through onKeyDown.
 */
export function QuoteDrafts({ quotes, onNote, onRemove, onKeyDown, fieldRef }: {
  quotes: QuoteDraft[];
  onNote: (index: number, note: string) => void;
  onRemove: (index: number) => void;
  onKeyDown: (index: number, event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Each reply field, by index, so the composer moves focus between fields. */
  fieldRef: (index: number, el: HTMLTextAreaElement | null) => void;
}) {
  if (!quotes.length) return null;
  return (
    <ul aria-label="Quotes in your message" className="mb-2 max-h-[40dvh] space-y-1.5 overflow-y-auto overscroll-contain">
      {quotes.map((quote, index) => (
        <QuoteDraftItem
          key={quoteDraftKey(quote)}
          quote={quote}
          onNote={(note) => onNote(index, note)}
          onRemove={() => onRemove(index)}
          onKeyDown={(event) => onKeyDown(index, event)}
          fieldRef={(el) => fieldRef(index, el)}
        />
      ))}
    </ul>
  );
}

function QuoteDraftItem({ quote, onNote, onRemove, onKeyDown, fieldRef }: {
  quote: QuoteDraft;
  onNote: (note: string) => void;
  onRemove: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  fieldRef: (el: HTMLTextAreaElement | null) => void;
}) {
  const author = quote.from === 'me' ? 'You' : quote.author;
  const words = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  // More only when the words are cut (measured, so a short quote never offers it).
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = words.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, quote.excerpt]);

  return (
    <li className="relative rounded-lg bg-white/[0.04] py-1.5 pr-1 pl-3.5 ring-1 ring-inset ring-white/[0.06]">
      <span aria-hidden="true" className="absolute inset-y-2 left-1.5 w-[3px] rounded-full bg-brand-500" />
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="text-[11px] text-zinc-400">{author}</p>
          <p ref={words} className={`text-xs whitespace-pre-wrap break-words text-zinc-300 ${open ? '' : 'line-clamp-1 sm:line-clamp-2'}`}>{quote.excerpt}</p>
          {(cut || open) && (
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
        <IconButton size="sm" icon={<X />} label="Remove quote" onClick={onRemove} className="relative after:absolute after:-inset-2 after:content-['']" />
      </div>
      {quote.source !== 'inbox' && <Textarea
        ref={fieldRef}
        aria-label={`Reply to the quote from ${author}`}
        placeholder="Reply to this"
        value={quote.note}
        onChange={onNote}
        onKeyDown={onKeyDown}
        rows={1}
        autoResize
        maxHeight={120}
        className="mt-1.5 mr-1"
        // 16px on a phone, so Safari never zooms into the field.
        inputClassName="max-sm:text-base"
      />}
    </li>
  );
}
