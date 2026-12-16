'use client';

import { memo, useId, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight, Loader2, X } from 'lucide-react';
import type { LiveStep } from '@/lib/chat/live-stream';
import { formatWorked, stepLine, workedSummary } from '@/lib/chat/live-steps';

/**
 * The real steps an agent took for an answer, one quiet line each: a
 * spinner while it runs (still under reduced motion), a tick when done, a
 * muted cross when it failed; the words from the step map (live-steps.ts),
 * the thing it read when the person may see its name, and the words the
 * agent wrote before the call as a note under it. Live under the answer as
 * it works; on a saved reply folded to "Worked for 14s · 3 steps".
 */

/** Saved replies that streamed on this screen: drawn without the arrival motion and unfolded, so the swap from the live row never moves. */
export const streamedHere = new Set<string>();

export const StepRow = memo(function StepRow({ step, note }: { step: LiveStep; note?: string | null }) {
  const { words, object } = stepLine(step);
  const status = step.status === 'running' ? 'running' : step.status === 'failed' ? 'failed' : 'done';
  return (
    <li className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 items-center gap-2 text-xs leading-5">
        <span className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center" aria-hidden="true">
          {status === 'running'
            ? <Loader2 size={12} className="animate-spin text-brand-300 motion-reduce:animate-none" />
            : status === 'failed' ? <X size={12} className="text-zinc-500" /> : <Check size={12} className="text-zinc-500" />}
        </span>
        <span className={`min-w-0 truncate ${status === 'running' ? 'text-zinc-300' : status === 'failed' ? 'text-zinc-500' : 'text-zinc-400'}`}>
          {words}{object && <span className="text-zinc-500">: {object}</span>}
        </span>
        <span className="sr-only">{status === 'running' ? ', working' : status === 'failed' ? ', did not work' : ', done'}</span>
        {status !== 'running' && step.ms !== undefined && step.ms >= 1000 && (
          <span className="flex-shrink-0 tabular-nums text-zinc-600">{formatWorked(step.ms)}</span>
        )}
      </span>
      {note && <span className="line-clamp-3 whitespace-pre-wrap break-words pl-6 text-xs leading-relaxed text-zinc-500">{note}</span>}
    </li>
  );
});

export function StepItems({ steps, notes }: { steps: readonly LiveStep[]; notes?: readonly (string | null)[] }) {
  return (
    <ul className="flex min-w-0 flex-col gap-1" aria-label="Steps">
      {steps.map((step, index) => <StepRow key={step.id || index} step={step} note={notes?.[index] ?? null} />)}
    </ul>
  );
}

/** Keep message actions beside the summary, above the steps even when expanded. */
export function StepsFold({ steps, workedMs, stopped, children }: { steps: readonly LiveStep[]; workedMs?: number | null; stopped?: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (!steps.length) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="chat-reply-meta chat-work -mt-1 flex min-w-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls={listId}
          className="inline-flex min-h-6 items-center gap-1 rounded px-1 -mx-1 text-left text-xs text-zinc-500 hover:text-zinc-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span className="tabular-nums">{stopped ? 'Stopped · ' : ''}{workedSummary(steps, workedMs)}</span>
          <Chevron size={12} aria-hidden="true" />
        </button>
        {children}
      </div>
      {open && <div id={listId} className="animate-fadeIn"><StepItems steps={steps} /></div>}
    </div>
  );
}
