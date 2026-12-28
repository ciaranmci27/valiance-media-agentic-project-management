'use client';

import { useEffect, useMemo, useState } from 'react';
import { Receipt } from 'lucide-react';
import type { AgentBillingPatch, AgentBillingSettings } from '@/lib/api/agent-billing';
import { workspaceApi } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, peekReadBase, setReadData, useRead, type Read } from '@/lib/query-cache';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { AutoSave } from '@/components/ui/AutoSave';
import { BillingSkeleton } from './ProfileLoading';
import { DEMO_NOTICE } from '@/components/agent/profile/LimitsPanel';

/**
 * An agent's Billing tab (shown while Client invoicing is on, to who holds
 * billing.manage): whether it bills, its own hourly rate, its billing
 * multiplier and the projects it bills (lib/api/agent-billing.ts). New time follows it; stored entries keep their rate.
 */

const TABLES = ['agent_billing_settings', 'agent_billing_projects', 'team_members', 'project_members'];

export function agentBillingRead(agentId: string, isDemo = false): Read<AgentBillingSettings> {
  return {
    key: `agent-billing:${isDemo ? 'demo:' : ''}${agentId}`,
    tables: TABLES,
    load: async () => (isDemo
      ? { agent_id: agentId, may_bill: false, hourly_rate: null, billing_multiplier: 1, projects: 'all', project_ids: [], agent_projects: [], updated_at: null }
      : workspaceApi<AgentBillingSettings>(`/api/workspace/agents/${encodeURIComponent(agentId)}/billing`)),
  };
}

interface Draft {
  may_bill: boolean;
  hourly_rate: number | '';
  billing_multiplier: number | '';
  projects: 'all' | 'selected';
  project_ids: string[];
}

const draftOf = (s: AgentBillingSettings): Draft => ({
  may_bill: s.may_bill,
  hourly_rate: s.hourly_rate ?? '',
  billing_multiplier: s.billing_multiplier,
  projects: s.projects,
  project_ids: [...s.project_ids].sort(),
});

function changes(edits: Partial<Draft>, saved: Draft): AgentBillingPatch {
  const patch: AgentBillingPatch = {};
  if (edits.may_bill !== undefined && edits.may_bill !== saved.may_bill) patch.may_bill = edits.may_bill;
  if (edits.hourly_rate !== undefined && edits.hourly_rate !== saved.hourly_rate) {
    patch.hourly_rate = edits.hourly_rate === '' ? null : edits.hourly_rate;
  }
  if (edits.billing_multiplier !== undefined && edits.billing_multiplier !== '' && edits.billing_multiplier !== saved.billing_multiplier) {
    patch.billing_multiplier = edits.billing_multiplier;
  }
  if (edits.projects !== undefined && edits.projects !== saved.projects) patch.projects = edits.projects;
  if (edits.project_ids && JSON.stringify(edits.project_ids) !== JSON.stringify(saved.project_ids)) {
    patch.project_ids = edits.project_ids;
  }
  return patch;
}

export function BillingTab({ agentId, agentName, onDirtyChange }: {
  agentId: string;
  agentName: string;
  /** Told whether anything on this tab is unsaved, for the page's one leave guard. */
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { isDemoMode } = useDemo();
  const query = agentBillingRead(agentId, isDemoMode);
  const read = useRead(query);
  const saved = useMemo(() => (read.data ? draftOf(read.data) : null), [read.data]);
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const [busy, setBusy] = useState(false);
  const [editingNumber, setEditingNumber] = useState(false);
  const patch = saved ? changes(edits, saved) : {};
  const dirty = edits.billing_multiplier === '' || Object.keys(patch).length > 0;
  useEffect(() => { onDirtyChange(dirty || busy); }, [dirty, busy, onDirtyChange]);

  const description = `Each copy of ${agentName} tracks time separately, even when several work at once. Changes only affect new time.`;
  if (read.loading && !read.data) return <BillingSkeleton description={description} />;
  if (!read.data || !saved) {
    return <EmptyState variant="error" title="Could not load its billing" description="Try again in a moment." onRetry={read.reload} framed />;
  }

  const draft = { ...saved, ...edits };
  const set = (change: Partial<Draft>) => setEdits(current => {
    const next = { ...current, ...change };
    // Reverting during a write is also an edit. Keep it until the response arrives.
    if (!busy) for (const key of Object.keys(change) as (keyof Draft)[]) {
      if (JSON.stringify(next[key]) === JSON.stringify(saved[key])) delete next[key];
    }
    return next;
  });
  const multiplierBad = draft.billing_multiplier === '' || draft.billing_multiplier < 0.1 || draft.billing_multiplier > 10;
  const noProjects = draft.projects === 'selected' && draft.project_ids.length === 0;
  const numberEvents = {
    onFocus: () => setEditingNumber(true),
    onBlur: () => setEditingNumber(false),
  };

  const save = async () => {
    if (isDemoMode || multiplierBad || !Object.keys(patch).length) return false;
    setBusy(true);
    try {
      const next = await workspaceApi<AgentBillingSettings>(`/api/workspace/agents/${encodeURIComponent(agentId)}/billing`,
        { method: 'PUT', body: patch });
      // Never repopulate billing data after permission loss or an account switch.
      if (peekReadBase(query) === read.data) setReadData(query, () => next);
      setEdits(current => {
        const remaining = { ...current };
        for (const key of Object.keys(edits) as (keyof Draft)[]) {
          if (current[key] === edits[key]) delete remaining[key];
        }
        return remaining;
      });
      invalidateTables([
        ...(patch.billing_multiplier !== undefined ? ['team_members'] : []),
        ...(patch.project_ids ? ['agent_billing_projects'] : []),
        ...(patch.may_bill !== undefined || patch.hourly_rate !== undefined || patch.projects ? ['agent_billing_settings'] : []),
      ]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Billing" icon={<Receipt />} description={description} className="@container">
      <div className="space-y-4">
        <Toggle
          checked={draft.may_bill}
          onChange={(may_bill) => {
            // Turning billing off hides the number fields. A blank multiplier
            // must never prevent that choice from taking effect.
            setEditingNumber(false);
            set(!may_bill && multiplierBad ? { may_bill, billing_multiplier: saved.billing_multiplier } : { may_bill });
          }}
          label="Bills time"
          description={draft.may_bill ? 'Time on the selected projects can go on invoices.' : 'Time is tracked as non-billable and stays off invoices.'}
        />
        {draft.may_bill && (
          <>
            <div className="grid gap-4 @[38rem]:grid-cols-2">
              <NumberInput
                {...numberEvents}
                label="Hourly rate"
                description="Leave blank to use each project’s rate."
                value={draft.hourly_rate}
                onChange={(hourly_rate) => set({ hourly_rate })}
                min={0}
                max={100000}
                step={1}
                precision={2}
                prefix="$"
                placeholder="Project's rate"
              />
              <NumberInput
                {...numberEvents}
                label="Billing multiplier"
                description="Multiply approved hours by this amount. Use 1 to bill the exact time worked."
                value={draft.billing_multiplier}
                onChange={(billing_multiplier) => set({ billing_multiplier })}
                min={0.1}
                max={10}
                step={0.1}
                precision={2}
                error={multiplierBad ? 'Between 0.1 and 10.' : undefined}
              />
            </div>
            <RadioGroup
              label="Projects it bills"
              value={draft.projects}
              onChange={(projects) => set(projects === 'all' ? { projects, project_ids: [] } : { projects })}
              options={[
                { value: 'all', label: 'Every project it works on' },
                { value: 'selected', label: 'Only the projects I choose', description: 'Its time on other projects is non-billable.' },
              ]}
            />
            {draft.projects === 'selected' && (
              <MultiSelect
                label="Projects"
                options={read.data.agent_projects.map((p) => ({ value: p.id, label: p.name }))}
                value={draft.project_ids}
                onChange={(ids) => set({ project_ids: [...ids].sort() })}
                placeholder={read.data.agent_projects.length ? 'Choose projects' : 'It is on no projects yet'}
                searchable
                description={noProjects ? 'None chosen: all its time is non-billable.' : undefined}
              />
            )}
          </>
        )}
        <AutoSave dirty={dirty} saving={busy} value={edits} delay={0} paused={editingNumber}
          disabled={multiplierBad || isDemoMode} message={isDemoMode ? DEMO_NOTICE : undefined}
          onSave={save} onDiscard={() => setEdits({})} />
      </div>
    </Card>
  );
}
