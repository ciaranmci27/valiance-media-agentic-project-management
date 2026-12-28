'use client';

import { useState, type KeyboardEvent } from 'react';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { taskTemplatesRead, templateGroupsRead } from '@/lib/reads';
import { GROUP_NAME_MAX, type TemplateGroup } from '@/lib/template-groups';
import type { TaskTemplateSummary } from '@/lib/task-templates';
import Modal from '@/components/ui/Modal';
import { toast } from '@/components/ui/Toast';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { createGroup, putInGroup, renameGroup, sayWhy } from './template-group-actions';

/** One save at a time, and what went wrong said in the dialog. */
function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await work(); } catch (err) { setError(sayWhy(err, fallback)); setBusy(false); }
  };
  return { busy, error, setError, run };
}

const onEnter = (save: () => void) => (event: KeyboardEvent) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); save(); } };
const Problem = ({ children }: { children: string | null }) => (children ? <p role="alert" className="text-sm text-red-300">{children}</p> : null);
const notAdded = (failed: number) => `${failed} ${failed === 1 ? 'template' : 'templates'} could not be added. Try again from the group.`;

/** Templates to put in a group, each saying the one it would leave. */
function TemplatesField({ value, onChange, leaveOut }: { value: string[]; onChange: (ids: string[]) => void; leaveOut?: string }) {
  const { isDemoMode } = useDemo();
  const templates = useRead(taskTemplatesRead(isDemoMode)).data ?? [];
  return (
    <MultiSelect label="Templates" value={value} onChange={onChange} placeholder="Pick templates" searchable={templates.length > 8}
      options={templates.filter((template) => !leaveOut || template.group?.id !== leaveOut).map((template) => ({ value: template.id, label: template.name, hint: template.group ? `Now in ${template.group.name}` : undefined }))} />
  );
}

export function NewGroupDialog({ onClose, onMade }: { onClose: () => void; onMade: (group: TemplateGroup) => void }) {
  const { isDemoMode } = useDemo();
  const [name, setName] = useState('');
  const [templates, setTemplates] = useState<string[]>([]);
  const { busy, error, setError, run } = useSave();
  const save = () => void (name.trim() && run(async () => {
    const group = await createGroup(name.trim(), isDemoMode);
    const { failed } = await putInGroup(templates, group.id, isDemoMode);
    if (failed) toast('error', notAdded(failed));
    onMade(group);
  }, 'Could not make the group'));
  return (
    <Modal isOpen onClose={onClose} title="New group" size="sm" primaryAction={{ label: 'Create group', onClick: save, disabled: !name.trim(), busy }}>
      <div className="space-y-4">
        <TextInput label="Name" required value={name} onChange={(value) => { setError(null); setName(value); }} placeholder="Client work" maxLength={GROUP_NAME_MAX} autoFocus onKeyDown={onEnter(save)} />
        <TemplatesField value={templates} onChange={setTemplates} />
        <Problem>{error}</Problem>
      </div>
    </Modal>
  );
}

export function RenameGroupDialog({ group, onClose }: { group: Pick<TemplateGroup, 'id' | 'name'>; onClose: () => void }) {
  const { isDemoMode } = useDemo();
  const [name, setName] = useState(group.name);
  const { busy, error, setError, run } = useSave();
  const ready = !!name.trim() && name.trim() !== group.name;
  const save = () => { if (ready) void run(async () => { await renameGroup(group.id, name.trim(), isDemoMode); onClose(); }, 'Could not rename the group'); };
  return (
    <Modal isOpen onClose={onClose} title="Rename group" size="sm" primaryAction={{ label: 'Rename', onClick: save, disabled: !ready, busy }}>
      <div className="space-y-4">
        <TextInput label="Name" required value={name} onChange={(value) => { setError(null); setName(value); }} maxLength={GROUP_NAME_MAX} autoFocus onKeyDown={onEnter(save)} />
        <Problem>{error}</Problem>
      </div>
    </Modal>
  );
}

export function AddTemplatesDialog({ group, onClose }: { group: Pick<TemplateGroup, 'id' | 'name'>; onClose: () => void }) {
  const { isDemoMode } = useDemo();
  const [templates, setTemplates] = useState<string[]>([]);
  const { busy, error, run } = useSave();
  const save = () => void run(async () => {
    const { failed, error: why } = await putInGroup(templates, group.id, isDemoMode);
    if (failed) throw why;
    onClose();
  }, 'Could not add them');
  return (
    <Modal isOpen onClose={onClose} title="Add templates" size="sm" primaryAction={{ label: 'Add', onClick: save, disabled: !templates.length, busy }}>
      <div className="space-y-4">
        <TemplatesField value={templates} onChange={setTemplates} leaveOut={group.id} />
        <Problem>{error}</Problem>
      </div>
    </Modal>
  );
}

const NEW = 'new';

/** Which group a template is listed in. A new one can be made on the way. */
export function ChangeGroupDialog({ template, onClose }: { template: Pick<TaskTemplateSummary, 'id' | 'name' | 'group'>; onClose: () => void }) {
  const { isDemoMode } = useDemo();
  const groups = useRead(templateGroupsRead(isDemoMode));
  const now = template.group?.id ?? '';
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState('');
  const { busy, error, setError, run } = useSave();
  const none = !!groups.data && !groups.data.length;
  // With no group yet, the first thing to do is name one.
  const target = picked ?? (none ? NEW : now);
  const ready = target === NEW ? !!name.trim() : target !== now;
  const save = () => {
    if (ready) void run(async () => {
      let id: string | null = target || null;
      // Made once: trying again puts the template in it.
      if (target === NEW) { id = (await createGroup(name.trim(), isDemoMode)).id; setPicked(id); }
      const { failed, error: why } = await putInGroup([template.id], id, isDemoMode);
      if (failed) throw why;
      onClose();
    }, 'Could not change its group');
  };
  return (
    <Modal isOpen onClose={onClose} title="Change group" size="sm" primaryAction={{ label: 'Save', onClick: save, disabled: !ready, busy }}>
      <div className="space-y-4">
        <p className="text-sm text-zinc-400">Templates in a group are listed together, with everything started from them in one place.</p>
        {!none && (
          <Select label="Group" visibleLabel="Group" value={target} onChange={(value) => { setError(null); setPicked(value); }} disabled={!groups.data} searchable={(groups.data?.length ?? 0) > 8}
            error={groups.failed && !groups.data ? 'Could not load the groups. Close this and try again.' : undefined}
            options={[{ value: '', label: 'No group' }, ...(groups.data ?? []).map((group) => ({ value: group.id, label: group.name })), { value: NEW, label: 'New group' }]} />
        )}
        {target === NEW && <TextInput label="Name" required value={name} onChange={(value) => { setError(null); setName(value); }} placeholder="Client work" maxLength={GROUP_NAME_MAX} autoFocus onKeyDown={onEnter(save)} />}
        <Problem>{error}</Problem>
      </div>
    </Modal>
  );
}
