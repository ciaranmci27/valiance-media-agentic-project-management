'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { toLocalDateKey } from '@/lib/date-utils';
import { unbilledHours } from '@/lib/invoice-summary';
import {
  buildPartialUnpaidHoursLineItem,
  buildPartialUnpaidHoursLineItemByAmount,
  formatUnpaidHoursDescription,
  type UnpaidHoursLineItemDraft,
} from '@/lib/invoice-utils';
import type { Project, ProjectInvoice, TimeEntry } from '@/lib/types';
import { fmtTrackedDate, invoiceHours, invoiceMoney, typedHours } from './format';

/** The draft without the sessions someone took out; nothing replaces them. */
function withoutSessions(
  draft: UnpaidHoursLineItemDraft | null,
  excluded: ReadonlySet<string>,
  entryById: ReadonlyMap<string, { start_time: string; end_time: string | null }>,
): UnpaidHoursLineItemDraft | null {
  if (!draft || excluded.size === 0) return draft;
  const allocations = draft.allocations.filter((allocation) => !excluded.has(allocation.time_entry_id));
  const entries = allocations
    .flatMap((allocation) => entryById.get(allocation.time_entry_id) ?? [])
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
  if (entries.length === 0) return null;
  const hours = allocations.reduce((sum, allocation) => sum + allocation.allocated_hours, 0);
  const amount = allocations.reduce((sum, allocation) => sum + allocation.allocated_amount, 0);
  const startDate = entries[0].start_time;
  const endDate = entries[entries.length - 1].end_time ?? entries[entries.length - 1].start_time;
  return {
    allocations,
    hours,
    amount: Math.round(amount * 100) / 100,
    startDate,
    endDate,
    description: formatUnpaidHoursDescription(hours, startDate, endDate),
  };
}

function Segments<K extends string>({ label, value, options, onChange }: {
  label: string;
  value: K;
  options: { key: K; label: string }[];
  onChange: (key: K) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs font-medium text-zinc-300">{label}</span>
      <div className="seg-track seg-sm" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.key}
            type="button"
            onClick={() => onChange(option.key)}
            aria-pressed={value === option.key}
            className={`seg-item ${value === option.key ? 'is-active' : ''}`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Picks the tracked hours an invoice bills: all of them, a period, or up to
 * an amount or a number of hours. The oldest hours go first, and what it
 * shows is exactly the sessions the line will carry.
 */
export function TrackedTimePicker({ project, invoices, timeEntries, editingId, timezone, currency, prefix, suffix, start, onAdd, onClose }: {
  project: Project | undefined;
  /** Every invoice of the project, whatever its currency. */
  invoices: ProjectInvoice[];
  timeEntries: TimeEntry[];
  editingId: string | null;
  timezone: string;
  currency: string;
  prefix?: string;
  suffix?: string;
  /** Review a line already on the invoice: opens on its figures with the sessions listed. */
  start?: { amount: number; hours: number };
  onAdd: (draft: UnpaidHoursLineItemDraft) => void;
  onClose: () => void;
}) {
  const [period, setPeriod] = useState<'all' | 'custom'>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [mode, setMode] = useState<'amount' | 'hours'>('amount');
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const [listed, setListed] = useState(Boolean(start));

  const unbilled = (range: { from: string; to: string } | null) =>
    unbilledHours(project, invoices, timeEntries, { editingId, timezone, from: range?.from, to: range?.to });
  const all = useMemo(
    () => unbilledHours(project, invoices, timeEntries, { editingId, timezone }),
    [project, invoices, timeEntries, editingId, timezone],
  );
  const validPeriod = period === 'all' || Boolean(from && to && from <= to);
  const inPeriod = useMemo(
    () => period === 'all' || !validPeriod ? all : unbilledHours(project, invoices, timeEntries, { editingId, timezone, from, to }),
    [period, validPeriod, all, project, invoices, timeEntries, editingId, timezone, from, to],
  );
  const available = validPeriod ? inPeriod.draft : null;
  const { finalizedHourEntries: entries, paidPool, hourlyRate, held } = all;
  const eligible = validPeriod ? inPeriod.eligibleEntryIds : new Set<string>();
  const entryById = useMemo(() => new Map(entries.map((entry) => [entry.id, entry] as const)), [entries]);

  const [amount, setAmount] = useState(() => String(start?.amount ?? all.draft?.amount ?? ''));
  const [hours, setHours] = useState(() => typedHours(start?.hours ?? all.draft?.hours ?? 0));
  const byAmount = (value: number) => buildPartialUnpaidHoursLineItemByAmount(entries, paidPool, hourlyRate, value, eligible, held);
  const byHours = (value: number) => buildPartialUnpaidHoursLineItem(entries, paidPool, hourlyRate, value, eligible, held);
  const typedAmount = parseFloat(amount);
  const typedHourCount = parseFloat(hours);
  const base = mode === 'amount' ? (typedAmount > 0 ? byAmount(typedAmount) : null) : (typedHourCount > 0 ? byHours(typedHourCount) : null);
  const selected = withoutSessions(base, excluded, entryById);
  const tooMuch = mode === 'amount'
    ? typedAmount > (available?.amount ?? 0) + 0.005
    : typedHourCount > (available?.hours ?? 0) + 0.000001;

  /** Starts over on everything there is to bill in the period. */
  const fill = (draft: UnpaidHoursLineItemDraft | null) => {
    setExcluded(new Set());
    setAmount(draft ? String(draft.amount) : '');
    setHours(draft ? typedHours(draft.hours) : '');
  };
  const choosePeriod = (next: 'all' | 'custom') => {
    setPeriod(next);
    if (next === 'custom' && all.draft) {
      setFrom(toLocalDateKey(all.draft.startDate, timezone));
      setTo(toLocalDateKey(all.draft.endDate, timezone));
    }
    fill(all.draft);
  };
  const changeDates = (range: { from: string; to: string }) => {
    setFrom(range.from);
    setTo(range.to);
    fill(range.from && range.to && range.from <= range.to ? unbilled(range).draft : null);
  };
  const typeAmount = (raw: string) => {
    setAmount(raw);
    const draft = parseFloat(raw) > 0 ? byAmount(parseFloat(raw)) : null;
    if (draft) setHours(typedHours(draft.hours));
  };
  const typeHours = (raw: string) => {
    setHours(raw);
    const draft = parseFloat(raw) > 0 ? byHours(parseFloat(raw)) : null;
    if (draft) setAmount(String(draft.amount));
  };
  const chooseMode = (next: 'amount' | 'hours') => {
    const current = selected ?? available;
    if (current) {
      setAmount(String(current.amount));
      setHours(typedHours(current.hours));
    }
    setMode(next);
  };

  const chosenIds = new Set(selected?.allocations.map((allocation) => allocation.time_entry_id));
  const onOther = [...new Set(invoices
    .filter((invoice) => invoice.id !== editingId && invoice.status !== 'cancelled' && invoice.status !== 'paid')
    .filter((invoice) => (invoice.time_allocations ?? []).some((allocation) => chosenIds.has(allocation.time_entry_id)))
    .map((invoice) => invoice.invoice_number))];
  const last = selected?.allocations.at(-1);
  const lastEntry = last && entryById.get(last.time_entry_id);
  const lastIsPart = Boolean(last && lastEntry && (last.start_offset_hours > 0.000001
    || last.start_offset_hours + last.allocated_hours < lastEntry.hours - 0.000001));

  return (
    <div className="mt-2 rounded-lg border border-white/[0.08] bg-white/[0.02]" role="group" aria-label="Add tracked time">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-white/[0.06] px-4 py-3">
        <div>
          <p className="text-sm font-semibold text-white">Tracked time</p>
          <p className="mt-0.5 text-xs text-zinc-400">The oldest hours not invoiced yet go first.</p>
        </div>
        <p className="text-xs tabular-nums text-zinc-400">
          {invoiceMoney(available?.amount ?? 0, currency)}, {invoiceHours(available?.hours ?? 0)} h available
        </p>
      </div>
      <div className="space-y-4 p-4">
        <Segments label="Time period" value={period} onChange={choosePeriod} options={[{ key: 'all', label: 'All of it' }, { key: 'custom', label: 'Custom dates' }]} />
        {period === 'custom' && (
          <div className="grid grid-cols-2 gap-3">
            <DateInput label="From" value={from} onChange={(value) => changeDates({ from: value, to })} />
            <DateInput label="Through" value={to} onChange={(value) => changeDates({ from, to: value })} />
          </div>
        )}
        {!validPeriod && <p className="text-xs text-red-300" role="alert">Choose a start date and a later end date.</p>}
        {validPeriod && !available && <p className="text-xs text-zinc-400" role="status">No hours left to invoice in this period.</p>}
        <Segments label="Invoice by" value={mode} onChange={chooseMode} options={[{ key: 'amount', label: 'Amount' }, { key: 'hours', label: 'Hours' }]} />
        <div className="grid grid-cols-2 gap-3">
          <TextInput
            label="Amount" prefix={prefix} suffix={suffix} value={amount} onChange={typeAmount} readOnly={mode !== 'amount'}
            description={mode === 'hours' ? 'Calculated' : undefined} placeholder="0.00" name="tracked-time-amount" autoComplete="off" inputMode="decimal"
          />
          <TextInput
            label="Hours" value={hours} onChange={typeHours} readOnly={mode !== 'hours'}
            description={mode === 'amount' ? 'Calculated' : undefined} placeholder="0" name="tracked-time-hours" autoComplete="off" inputMode="decimal"
          />
        </div>
        {tooMuch && <p className="text-xs text-red-300" role="alert">That is more than the time left to invoice.</p>}

        {base && (
          <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]" aria-live="polite">
            <div className="flex items-start justify-between gap-3 px-3 py-2.5">
              {selected ? (
                <p className="text-xs text-zinc-400">
                  <span className="block text-sm font-medium text-white">
                    {invoiceHours(selected.hours)} h, {selected.allocations.length} {selected.allocations.length === 1 ? 'session' : 'sessions'}
                  </span>
                  {fmtTrackedDate(selected.startDate)} – {fmtTrackedDate(selected.endDate)}
                </p>
              ) : <p className="text-sm font-medium text-white">No sessions selected</p>}
              <p className="text-sm font-semibold tabular-nums text-white">{invoiceMoney(selected?.amount ?? 0, currency)}</p>
            </div>
            {excluded.size > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs text-zinc-300">
                <p>{excluded.size} {excluded.size === 1 ? 'session' : 'sessions'} taken out. Nothing replaces {excluded.size === 1 ? 'it' : 'them'}.</p>
                <Button type="button" variant="ghost" size="sm" onClick={() => setExcluded(new Set())}>Put back</Button>
              </div>
            )}
            {lastIsPart && last && lastEntry && (
              <p className="px-3 py-2 text-xs text-zinc-300">
                Takes {invoiceHours(last.allocated_hours)} h of the last session, which is {invoiceHours(lastEntry.hours)} h long.
              </p>
            )}
            {onOther.length > 0 && (
              <p className="flex gap-2 px-3 py-2 text-xs text-amber-300">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                Part of a selected session is already on {onOther.join(', ')}. This adds the rest of it.
              </p>
            )}
            {selected && (
              <button
                type="button"
                onClick={() => setListed((open) => !open)}
                aria-expanded={listed}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-zinc-300 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
              >
                Sessions
                <ChevronDown size={13} className={`transition-transform motion-reduce:transition-none ${listed ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
            )}
            {listed && selected && (
              <ul className="max-h-64 divide-y divide-white/[0.06] overflow-y-auto overscroll-contain">
                {selected.allocations.map((allocation) => {
                  const entry = entryById.get(allocation.time_entry_id);
                  return (
                    <li key={`${allocation.time_entry_id}:${allocation.start_offset_hours}`} className="flex items-start gap-3 px-3 py-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-zinc-100">{entry ? fmtTrackedDate(entry.start_time) : 'Tracked session'}</p>
                        <p className="mt-0.5 line-clamp-2 text-zinc-400 wrap-anywhere">{entry?.description || 'No description'}</p>
                      </div>
                      <span className="whitespace-nowrap tabular-nums text-zinc-300">{invoiceHours(allocation.allocated_hours)} h</span>
                      <span className="whitespace-nowrap font-medium tabular-nums text-white">{invoiceMoney(allocation.allocated_amount, currency)}</span>
                      <Tooltip content="Take out">
                        <button
                          type="button"
                          onClick={() => setExcluded((current) => new Set(current).add(allocation.time_entry_id))}
                          aria-label={`Take ${entry?.description || 'this session'} out of the invoice`}
                          className="-my-1 rounded p-1.5 text-zinc-400 transition-colors hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                        >
                          <X size={13} aria-hidden="true" />
                        </button>
                      </Tooltip>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="button" size="sm" disabled={!selected || tooMuch} icon={<Plus size={12} aria-hidden="true" />} onClick={() => selected && onAdd(selected)}>
            Add to invoice
          </Button>
        </div>
      </div>
    </div>
  );
}
