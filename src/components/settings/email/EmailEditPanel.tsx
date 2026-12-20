'use client';

import { useId, useState, type ReactNode } from 'react';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SaveBar } from '@/components/ui/SaveBar';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';

/** One mounted editor owns one record. Freeze the submitted draft until the request settles. */
export function EmailEditPanel({ title, form, saving, blocked, saveLabel, onSave, onCancel, children }: {
  title: string;
  form: object;
  saving: boolean;
  blocked?: boolean;
  saveLabel: string;
  onSave: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const [initial] = useState(() => JSON.stringify(form));
  const dirty = JSON.stringify(form) !== initial;
  const { requestClose, dialog } = useDiscardGuard(dirty, onCancel, undefined, { links: true });
  const close = () => { if (!saving) requestClose(); };
  return (
    <TaskPanelShell labelledBy={id} onClose={close} after={dialog}
      header={<PanelHeader id={id} title={title} onClose={close} />}
      footer={<SaveBar placement="panel" form={id + '-form'} dirty={dirty} saving={saving} disabled={blocked}
        onDiscard={onCancel} saveLabel={saveLabel} />}>
      <form id={id + '-form'} className="space-y-5 p-4" noValidate inert={saving} aria-busy={saving}
        onSubmit={(event) => {
          event.preventDefault();
          if (dirty && !blocked && !saving) onSave();
        }}>
        {children}
      </form>
    </TaskPanelShell>
  );
}
