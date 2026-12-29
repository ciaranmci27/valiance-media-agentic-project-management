'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Check, ChevronDown, ListChecks } from 'lucide-react';
import { PlanList, usePlanActions } from '@/components/inbox/assistant';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { Popover } from '@/components/ui/Popover';
import { useRead } from '@/lib/query-cache';
import { inboxThreadRead } from '@/lib/reads';
import type { InboxThreadSummary } from '@/lib/communications/inbox-types';

/** The conversation behind a row, from the read the open email uses, and what a person does to its plan: the card and the list always agree. */
function useRowPlan(thread: InboxThreadSummary, isDemo: boolean) {
  const read = useRead(inboxThreadRead(thread.id, isDemo));
  const actions = usePlanActions(read.data ?? null, { isDemo, canTriage: thread.can_triage !== false, reload: read.reload });
  return { read, actions };
}

/** "5 to approve": the plan itself, one press away, without opening the email. */
export function PlanPeek({ thread, label, isDemo, onOpen }: { thread: InboxThreadSummary; label: string; isDemo: boolean; onOpen: () => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => { setOpen(false); anchor.current?.focus({ preventScroll: true }); };
  // The pill goes with what was approved, so the focus stays on its row.
  const approved = () => { setOpen(false); focusRow(anchor.current); };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="dialog"
        // The tap area reaches past the pill, over the row's own.
        className="relative z-[1] flex flex-shrink-0 rounded-full after:absolute after:-inset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <Pill tone="waiting" icon={<ListChecks />}>{label}<ChevronDown size={11} aria-hidden="true" /></Pill>
      </button>
      <Popover anchorRef={anchor} open={open} onClose={close} align="start" width={360} role="dialog" label={`Plan for ${thread.meeting?.title || thread.subject || 'this email'}`} className="rounded-xl border border-white/[0.08] bg-surface-raised shadow-2xl">
        <Peek thread={thread} isDemo={isDemo} onApproved={approved} onOpen={() => { setOpen(false); onOpen(); }} />
      </Popover>
    </>
  );
}

const focusRow = (within: HTMLElement | null) =>
  within?.closest('[data-thread-id]')?.querySelector<HTMLElement>('[data-row-open]')?.focus({ preventScroll: true });

function Peek({ thread, isDemo, onApproved, onOpen }: { thread: InboxThreadSummary; isDemo: boolean; onApproved: () => void; onOpen: () => void }) {
  const { read, actions } = useRowPlan(thread, isDemo);
  const count = actions.ticked.length;
  return (
    <div>
      <div className="px-3.5 py-2" aria-busy={!actions.plan && !read.failed}>
        {actions.plan ? (
          actions.plan.waiting.length > 0
            ? <PlanList lines={actions.plan.waiting} actions={actions} peek />
            : <p className="py-1.5 text-xs text-zinc-400">Nothing is left to approve.</p>
        ) : read.failed ? (
          <p role="alert" className="flex items-center justify-between gap-3 py-1 text-xs text-zinc-300">
            Couldn’t load the plan.
            <Button size="sm" variant="ghost" onClick={read.reload}>Try again</Button>
          </p>
        ) : (
          <div role="status" aria-label="Loading the plan" className="space-y-3 py-2">
            {['w-4/5', 'w-3/5'].map((width) => (
              <div key={width} className="flex items-center gap-2.5">
                <span className="h-4 w-4 flex-shrink-0 animate-pulse rounded-full bg-white/[0.06] motion-reduce:animate-none" />
                <span className={`h-3 ${width} animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none`} />
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-white/[0.06] bg-surface-raised px-3 py-2.5">
        <Button size="sm" variant="ghost" onClick={onOpen}>{thread.meeting ? 'Open meeting' : 'Open email'}</Button>
        {actions.canAct && <Button size="sm" disabled={!count} onClick={() => { actions.approve(); onApproved(); }}>Approve{count ? ` ${count}` : ''}</Button>}
      </div>
    </div>
  );
}

/** What approving did, in the pill's place, with its Undo, until the page is loaded again. */
export function ApprovedNote({ thread, count, isDemo, onOpen }: { thread: InboxThreadSummary; count: number; isDemo: boolean; onOpen: () => void }) {
  const { actions } = useRowPlan(thread, isDemo);
  const asked = useRef(false);
  const open = useEffectEvent(onOpen);
  // Somebody already started on it: the card asks what to do about that, so the conversation opens.
  useEffect(() => {
    if (!actions.started || !asked.current) return;
    asked.current = false;
    open();
  }, [actions.started]);
  return (
    <span className="relative z-[1] inline-flex flex-shrink-0 items-center gap-1.5 text-[11px] text-zinc-400">
      <Check size={12} className="text-emerald-300" aria-hidden="true" />
      {count} added
      {actions.canAct && (
        <button
          type="button"
          onClick={(event) => { asked.current = true; actions.undoApprove(); focusRow(event.currentTarget); }}
          className="rounded font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          Undo<span className="sr-only"> what was added</span>
        </button>
      )}
    </span>
  );
}
