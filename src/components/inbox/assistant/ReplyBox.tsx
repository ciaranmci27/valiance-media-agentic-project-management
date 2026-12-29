'use client';

import { useState } from 'react';
import { AlertTriangle, Check, Copy } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';

/**
 * A reply the agent wrote, to copy into a person's own mail: nothing is ever
 * sent from here. Words the person asked it to avoid are pointed out above
 * the reply, outside what gets copied.
 */
export function ReplyBox({ text, title = 'Reply', showTitle = true, avoided = [], onCopy }: {
  text: string;
  title?: string;
  /** Said above it when the card holds more than the reply. */
  showTitle?: boolean;
  /** Phrases the person asked to avoid that it used anyway. */
  avoided?: readonly string[];
  /** A small Copy inside the box, once the card's own button is about something else. Answers whether it copied. */
  onCopy?: () => Promise<boolean>;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <section aria-label={title} className="mt-3 motion-safe:animate-fadeIn">
      {showTitle && <p className="mb-1.5 text-[11px] font-medium text-zinc-400" aria-hidden="true">{title}</p>}
      {avoided.length > 0 && (
        <p role="status" className="mb-1.5 flex items-start gap-1.5 text-xs leading-5 text-amber-300">
          <AlertTriangle size={13} className="mt-[3px] flex-shrink-0" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">You asked to avoid {avoided.map((phrase) => `“${phrase}”`).join(', ')}. Read it before you send it.</span>
        </p>
      )}
      <div className="flex items-start gap-2 rounded-lg bg-white/[0.03] py-0.5 pl-3 pr-1">
        <p className="min-w-0 flex-1 whitespace-pre-wrap break-words py-2 text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">{text}</p>
        {onCopy && (
          <IconButton size="sm" className="mt-1" label={copied ? 'Copied' : 'Copy'} icon={copied ? <Check /> : <Copy />}
            onClick={() => void onCopy().then((ok) => { if (ok) setCopied(true); })} />
        )}
      </div>
    </section>
  );
}
