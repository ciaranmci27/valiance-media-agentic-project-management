'use client';

import { useState } from 'react';
import Modal from '@/components/ui/Modal';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { hostKeyAgentsRead } from '@/lib/reads';
import type { HostKeyAgents } from '@/lib/host-keys-ui';
import type { ApiKey } from '@/lib/types';
import { HostAgentsChecklist } from './HostAgentsChecklist';

/** Saves the agents an AI server key runs (replaces the list; allAssistants left out keeps that switch) and refreshes every read of it. */
export async function saveHostAgents(keyId: string, agentIds: string[], allAssistants?: boolean): Promise<HostKeyAgents> {
  const saved = await workspaceApi<HostKeyAgents>(`/api/workspace/api-keys/${encodeURIComponent(keyId)}/agents`, {
    method: 'PUT', body: { agent_ids: agentIds, ...(allAssistants === undefined ? {} : { all_assistants: allAssistants }) },
  });
  invalidateTables(['api_keys']);
  return saved;
}

/**
 * Edit which agents an AI server key runs: the same checklist as the AI
 * server card, in a short dialog (as Edit on a key). Owners only.
 */
export function HostAgentsModal({ apiKey, onClose }: { apiKey: ApiKey | null; onClose: () => void }) {
  // Keyed by the key, so each one opens with its own ticks.
  return apiKey ? <HostAgentsDialog key={apiKey.id} apiKey={apiKey} onClose={onClose} /> : null;
}

function HostAgentsDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const read = useRead(hostKeyAgentsRead(apiKey.id));
  const [picked, setPicked] = useState<string[] | null>(null);
  const [allPicked, setAllPicked] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const selected = picked ?? read.data?.agent_ids ?? [];
  const allAssistants = allPicked ?? read.data?.all_assistants ?? false;
  // The agents ticked by name (an assistant it runs only through Every assistant is not one of them).
  const listed = (read.data?.agents ?? []).filter((a) => (read.data?.agent_ids ?? []).includes(a.id));

  const save = async () => {
    setSaving(true);
    try {
      // A suspended agent cannot be served: it drops off (the checklist does not show it).
      const inactive = new Set((read.data?.agents ?? []).filter((a) => a.status !== 'active').map((a) => a.id));
      await saveHostAgents(apiKey.id, selected.filter((id) => !inactive.has(id)), allPicked ?? undefined);
      toast('success', `Saved the agents ${apiKey.name} runs`);
      onClose();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Agents it runs"
      size="lg"
      primaryAction={{ label: 'Save', onClick: () => void save(), busy: saving, disabled: !read.data || (picked === null && allPicked === null) }}
    >
      <div className="space-y-4">
        <p className="text-sm text-zinc-300">
          Tick the agents <span className="font-medium text-white">{apiKey.name}</span> runs. It hears their work and hands it to their workers. It never replies or acts for anyone.
        </p>
        {read.failed && !read.data ? (
          <EmptyState variant="error" compact title="Could not read its agents" description="Check your connection and try again." onRetry={read.reload} />
        ) : (
          <HostAgentsChecklist selected={selected} onChange={setPicked} bound={listed} loading={!read.data} disabled={saving}
            allAssistants={allAssistants} onAllAssistants={setAllPicked} />
        )}
      </div>
    </Modal>
  );
}
