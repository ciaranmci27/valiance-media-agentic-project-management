'use client';

import { useState } from 'react';
import { useDemo } from '@/lib/demo-context';
import { extendAmountProblem, extendedLine, extendLabel } from '@/lib/ai-budgets-ui';
import { Button } from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { toast } from '@/components/ui/Toast';
import { UndoLine } from '@/components/ui/UndoLine';
import { budgetErrorText, extendAiBudget } from './budget-actions';

/** Whose budget, its month and its one-tap step. */
export interface ExtendTarget {
  subjectId: string;
  /** The name the budget goes by: the person's, or the agent's. */
  name: string;
  /** The month it adds to (period_start, UTC). */
  periodStart: string;
  /** The one-tap amount (extendStepOf). */
  stepUsd: number;
}

/** Extend and its Undo: one place that adds, takes back and says what happened. */
export function useExtendBudget() {
  const { isDemoMode } = useDemo();
  const [busy, setBusy] = useState(false);
  const run = async (target: ExtendTarget, amountUsd: number): Promise<boolean> => {
    setBusy(true);
    try {
      await extendAiBudget(target.subjectId, amountUsd, isDemoMode);
      return true;
    } catch (error) {
      toast('error', budgetErrorText(error, amountUsd > 0 ? 'Could not extend the budget' : 'Could not take it back'));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/**
 * Extend, the same everywhere (AI > Budgets, Needs you, the chat, Your
 * assistant): a primary "Extend by $25" adds the step at once; the menu's
 * "Other amount" asks for an amount in a short dialog. Afterwards one line
 * says what was added, with Undo, where the button was (`undo="line"`), or
 * as a toast with Undo where the row leaves at once (Needs you,
 * `undo="toast"`), or by the parent (`onExtended`: AI > Budgets keeps one
 * line in its card, since the row stops being used up). `actions` adds more
 * to the menu ("Open budgets").
 */
export function ExtendBudget({ target, actions = [], undo = 'line', onExtended, menuLabel }: {
  target: ExtendTarget;
  actions?: RowAction[];
  undo?: 'line' | 'toast';
  /** The parent shows the line and its Undo (useExtendBudget). */
  onExtended?: (amountUsd: number) => void;
  /** The menu trigger's accessible name. */
  menuLabel?: string;
}) {
  const { busy, run } = useExtendBudget();
  const [added, setAdded] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);

  const takeBack = async (amountUsd: number) => {
    if (await run(target, -amountUsd)) setAdded(null);
  };
  const extend = async (amountUsd: number) => {
    if (!(await run(target, amountUsd))) return false;
    const line = extendedLine(target.name, amountUsd, target.periodStart);
    if (onExtended) onExtended(amountUsd);
    else if (undo === 'toast') toast('success', line, { action: { label: 'Undo', onClick: () => void takeBack(amountUsd) } });
    else setAdded(amountUsd);
    return true;
  };

  if (added !== null) {
    return (
      <UndoLine onUndo={() => void takeBack(added)} busy={busy}>
        {extendedLine(target.name, added, target.periodStart)}
      </UndoLine>
    );
  }

  return (
    <>
      <span className="inline-flex items-center gap-1">
        <Button size="sm" onClick={() => void extend(target.stepUsd)} disabled={busy}>{extendLabel(target.stepUsd)}</Button>
        <RowActionsMenu
          label={menuLabel ?? `More ways to extend ${target.name}'s budget`}
          actions={[{ label: 'Other amount', onClick: () => setAsking(true) }, ...actions]}
        />
      </span>
      {asking && <OtherAmount target={target} onClose={() => setAsking(false)} onExtend={extend} />}
    </>
  );
}

/** "Other amount": one amount field, Extend beside Cancel. */
function OtherAmount({ target, onClose, onExtend }: { target: ExtendTarget; onClose: () => void; onExtend: (amountUsd: number) => Promise<boolean> }) {
  const [amount, setAmount] = useState<number | ''>(target.stepUsd);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const problem = extendAmountProblem(amount);
  const submit = async () => {
    setAttempted(true);
    if (problem || amount === '' || saving) return;
    setSaving(true);
    const done = await onExtend(Math.round(amount * 100) / 100);
    setSaving(false);
    if (done) onClose();
  };
  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Extend budget"
      size="sm"
      primaryAction={{ label: amount !== '' && !problem ? extendLabel(amount) : 'Extend', form: 'extend-budget-form', busy: saving }}
    >
      <form id="extend-budget-form" onSubmit={(event) => { event.preventDefault(); void submit(); }} noValidate>
        <NumberInput
          label="Amount to add"
          prefix="$"
          min={1}
          step={5}
          precision={2}
          value={amount}
          onChange={setAmount}
          error={attempted ? problem ?? undefined : undefined}
          description={`Added to ${target.name}'s budget for this month only.`}
        />
      </form>
    </Modal>
  );
}
