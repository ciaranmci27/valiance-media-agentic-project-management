'use client';

import { useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { useDemo } from '@/lib/demo-context';
import { formatMoney, formatNumber, moneyAffix } from '@/lib/format';
import type { ProjectBasics } from '@/lib/project-form';
import { useRead } from '@/lib/query-cache';
import { budgetHistoryRead } from '@/lib/reads';
import { appLocale } from '@/lib/region';
import { useRegion } from '@/lib/region/context';
import { useApp } from '@/lib/store';

type BudgetType = ProjectBasics['budgetType'];

const OPTIONS = [{ value: '', label: 'No budget' }, { value: 'amount', label: 'Amount' }, { value: 'hours', label: 'Hours' }];

/** Digits and one point, with thousands grouped for reading. */
function grouped(value: string): string {
  const [whole, decimals] = value.split('.');
  const text = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decimals === undefined ? text : `${text}.${decimals}`;
}

function digits(value: string): string {
  const [whole, ...decimals] = value.replace(/[^0-9.]/g, '').split('.');
  return decimals.length ? `${whole}.${decimals.join('')}` : whole;
}

/** What a project may use up, in money or hours, side by side where there is room. An existing project adds its past budgets. */
export function BudgetFields({ type, value, onChange, chosen, projectId, error }: {
  type: BudgetType;
  value: string;
  onChange: (patch: { budgetType?: BudgetType; budgetValue?: string }) => void;
  /** A switch beside it already says there is one, so only its unit is left to pick. */
  chosen?: boolean;
  projectId?: string;
  error?: string;
}) {
  const region = useRegion();
  const affix = moneyAffix({ currency: region.currency, locale: region.locale });
  const unit = type === 'hours' ? { suffix: 'hrs' } : { [affix.position]: affix.symbol };
  return (
    <div className="@container space-y-3">
      <div className="grid grid-cols-1 items-start gap-4 @sm:grid-cols-2">
        <Select
          label={chosen ? 'Counted in' : 'Budget'}
          value={type}
          onChange={(next) => onChange({ budgetType: next as BudgetType })}
          options={chosen ? OPTIONS.slice(1) : OPTIONS}
        />
        {type && (
          <TextInput
            label={type === 'amount' ? 'Budget amount' : 'Budget hours'}
            inputMode="decimal"
            value={grouped(value)}
            onChange={(next) => onChange({ budgetValue: digits(next) })}
            placeholder={type === 'amount' ? '5,000' : '40'}
            error={error}
            {...unit}
          />
        )}
      </div>
      {projectId && <BudgetHistory projectId={projectId} />}
    </div>
  );
}

/** A budget counts only with both its unit and its number. */
function budgetText(type: 'hours' | 'amount' | null, value: number | null): string {
  if (type == null || value == null) return 'None';
  return type === 'amount' ? formatMoney(value) : `${formatNumber(value, { maximumFractionDigits: 2 })} hrs`;
}

function BudgetHistory({ projectId }: { projectId: string }) {
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const [open, setOpen] = useState(false);
  const history = useRead(isDemoMode ? null : budgetHistoryRead(projectId));
  const entries = history.data;

  if (history.failed || history.refreshFailed) {
    return (
      <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
        <span>Budget history unavailable</span>
        <Button size="sm" variant="secondary" aria-label="Retry budget history" onClick={history.reload}>Retry</Button>
      </div>
    );
  }
  if (!entries || entries.length < 2) return null;
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((shown) => !shown)}
        className="inline-flex items-center gap-1 rounded text-xs text-zinc-400 hover:text-zinc-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        aria-expanded={open}
      >
        <History size={12} aria-hidden="true" />
        {open ? 'Hide budget history' : 'View budget history'}
        <ChevronDown size={12} aria-hidden="true" className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="mt-2 rounded-lg bg-white/[0.03] overflow-hidden">
          <ul className="divide-y divide-white/[0.06]">
            {entries.map((entry) => (
              <li key={entry.id} className="px-3 py-2 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-zinc-300 truncate">
                    <span className="text-zinc-500">{budgetText(entry.old_type, entry.old_value)}</span>
                    <span className="mx-1.5 text-zinc-500" aria-hidden="true">→</span>
                    <span className="sr-only">to</span>
                    <span className="font-medium">{budgetText(entry.new_type, entry.new_value)}</span>
                  </span>
                  <span className="text-zinc-400 whitespace-nowrap tabular-nums">
                    {new Date(entry.created_at).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', year: 'numeric' })}
                  </span>
                </div>
                <p className="mt-0.5 text-zinc-500">
                  by {entry.changed_by ? team.find((member) => member.id === entry.changed_by)?.name ?? 'Unknown' : 'System'}
                </p>
              </li>
            ))}
          </ul>
          <p className="px-3 py-1.5 text-[11px] text-zinc-500 border-t border-white/[0.06]">
            {entries.length} change{entries.length === 1 ? '' : 's'} total
          </p>
        </div>
      )}
    </div>
  );
}
