'use client';

import { useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Popover } from '@/components/ui/Popover';
import type { SenderWarning } from '@/lib/communications/inbox-types';
import { FOCUS } from '../thread-parts';

/** The one warning about a sender: a small shield by the name, and why behind a tap. What to do about it is asked on the agent's card. */
export function SenderDoubt({ warning }: { warning: SenderWarning }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="dialog" aria-label={`${warning.label}. See why`}
        className={`-my-1 flex-shrink-0 rounded-md p-1 text-amber-300 hover:bg-white/[0.06] ${FOCUS}`}>
        <ShieldAlert size={14} aria-hidden="true" />
      </button>
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="start" width={320} className="rounded-xl border border-white/[0.08] bg-surface-raised p-3.5 shadow-2xl">
        <div role="dialog" aria-label={warning.label}>
          <p className="text-xs font-semibold text-zinc-100">{warning.label}</p>
          <p className="mt-1 break-words text-xs leading-relaxed text-zinc-300">{warning.reason}</p>
        </div>
      </Popover>
    </>
  );
}
