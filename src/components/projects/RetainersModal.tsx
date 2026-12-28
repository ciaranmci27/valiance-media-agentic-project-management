'use client';

import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { invalidateTables, useRead, warmRead, type ReadState } from '@/lib/query-cache';
import { projectRetainersRead } from '@/lib/reads';
import { Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useUndoTrash } from './useUndoTrash';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { ModalAdvanced } from '@/components/ui/Modal';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { ShowMore } from '@/components/ui/ShowMore';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import {
  fetchRetainerDuePeriods,
  generateRetainerPeriod,
  removeProjectRetainer,
  removeRetainerAmount,
  saveProjectRetainer,
  scheduleRetainerAmount,
  setRetainerShares,
  type ProjectRetainerBundle,
} from '@/lib/supabase/queries';
import { ensureLineItems } from '@/lib/invoice-utils';
import { formatMoneyExact, moneyAffix } from '@/lib/format';
import { appLocale } from '@/lib/region';
import type {
  ProjectInvoice,
  ProjectRetainer,
  RetainerBillingTiming,
  RetainerDuePeriod,
  TeamMember,
} from '@/lib/types';

interface RetainersModalProps {
  projectId: string;
  invoices: ProjectInvoice[];
  team: TeamMember[];
  today: string;
  canManage: boolean;
  /** compensation.manage: splits are neither shown nor sent without it. */
  canManageSplits: boolean;
  /** Share the host's plain retainer result, including any failed read and its retry. */
  plainRead?: ReadState<ProjectRetainerBundle>;
  /** Called after any change, so a host can refresh what depends on retainers (the forecast). */
  onChanged?: () => void;
  /** Tells the host a fee is open in the form, and whether it holds unsaved edits. */
  onEditing?: (state: { open: boolean; dirty: boolean }) => void;
}

interface SplitRow {
  member_id: string;
  percent: number | '';
}

/** Billed months shown before the rest are asked for. */
const PERIODS = 2;
const EMPTY_BUNDLE: ProjectRetainerBundle = { retainers: [], amounts: [], periods: [], shares: [] };

const TIMING_OPTIONS: Array<{ value: RetainerBillingTiming; label: string; detail: string }> = [
  { value: 'advance', label: 'In advance', detail: 'Billed at the start of the month it covers' },
  { value: 'arrears', label: 'In arrears', detail: 'Billed after the month it covers' },
];

/** An exact amount in a retainer's (or invoice's) own currency; left out, the workspace's. */
function money(value: number, currency?: string | null): string {
  return formatMoneyExact(value, { currency });
}

/** A money input's symbol, on the side its locale puts it. */
function moneyAdornment(currency?: string | null): { prefix?: string; suffix?: string } {
  const affix = moneyAffix({ currency });
  return affix.position === 'prefix' ? { prefix: affix.symbol } : { suffix: affix.symbol };
}

function shortDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(appLocale(), {
    month: 'short', day: 'numeric', year: 'numeric',
  });
}

/** "Oct 2026"; the days when it is only part of a month. */
function periodLabel(start: string, end: string): string {
  const [year, month, day] = start.split('-').map(Number);
  const last = `${start.slice(0, 8)}${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;
  if (day === 1 && end === last) return new Date(year, month - 1, 1).toLocaleDateString(appLocale(), { month: 'short', year: 'numeric' });
  return `${shortDate(start)} to ${shortDate(end)}`;
}

function errorMessage(error: unknown, fallback: string): string {
  const message = (error as { message?: string } | null)?.message;
  return message && message.length < 140 ? message : fallback;
}

/** A project's regular fees (retainers), inside the Billing window. Each change here saves on its own. */
export default function RetainersModal({
  projectId,
  invoices,
  team,
  today,
  canManage,
  canManageSplits,
  plainRead,
  onChanged,
  onEditing,
}: RetainersModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const shared = !canManageSplits ? plainRead : undefined;
  const ownRead = useRead(!shared ? projectRetainersRead(projectId, canManageSplits) : null);
  const read = shared ?? ownRead;
  const bundle = read.data ?? EMPTY_BUNDLE;
  const [duePeriods, setDuePeriods] = useState<RetainerDuePeriod[] | null>(null);
  const [dueFailed, setDueFailed] = useState(false);
  const dueRequest = useRef<symbol | null>(null);
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'list' | 'form'>('list');
  const [editing, setEditing] = useState<ProjectRetainer | null>(null);
  const undoTrash = useUndoTrash();
  const [periodsShown, setPeriodsShown] = useState<Record<string, number>>({});

  // Form state
  const [name, setName] = useState('');
  const [amount, setAmount] = useState<number | ''>('');
  const [timing, setTiming] = useState<RetainerBillingTiming>('advance');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState('');
  const [leadDays, setLeadDays] = useState<number | ''>(1);
  const [splitRows, setSplitRows] = useState<SplitRow[]>([]);
  const [splitFrom, setSplitFrom] = useState(today);
  const [splitDirty, setSplitDirty] = useState(false);
  const [linkedLines, setLinkedLines] = useState<Set<string>>(new Set());
  const [newAmount, setNewAmount] = useState<number | ''>('');
  const [newAmountDate, setNewAmountDate] = useState(today);
  // The form as it opened, to tell unsaved edits from an untouched form.
  const [opened, setOpened] = useState('');
  const formKey = JSON.stringify([name, amount, timing, startDate, endDate, leadDays, splitRows, [...linkedLines], newAmount]);
  const formOpen = view === 'form';
  const formDirty = formOpen && opened !== '' && formKey !== opened;
  const reportEditing = useEffectEvent((open: boolean, dirty: boolean) => onEditing?.({ open, dirty }));
  useEffect(() => reportEditing(formOpen, formDirty), [formOpen, formDirty]);
  useEffect(() => () => reportEditing(false, false), []);

  const payableMembers = useMemo(
    () => team.filter((member) => member.role !== 'owner' && member.role !== 'agent'),
    [team],
  );
  const memberName = useCallback(
    (id: string) => team.find((member) => member.id === id)?.name ?? 'Former member',
    [team],
  );
  const invoiceById = useMemo(() => new Map(invoices.map((invoice) => [invoice.id, invoice])), [invoices]);

  // Only managers read due periods. A failed check must not hide the retainers themselves.
  const loadDue = useCallback(async () => {
    if (!canManage) return;
    const request = Symbol();
    dueRequest.current = request;
    setDueFailed(false);
    setDuePeriods(null);
    try {
      const periods = await fetchRetainerDuePeriods(supabase, projectId);
      if (request === dueRequest.current) setDuePeriods(periods);
    } catch {
      if (request === dueRequest.current) setDueFailed(true);
    }
  }, [canManage, projectId, supabase]);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => void loadDue(), 0);
    return () => {
      window.clearTimeout(timeoutId);
      dueRequest.current = null;
    };
  }, [loadDue]);

  const refresh = async () => {
    await Promise.all([
      warmRead(projectRetainersRead(projectId, canManageSplits), { force: true }),
      loadDue(),
    ]);
  };

  // Fixed and recurring lines no retainer has claimed: candidates for "already invoiced".
  const linkableLines = useMemo(() => {
    const result: Array<{ key: string; invoice: ProjectInvoice; lineId: string; label: string; amount: number }> = [];
    for (const invoice of invoices) {
      if (invoice.status === 'cancelled') continue;
      for (const line of ensureLineItems(invoice)) {
        if (line.item_type !== 'recurring' && line.item_type !== 'fixed') continue;
        if (line.retainer_id || !line.service_start_date || line.id.startsWith('legacy:')) continue;
        // A discount is not a month of service a retainer could claim.
        if ((Number(line.amount) || 0) <= 0) continue;
        result.push({
          key: `${invoice.id}:${line.id}`,
          invoice,
          lineId: line.id,
          label: line.description || 'Untitled line',
          amount: Number(line.amount) || 0,
        });
      }
    }
    return result;
  }, [invoices]);

  const currentAmount = useCallback(
    (retainerId: string) => {
      const history = bundle.amounts.filter((row) => row.retainer_id === retainerId);
      const active = [...history].reverse().find((row) => row.effective_date <= today);
      return (active ?? history[0])?.amount ?? 0;
    },
    [bundle.amounts, today],
  );

  const currentShares = useCallback(
    (retainerId: string) =>
      bundle.shares.filter(
        (share) =>
          share.retainer_id === retainerId &&
          share.effective_from <= today &&
          (!share.effective_to || share.effective_to >= today),
      ),
    [bundle.shares, today],
  );

  const openCreate = () => {
    setEditing(null);
    setName('');
    setAmount('');
    setTiming('advance');
    setStartDate(today);
    setEndDate('');
    setLeadDays(1);
    setSplitRows([]);
    setSplitFrom(today);
    setSplitDirty(false);
    setLinkedLines(new Set());
    setNewAmount('');
    setOpened(JSON.stringify(['', '', 'advance', today, '', 1, [], [], '']));
    setView('form');
  };

  const openEdit = (retainer: ProjectRetainer) => {
    setEditing(retainer);
    setName(retainer.name);
    setAmount(currentAmount(retainer.id));
    setTiming(retainer.billing_timing);
    setStartDate(retainer.start_date);
    setEndDate(retainer.end_date ?? '');
    setLeadDays(retainer.lead_days);
    // A split scheduled for later is what the owner means to edit, so prefer it.
    const upcoming = bundle.shares.filter(
      (share) => share.retainer_id === retainer.id && (!share.effective_to || share.effective_to >= today),
    );
    const latestFrom = upcoming.reduce((latest, share) => (share.effective_from > latest ? share.effective_from : latest), '');
    const splits = upcoming
      .filter((share) => share.effective_from === latestFrom)
      .map((share) => ({ member_id: share.member_id, percent: share.percent }));
    setSplitRows(splits);
    setSplitFrom(latestFrom > today ? latestFrom : today);
    setSplitDirty(false);
    setLinkedLines(new Set());
    setNewAmount('');
    setNewAmountDate(today);
    setOpened(JSON.stringify([retainer.name, currentAmount(retainer.id), retainer.billing_timing, retainer.start_date,
      retainer.end_date ?? '', retainer.lead_days, splits, [], '']));
    setView('form');
  };

  const splitTotal = splitRows.reduce((sum, row) => sum + (Number(row.percent) || 0), 0);
  const cleanSplit = splitRows
    .filter((row) => row.member_id && Number(row.percent) > 0)
    .map((row) => ({ member_id: row.member_id, percent: Number(row.percent) }));
  const splitValid =
    splitTotal <= 100 && new Set(cleanSplit.map((row) => row.member_id)).size === cleanSplit.length;

  const canSubmit =
    name.trim().length > 0 &&
    !!startDate &&
    (!endDate || endDate >= startDate) &&
    (editing ? true : amount !== '' && amount >= 0) &&
    splitValid &&
    !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    try {
      if (editing) {
        await saveProjectRetainer(supabase, editing.id, {
          name: name.trim(),
          billing_timing: timing,
          start_date: startDate,
          end_date: endDate || null,
          lead_days: leadDays === '' ? 1 : leadDays,
        });
        if (canManageSplits && splitDirty) {
          await setRetainerShares(supabase, editing.id, cleanSplit, splitFrom);
          // Shares are not in live sync: the finance figures netting them refresh now.
          invalidateTables(['project_retainer_shares']);
        }
        toast('success', 'Fee updated');
      } else {
        await saveProjectRetainer(supabase, null, {
          project_id: projectId,
          name: name.trim(),
          billing_timing: timing,
          start_date: startDate,
          end_date: endDate || null,
          lead_days: leadDays === '' ? 1 : leadDays,
          amount: Number(amount),
          ...(canManageSplits && cleanSplit.length > 0 ? { shares: cleanSplit } : {}),
          link_lines: linkableLines
            .filter((line) => linkedLines.has(line.key))
            .map((line) => ({ invoice_id: line.invoice.id, line_item_id: line.lineId })),
        });
        toast('success', 'Fee added');
      }
      setView('list');
      await refresh();
      onChanged?.();
    } catch (error) {
      toast('error', errorMessage(error, 'Could not save the fee'));
    } finally {
      setBusy(false);
    }
  };

  const togglePause = async (retainer: ProjectRetainer) => {
    setBusy(true);
    try {
      await saveProjectRetainer(supabase, retainer.id, {
        status: retainer.status === 'active' ? 'paused' : 'active',
      });
      toast('success', retainer.status === 'active' ? 'Fee paused' : 'Fee resumed');
      await refresh();
      onChanged?.();
    } catch (error) {
      toast('error', errorMessage(error, 'Could not update the fee'));
    } finally {
      setBusy(false);
    }
  };

  // Acts at once with Undo (DESIGN.md Rule 6); invoices already made stay as they are.
  const trashRetainer = async (retainer: ProjectRetainer) => {
    setBusy(true);
    try {
      await removeProjectRetainer(supabase, retainer.id);
      undoTrash('project_retainers', retainer.id, {
        message: `${retainer.name} moved to Trash. Invoices already made stay as they are`,
        onRestored: () => { void refresh(); onChanged?.(); },
      });
      await refresh();
      onChanged?.();
    } catch (error) {
      toast('error', errorMessage(error, 'Could not delete the fee'));
    } finally {
      setBusy(false);
    }
  };

  const generateNow = async (retainerId: string, periodStart: string) => {
    setBusy(true);
    try {
      const invoice = await generateRetainerPeriod(supabase, retainerId, periodStart);
      toast('success', `Draft ${invoice.invoice_number} created`);
      await refresh();
      onChanged?.();
    } catch (error) {
      toast('error', errorMessage(error, 'Failed to create the draft'));
    } finally {
      setBusy(false);
    }
  };

  const scheduleAmount = async () => {
    if (!editing || newAmount === '' || newAmount < 0 || !newAmountDate) return;
    setBusy(true);
    try {
      await scheduleRetainerAmount(supabase, editing.id, newAmount, newAmountDate);
      toast('success', 'Amount scheduled');
      setNewAmount('');
      await refresh();
      onChanged?.();
    } catch (error) {
      toast('error', errorMessage(error, 'Failed to schedule amount'));
    } finally {
      setBusy(false);
    }
  };

  const deleteAmount = async (amountId: string) => {
    setBusy(true);
    try {
      await removeRetainerAmount(supabase, amountId);
      await refresh();
      onChanged?.();
    } catch (error) {
      toast('error', errorMessage(error, 'Failed to remove amount'));
    } finally {
      setBusy(false);
    }
  };

  const updateSplitRow = (index: number, patch: Partial<SplitRow>) => {
    setSplitDirty(true);
    setSplitRows((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const renderPeriods = (retainer: ProjectRetainer) => {
    const handled = bundle.periods.filter((period) => period.retainer_id === retainer.id);
    const due = canManage ? duePeriods?.filter(period => period.retainer_id === retainer.id && !period.skipped) ?? [] : [];
    if (handled.length === 0 && due.length === 0) return null;
    // What still needs an answer first, then the latest months; the rest on request.
    const waiting = handled.filter((period) => period.status === 'skipped' || !period.invoice_id || !invoiceById.has(period.invoice_id));
    const billed = handled.filter((period) => !waiting.includes(period)).reverse();
    const shown = periodsShown[retainer.id] ?? PERIODS;
    return (
      <>
      <ul className="mt-2 rounded-lg bg-white/[0.02] px-3 py-1">
        {due.map((period) => (
          <li key={`due:${period.period_start}`} className="flex items-center justify-between gap-3 py-1.5">
            <p className="flex min-w-0 flex-wrap gap-x-2 text-xs text-zinc-400">
              <span className="font-medium text-zinc-200">{periodLabel(period.period_start, period.period_end)}</span>
              <span>{money(period.amount, retainer.currency)}{period.prorated ? ', prorated' : ''}</span>
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <Badge variant="warning">Due</Badge>
              {canManage ? (
                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void generateNow(retainer.id, period.period_start)}>
                  Generate now
                </Button>
              ) : null}
            </div>
          </li>
        ))}
        {[...waiting, ...billed.slice(0, shown)].map((period) => {
          const invoice = period.invoice_id ? invoiceById.get(period.invoice_id) : undefined;
          const skipped = period.status === 'skipped' || !invoice;
          return (
            <li key={period.id} className="flex items-center justify-between gap-3 py-1.5">
              <p className="flex min-w-0 flex-wrap gap-x-2 text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">{periodLabel(period.period_start, period.period_end)}</span>
                {invoice?.invoice_number}
              </p>
              {skipped ? (
                <div className="flex shrink-0 items-center gap-2">
                  <Badge variant="default">Skipped</Badge>
                  {canManage ? (
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void generateNow(retainer.id, period.period_start)}>
                      Generate now
                    </Button>
                  ) : null}
                </div>
              ) : (
                <Badge variant={invoice.status === 'paid' ? 'success' : invoice.status === 'draft' ? 'warning' : 'info'}>
                  {invoice.status === 'paid' ? 'Paid' : invoice.status === 'draft' ? 'Drafted' : 'Sent'}
                </Badge>
              )}
            </li>
          );
        })}
      </ul>
      <ShowMore shown={Math.min(shown, billed.length)} total={billed.length} step={12} noun="months"
        onMore={() => setPeriodsShown((current) => ({ ...current, [retainer.id]: shown + 12 }))} />
      </>
    );
  };

  const addFee = canManage ? (
    <Button size="sm" variant="secondary" onClick={openCreate} icon={<Plus size={14} />}>
      Add a fee
    </Button>
  ) : null;

  const renderList = () => (
    <div>
      {read.failed || read.refreshFailed ? (
        <EmptyState compact variant="error" title={read.failed ? 'Could not load regular fees' : 'Could not refresh regular fees'}
          description={bundle.retainers.length ? 'Showing the last answer.' : undefined}
          onRetry={read.reload} />
      ) : read.loading || (read.revalidating && !bundle.retainers.length) ? (
        <SkeletonRows label="Loading regular fees" action={canManage} />
      ) : bundle.retainers.length === 0 ? (
        <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
          <p className="text-sm text-zinc-400">No regular fees yet.</p>
          {addFee}
        </div>
      ) : null}
      {canManage && dueFailed && bundle.retainers.length > 0 && (
        <EmptyState compact variant="error" title="Could not check billing periods" onRetry={loadDue} />
      )}
      {bundle.retainers.length > 0 && (
        <>
          <ul className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
            {bundle.retainers.map((retainer) => {
              const shares = currentShares(retainer.id);
              const ended = !!retainer.end_date && retainer.end_date < today;
              const active = retainer.status === 'active';
              return (
                <li key={retainer.id} className="py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="min-w-0 break-words text-sm font-medium text-white">{retainer.name}</h4>
                        {ended ? <Badge variant="default">Ended</Badge>
                          : active ? <Badge variant="success">Active</Badge>
                          : <Badge variant="warning">Paused</Badge>}
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">
                        {money(currentAmount(retainer.id), retainer.currency)} per month, billed {retainer.billing_timing === 'advance' ? 'in advance' : 'in arrears'}.
                        {' '}Started {shortDate(retainer.start_date)}{retainer.end_date ? `, ends ${shortDate(retainer.end_date)}` : ''}.
                      </p>
                      {canManageSplits && shares.length > 0 ? (
                        <p className="mt-1 text-xs text-zinc-400">
                          Split: {shares.map((share) => `${memberName(share.member_id)} ${share.percent}%`).join(', ')}
                        </p>
                      ) : null}
                    </div>
                    {canManage ? (
                      <div className="flex flex-shrink-0 items-center gap-1.5">
                        {!ended && !active ? (
                          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void togglePause(retainer)} icon={<Play size={13} />}>
                            Resume
                          </Button>
                        ) : (
                          <Button size="sm" variant="secondary" onClick={() => openEdit(retainer)} icon={<Pencil size={13} />}>
                            Edit
                          </Button>
                        )}
                        <RowActionsMenu
                          label={`Actions for ${retainer.name}`}
                          actions={[
                            ...(!ended && !active ? [{ label: 'Edit', icon: <Pencil size={14} />, onClick: () => openEdit(retainer) }] : []),
                            ...(!ended && active ? [{ label: 'Pause', icon: <Pause size={14} />, onClick: () => void togglePause(retainer), disabled: busy }] : []),
                            { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', onClick: () => void trashRetainer(retainer), disabled: busy },
                          ]}
                        />
                      </div>
                    ) : null}
                  </div>
                  {renderPeriods(retainer)}
                </li>
              );
            })}
          </ul>
          {addFee && <div className="mt-3">{addFee}</div>}
        </>
      )}
    </div>
  );

  const renderForm = () => {
    const history = editing ? bundle.amounts.filter((row) => row.retainer_id === editing.id) : [];
    return (
      <div className="space-y-5">
        <div className={`grid grid-cols-1 gap-4 ${editing ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
          <TextInput
            label="Name"
            value={name}
            onChange={setName}
            placeholder="Monthly marketing"
            description="Printed as the invoice line."
            className="sm:col-span-full"
          />
          {editing ? null : (
            <NumberInput label="Monthly amount" value={amount} onChange={setAmount} min={0} step={50} {...moneyAdornment()} />
          )}
          <Select
            label="Billing"
            value={timing}
            onChange={(value) => setTiming(value as RetainerBillingTiming)}
            options={TIMING_OPTIONS}
          />
          <DateInput label="Start date" value={startDate} onChange={setStartDate} />
          <DateInput label="End date (optional)" value={endDate} onChange={setEndDate} />
        </div>
        <p className="text-xs text-zinc-400">
          Billed by calendar month. A partial first or last month is prorated by days.
        </p>

        {canManageSplits ? (
          <fieldset className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-4">
            <legend className="px-1 text-[11px] font-semibold text-zinc-400">Revenue split</legend>
            <p className="text-xs text-zinc-400">
              Earned when the client pays. Only people who manage compensation see this.
            </p>
            <div className="mt-3 space-y-2">
              {splitRows.map((row, index) => (
                <div key={index} className="flex items-end gap-2">
                  <Select
                    label={index === 0 ? 'Member' : undefined}
                    ariaLabel="Member"
                    value={row.member_id}
                    onChange={(value) => updateSplitRow(index, { member_id: value })}
                    options={payableMembers.map((member) => ({ value: member.id, label: member.name }))}
                    placeholder="Choose a member"
                    className="flex-1"
                  />
                  <NumberInput
                    label={index === 0 ? 'Percent' : undefined}
                    aria-label="Percent"
                    value={row.percent}
                    onChange={(value) => updateSplitRow(index, { percent: value })}
                    min={0}
                    max={100}
                    suffix="%"
                    className="w-28"
                  />
                  <button
                    type="button"
                    onClick={() => { setSplitDirty(true); setSplitRows((rows) => rows.filter((_, i) => i !== index)); }}
                    className="mb-1 rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-red-500/15 hover:text-red-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
                    aria-label="Remove split"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
              <Button
                variant="secondary"
                disabled={payableMembers.length === 0}
                onClick={() => { setSplitDirty(true); setSplitRows((rows) => [...rows, { member_id: '', percent: 50 }]); }}
                icon={<Plus size={14} />}
              >
                Add member
              </Button>
              {editing && splitDirty ? (
                <DateInput label="Applies from" value={splitFrom} onChange={setSplitFrom} />
              ) : null}
            </div>
            {!splitValid ? (
              <p role="alert" className="mt-2 text-xs text-red-400">
                Splits cannot total more than 100 percent or repeat a member.
              </p>
            ) : splitRows.length > 0 ? (
              <p className="mt-2 text-xs text-zinc-400">You keep {Math.max(0, 100 - splitTotal)}%.</p>
            ) : null}
            {editing && splitDirty ? (
              <p className="mt-2 text-xs text-zinc-400">
                Lines already on an invoice keep the split they were drafted with.
              </p>
            ) : null}
          </fieldset>
        ) : null}

        {!editing && linkableLines.length > 0 ? (
          <fieldset className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-4">
            <legend className="px-1 text-[11px] font-semibold text-zinc-400">Already invoiced</legend>
            <p className="text-xs text-zinc-400">
              Tick any line you already billed for this fee. Its month counts as billed, and a paid line earns the split right away.
            </p>
            <div className="mt-3 space-y-2">
              {linkableLines.map((line) => (
                <Checkbox
                  key={line.key}
                  checked={linkedLines.has(line.key)}
                  onChange={(checked) =>
                    setLinkedLines((current) => {
                      const next = new Set(current);
                      if (checked) next.add(line.key); else next.delete(line.key);
                      return next;
                    })
                  }
                  label={`${line.invoice.invoice_number}: ${line.label}`}
                  description={`${money(line.amount, line.invoice.currency)}, ${line.invoice.status}`}
                />
              ))}
            </div>
          </fieldset>
        ) : null}

        <div>
          <ModalAdvanced>
              <NumberInput
                label="Draft lead time"
                value={leadDays}
                onChange={setLeadDays}
                min={0}
                max={28}
                suffix="days"
                description="Before the bill date."
                className="sm:w-56"
              />
              {editing ? (
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-4">
                  <p className="text-[11px] font-semibold text-zinc-400">Amount history</p>
                  <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
                    <DateInput label="Effective date" value={newAmountDate} onChange={setNewAmountDate} className="flex-1" />
                    <NumberInput label="Monthly amount" value={newAmount} onChange={setNewAmount} min={0} step={50} {...moneyAdornment(editing?.currency)} className="flex-1" />
                    <Button onClick={() => void scheduleAmount()} disabled={busy || newAmount === ''} icon={<Plus size={14} />}>
                      Schedule
                    </Button>
                  </div>
                  <ul className="mt-3 divide-y divide-white/[0.08] rounded-lg border border-white/[0.08] bg-surface-raised">
                    {[...history].reverse().map((row) => (
                      <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                        <div>
                          <p className="text-sm font-semibold text-white">{money(row.amount, editing?.currency)}</p>
                          <p className="text-xs text-zinc-400">
                            {row.effective_date > today ? 'Starts' : 'Effective'} {shortDate(row.effective_date)}
                          </p>
                        </div>
                        {row.effective_date > today && history.length > 1 ? (
                          <button
                            type="button"
                            onClick={() => void deleteAmount(row.id)}
                            className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-red-500/15 hover:text-red-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400"
                            aria-label={`Remove amount effective ${shortDate(row.effective_date)}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
          </ModalAdvanced>
        </div>

        <div className="flex justify-end gap-2 border-t border-white/[0.08] pt-4">
          <Button variant="secondary" onClick={() => setView('list')}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={!canSubmit}>
            {editing ? 'Save fee' : 'Add fee'}
          </Button>
        </div>
      </div>
    );
  };

  return canManage && formOpen ? (
    <div className="border-t border-white/[0.06] pt-4">
      <h4 className="mb-3 text-sm font-semibold text-white">{editing ? 'Edit fee' : 'New fee'}</h4>
      {renderForm()}
    </div>
  ) : renderList();
}
