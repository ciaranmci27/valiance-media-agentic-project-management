import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import type { TimeEntry } from '@/lib/types';

/**
 * What an approved or billed time entry still lets people change.
 *
 * People correct their own hours until the hours are on an invoice or paid
 * out. Correcting approved time sends it back for approval where someone
 * approves time. From then on the time and the money are fixed: start, end,
 * breaks, person and type. The notes never are: the description and the
 * linked tasks only say what the time was for. An agent's approved time is
 * fixed at approval (that is when it is converted to billed time). Members
 * with time.manage_all correct other people's time within the database's own
 * locks.
 */
export const APPROVED_ENTRY_EDITABLE_FIELDS: ReadonlySet<string> = new Set(['description', 'task_ids']);

/** Fields in an edit request that a locked entry refuses; empty when allowed. */
export function lockedApprovedFields(body: Record<string, unknown>): string[] {
  return Object.keys(body).filter((key) => key !== 'id' && !APPROVED_ENTRY_EDITABLE_FIELDS.has(key));
}

/**
 * Whether approved time is reviewed and fixed at all, as the database trigger
 * decides: money depends on it while Client invoicing or Team pay is on. With
 * neither, its own member can simply correct it.
 */
export function approvedEntryLocked(access: AccessContext): boolean {
  return isModuleEnabled(access, 'billing') || isModuleEnabled(access, 'team_pay');
}

export const APPROVED_ENTRY_LOCKED_MESSAGE =
  'Approved time is locked: only the description and linked tasks can change';

/**
 * What holds an entry's time: a live invoice or a payout. A cancelled invoice
 * keeps its hours as they were (it can be reopened) but no longer bills them,
 * so their type can still change.
 */
export type EntryHold = { by: 'invoice' | 'cancelled' | 'payout'; reason: string };

/** Allocations of an entry, as the edit and list routes read them. */
export type EntryHoldRows = {
  invoices?: Array<{ project_invoices: { invoice_number?: string | null; status: string | null; deleted_at?: string | null } | null }> | null;
  payouts?: Array<{ team_member_payouts: { payment_date: string | null; voided_at: string | null } | null }> | null;
};

/** Why an entry's time is fixed, in the words every screen and API answer uses; null while it can change. */
export function entryHold({ invoices, payouts }: EntryHoldRows): EntryHold | null {
  const billed = (invoices ?? []).map((row) => row.project_invoices).filter((invoice) => !!invoice && !invoice.deleted_at);
  const live = billed.find((invoice) => invoice!.status !== 'cancelled');
  const named = (invoice: { invoice_number?: string | null }) => `invoice${invoice.invoice_number ? ` ${invoice.invoice_number}` : ''}`;
  if (live) return { by: 'invoice', reason: `On ${named(live)}` };
  const paid = (payouts ?? []).map((row) => row.team_member_payouts).find((payout) => !!payout && !payout.voided_at);
  if (paid) return { by: 'payout', reason: 'Already paid out' };
  return billed[0] ? { by: 'cancelled', reason: `On cancelled ${named(billed[0])}` } : null;
}

/** What one person may do with an entry, for the screens. The routes decide again. */
export function entryRights(
  entry: Pick<TimeEntry, 'member_id' | 'approval_status' | 'held'>,
  viewer: { memberId: string | null | undefined; managesOwn: boolean; managesAll: boolean; moneyOn: boolean; ownerRole: string | undefined },
): { notes: boolean; time: boolean; type: boolean; remove: boolean; resubmits: boolean; lock: string | null } {
  const own = !!viewer.memberId && entry.member_id === viewer.memberId;
  const mayEdit = viewer.managesAll || (viewer.managesOwn && own);
  // Someone who manages everyone's time may still correct what was paid to another person.
  const held = entry.held && (entry.held.by !== 'payout' || !viewer.managesAll || own) ? entry.held : null;
  const approved = entry.approval_status === 'approved';
  return {
    notes: mayEdit,
    time: mayEdit && !held,
    type: mayEdit && (!held || held.by === 'cancelled'),
    remove: mayEdit && !held && (viewer.managesAll || !approved),
    resubmits: own && approved && viewer.moneyOn && viewer.ownerRole !== 'owner',
    lock: held?.reason ?? null,
  };
}

/** An invoice an entry's hours were allocated to, as the edit routes read it. */
export type EntryInvoiceAllocation = {
  project_invoices: { status: string | null; deleted_at: string | null } | null;
};

/**
 * Whether an entry's invoices fix its work type. Only a live invoice does:
 * a cancelled invoice, or one in Trash, keeps its allocations so it can be
 * reopened or restored, but no longer bills the hours, so they can become
 * internal time.
 */
export function invoiceLocksWorkType(allocations: EntryInvoiceAllocation[] | null | undefined): boolean {
  return (allocations ?? []).some((allocation) => {
    const invoice = allocation.project_invoices;
    return !!invoice && invoice.status !== 'cancelled' && !invoice.deleted_at;
  });
}

export const INVOICED_WORK_TYPE_LOCKED_MESSAGE = 'Invoiced time entry work type is locked';
