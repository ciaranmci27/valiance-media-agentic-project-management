'use client';

import { useState } from 'react';
import { Archive, ArrowDown, ArrowUp, Pencil, Plus, RotateCcw } from 'lucide-react';
import { workspaceApi } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { instantSave } from '@/lib/instant-save';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { delayReasonsRead } from '@/lib/reads';
import {
  DELAY_REASON_NAME_MAX, TELL_OWNER_MAX_DAYS, type CreateDelayReasonInput, type DelayReason, type DelayReasonsView, type DelaySettings, type DelaySettingsInput, type UpdateDelayReasonInput,
} from '@/lib/task-delays';
import { demoCreateDelayReason, demoUpdateDelayReason, demoUpdateDelaySettings } from '@/lib/task-delays-demo';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import Modal from '@/components/ui/Modal';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { toast } from '@/components/ui/Toast';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';

const words = (error: unknown) => (error instanceof Error && error.message ? error.message : 'Could not save this. Try again.');
const DAYS = [1, 2, 3, 5, 10];

const TABLES = ['delay_reasons', 'business_settings'];

/** A choice in this panel: shown at once, saved behind it, then the list as the server has it. True once saved. */
const saveView = (isDemo: boolean, apply: (view: DelayReasonsView) => DelayReasonsView, write: () => Promise<unknown>): Promise<boolean> => {
  const read = delayReasonsRead(isDemo);
  return instantSave<DelayReasonsView, null>({ read, apply, send: async () => { await write(); return read.load(); }, tables: TABLES }, null)
    .then(() => true, (error) => { toast('error', words(error)); return false; });
};

/** Where a reason goes in the list, as the server will put it. */
function placed(reasons: readonly DelayReason[], { position, ...reason }: DelayReason & UpdateDelayReasonInput, input: UpdateDelayReasonInput): DelayReason[] {
  const [open, archived] = [reasons.filter((entry) => !entry.archived), reasons.filter((entry) => entry.archived)];
  const others = open.filter((entry) => entry.id !== reason.id);
  const at = position ? position - 1 : input.archived === false ? others.length : open.findIndex((entry) => entry.id === reason.id);
  return [...(reason.archived ? others : [...others.slice(0, at), reason, ...others.slice(at)]), ...archived.filter((entry) => entry.id !== reason.id), ...(reason.archived ? [reason] : [])];
}

/** Templates > Delay reasons: what people pick from when work gets late, and how the workspace asks. */
export function DelayReasonsPanel({ onClose }: { onClose: () => void }) {
  const { isDemoMode } = useDemo();
  const read = useRead(delayReasonsRead(isDemoMode));
  const [editing, setEditing] = useState<DelayReason | 'new' | null>(null);
  const view = read.data;

  const wrote = () => invalidateTables(TABLES);
  const create = async (input: CreateDelayReasonInput) => { await (isDemoMode ? demoCreateDelayReason(input) : workspaceApi('/api/workspace/delay-reasons', { method: 'POST', body: input })); wrote(); };
  const update = async (id: string, input: UpdateDelayReasonInput) => { await (isDemoMode ? demoUpdateDelayReason(id, input) : workspaceApi(`/api/workspace/delay-reasons/${encodeURIComponent(id)}`, { method: 'PATCH', body: input })); wrote(); };
  /** Shows at once, and goes back if it is refused. */
  const change = (reason: DelayReason, input: UpdateDelayReasonInput) => saveView(isDemoMode, (all) => ({ ...all, reasons: placed(all.reasons, { ...reason, ...input }, input) }), () => update(reason.id, input));
  const archive = async (reason: DelayReason, at: number) => {
    if (await change(reason, { archived: true })) toast('success', `Archived ${reason.name}`, { action: { label: 'Undo', onClick: () => void change(reason, { archived: false, position: at + 1 }) } });
  };

  const open = view?.reasons.filter((reason) => !reason.archived) ?? [];
  const archived = view?.reasons.filter((reason) => reason.archived) ?? [];
  const actionsFor = (reason: DelayReason, at: number): RowAction[] => [
    { label: 'Edit', icon: <Pencil size={14} />, onClick: () => setEditing(reason) },
    ...(at > 0 ? [{ label: 'Move up', icon: <ArrowUp size={14} />, onClick: () => void change(reason, { position: at }) }] : []),
    ...(at < open.length - 1 ? [{ label: 'Move down', icon: <ArrowDown size={14} />, onClick: () => void change(reason, { position: at + 2 }) }] : []),
    { label: 'Archive', icon: <Archive size={14} />, divider: true, onClick: () => void archive(reason, at) },
  ];
  const about = (reason: DelayReason) => [reason.needs_details && 'Needs details', reason.correction && 'Not counted as lost time'].filter(Boolean).join(' · ');

  return (
    <TaskPanelShell kind="form" labelledBy="delay-reasons-title" onClose={onClose} header={<PanelHeader id="delay-reasons-title" title="Delay reasons" detail="What people pick when work gets later" onClose={onClose} />}
      after={editing && <ReasonDialog reason={editing === 'new' ? null : editing} onSave={(input) => (editing === 'new' ? create(input) : update(editing.id, input))} onClose={() => setEditing(null)} />}>
      {read.failed && !view ? <EmptyState compact variant="error" title="Could not load the reasons" onRetry={read.reload} />
        : !view ? <SkeletonRows label="Loading the reasons" rows={6} />
          : !view.ready ? <EmptyState compact title="Not ready yet" description="Delays need the latest database update." />
            : (
              <div className="pb-6">
                <Asking settings={view.settings} />
                <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-6">
                  <h3 className="text-sm font-semibold text-white">Reasons</h3>
                  <Button variant="secondary" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setEditing('new')}>Add reason</Button>
                </div>
                <ul className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
                  {open.map((reason, at) => (
                    <li key={reason.id} className="flex items-center gap-3 py-2 pl-5 pr-3">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-sm text-zinc-100">{reason.name}</p>
                        {about(reason) && <p className="mt-0.5 text-xs text-zinc-400">{about(reason)}</p>}
                      </div>
                      <RowActionsMenu label={`Actions for ${reason.name}`} actions={actionsFor(reason, at)} />
                    </li>
                  ))}
                </ul>
                {archived.length > 0 && (
                  <>
                    <h3 className="px-5 pb-2 pt-6 text-sm font-semibold text-white">Archived</h3>
                    <ul className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
                      {archived.map((reason) => (
                        <li key={reason.id} className="flex items-center gap-3 px-5 py-2">
                          <p className="min-w-0 flex-1 break-words text-sm text-zinc-400">{reason.name}</p>
                          <Button variant="ghost" icon={<RotateCcw size={14} aria-hidden="true" />} aria-label={`Put back ${reason.name}`} onClick={() => void change(reason, { archived: false })}>Put back</Button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
    </TaskPanelShell>
  );
}

function Asking({ settings }: { settings: DelaySettings }) {
  const { isDemoMode } = useDemo();
  const save = (input: DelaySettingsInput) => void saveView(isDemoMode, (all) => ({ ...all, settings: { ...all.settings, ...input } }),
    async () => (isDemoMode ? demoUpdateDelaySettings(input) : workspaceApi('/api/workspace/delay-reasons', { method: 'PATCH', body: input })));
  const after = settings.tell_owner_after;
  const days = [...new Set([...DAYS, ...(after && after <= TELL_OWNER_MAX_DAYS ? [after] : [])])].sort((a, b) => a - b);
  return (
    <div className="space-y-4 px-5 pt-1">
      <Toggle label="Ask for a reason" description="When a step of started work gets a later date. Dates changed in bulk can be explained after, in History." checked={settings.reason_required} onChange={(on) => save({ reason_required: on })} />
      <Toggle label="Ask for details too" description="Every reason needs a line on what happened." checked={settings.details_required} onChange={(on) => save({ details_required: on })} />
      <Select visibleLabel="Tell the owner when a late step gets no new date" value={after === null ? '' : String(after)} onChange={(value) => save({ tell_owner_after: value ? Number(value) : null })}
        options={[...days.map((n) => ({ value: String(n), label: `After ${n} working ${n === 1 ? 'day' : 'days'}` })), { value: '', label: 'Never' }]} />
    </div>
  );
}

function ReasonDialog({ reason, onSave, onClose }: { reason: DelayReason | null; onSave: (input: CreateDelayReasonInput) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(reason?.name ?? '');
  const [needsDetails, setNeedsDetails] = useState(reason?.needs_details ?? false);
  const [correction, setCorrection] = useState(reason?.correction ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const dirty = name.trim() !== (reason?.name ?? '') || needsDetails !== (reason?.needs_details ?? false) || correction !== (reason?.correction ?? false);
  const { dialog, requestClose } = useDiscardGuard(dirty && !busy, onClose, 'Your changes are not saved.', { links: true });
  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSave({ name: name.trim(), needs_details: needsDetails, correction });
      onClose();
    } catch (cause) {
      setError(words(cause));
      setBusy(false);
    }
  };
  return (
    <>
      <Modal isOpen title={reason ? 'Edit reason' : 'Add reason'} onClose={requestClose} preventDismiss={busy} primaryAction={{ label: reason ? 'Save' : 'Add reason', busy, disabled: !name.trim() || !dirty, onClick: () => void submit() }}>
        <div className="space-y-4">
          <TextInput label="Name" value={name} onChange={(value) => { setName(value); setError(undefined); }} maxLength={DELAY_REASON_NAME_MAX} required autoFocus disabled={busy} error={error}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void submit(); } }} />
          <Checkbox checked={needsDetails} onChange={setNeedsDetails} disabled={busy} label="Needs details" description="Whoever picks it has to say what happened." />
          <Checkbox checked={correction} onChange={setCorrection} disabled={busy} label="The first date was wrong" description="Not counted as lost time." />
        </div>
      </Modal>
      {dialog}
    </>
  );
}
