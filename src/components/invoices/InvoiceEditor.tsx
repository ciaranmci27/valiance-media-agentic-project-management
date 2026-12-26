'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, File as FileIcon, ListChecks, Minus, Plus, Repeat, Tag, Upload, X } from 'lucide-react';
import { InvoiceLineSplit, type LineSplit } from '@/components/projects/InvoiceLineSplit';
import { isServiceLine, saveSplit, splitDraft, type PendingSplit } from '@/components/projects/invoice-split-save';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { ModalAdvanced } from '@/components/ui/Modal';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SaveBar } from '@/components/ui/SaveBar';
import { toast } from '@/components/ui/Toast';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { FileInput } from '@/components/ui/inputs/FileInput';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { hasPermission } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { invoiceInCurrency } from '@/lib/finance/summary';
import { moneyAffix } from '@/lib/format';
import { invoiceTaxAmount, invoiceTaxRate } from '@/lib/invoice-payments';
import { unbilledHours } from '@/lib/invoice-summary';
import {
  dominantInvoiceType, ensureLineItems, lineItemsTotal, newLineItemId, suggestServiceEnd, type UnpaidHoursLineItemDraft,
} from '@/lib/invoice-utils';
import { billsHourly, fixedPriceLeft } from '@/lib/project-billing';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { projectBillingPlanRead, useBillingToday } from '@/lib/reads';
import { useMoney } from '@/lib/region/context';
import { useApp } from '@/lib/store';
import { createClient } from '@/lib/supabase/client';
import { fetchInvoiceLineShares, fetchProjectInvoice, fetchRetainerDuePeriods, setInvoiceLineShares } from '@/lib/supabase/queries';
import { BUCKETS } from '@/lib/supabase/schema';
import { pmStorage } from '@/lib/supabase/storage';
import { profileTimeZone } from '@/lib/time-zone';
import {
  INVOICE_LINE_ITEM_TYPES, RECURRENCE_FREQUENCIES,
  type InvoiceLineItem, type InvoiceLineItemType, type InvoiceTimeEntryAllocation, type ProjectInvoice, type RecurrenceFrequency, type RetainerDuePeriod,
} from '@/lib/types';
import { fmtMonth, fmtTrackedDate, invoiceHours, invoiceMoney } from './format';
import { dueDateFor, duplicateLines, isOpenInvoice, sentStatus } from './invoice-rules';
import { TrackedTimePicker } from './TrackedTimePicker';

export type InvoiceEditorTarget =
  | { kind: 'new'; projectId: string }
  | { kind: 'edit' | 'duplicate'; projectId: string; invoice: ProjectInvoice };

const FORM_ID = 'invoice-form';
const TITLE_ID = 'invoice-panel-title';
const LINE_LABELS: Record<InvoiceLineItemType, string> = { hourly: 'Hours', fixed: 'Fixed', recurring: 'Recurring', reimbursement: 'Reimbursement' };
const capital = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

type NewStatus = 'draft' | 'sent' | 'paid';

interface Fields {
  number: string;
  date: string;
  dueDate: string;
  paidDate: string;
  /** A new invoice's; one that exists changes status from the list. */
  status: NewStatus;
  notes: string;
  lines: InvoiceLineItem[];
  allocations: InvoiceTimeEntryAllocation[];
  file: File | null;
  /** The attachment already saved, while it stays. */
  savedFile: string | null;
}

const isRealAllocation = (allocation: InvoiceTimeEntryAllocation) =>
  Number(allocation.allocated_hours) > 0 && Number(allocation.allocated_amount) > 0;
const isFilled = (line: InvoiceLineItem) => (Number(line.amount) || 0) !== 0 || line.description.trim().length > 0;
const inOrder = (lines: InvoiceLineItem[]) => lines.map((line, position) => ({ ...line, position }));
const snapshot = (fields: Fields) => JSON.stringify({ ...fields, file: fields.file?.name ?? null });

function blankLine(type: InvoiceLineItemType): InvoiceLineItem {
  return {
    id: newLineItemId(), position: 0, item_type: type, amount: 0, description: '',
    service_start_date: null, service_end_date: null, recurrence_frequency: type === 'recurring' ? 'monthly' : null,
  };
}

/** The next number after this project's own; the database's answer replaces it, since Trash keeps numbers too. */
function guessNumber(invoices: ProjectInvoice[]): string {
  const highest = invoices.reduce((max, invoice) => Math.max(max, Number(invoice.invoice_number.match(/(\d+)$/)?.[1] ?? 0)), 0);
  return `INV-${String(highest + 1).padStart(3, '0')}`;
}

/**
 * A new invoice, a copy, or editing one, in the side panel. It mounts fresh
 * on open, so a live refresh never wipes edits in progress; closing with
 * unsaved edits asks first.
 */
export function InvoiceEditor({ target, onClose }: { target: InvoiceEditorTarget; onClose: () => void }) {
  const { projectId } = target;
  const { addInvoice, updateInvoice, projectInvoices, timeEntries: everyEntry, getProject, team } = useApp();
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const today = useBillingToday();
  const money = useMoney();
  const timezone = profileTimeZone(team.find((member) => member.id === teamMemberId));
  const project = getProject(projectId);
  const hourly = billsHourly(project);
  const editing = target.kind === 'edit' ? target.invoice : null;
  const editingId = editing?.id ?? null;
  const client = useMemo(() => createClient(), []);
  // Splits are compensation: invoices.manage alone never sees or sends them.
  const canSplit = hasPermission(access, 'invoices.manage') && hasPermission(access, 'compensation.manage');

  const invoices = useMemo(() => projectInvoices.filter((invoice) => invoice.project_id === projectId), [projectInvoices, projectId]);
  const timeEntries = useMemo(() => everyEntry.filter((entry) => entry.project_id === projectId), [everyEntry, projectId]);

  const [copied] = useState(() => target.kind === 'duplicate' ? duplicateLines(target.invoice) : null);
  const [initial, setInitial] = useState<Fields>(() => {
    if (editing) {
      return {
        number: editing.invoice_number,
        date: editing.date,
        dueDate: editing.due_date || '',
        paidDate: editing.paid_date || '',
        status: 'draft',
        notes: editing.description || '',
        lines: inOrder(ensureLineItems(editing)),
        allocations: (editing.time_allocations ?? []).filter(isRealAllocation),
        file: null,
        savedFile: editing.file_url ? editing.file_name || 'Attached file' : null,
      };
    }
    return {
      number: guessNumber(invoices),
      date: today,
      dueDate: dueDateFor(today, 0),
      paidDate: '',
      status: 'draft',
      notes: target.kind === 'duplicate' ? target.invoice.description || '' : '',
      lines: copied?.lines.length ? copied.lines : [blankLine(hourly ? 'hourly' : 'fixed')],
      allocations: [],
      file: null,
      savedFile: null,
    };
  });
  const [fields, setFields] = useState(initial);
  // What is typed in an amount, so "" and "0." survive while the number behind it stays valid.
  const [amountText, setAmountText] = useState<Record<string, string>>({});
  const [picker, setPicker] = useState<{ start?: { amount: number; hours: number } } | null>(null);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // Recurring lines whose service dates still follow the invoice's own dates.
  const followsDates = useRef<Set<string>>(new Set());
  const set = (patch: Partial<Fields>) => setFields((current) => ({ ...current, ...patch }));
  const setLines = (change: (lines: InvoiceLineItem[]) => InvoiceLineItem[]) =>
    setFields((current) => ({ ...current, lines: inOrder(change(current.lines)) }));

  // ── Number and due date a new invoice starts with ──
  useEffect(() => {
    if (editingId || isDemoMode) return;
    let stale = false;
    void client.rpc('suggest_project_invoice_number', { p_project_id: projectId }).then(({ data }) => {
      if (stale || typeof data !== 'string') return;
      const guess = initial.number;
      setInitial((current) => ({ ...current, number: data }));
      setFields((current) => (current.number === guess ? { ...current, number: data } : current));
    });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the number this form opened with
  }, []);

  const terms = useRead(editingId ? null : projectBillingPlanRead(projectId, isDemoMode)).data?.payment_terms_days;
  const [dueTouched, setDueTouched] = useState(Boolean(editing));
  const [appliedTerms, setAppliedTerms] = useState(0);
  if (terms !== undefined && terms !== appliedTerms) {
    // The terms arrive after the form opens: they set the due date until someone picks one.
    setAppliedTerms(terms);
    setInitial((current) => ({ ...current, dueDate: dueDateFor(current.date, terms) }));
    if (!dueTouched) set({ dueDate: dueDateFor(fields.date, terms) });
  }
  const changeDates = (patch: { date?: string; dueDate?: string }) => {
    if (patch.dueDate !== undefined) setDueTouched(true);
    const date = patch.date ?? fields.date;
    const dueDate = patch.dueDate ?? (dueTouched ? fields.dueDate : dueDateFor(date, appliedTerms));
    const seed = dueDate || date;
    setFields((current) => ({
      ...current,
      date,
      dueDate,
      lines: current.lines.map((line) => seed && line.item_type === 'recurring' && followsDates.current.has(line.id)
        ? { ...line, service_start_date: seed, service_end_date: suggestServiceEnd(seed, line.recurrence_frequency || 'monthly') }
        : line),
    }));
  };

  // ── What can go on it ──
  // An invoice being edited keeps its own currency; a new one is in the workspace's.
  const currency = (editing?.currency || money.currency).toUpperCase();
  const inWorkspaceCurrency = currency === money.currency.toUpperCase();
  const affix = moneyAffix({ currency, locale: money.locale });
  const prefix = affix.position === 'prefix' ? affix.symbol : undefined;
  const suffix = affix.position === 'suffix' ? affix.symbol : undefined;
  const unbilled = useMemo(() => unbilledHours(project, invoices, timeEntries, { editingId }), [project, invoices, timeEntries, editingId]);
  const entryById = useMemo(() => new Map(unbilled.finalizedHourEntries.map((entry) => [entry.id, entry] as const)), [unbilled]);
  const fixedLeft = !inWorkspaceCurrency ? 0 : fixedPriceLeft(project, [
    ...invoices.filter((invoice) => invoice.id !== editingId).filter(invoiceInCurrency(money.currency)),
    { id: 'form', status: 'draft', line_items: fields.lines } as ProjectInvoice,
  ]);
  const typeOptions = INVOICE_LINE_ITEM_TYPES
    .filter((type) => type !== 'hourly' || hourly || fields.lines.some((line) => line.item_type === 'hourly'))
    .map((type) => ({ value: type, label: LINE_LABELS[type] }));

  // Retainer periods that are due (or were skipped), and each retainer's own currency.
  const [duePeriods, setDuePeriods] = useState<RetainerDuePeriod[]>([]);
  const [retainerCurrencies, setRetainerCurrencies] = useState<Record<string, string>>({});
  useEffect(() => {
    if (isDemoMode) return;
    let stale = false;
    fetchRetainerDuePeriods(client, projectId).then((periods) => { if (!stale) setDuePeriods(periods); }, () => {});
    // Every column, so a database without the currency column still answers.
    void Promise.resolve(client.from('project_retainers').select('*').eq('project_id', projectId)).then(({ data }) => {
      if (stale) return;
      setRetainerCurrencies(Object.fromEntries(((data ?? []) as { id: string; currency?: string | null }[])
        .flatMap((row) => row.currency ? [[row.id, row.currency]] : [])));
    }, () => {});
    return () => { stale = true; };
  }, [isDemoMode, projectId, client]);
  const openPeriods = duePeriods.filter((period) => !fields.lines.some((line) =>
    line.retainer_id === period.retainer_id && line.service_start_date?.slice(0, 7) === period.period_start.slice(0, 7)));
  const offeredPeriods = openPeriods.filter((period) => (retainerCurrencies[period.retainer_id] || money.currency).toUpperCase() === currency);
  const otherPeriods = openPeriods.length - offeredPeriods.length;
  const elsewhere = [
    unbilled.draft && !inWorkspaceCurrency && `Tracked time is in ${money.currency}, so it goes on a new invoice, not this ${currency} one.`,
    otherPeriods > 0 && `${otherPeriods} retainer ${otherPeriods === 1 ? 'month is' : 'months are'} in another currency than ${currency}. Draft ${otherPeriods === 1 ? 'it' : 'them'} from how this project bills.`,
  ].filter(Boolean).join(' ');

  // ── Revenue splits. Only lines touched here are written, so a split a retainer handed down is never wiped. ──
  const [shares, setShares] = useState<Record<string, LineSplit[]>>({});
  const [splitsTouched, setSplitsTouched] = useState(false);
  const touchedSplits = useRef(new Map<string, LineSplit[] | null>());
  const [pendingSplit, setPendingSplit] = useState<PendingSplit | null>(null);
  useEffect(() => {
    if (!editingId || !canSplit || isDemoMode) return;
    let stale = false;
    fetchInvoiceLineShares(client, editingId).then((rows) => {
      if (stale) return;
      const loaded: Record<string, LineSplit[]> = {};
      for (const row of rows) (loaded[row.line_item_id] ??= []).push({ member_id: row.member_id, percent: row.percent });
      // A slow first read must not replace a split already edited.
      const touched = [...touchedSplits.current.keys()];
      setShares((current) => ({ ...loaded, ...Object.fromEntries(touched.map((id) => [id, current[id] ?? []])) }));
    }, () => { if (!stale) toast('error', 'Failed to load the revenue split'); });
    return () => { stale = true; };
  }, [editingId, canSplit, isDemoMode, client]);
  const splitMembers = useMemo(() => team.filter((member) => member.role !== 'owner' && member.role !== 'agent'), [team]);
  const changeSplit = (line: InvoiceLineItem, splits: LineSplit[]) => {
    if (!touchedSplits.current.has(line.id)) {
      const inherits = line.retainer_id && !editing?.line_items.some((saved) => saved.id === line.id && saved.retainer_id === line.retainer_id);
      touchedSplits.current.set(line.id, inherits ? null : shares[line.id] ?? []);
    }
    setSplitsTouched(true);
    setShares((current) => ({ ...current, [line.id]: splits }));
  };
  const persistSplit = async (draft: ReturnType<typeof splitDraft> | PendingSplit) => {
    const pending = await saveSplit(draft, {
      invoice: (id) => fetchProjectInvoice(client, id),
      read: (id) => fetchInvoiceLineShares(client, id),
      write: (id, rows, expected) => setInvoiceLineShares(client, id, rows, expected),
    });
    if (pending) setPendingSplit(pending);
    else invalidateTables(['invoice_line_shares']);
    return !pending;
  };
  const sameViewer = pendingSplit && canSplit && !isDemoMode && pendingSplit.projectId === projectId && pendingSplit.memberId === teamMemberId;
  const canRetrySplit = Boolean(sameViewer) && pendingSplit?.reason === 'retry';
  const retrySplit = async () => {
    if (saving || !pendingSplit || !canRetrySplit) return;
    setSaving(true);
    if (await persistSplit(pendingSplit)) {
      toast('success', 'Revenue split saved');
      onClose();
      return;
    }
    toast('error', 'Check the split before continuing. The invoice is still saved.');
    setSaving(false);
  };

  // ── Lines ──
  const changeAmount = (id: string, raw: string) => {
    setAmountText((current) => ({ ...current, [id]: raw }));
    const parsed = parseFloat(raw);
    setFields((current) => ({
      ...current,
      // An amount typed by hand no longer stands for the sessions behind it.
      allocations: current.allocations.filter((allocation) => allocation.line_item_id !== id),
      lines: current.lines.map((line) => line.id !== id ? line
        : raw.trim() === '' ? { ...line, amount: 0 } : Number.isFinite(parsed) ? { ...line, amount: parsed } : line),
    }));
  };
  const patchLine = (id: string, patch: Partial<InvoiceLineItem>) => {
    const seed = fields.dueDate || fields.date;
    const line = fields.lines.find((row) => row.id === id);
    if (!line) return;
    const next = { ...line, ...patch };
    if ('service_start_date' in patch || 'service_end_date' in patch) followsDates.current.delete(id);
    if (patch.item_type && patch.item_type !== line.item_type) {
      if (patch.item_type === 'recurring') {
        next.recurrence_frequency ??= 'monthly';
        if (!next.service_start_date && seed) {
          followsDates.current.add(id);
          next.service_start_date = seed;
        }
      } else {
        followsDates.current.delete(id);
        next.recurrence_frequency = null;
      }
      // Hours and reimbursements carry no service period.
      if (!isServiceLine(next)) next.service_start_date = next.service_end_date = null;
    }
    if (next.item_type === 'recurring' && next.service_start_date && next.recurrence_frequency && !next.service_end_date) {
      next.service_end_date = suggestServiceEnd(next.service_start_date, next.recurrence_frequency);
    }
    setFields((current) => ({
      ...current,
      allocations: patch.item_type && patch.item_type !== 'hourly'
        ? current.allocations.filter((allocation) => allocation.line_item_id !== id) : current.allocations,
      lines: current.lines.map((row) => (row.id === id ? next : row)),
    }));
  };
  const removeLine = (id: string) => {
    followsDates.current.delete(id);
    setFields((current) => {
      const lines = current.lines.filter((line) => line.id !== id);
      return {
        ...current,
        allocations: current.allocations.filter((allocation) => allocation.line_item_id !== id),
        lines: inOrder(lines.length ? lines : [blankLine(hourly ? 'hourly' : 'fixed')]),
      };
    });
  };
  /** Adds a ready line, in place of the untouched blank one a new invoice starts with. */
  const addReadyLine = (line: InvoiceLineItem) => setLines((lines) => [...lines.filter((row) => lines.length > 1 || isFilled(row)), line]);
  const addDiscount = () => {
    // Under the last charge it reduces, with that charge's type and dates, so it lowers the same period.
    const at = fields.lines.findLastIndex((line) => isServiceLine(line) && line.amount > 0);
    const charge = fields.lines[at];
    const line: InvoiceLineItem = {
      ...blankLine(charge?.item_type ?? 'fixed'),
      description: 'Discount',
      service_start_date: charge?.service_start_date ?? null,
      service_end_date: charge?.service_end_date ?? null,
      recurrence_frequency: charge?.recurrence_frequency ?? null,
    };
    setAmountText((current) => ({ ...current, [line.id]: '-' }));
    setLines((lines) => [...lines.slice(0, at < 0 ? lines.length : at + 1), line, ...(at < 0 ? [] : lines.slice(at + 1))]);
  };
  const addTime = (draft: UnpaidHoursLineItemDraft) => {
    const line: InvoiceLineItem = { ...blankLine('hourly'), amount: draft.amount, description: draft.description };
    setFields((current) => {
      // Tracked time is one line: picking again replaces it.
      const mapped = new Set(current.allocations.map((allocation) => allocation.line_item_id));
      const rest = current.lines.filter((row) => !mapped.has(row.id) && (current.lines.length > 1 || isFilled(row)));
      return {
        ...current,
        lines: inOrder([...rest, line]),
        allocations: draft.allocations.map((allocation) => ({ ...allocation, line_item_id: line.id })),
      };
    });
    setPicker(null);
  };

  // ── Checks and saving ──
  const filled = fields.lines.filter(isFilled);
  const subtotal = lineItemsTotal(filled);
  const tax = invoiceTaxAmount(
    { id: 'form', amount: subtotal, invoice_type: 'fixed', line_items: filled.length ? filled : [blankLine('fixed')] },
    invoiceTaxRate({ tax_rate: editing?.tax_rate }, project?.tax_rate),
  );
  const linesError = filled.length === 0 ? 'Add at least one line with an amount.'
    : subtotal < 0 ? 'Discounts can bring the total to zero, not below.'
      : filled.some((line) => line.amount < 0 && !isServiceLine(line)) ? 'Only fixed and recurring lines can be a discount.'
        : filled.some((line) => line.service_start_date && line.service_end_date && line.service_start_date > line.service_end_date)
          ? 'A service period ends before it starts.' : undefined;
  const showsPaid = editing ? editing.status === 'paid' : fields.status === 'paid';
  const numberError = !fields.number.trim() ? 'Enter an invoice number' : undefined;
  const dateError = !fields.date ? 'Choose the invoice date' : undefined;
  const paidError = showsPaid && !fields.paidDate ? 'Choose the day it was paid' : undefined;
  const invalid = Boolean(linesError || numberError || dateError || paidError);
  // A wrong total shows at once; what is only missing waits for Save.
  const shownLinesError = linesError && (showErrors || filled.length > 0) ? linesError : undefined;

  const changed = snapshot(fields) !== snapshot(initial) || splitsTouched;
  const { requestClose, dialog } = useDiscardGuard(changed && !pendingSplit, onClose, 'Your edits to this invoice are not saved. Discarding them cannot be undone.');
  const dismiss = () => { if (!saving) requestClose(); };

  const upload = async (file: File) => {
    const storage = pmStorage(client).from(BUCKETS.entityFiles);
    const path = `invoices/${projectId}/${Date.now()}-${file.name}`;
    const { error } = await storage.upload(path, file);
    if (error) { toast('error', 'Failed to upload the file. The invoice is not saved yet.'); return null; }
    return { file_url: storage.getPublicUrl(path).data.publicUrl, file_name: file.name, file_size: file.size, mime_type: file.type };
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || pendingSplit) return;
    setShowErrors(true);
    if (invalid) {
      requestAnimationFrame(() => {
        const first = form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
        first?.scrollIntoView({ block: 'center' });
        first?.focus({ preventScroll: true });
      });
      return;
    }
    setSaving(true);
    try {
      const noFile = { file_url: null, file_name: null, file_size: null, mime_type: null };
      const uploaded = fields.file && !isDemoMode ? await upload(fields.file) : null;
      if (fields.file && !uploaded && !isDemoMode) return;
      const lines = filled.map((line, position) => ({ ...line, position, amount: Number(line.amount) || 0 }));
      const kept = new Set(lines.map((line) => line.id));
      const content = {
        invoice_number: fields.number.trim(),
        amount: lineItemsTotal(lines),
        invoice_type: dominantInvoiceType(lines),
        line_items: lines,
        time_allocations: fields.allocations.filter((allocation) => kept.has(allocation.line_item_id) && isRealAllocation(allocation)),
        date: fields.date,
        due_date: fields.dueDate || null,
        paid_date: showsPaid ? fields.paidDate : null,
        description: fields.notes.trim(),
      };
      let savedId = editingId;
      if (editing) {
        const saved = await updateInvoice(editing.id, {
          ...content,
          // A due date that moved past or before today moves the invoice with it.
          ...(isOpenInvoice(editing) && sentStatus(content.due_date, today) !== editing.status ? { status: sentStatus(content.due_date, today) } : {}),
          ...(uploaded ?? (editing.file_url && !fields.savedFile ? noFile : {})),
        });
        if (!saved) return;
      } else {
        const created = await addInvoice({
          ...content,
          project_id: projectId,
          status: fields.status === 'sent' ? sentStatus(content.due_date, today) : fields.status,
          ...(uploaded ?? noFile),
          created_by: teamMemberId,
        });
        if (!created) return;
        savedId = created.id;
      }
      if (savedId && canSplit && !isDemoMode && touchedSplits.current.size > 0) {
        const draft = splitDraft({ invoiceId: savedId, projectId, memberId: teamMemberId, number: content.invoice_number }, lines, touchedSplits.current, shares);
        if (!(await persistSplit(draft))) return;
      }
      toast('success', editing ? 'Invoice saved' : `${content.invoice_number} created`);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const adders = [
    { key: 'line', icon: <Plus size={12} aria-hidden="true" />, label: 'Add line', onClick: () => setLines((lines) => [...lines, blankLine(hourly ? 'hourly' : 'fixed')]) },
    { key: 'discount', icon: <Minus size={12} aria-hidden="true" />, label: 'Add discount', onClick: addDiscount },
    ...(unbilled.draft && inWorkspaceCurrency && !picker && fields.allocations.length === 0 ? [{
      key: 'time', icon: <Clock size={12} aria-hidden="true" />, label: `Add tracked time (${invoiceMoney(unbilled.draft.amount, currency)})`, onClick: () => setPicker({}),
    }] : []),
    ...(fixedLeft > 0 ? [{
      key: 'fixed', icon: <Tag size={12} aria-hidden="true" />, label: `Add the rest of the fixed price (${invoiceMoney(fixedLeft, currency)})`,
      onClick: () => addReadyLine({ ...blankLine('fixed'), amount: fixedLeft, description: 'Fixed price' }),
    }] : []),
    ...offeredPeriods.map((period) => ({
      key: `${period.retainer_id}:${period.period_start}`,
      icon: <Repeat size={12} aria-hidden="true" />,
      label: `Add ${period.retainer_name}, ${fmtMonth(period.period_start)} (${invoiceMoney(period.amount, currency)})${period.skipped ? ', skipped earlier' : ''}`,
      onClick: () => addReadyLine({
        ...blankLine('recurring'), amount: period.amount, description: period.description,
        service_start_date: period.period_start, service_end_date: period.period_end, retainer_id: period.retainer_id,
      }),
    })),
  ];

  const renderLine = (line: InvoiceLineItem, index: number) => {
    const linked = fields.allocations.filter((allocation) => allocation.line_item_id === line.id);
    if (line.item_type === 'hourly' && linked.length > 0) {
      const hours = linked.reduce((sum, allocation) => sum + Number(allocation.allocated_hours), 0);
      const sessions = linked.flatMap((allocation) => entryById.get(allocation.time_entry_id) ?? []).sort((a, b) => a.start_time.localeCompare(b.start_time));
      return (
        <li key={line.id} className="space-y-3 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
          <div className="flex items-start gap-3">
            <ListChecks size={16} className="mt-0.5 shrink-0 text-zinc-400" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-white">Tracked time</p>
              <p className="mt-0.5 text-xs text-zinc-400">
                {invoiceHours(hours)} h, {linked.length} {linked.length === 1 ? 'session' : 'sessions'}
                {sessions.length > 0 && `, ${fmtTrackedDate(sessions[0].start_time)} – ${fmtTrackedDate(sessions[sessions.length - 1].start_time)}`}
              </p>
            </div>
            <p className="text-sm font-semibold tabular-nums text-white">{invoiceMoney(line.amount, currency)}</p>
            <IconButton size="sm" icon={<X />} label="Remove tracked time" onClick={() => removeLine(line.id)} />
          </div>
          <TextInput label="Description" value={line.description} onChange={(description) => patchLine(line.id, { description })} placeholder="The work billed" autoComplete="off" />
          <Button type="button" variant="ghost" size="sm" className="-ml-2.5" onClick={() => setPicker({ start: { amount: line.amount, hours } })}>Review the sessions</Button>
        </li>
      );
    }
    const text = amountText[line.id] ?? (line.amount === 0 ? '' : String(line.amount));
    const discount = line.amount < 0 || text.trim().startsWith('-');
    const service = isServiceLine(line);
    return (
      <li key={line.id} className="space-y-3 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Select label="Type" visibleLabel="Type" value={line.item_type} onChange={(type) => patchLine(line.id, { item_type: type as InvoiceLineItemType })} options={typeOptions} />
          </div>
          <div className="min-w-0 flex-1">
            <TextInput label="Amount" value={text} onChange={(raw) => changeAmount(line.id, raw)} placeholder="0.00" prefix={prefix} suffix={suffix} inputMode="decimal" autoComplete="off" />
          </div>
          <IconButton icon={<X />} label={`Remove line ${index + 1}`} onClick={() => removeLine(line.id)} disabled={fields.lines.length === 1 && !isFilled(line)} />
        </div>
        <TextInput label="Description" value={line.description} onChange={(description) => patchLine(line.id, { description })} placeholder="What it is for" autoComplete="off" />
        {service && (
          <div className="grid grid-cols-2 gap-3">
            {line.item_type === 'recurring' && (
              <div className="col-span-2">
                <Select
                  label="Repeats" visibleLabel="Repeats" value={line.recurrence_frequency || 'monthly'}
                  onChange={(value) => patchLine(line.id, { recurrence_frequency: value as RecurrenceFrequency })}
                  options={RECURRENCE_FREQUENCIES.map((value) => ({ value, label: capital(value) }))}
                />
              </div>
            )}
            <DateInput label="Service start" value={line.service_start_date || ''} onChange={(value) => patchLine(line.id, { service_start_date: value || null })} clearable />
            <DateInput label="Service end" value={line.service_end_date || ''} onChange={(value) => patchLine(line.id, { service_end_date: value || null })} clearable />
          </div>
        )}
        {canSplit && service && (discount ? (
          <p className="text-xs text-zinc-400">A discount carries no split. It comes out of the company’s share, and split members still earn on the full charge.</p>
        ) : (
          <InvoiceLineSplit
            lineAmount={Number(line.amount) || 0} currency={currency} splits={shares[line.id]} inheritsOnSave={Boolean(line.retainer_id)}
            members={splitMembers} onChange={(splits) => changeSplit(line, splits)}
          />
        ))}
      </li>
    );
  };

  const title = pendingSplit ? 'Invoice saved' : editing ? `Edit ${editing.invoice_number}` : target.kind === 'duplicate' ? `Copy of ${target.invoice.invoice_number}` : 'New invoice';
  const attached = fields.file?.name ?? fields.savedFile;

  return (
    <TaskPanelShell
      labelledBy={TITLE_ID}
      kind="form"
      onClose={dismiss}
      after={dialog}
      header={<PanelHeader id={TITLE_ID} title={title} detail={project ? `In ${project.name}` : undefined} onClose={dismiss} />}
      footer={pendingSplit ? (
        <div className="flex shrink-0 justify-end gap-2 border-t border-surface-border px-5 py-3">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>Close</Button>
          {canRetrySplit && <Button size="sm" onClick={() => void retrySplit()} disabled={saving}>{saving ? 'Retrying' : 'Retry split'}</Button>}
        </div>
      ) : (
        <SaveBar
          placement="panel" form={FORM_ID} dirty={!editing || changed} saving={saving} onDiscard={editing ? onClose : dismiss}
          discardLabel={editing ? 'Discard' : 'Cancel'} saveLabel={editing ? 'Save invoice' : 'Create invoice'}
          message={showErrors && invalid ? 'Check the highlighted fields' : undefined}
        />
      )}
    >
      {pendingSplit ? (
        <div role="alert" className="space-y-3 px-5 pt-2 pb-5 text-sm text-zinc-300">
          {sameViewer && pendingSplit.reason === 'changed' ? (
            <p>The invoice or its split changed. Close this and open the saved invoice again to review the latest split.</p>
          ) : canRetrySplit ? (
            <>
              <p>Invoice {pendingSplit.number} was saved. We couldn’t confirm its revenue split.</p>
              <p>Retry saves only the split. Closing clears the unsaved split from this form.</p>
            </>
          ) : <p>We couldn’t confirm the revenue split. You no longer have access to retry it here.</p>}
        </div>
      ) : (
        <form ref={form} id={FORM_ID} onSubmit={save} noValidate inert={saving} className="space-y-6 px-5 pt-2 pb-6">
          {copied?.hoursLeftOut && (
            <p className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2.5 text-xs text-zinc-300" role="status">
              The hours on {target.kind === 'duplicate' ? target.invoice.invoice_number : 'the original'} are left out, since they cannot bill twice.
            </p>
          )}
          <div className="grid grid-cols-2 gap-x-3 gap-y-4">
            <div className={editing ? 'col-span-2' : ''}>
              <TextInput label="Invoice number" value={fields.number} onChange={(number) => set({ number })} placeholder="INV-001" error={showErrors ? numberError : undefined} autoComplete="off" />
            </div>
            {!editing && (
              <Select
                label="Status" visibleLabel="Status" value={fields.status}
                onChange={(status) => set({ status: status as NewStatus, paidDate: status === 'paid' ? fields.paidDate || today : '' })}
                options={[{ value: 'draft', label: 'Draft' }, { value: 'sent', label: 'Sent' }, { value: 'paid', label: 'Paid' }]}
              />
            )}
            <DateInput label="Invoice date" value={fields.date} onChange={(date) => changeDates({ date })} error={showErrors ? dateError : undefined} />
            <DateInput
              label="Due date" value={fields.dueDate} onChange={(dueDate) => changeDates({ dueDate })} clearable
              description={!editing && !dueTouched && terms !== undefined ? (terms > 0 ? `${terms} days, the project’s terms` : 'Due on receipt') : undefined}
            />
            {showsPaid && (
              <div className="col-span-2">
                <DateInput label="Paid on" value={fields.paidDate} onChange={(paidDate) => set({ paidDate })} error={showErrors ? paidError : undefined} />
              </div>
            )}
            {!editing && fields.status === 'sent' && (
              <p className="col-span-2 text-xs text-zinc-400">No email goes out. Keep it a draft to email it with Send.</p>
            )}
          </div>

          <section aria-labelledby="invoice-lines" className="space-y-3">
            <h3 id="invoice-lines" className="text-sm font-semibold text-white">Lines</h3>
            <ul className="space-y-3">{fields.lines.map(renderLine)}</ul>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {adders.map((adder) => (
                <button
                  key={adder.key}
                  type="button"
                  onClick={adder.onClick}
                  className="inline-flex max-w-full items-center gap-1 rounded text-left text-xs font-medium text-brand-300 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  {adder.icon}
                  {adder.label}
                </button>
              ))}
            </div>
            {elsewhere && <p className="text-xs text-zinc-400">{elsewhere}</p>}
            {picker && (
              <TrackedTimePicker
                project={project} invoices={invoices} timeEntries={timeEntries} editingId={editingId} timezone={timezone}
                currency={currency} prefix={prefix} suffix={suffix} start={picker.start} onAdd={addTime} onClose={() => setPicker(null)}
              />
            )}
            <dl className="space-y-1.5 border-t border-white/[0.06] pt-3 text-sm">
              {tax !== 0 && (
                <>
                  <div className="flex justify-between gap-4 text-zinc-400"><dt>Subtotal</dt><dd className="tabular-nums">{invoiceMoney(subtotal, currency)}</dd></div>
                  <div className="flex justify-between gap-4 text-zinc-400"><dt>Tax {invoiceTaxRate({ tax_rate: editing?.tax_rate }, project?.tax_rate)}%</dt><dd className="tabular-nums">{invoiceMoney(tax, currency)}</dd></div>
                </>
              )}
              <div className="flex justify-between gap-4 font-semibold text-white"><dt>Total</dt><dd className="tabular-nums">{invoiceMoney(Math.round((subtotal + tax) * 100) / 100, currency)}</dd></div>
            </dl>
            {shownLinesError && <p role="alert" tabIndex={-1} className="text-xs text-red-300">{shownLinesError}</p>}
          </section>

          <ModalAdvanced label="Notes and attachment" defaultOpen={Boolean(initial.notes || initial.savedFile)}>
            <Textarea label="Notes" value={fields.notes} onChange={(notes) => set({ notes })} placeholder="Payment details or a thank-you, shown on the invoice" rows={3} />
            <FileInput
              ref={fileInput}
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) set({ file, savedFile: null });
                event.target.value = '';
              }}
            />
            {attached ? (
              <div className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] py-1 pr-1 pl-3">
                <FileIcon size={14} className="shrink-0 text-zinc-400" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-sm text-zinc-300">{attached}</span>
                <IconButton size="sm" icon={<X />} label="Remove the attachment" onClick={() => set({ file: null, savedFile: null })} />
              </div>
            ) : (
              <Button type="button" variant="secondary" size="sm" icon={<Upload size={13} aria-hidden="true" />} onClick={() => fileInput.current?.click()}>Attach a file</Button>
            )}
          </ModalAdvanced>
        </form>
      )}
    </TaskPanelShell>
  );
}
