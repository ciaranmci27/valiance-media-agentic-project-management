'use client';

import { ArrowDown } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { FOCUS } from '../thread-parts';

/** After a long read: how far down the agent's card is said to be worth a button. In visible heights. */
export const JUMP_AFTER = 1.35;

/** The way to the agent's card when it starts far below: the card's own look, saying what waits there. */
export function JumpButton({ shown, agentName, avatar, words, onJump }: {
  shown: boolean;
  agentName: string;
  avatar?: string;
  words: string;
  onJump: () => void;
}) {
  return (
    <div inert={!shown} className={`pointer-events-none absolute inset-x-0 bottom-4 z-[2] flex justify-center transition duration-150 motion-reduce:transition-none ${shown ? '' : 'translate-y-2 opacity-0'}`}>
      <button type="button" onClick={onJump} aria-label={`Go to ${agentName}’s card: ${words}`}
        className={`group/jump inline-flex rounded-full bg-surface-raised text-xs font-medium text-zinc-100 shadow-[var(--shadow-overlay)] hover:text-white ${shown ? 'pointer-events-auto' : ''} ${FOCUS}`}>
        {/* The card's own tint and border, over a solid base because this floats on the email. */}
        <span className="inline-flex h-9 items-center gap-2 rounded-full border border-brand-400/[0.14] bg-brand-500/[0.035] pl-2 pr-3 transition-colors group-hover/jump:bg-brand-500/[0.08]">
          <Avatar name={agentName} src={avatar} size="xs" />{words}<ArrowDown size={14} className="-ml-0.5 text-zinc-400" aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}
