'use client';

import { useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import type { DelayInput } from '@/lib/task-delays';
import type { ChangeTemplateRunInput, TemplateRunChangeResult, TemplateRunView } from '@/lib/template-run-view';
import { DelayDialog } from '@/components/delays/DelayDialog';
import { toast } from '@/components/ui/Toast';
import { sayRunChange } from './run-toast';
import { count, friendlyDays } from './run-words';
import { LaterMoves } from '@/components/delays/LaterMoves';
import type { ShownMove } from './RunEffects';
import { problemOf, reasonFor, refusedMoves } from './useTemplateRun';

/** What a saved change says: what was asked, and how many other dates moved with it. */
const said = (words: string, result: TemplateRunChangeResult, asked: ReadonlySet<string>) => {
  const others = result.moved.filter((move) => !asked.has(move.step) && !asked.has(move.task_id)).length;
  return `${words}${others ? `. ${count(others, asked.size ? 'other date' : 'date')} moved` : ''}`;
};

/**
 * Saving a change to work started from a template, for every screen that
 * makes one: once at a time, told where it was made with Undo, and read again
 * when someone else changed it first. Render `dialog` beside it: it asks why
 * when a change made with one press moves others later, with what moves.
 */
export function useRunSave({ id: runId, roles }: Pick<TemplateRunView, 'id' | 'roles'>, reload: () => void) {
  const { changeTemplateRun, undoTemplateRunChange } = useApp();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ moves: ShownMove[]; hidden: number; answer: (delay: DelayInput | null) => void } | null>(null);
  const ask = (cause: unknown) => new Promise<DelayInput | null>((resolve) => setAsking({ ...refusedMoves(cause), answer: (delay) => { setAsking(null); resolve(delay); } }));

  const undo = (changeId: string) => {
    void undoTemplateRunChange(runId, changeId).then(() => { sayRunChange('Put back as it was'); }, (cause) => {
      toast('error', cause instanceof Error ? cause.message : 'Could not undo that');
      reload();
    });
  };

  /** Resolves true once saved. Otherwise error says why, ready to show beside the button. */
  const save = async (input: ChangeTemplateRunInput, words: string): Promise<boolean> => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await changeTemplateRun(runId, input).catch(async (cause) => {
        if (input.delay || reasonFor(cause) !== 'reason_required') throw cause;
        const delay = await ask(cause);
        return delay && changeTemplateRun(runId, { ...input, delay });
      });
      if (!result) return false;
      const changeId = result.change_id;
      sayRunChange(said(words, result, new Set([...(input.steps ?? []), ...(input.date_rules ?? [])].map((step) => step.step).concat(input.follow_again ?? []))),
        changeId ? () => undo(changeId) : null);
      return true;
    } catch (cause) {
      const problem = problemOf(cause);
      setError(reasonFor(cause) === 'run_changed' ? 'Someone changed this while you had it open. What it does is worked out again. Check it and save.'
        : problem ? friendlyDays(problem.message) : cause instanceof Error ? friendlyDays(cause.message) : 'Could not save this change');
      reload();
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const dialog = asking && (
    <DelayDialog title="Why is it later?" run={{ roles }} pick onSave={async (delay) => { asking.answer(delay); return null; }} onClose={() => asking.answer(null)}>
      <LaterMoves moves={asking.moves} hidden={asking.hidden} />
    </DelayDialog>
  );
  return { busy, error, setError, save, dialog };
}
