'use client';

import type { ReactNode } from 'react';
import { Pill, type PillTone } from '@/components/ui/Pill';

/** A connection's state on the AI server card: Connected, Waiting for your AI server, Needs a fix, Not connected, Off. */
export type AiServerStatus = 'connected' | 'waiting' | 'problem' | 'none' | 'off';

const STATUS: Record<AiServerStatus, { label: string; tone: PillTone }> = {
  connected: { label: 'Connected', tone: 'good' },
  waiting: { label: 'Waiting for your AI server', tone: 'waiting' },
  problem: { label: 'Needs a fix', tone: 'problem' },
  none: { label: 'Not connected', tone: 'neutral' },
  off: { label: 'Off', tone: 'neutral' },
};

/**
 * One connection on the AI server card (company agents, assistants): its
 * name and state, one plain line, and its one action on the right.
 */
export function AiServerLine({ title, status, line, action, headingId }: { title: string; status: AiServerStatus | null; line: ReactNode; action?: ReactNode; headingId: string }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2">
          <span id={headingId} className="text-sm font-medium text-white">{title}</span>
          {status && <Pill tone={STATUS[status].tone} dot>{STATUS[status].label}</Pill>}
        </p>
        <p className="mt-0.5 text-xs text-zinc-400">{line}</p>
      </div>
      {action && <div className="flex flex-shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}
