'use client';

import { useMemo, useState } from 'react';
import Modal from '@/components/ui/Modal';
import { Select } from '@/components/ui/inputs/Select';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { assistantStatusReadFor } from '@/lib/reads';
import { useApp } from '@/lib/store';

/** One person, one assistant, without a rule: only people who do not have one yet are listed. */
export function GiveAssistantDialog({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const status = useRead(isOpen ? assistantStatusReadFor(isDemoMode) : null);
  const [person, setPerson] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = useMemo(() => {
    const taken = new Set((status.data ?? []).map((row) => row.person.id));
    return team.filter((member) => member.role !== 'agent' && member.status === 'active' && !taken.has(member.id))
      .map((member) => ({ value: member.id, label: member.name, detail: member.email }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [team, status.data]);
  const chosen = options.find((option) => option.value === person);
  // Until PM knows who has one, the list would offer people who already do.
  const everyone = !!status.data && options.length === 0;

  const close = () => {
    setPerson('');
    setError(null);
    onClose();
  };
  const give = async () => {
    if (!chosen || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await workspaceApi<{ created: boolean }>('/api/workspace/agents/personal', { method: 'POST', body: { person_id: chosen.value } });
      invalidateTables(['team_members', 'api_keys']);
      toast('success', result.created ? `${chosen.label} has an assistant` : `${chosen.label} already had an assistant`);
      close();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not give them an assistant. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Give an assistant" size="sm" isOpen={isOpen} preventDismiss={busy} onClose={close}
      cancelLabel={everyone ? 'Close' : 'Cancel'}
      primaryAction={everyone ? undefined : { label: 'Give assistant', onClick: () => void give(), disabled: !chosen, busy }}>
      <div className="space-y-3 text-sm text-zinc-300">
        {everyone ? <p>Everyone here already has an assistant.</p> : <>
          <Select visibleLabel="Person" value={person} onChange={setPerson} options={options} disabled={busy || (!status.data && !status.failed)}
            placeholder={status.data || status.failed ? 'Choose a person' : 'Checking who has one'} searchable={options.length > 8} />
          <p className="text-xs text-zinc-400">They find it under AI Agents and set it up themselves. PM does not email them.</p>
        </>}
        {error && <p role="alert" className="text-red-300">{error}</p>}
      </div>
    </Modal>
  );
}
