import type { InvoiceLineItem, ProjectInvoice } from '@/lib/types';
import type { LineSplit } from './InvoiceLineSplit';

type Share = LineSplit & { line_item_id: string };
type Saved = { invoiceId: string; projectId: string; memberId: string | null; number: string };
type SplitDraft = Saved & {
  lines: InvoiceLineItem[];
  original: Map<string, string>;
  ids: Set<string>;
  eligible: Set<string>;
  edits: Map<string, LineSplit[]>;
};
export type PendingSplit = SplitDraft & { reason: 'retry' | 'changed'; previous?: string };

export function isServiceLine(li: Pick<InvoiceLineItem, 'item_type'>): boolean {
  return li.item_type === 'fixed' || li.item_type === 'recurring';
}

function lineKey(lines: InvoiceLineItem[]) {
  return JSON.stringify(lines.map(li => [
    li.id, li.item_type, li.amount, li.description, li.service_start_date, li.service_end_date,
    li.recurrence_frequency, li.retainer_id,
  ]));
}

function shareKey(rows: Share[]) {
  return JSON.stringify(rows.map(r => JSON.stringify([r.line_item_id, r.member_id, r.percent])).sort());
}

/** Keep the original edits separate from both the public line items and later form changes. */
export function splitDraft(
  saved: Saved,
  items: InvoiceLineItem[],
  touched: ReadonlyMap<string, LineSplit[] | null>,
  values: Record<string, LineSplit[]>,
): SplitDraft {
  const eligible = new Set(items.filter(li => isServiceLine(li) && li.amount > 0).map(li => li.id));
  const edits = new Map<string, LineSplit[]>();
  const original = new Map<string, string>();
  for (const id of eligible) if (touched.has(id)) {
    // Newly linked retainer lines may inherit a split during the invoice save.
    const before = touched.get(id);
    if (before) original.set(id, shareKey(before.map(row => ({ ...row, line_item_id: id }))));
    edits.set(id, (values[id] ?? []).filter(row => row.member_id && row.percent > 0).map(row => ({ ...row })));
  }
  return { ...saved, lines: items.map(li => ({ ...li })), original, ids: new Set(items.map(li => li.id)), eligible, edits };
}

/** The split RPC replaces the whole set. Re-read untouched shares, and stop
 * on a changed invoice or a conflicting edit instead of replaying old rows. */
export async function saveSplit(
  draft: SplitDraft | PendingSplit,
  io: {
    invoice: (id: string) => Promise<Pick<ProjectInvoice, 'project_id' | 'line_items'> | null>;
    read: (id: string) => Promise<Share[]>;
    write: (id: string, shares: Share[], expected: Pick<ProjectInvoice, 'project_id' | 'line_items'> & { shares: Share[] }) => Promise<void>;
  },
): Promise<PendingSplit | null> {
  const { invoiceId, eligible, edits } = draft;
  const retry = 'reason' in draft;
  let previous = retry ? draft.previous : undefined;
  const changed: PendingSplit = { ...draft, reason: 'changed' };
  try {
    if (retry) {
      if (draft.reason === 'changed') return changed;
      const invoice = await io.invoice(invoiceId);
      if (!invoice || invoice.project_id !== draft.projectId || lineKey(invoice.line_items) !== lineKey(draft.lines)) return changed;
    }
    const existing = await io.read(invoiceId);
    if (existing.some(row => !draft.ids.has(row.line_item_id))) return changed;
    const replaced = existing.filter(row => !eligible.has(row.line_item_id) || edits.has(row.line_item_id));
    const desired = Array.from(edits, ([line_item_id, rows]) => rows.map(row => ({ line_item_id, ...row }))).flat();
    const current = shareKey(replaced);
    if (current === shareKey(desired)) return null; // Includes a lost acknowledgement.
    for (const [id, before] of draft.original) {
      if (shareKey(existing.filter(row => row.line_item_id === id)) !== before) return changed;
    }
    // If the first read failed there is no safe baseline for replacing other people's shares.
    if (retry && (previous === undefined ? replaced.length > 0 : previous !== current)) return changed;
    previous = current;
    const shares = existing.map(({ line_item_id, member_id, percent }) => ({ line_item_id, member_id, percent }));
    const untouched = shares.filter(row => eligible.has(row.line_item_id) && !edits.has(row.line_item_id));
    await io.write(invoiceId, [...untouched, ...desired], {
      project_id: draft.projectId, line_items: draft.lines, shares,
    });
    return null;
  } catch (error) {
    if ((error as { message?: string } | null)?.message === 'INVOICE_SPLIT_CHANGED') return changed;
    return { ...draft, reason: 'retry', previous };
  }
}
