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
export function AiServerLine({ title, status, badge, line, action, headingId }: { title: string; status: AiServerStatus | null; badge?: ReactNode; line: ReactNode; action?: ReactNode; headingId: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 flex-auto basis-64 break-words">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={headingId} className="text-sm font-medium text-white">{title}</h3>
          {badge}
          {status && <Pill tone={STATUS[status].tone} dot>{STATUS[status].label}</Pill>}
        </div>
        <p className="mt-0.5 text-xs text-zinc-400">{line}</p>
      </div>
      {action && <div className="flex min-w-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}
