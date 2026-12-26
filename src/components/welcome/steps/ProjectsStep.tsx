'use client';

import { useRef, useState } from 'react';
import { FolderKanban, Plus, X } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useDemo } from '@/lib/demo-context';
import { billingAmountError, newProjectBilling, type BillingStart } from '@/lib/project-form';
import { useBillingToday } from '@/lib/reads';
import { addMonthlyFee, ProjectBillingChoice } from '@/components/projects/billing/ProjectBillingChoice';
import { toast } from '@/components/ui/Toast';
import type { Project } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { StepFrame, type WizardStepProps } from '../StepFrame';

interface Row { key: number; name: string; billing: BillingStart; billingAmount: number | '' }
const blankRow = (key: number): Row => ({ key, name: '', billing: 'none', billingAmount: '' });

const PLACEHOLDERS = ['Website redesign', 'Acme Co', 'Internal operations'];

/**
 * Step 6: a few first projects (one per client or brand, say), each with a
 * name and, once named, how it bills. Created on Continue, through the same
 * store call as New project; dates, members and the rest come later.
 */
export function ProjectsStep({ onNext, onSkip, onBack }: WizardStepProps) {
  const { projects, addProject } = useApp();
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const today = useBillingToday();
  const canBill = hasPermission(access, 'billing.manage');
  const timeOn = isModuleEnabled(access, 'time');
  const nextKey = useRef(2);
  const [rows, setRows] = useState<Row[]>([blankRow(0), blankRow(1)]);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const live = projects.filter((project) => project.status !== 'archived');

  const submit = async () => {
    const existing = new Set(live.map((project) => project.name.trim().toLowerCase()));
    // One project per name, new names only.
    const wanted = rows.map((row) => ({ ...row, name: row.name.trim() }))
      .filter((row, index, all) => row.name && !existing.has(row.name.toLowerCase())
        && all.findIndex((other) => other.name === row.name) === index);
    if (wanted.length === 0) {
      onNext();
      return;
    }
    setTried(true);
    if (canBill && wanted.some((row) => billingAmountError(row.billing, row.billingAmount))) return;
    setBusy(true);
    setError(null);
    const made = await Promise.all(wanted.map((row) => addProject({
      name: row.name,
      description: '',
      color: '',
      status: 'active',
      start_date: null,
      due_date: null,
      hourly_tracking: canBill && row.billing === 'hourly',
      time_tracking_enabled: canBill && row.billing === 'hourly',
      ...(canBill ? newProjectBilling(row.billing, row.billingAmount) : {}),
      member_ids: teamMemberId ? [teamMemberId] : [],
    } as unknown as Omit<Project, 'id' | 'created_at' | 'updated_at'>)));
    const fees = await Promise.all(wanted.map((row, index) => (canBill && row.billing === 'fee' && made[index]
      ? addMonthlyFee(made[index].id, Number(row.billingAmount), '', today).then(() => null, () => row.name) : null)));
    setBusy(false);
    const withoutFee = fees.filter(Boolean);
    if (withoutFee.length) toast('error', `The monthly fee was not added to ${withoutFee.join(', ')}. Add it on the project's Billing tab.`);
    const failed = wanted.filter((_, index) => !made[index]);
    if (failed.length) {
      // The ones that saved now show above; only the rest stay to try again.
      setRows(failed.map((row, index) => ({ ...row, key: nextKey.current + index })));
      nextKey.current += failed.length;
      setError(`${failed.length === wanted.length ? 'Not created' : `${failed.length} not created`}. Check your connection and try again.`);
      return;
    }
    onNext();
  };

  return (
    <StepFrame
      title="Add your first projects"
      description="One per client, brand or piece of work. Name them and say how each bills. Tasks, people and dates come later."
      onSubmit={() => { void submit(); }}
      onBack={onBack}
      onSkip={onSkip}
      busy={busy}
      busyLabel="Creating"
      primaryLabel={rows.some((row) => row.name.trim()) ? 'Create and continue' : 'Continue'}
      error={error}
    >
      {live.length > 0 && (
        <div className="mb-8">
          <h2 className="text-xs font-medium text-zinc-400">Your projects</h2>
          <ul className="mt-3 flex flex-wrap gap-2">
            {live.slice(0, 12).map((project) => (
              <li key={project.id} className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.04] px-3 py-1 text-xs text-zinc-300">
                <FolderKanban size={12} className="text-zinc-400" aria-hidden="true" />
                {project.name}
              </li>
            ))}
            {live.length > 12 && <li className="px-2 py-1 text-xs text-zinc-400">and {live.length - 12} more</li>}
          </ul>
        </div>
      )}
      <ul className="space-y-3">
        {rows.map((row, index) => (
          <li key={row.key} className="space-y-3">
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <TextInput
                  label={index === 0 ? 'Project name' : undefined}
                  aria-label={index === 0 ? undefined : 'Project name'}
                  value={row.name}
                  onChange={(name) => setRows((current) => current.map((r) => (r.key === row.key ? { ...r, name } : r)))}
                  placeholder={PLACEHOLDERS[index % PLACEHOLDERS.length]}
                  autoComplete="off"
                  maxLength={120}
                  disabled={busy}
                />
              </div>
              {rows.length > 1 && (
                <Button type="button" variant="ghost" className="!px-2.5" aria-label="Remove" disabled={busy}
                  onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))}>
                  <X size={15} aria-hidden="true" />
                </Button>
              )}
            </div>
            {canBill && row.name.trim() && (
              <ProjectBillingChoice
                compact
                value={row.billing}
                amount={row.billingAmount}
                onChange={(patch) => setRows((current) => current.map((r) => (r.key === row.key ? { ...r, ...patch } : r)))}
                hoursAllowed={timeOn}
                feeAllowed={!isDemoMode && hasPermission(access, 'invoices.manage')}
                error={tried ? billingAmountError(row.billing, row.billingAmount) : undefined}
                disabled={busy}
              />
            )}
          </li>
        ))}
      </ul>
      <Button type="button" variant="ghost" size="sm" className="mt-3 -ml-2.5" disabled={busy}
        onClick={() => { const row = blankRow(nextKey.current++); setRows((current) => [...current, row]); }}
        icon={<Plus size={13} aria-hidden="true" />}>
        Add another
      </Button>
    </StepFrame>
  );
}
