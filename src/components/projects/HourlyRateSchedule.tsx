'use client';

import { useEffect, useEffectEvent, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { toast } from '@/components/ui/Toast';
import { moneyAffix } from '@/lib/format';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { projectRatesRead } from '@/lib/reads';
import { appLocale } from '@/lib/region';
import { useMoney } from '@/lib/region/context';
import { moveToTrash, TrashError } from '@/lib/supabase/trash';
import { ActionError, sendJson } from '@/lib/send-json';

interface HourlyRateScheduleProps {
  projectId: string;
  fallbackRate: number;
  today: string;
  timezone?: string;
  isDemoMode: boolean;
  disabled?: boolean;
  onCurrentRateChange: (rate: number) => void;
}

/** Schedules a client rate from a moment, through the app's audited route. */
export function scheduleClientRate(projectId: string, rate: number, effectiveAt: string) {
  return sendJson(`/api/workspace/projects/${projectId}/hourly-rates`, { hourly_rate: rate, effective_at: effectiveAt });
}

export function localMidnightIso(dateKey: string, timezone?: string): string {
  const [year, month, day] = dateKey.split('-').map(Number);
  if (timezone) {
    const guess = new Date(Date.UTC(year, month - 1, day));
    // en-US parts are parsed back into an offset, not shown.
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false,
    }).formatToParts(guess);
    const get = (type: Intl.DateTimeFormatPartTypes) => {
      const value = parts.find(part => part.type === type)?.value ?? '00';
      return value === '24' ? '00' : value;
    };
    const displayedAsUtc = Date.parse(
      `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}Z`,
    );
    return new Date(guess.getTime() - (displayedAsUtc - guess.getTime())).toISOString();
  }
  return new Date(year, month - 1, day, 0, 0, 0, 0).toISOString();
}

export function displayDate(iso: string, timezone?: string): string {
  return new Date(iso).toLocaleDateString(appLocale(), {
    month: 'short', day: 'numeric', year: 'numeric',
    ...(timezone ? { timeZone: timezone } : {}),
  });
}

/** What the client pays per hour, by date. Each change here saves on its own. */
export function HourlyRateSchedule({ projectId, fallbackRate, today, timezone, isDemoMode, disabled = false, onCurrentRateChange }: HourlyRateScheduleProps) {
  const money = useMoney();
  const affix = moneyAffix({ currency: money.currency, locale: money.locale });
  const read = useRead(isDemoMode ? null : projectRatesRead(projectId));
  const rates = read.data;
  const [effectiveDate, setEffectiveDate] = useState(today);
  const [rate, setRate] = useState<number | ''>('');
  const [saving, setSaving] = useState(false);
  const [renderedAt] = useState(() => Date.now());

  // The project row keeps a copy of the rate in force: bring it up to date once a scheduled one has started.
  const active = rates?.find((item) => new Date(item.effective_at).getTime() <= renderedAt);
  const activeRate = active && Number(active.hourly_rate);
  const syncRate = useEffectEvent((current: number) => { if (current !== fallbackRate) onCurrentRateChange(current); });
  useEffect(() => { if (activeRate !== undefined && !disabled) syncRate(activeRate); }, [activeRate, disabled]);

  const addRate = async () => {
    if (rate === '' || rate < 0 || !effectiveDate) return;
    if (isDemoMode) {
      toast('info', 'Rate changes cannot be scheduled in the demo');
      return;
    }
    setSaving(true);
    const effectiveAt = localMidnightIso(effectiveDate, timezone);
    try {
      await scheduleClientRate(projectId, rate, effectiveAt);
    } catch (error) {
      toast('error', error instanceof ActionError && error.status === 409 ? 'A rate already starts on that date' : 'Could not schedule the rate');
      return;
    } finally {
      setSaving(false);
    }
    if (new Date(effectiveAt).getTime() <= Date.now()) onCurrentRateChange(rate);
    toast('success', 'Client rate scheduled');
    setRate('');
    invalidateTables(['project_hourly_rates']);
  };

  const deleteRate = async (id: string) => {
    if ((rates?.length ?? 0) <= 1) {
      toast('error', 'Keep at least one rate in the schedule');
      return;
    }
    try {
      await moveToTrash(createClient(), 'project_hourly_rates', id);
    } catch (err) {
      toast('error', err instanceof TrashError && err.reason !== 'invalid' ? err.message : 'Could not remove the scheduled rate');
      return;
    }
    toast('success', 'Scheduled rate moved to Trash');
    invalidateTables(['project_hourly_rates']);
  };

  return (
    <div className="space-y-4">
      {!disabled && (
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <DateInput label="Starts on" value={effectiveDate} onChange={setEffectiveDate} />
          <NumberInput
            label="New client rate"
            value={rate}
            onChange={setRate}
            min={0}
            step={5}
            prefix={affix.position === 'prefix' ? affix.symbol : undefined}
            suffix={affix.position === 'suffix' ? `${affix.symbol}/hr` : '/hr'}
          />
          <Button variant="secondary" onClick={() => void addRate()} disabled={saving || rate === '' || !effectiveDate} icon={<Plus size={14} />}>
            Schedule
          </Button>
        </div>
      )}

      {read.failed ? (
        <EmptyState compact variant="error" title="Could not load the rate schedule" onRetry={read.reload} />
      ) : read.loading ? (
        <SkeletonRows label="Loading the rate schedule" rows={2} />
      ) : rates?.length ? (
        <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">
          {rates.map((item) => {
            const isFuture = new Date(item.effective_at).getTime() > renderedAt;
            return (
              <li key={item.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <p className="text-sm text-white">
                  <span className="font-medium tabular-nums">{money.exact(Number(item.hourly_rate))}/hr</span>
                  <span className="ml-2 text-xs text-zinc-400">{isFuture ? 'starts' : 'from'} {displayDate(item.effective_at, timezone)}</span>
                </p>
                {isFuture && !disabled && (
                  <IconButton size="sm" label={`Remove rate starting ${displayDate(item.effective_at, timezone)}`} icon={<Trash2 />} onClick={() => void deleteRate(item.id)} />
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-zinc-400">No changes scheduled.</p>
      )}
    </div>
  );
}
