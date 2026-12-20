'use client';

import { useId, type ReactNode } from 'react';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SaveBar } from '@/components/ui/SaveBar';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';

/** Contacts, leads and team use the same draft and dismissal rules. */
export function PeopleEditor({ title, form, dirty, saving, onClose, saveLabel, children }: {
  title: string;
  form: string;
  dirty: boolean;
  saving: boolean;
  onClose: () => void;
  saveLabel?: string;
  children: ReactNode;
}) {
  const heading = useId();
  const { requestClose, dialog } = useDiscardGuard(dirty, onClose);
  const close = () => { if (!saving) requestClose(); };
  return (
    <TaskPanelShell
      kind="form"
      labelledBy={heading}
      onClose={close}
      header={<PanelHeader id={heading} title={title} onClose={close} />}
      footer={<SaveBar placement="panel" dirty={dirty} saving={saving} onDiscard={close} form={form} saveLabel={saveLabel} />}
      after={dialog}
    >
      <div className="p-5" inert={saving}>{children}</div>
    </TaskPanelShell>
  );
}
