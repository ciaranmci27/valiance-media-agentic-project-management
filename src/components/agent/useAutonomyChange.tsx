'use client';

import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { AUTONOMY_LEVELS, type AutonomyLevel, type AutonomyView } from '@/lib/autonomy-levels';

type Choice = { agentId: string; from: AutonomyLevel; to: AutonomyLevel; undo: boolean };

/** Raising autonomy grants permission to act without asking. Confirm that
 * specific change, including when Undo would restore a higher level. */
export function useAutonomyChange(
  agentId: string, current: AutonomyLevel | null, view: AutonomyView | null | undefined,
  disabled: boolean, apply: (level: AutonomyLevel, undo: boolean) => void,
) {
  const [pending, setPending] = useState<Choice | null>(null);
  const allowed = (to: AutonomyLevel) => !disabled && view?.may_set.includes(to);
  const valid = pending && pending.agentId === agentId && pending.from === current && allowed(pending.to);
  if (pending && !valid) setPending(null);

  function choose(to: AutonomyLevel, undo = false) {
    if (!current || !allowed(to)) return;
    if (AUTONOMY_LEVELS.indexOf(to) > AUTONOMY_LEVELS.indexOf(current)) {
      setPending({ agentId, from: current, to, undo });
    } else {
      apply(to, undo);
    }
  }

  const dialog = pending && valid ? (
    <ConfirmDialog
      isOpen
      variant="default"
      title="Allow more autonomy?"
      message={pending.to === 'autonomous'
        ? 'This agent can send emails and post updates without asking first. Money, deletion and access changes still need approval.'
        : 'This agent can make internal changes, like updating tasks, without asking first. Messages outside the company and sensitive changes still need approval.'}
      confirmLabel="Allow"
      onClose={() => setPending(null)}
      onConfirm={() => {
        setPending(null);
        apply(pending.to, pending.undo);
      }}
    />
  ) : null;
  return { choose, dialog };
}
