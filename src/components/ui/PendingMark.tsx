'use client';

import { AlertTriangle, CloudOff, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Tooltip } from '@/components/ui/Tooltip';
import { dismissFailure, retry, type PendingState } from '@/lib/action-outbox';

/**
 * What the outbox is doing with one item, beside it: a quiet dot while it
 * saves (never a spinner or a locked row), "Waits for connection" offline.
 * A refusal shows as `PendingFailure`, under the row.
 */
export function PendingMark({ pending }: { pending: PendingState | null }) {
  if (!pending || pending.state === 'failed') return null;
  if (pending.state === 'offline') {
    // On a phone the icon alone (its words for screen readers), so the row's title keeps its width.
    return (
      <Tooltip content="Saved here. It goes once you are back online.">
        <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] text-zinc-400" role="status">
          <CloudOff size={12} aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">Waits for connection</span>
        </span>
      </Tooltip>
    );
  }
  return (
    <Tooltip content="Saving">
      <span className="inline-flex h-4 w-4 items-center justify-center" role="status">
        <span className="h-1.5 w-1.5 rounded-full bg-brand-400 motion-safe:animate-pulse" aria-hidden="true" />
        <span className="sr-only">Saving</span>
      </span>
    </Tooltip>
  );
}

/** A refused action on this item: why, with Retry and a way to let it go. */
export function PendingFailure({ pending, className = '' }: { pending: PendingState | null; className?: string }) {
  if (!pending || pending.state !== 'failed') return null;
  const { entry } = pending;
  return (
    <div role="alert" className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-red-500/[0.08] px-2.5 py-1.5 text-xs text-red-300 ${className}`}>
      <AlertTriangle size={12} className="flex-shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{entry.label} did not go through: {entry.error}</span>
      <Button size="sm" variant="ghost" className="!px-2 !py-0.5" onClick={() => void retry(entry.key)} icon={<RotateCcw size={12} aria-hidden="true" />}>
        Retry
      </Button>
      <IconButton size="sm" label="Dismiss" icon={<X size={12} aria-hidden="true" />} onClick={() => dismissFailure(entry.key)} />
    </div>
  );
}
