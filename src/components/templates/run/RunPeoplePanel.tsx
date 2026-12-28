'use client';

import { useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import type { ChangeTemplateRunInput } from '@/lib/template-run-view';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { RunFormPanel } from './RunFormPanel';
import { count, friendlyDays } from './run-words';
import { useRunSave } from './useRunSave';
import { useRunPreview, type LoadedRun } from './useTemplateRun';

/** Who fills each role in started work. Their open steps go to them; one given to someone else by hand stays there. */
export function RunPeoplePanel({ loaded, reload, onClose }: { loaded: LoadedRun; reload: () => void; onClose: () => void }) {
  const { run } = loaded;
  const { team } = useApp();
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const { busy, error, save, dialog } = useRunSave(run, reload);
  const input = useMemo((): ChangeTemplateRunInput | null => {
    const roles = Object.fromEntries(run.roles.filter((role) => role.key in chosen && (chosen[role.key] || null) !== role.member_id).map((role) => [role.key, chosen[role.key] || null]));
    return Object.keys(roles).length ? { roles } : null;
  }, [run.roles, chosen]);
  const { result, problem, error: previewError } = useRunPreview(loaded, input);
  const members = team.filter((member) => member.status !== 'suspended').sort((a, b) => a.name.localeCompare(b.name));
  const nameOf = (id: string) => team.find((member) => member.id === id)?.name ?? 'Someone';
  const options = (current: string | null): SelectOption[] => [
    { value: '', label: 'Nobody', detail: run.owner?.name ? `${run.owner.name} gets these` : undefined },
    ...members.filter((member) => member.role !== 'agent').map((member) => ({ value: member.id, label: member.name, group: 'People' })),
    ...members.filter((member) => member.role === 'agent').map((member) => ({ value: member.id, label: member.name, group: 'Agents' })),
    // Someone who has left still shows as who it is.
    ...(current && !members.some((member) => member.id === current) ? [{ value: current, label: run.roles.find((role) => role.member_id === current)?.member_name ?? nameOf(current) }] : []),
  ];
  const problemText = problem ? friendlyDays(problem.message) : previewError;
  return (
    <RunFormPanel id="run-people-title" title="Who does what" detail={run.name} dirty={!!input} busy={busy} canSave={!!input && !!result} saveLabel="Save" error={error ?? problemText} after={dialog} onClose={onClose}
      onSave={() => { if (input) void save({ ...input, expected_revision: run.revision }, 'People updated').then((saved) => { if (saved) onClose(); }); }}>
      <div className="space-y-4">
        {run.roles.map((role) => {
          const open = run.steps.filter((step) => step.role === role.key && step.status === 'open').length;
          const given = result?.assigned.filter((entry) => entry.role === role.key).length ?? 0;
          const kept = result?.kept_assigned.filter((entry) => entry.role === role.key).length ?? 0;
          const changed = !!input?.roles && role.key in input.roles;
          return (
            <Select key={role.key} label={role.label} visibleLabel={role.label} value={role.key in chosen ? chosen[role.key] : role.member_id ?? ''} options={options(role.member_id)} searchable={members.length > 8} disabled={busy}
              onChange={(value) => setChosen((current) => ({ ...current, [role.key]: value }))}
              description={changed && result ? `${given ? `Takes over ${count(given, 'open step')}` : 'No open step changes hands'}${kept ? `. ${count(kept, 'step')} given to someone else ${kept === 1 ? 'stays' : 'stay'} there` : ''}.` : count(open, 'open step')} />
          );
        })}
      </div>
    </RunFormPanel>
  );
}
