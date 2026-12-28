'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';

/** The side panel every change to started work is made in: what to change, what that does, then Save. */
export function RunFormPanel({ id, title, detail, dirty, busy, canSave, saveLabel, error, after, onSave, onClose, children }: {
  id: string;
  title: string;
  detail?: string;
  dirty: boolean;
  busy: boolean;
  canSave: boolean;
  saveLabel: string;
  error: string | null;
  /** A dialog of its own, beside the panel. */
  after?: ReactNode;
  onSave: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { requestClose, dialog } = useDiscardGuard(dirty && !busy, onClose, 'Your changes are not saved.', { links: true });
  return (
    <TaskPanelShell
      kind="form"
      labelledBy={id}
      onClose={requestClose}
      after={<>{after}{dialog}</>}
      header={<PanelHeader id={id} title={title} detail={detail} onClose={requestClose} />}
      footer={(
        <div className="border-t border-white/[0.06] px-5 py-3">
          {error && <p role="alert" className="mb-3 rounded-lg bg-red-500/[0.12] px-3 py-2 text-sm text-red-300">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" onClick={requestClose} disabled={busy}>Cancel</Button>
            <Button onClick={onSave} disabled={busy || !canSave}>{busy ? 'Saving' : saveLabel}</Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-6 px-5 pb-6 pt-1">{children}</div>
    </TaskPanelShell>
  );
}
