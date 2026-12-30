'use client';

import { useState, type ReactNode } from 'react';
import type { DelayInput, TaskDelay } from '@/lib/task-delays';
import type { TemplateRunView } from '@/lib/template-run-view';
import { DateInput } from '@/components/ui/inputs/DateInput';
import Modal from '@/components/ui/Modal';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { DelayFields, useDelayForm } from './DelayFields';

/**
 * Says why something is late, or puts right what was said. The one dialog for
 * it: from a task, from the history of started work, and when a change needs a
 * reason before it is saved.
 */
export function DelayDialog({ title, saveLabel = 'Save', delay = null, unseen = false, run, newDate, pick = false, children, onSave, onClose }: {
  title: string;
  saveLabel?: string;
  delay?: TaskDelay | null;
  /** Someone said why already, and this person may not read it. */
  unseen?: boolean;
  run?: Pick<TemplateRunView, 'roles'> | null;
  /** Offers a new due date, later than the one it has. */
  newDate?: { due: string | null };
  /** A reason from the list is needed: other tasks move later. */
  pick?: boolean;
  /** What it is about, above the fields. */
  children?: ReactNode;
  /** Resolves with why it was not saved, or null once it was. */
  onSave: (input: DelayInput, dueDate: string | null) => Promise<string | null>;
  onClose: () => void;
}) {
  const form = useDelayForm({ delay, unseen, must: true, pick });
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notLater = !!due && !!newDate?.due && due <= newDate.due;
  const { dialog, requestClose } = useDiscardGuard((form.dirty || !!due) && !busy, onClose, 'What you wrote is not saved.', { links: true });
  const submit = async () => {
    setTold(true);
    if (form.missing || !form.input || notLater) return;
    setBusy(true);
    setError(null);
    const failed = await onSave(form.input, due || null);
    setBusy(false);
    if (failed) setError(failed);
    else onClose();
  };
  return (
    <>
      <Modal isOpen title={title} onClose={requestClose} preventDismiss={busy} primaryAction={{ label: saveLabel, busy, disabled: !form.view || ((!!delay || unseen) && !form.dirty), onClick: () => void submit() }}>
        <div className="space-y-4">
          {children}
          {unseen && <p className="text-sm text-zinc-300">Someone already said why. What you fill in replaces their answer, and the rest stays.</p>}
          <DelayFields form={form} run={run} delay={delay} unseen={unseen} disabled={busy} told={told} />
          {newDate && (
            <DateInput label="New due date" value={due} onChange={setDue} disabled={busy} clearable placeholder="Not known yet" minDate={newDate.due ?? undefined}
              error={notLater ? 'Pick a later date than the one it has.' : undefined} />
          )}
          {error && <p role="alert" className="rounded-lg bg-red-500/[0.12] px-3 py-2 text-sm text-red-300">{error}</p>}
        </div>
      </Modal>
      {dialog}
    </>
  );
}
