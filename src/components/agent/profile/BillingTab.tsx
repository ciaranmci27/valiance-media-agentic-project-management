'use client';

import { useEffect, useMemo, useState } from 'react';
import { Receipt } from 'lucide-react';
import type { AgentBillingSettings } from '@/lib/api/agent-billing';
import { workspaceApi } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, useRead, type Read } from '@/lib/query-cache';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { SaveBar } from '@/components/ui/SaveBar';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { toast } from '@/components/ui/Toast';
import { DEMO_NOTICE } from '@/components/agent/profile/LimitsPanel';

/**
 * An agent's Billing tab (shown while Client invoicing is on, to who holds
 * billing.manage): whether it bills, its own hourly rate, its billing
 * multiplier and the projects it bills (lib/api/agent-billing.ts). One form,
 * one save bar. New time follows it; stored entries keep their rate.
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

const same = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

export function BillingTab({ agentId, agentName, onDirtyChange }: {
  agentId: string;
  agentName: string;
  /** Told whether anything on this tab is unsaved, for the page's one leave guard. */
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { isDemoMode } = useDemo();
  const read = useRead(agentBillingRead(agentId, isDemoMode));
  const saved = useMemo(() => (read.data ? draftOf(read.data) : null), [read.data]);
  const [form, setForm] = useState<{ draft: Draft; over: Draft } | null>(null);
  // New saved settings replace an untouched draft; edits stay.
  if (saved && (!form || !same(form.over, saved))) {
    setForm(form && !same(form.draft, form.over) ? { draft: form.draft, over: saved } : { draft: saved, over: saved });
  }
  const [busy, setBusy] = useState(false);
  const dirty = !!form && !!saved && !same(form.draft, saved);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  if (read.loading && !read.data) {
    return (
      <Skeleton label="Loading" className="space-y-2">
        {[0, 1, 2].map((i) => <Bone key={i} className="h-16 w-full rounded-2xl" />)}
      </Skeleton>
    );
  }
  if (!read.data || !form) {
    return <EmptyState variant="error" title="Could not load its billing" description="Try again in a moment." onRetry={read.reload} framed />;
  }
  const draft = form.draft;
  const set = (patch: Partial<Draft>) => setForm((f) => (f ? { ...f, draft: { ...f.draft, ...patch } } : f));
  const multiplierBad = draft.billing_multiplier === '' || draft.billing_multiplier < 0.1 || draft.billing_multiplier > 10;
  const noProjects = draft.projects === 'selected' && draft.project_ids.length === 0;

  const save = async () => {
    if (multiplierBad) return;
    if (isDemoMode) {
      toast('info', DEMO_NOTICE);
      return;
    }
    setBusy(true);
    try {
      await workspaceApi(`/api/workspace/agents/${encodeURIComponent(agentId)}/billing`, {
        method: 'PUT',
        body: {
          may_bill: draft.may_bill,
          hourly_rate: draft.hourly_rate === '' ? null : draft.hourly_rate,
          billing_multiplier: draft.billing_multiplier,
          projects: draft.projects,
          project_ids: draft.projects === 'selected' ? draft.project_ids : [],
        },
      });
      invalidateTables(TABLES);
      read.reload();
      toast('success', 'Saved');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card
        title="Billing"
        icon={<Receipt />}
        description={`How ${agentName}'s time is billed to clients. Each copy of it keeps its own timer, so time worked in parallel is billed as worked. Changes apply to new time; logged time keeps its rate.`}
      >
        <div className="space-y-4">
          <Toggle
            checked={draft.may_bill}
            onChange={(may_bill) => set({ may_bill })}
            label="Bills time"
            description={draft.may_bill ? 'Its time on the projects below can go on invoices.' : 'Its time is still recorded, as internal work that never goes on an invoice.'}
          />
          {draft.may_bill && (
            <>
            <div className="grid max-w-md gap-4">
              <NumberInput
                label="Hourly rate"
                description="Empty: each project's own rate."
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
                label="Billing multiplier"
                description="Billed hours = worked hours × this, when its time is approved. 1.00 bills exactly the time worked."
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
              onChange={(projects) => set({ projects })}
              options={[
                { value: 'all', label: 'Every project it works on' },
                { value: 'selected', label: 'Only the projects I choose', description: 'Its time on other projects is internal.' },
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
                description={noProjects ? 'None chosen: all its time is internal.' : undefined}
              />
            )}
            </>
          )}
        </div>
      </Card>
      <SaveBar
        dirty={dirty}
        saving={busy}
        onDiscard={() => setForm({ draft: form.over, over: form.over })}
        onSave={() => void save()}
        disabled={multiplierBad}
        message={multiplierBad ? 'Set a billing multiplier between 0.1 and 10 to save' : 'Unsaved changes'}
      />
    </div>
  );
}
