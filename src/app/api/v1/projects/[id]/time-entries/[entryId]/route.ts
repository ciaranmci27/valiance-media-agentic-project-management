import { after } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { updateTimeEntrySchema } from '@/lib/schemas';
import { notFound, badRequest, conflict, forbidden } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { trashForApi } from '@/lib/api/trash';
import { evaluateBudgetAlerts } from '@/lib/email/client-notifications';
import { budgetAlertsEnabled } from '@/lib/api/budget-alerts';
import { resolveProjectHourlyRate, TIME_ENTRY_SELECT, mapTimeEntryRow } from '@/lib/supabase/queries';
import { assertTasksInProject, replaceEntryTaskLinks, withLiveTaskIds } from '@/lib/api/task-guards';
import { apiKeyAllows, sanitizeTimeEntryForAccess } from '@/lib/api/access';
import { correctApproved, hasOwnBillingRate, holdMessage, OTHERS_TIME_MESSAGE, readEntryHold, retimeEntry, timeReach } from '@/lib/api/time-entries';
import {
  APPROVED_ENTRY_LOCKED_MESSAGE,
  INVOICED_WORK_TYPE_LOCKED_MESSAGE,
  approvedEntryLocked,
  invoiceLocksWorkType,
  lockedApprovedFields,
  type EntryInvoiceAllocation,
} from '@/lib/time-entry-lock';

export const GET = withApi(async ({ supabase, params, access, teamMemberId, scopes }) => {
  const { id, entryId } = params as any;

  const { data, error } = await supabase
    .from('project_time_entries')
    .select(TIME_ENTRY_SELECT)
    .eq('id', entryId)
    .eq('project_id', id)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw notFound('Time entry');
  if (!apiKeyAllows(access, scopes, 'time.read_all') && !timeReach(access, scopes, teamMemberId).own.includes((data as any).member_id)) {
    throw notFound('Time entry');
  }
  const [entry] = await withLiveTaskIds(supabase, [mapTimeEntryRow(data)]);
  return success(sanitizeTimeEntryForAccess(entry as unknown as Record<string, unknown>, access, 'api'));
}, { permission: ['time.manage_own', 'time.read_all', 'time.manage_all'] });

export const PATCH = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId, access, scopes }) => {
  const { id, entryId } = params as any;

  const { data: before } = await supabase
    .from('project_time_entries')
    .select('*')
    .eq('id', entryId)
    .eq('project_id', id)
    .is('deleted_at', null)
    .maybeSingle();

  if (!before) throw notFound('Time entry');
  const canManageAll = apiKeyAllows(access, scopes, 'time.manage_all');
  const reach = timeReach(access, scopes, teamMemberId);
  if (!reach.canChange(before)) throw notFound('Time entry');
  // Approval locks the time and money, not the notes. People still correct
  // their own approved time until it is invoiced or paid out, and it goes back
  // for approval; an agent's was converted to billed time and stays.
  const locked = before.approval_status === 'approved' && approvedEntryLocked(access) ? lockedApprovedFields(body as Record<string, unknown>) : [];
  let corrects = false;
  if (locked.length > 0 && reach.own.includes(before.member_id)) {
    const { data: member, error: memberError } = await supabase.from('team_members').select('role').eq('id', before.member_id).single();
    if (memberError) throw memberError;
    corrects = member.role !== 'agent' && member.role !== 'owner';
  }
  if (locked.length > 0 && !corrects && !canManageAll) throw badRequest(`${APPROVED_ENTRY_LOCKED_MESSAGE} (not ${locked.join(', ')})`);
  if (corrects) {
    const hold = await readEntryHold(supabase, entryId);
    if (hold) throw conflict(`This time entry is locked. ${holdMessage(hold)}`, { reason: 'time_locked' });
  }

  const patch: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  if (reach.person && patch.member_id !== undefined && patch.member_id !== before.member_id) throw forbidden(`${OTHERS_TIME_MESSAGE} Leave member_id out.`, { reason: 'others_time' });
  if (!reach.managesOthers) delete patch.member_id;
  if (reach.managesOthers && typeof patch.member_id === 'string') {
    const { data: targetMember } = await supabase.from('team_members').select('id, status').eq('id', patch.member_id).maybeSingle();
    if (!targetMember || targetMember.status !== 'active') throw badRequest('Active team member not found');
    if (patch.member_id !== teamMemberId) {
      const { data: assignment } = await supabase.from('project_members').select('project_id').eq('project_id', id).eq('member_id', patch.member_id).maybeSingle();
      if (!assignment) throw badRequest('Team member is not assigned to this project');
    }
  }
  if (patch.work_type && patch.work_type !== (before.work_type || 'client')) {
    const { data: allocations, error: allocationError } = await supabase
      .from('invoice_time_entry_allocations')
      .select('project_invoices(status, deleted_at)')
      .eq('time_entry_id', entryId)
      .returns<EntryInvoiceAllocation[]>();
    if (allocationError) throw allocationError;
    if (invoiceLocksWorkType(allocations)) throw badRequest(INVOICED_WORK_TYPE_LOCKED_MESSAGE);
  }
  const taskIds: string[] | undefined = Array.isArray(patch.task_ids) ? (patch.task_ids as string[]) : undefined;
  delete patch.task_ids;
  if (taskIds !== undefined && taskIds.length > 0) {
    await assertTasksInProject(supabase, taskIds, id);
  }
  // New times without their segments keep the entry's pauses; a bound that
  // does not really move is no change. A caller that sends segments owns them.
  let retimed: ReturnType<typeof retimeEntry> = null;
  if (('start_time' in patch || 'end_time' in patch) && !('segments' in patch)) {
    retimed = retimeEntry(before, patch as { start_time?: string; end_time?: string | null });
    delete patch.start_time;
    delete patch.end_time;
    if (retimed) Object.assign(patch, retimed);
  }
  if (typeof patch.start_time === 'string' && Date.parse(patch.start_time) !== Date.parse(before.start_time)
    && !(await hasOwnBillingRate(supabase, before.member_id))) {
    patch.hourly_rate = await resolveProjectHourlyRate(supabase, id, patch.start_time);
  }

  // A task_ids-only PATCH leaves `patch` empty (links are handled below,
  // not by this update), and PostgREST rejects an empty update outright.
  // Observed live: the dev agent linking a task to the day's billing session
  // got a 500 and blocked. No columns to change means fetch, not update.
  let updated;
  const write = async (approval: Record<string, unknown> = {}) => {
    let query = supabase
      .from('project_time_entries')
      .update({ ...patch, ...approval } as any)
      .eq('id', entryId)
      .eq('project_id', id)
      .is('deleted_at', null);
    // New times were worked out from the row as read: a stop, pause or new time since then must not be undone.
    if (retimed) {
      query = before.segments ? query.eq('segments', JSON.stringify(before.segments)) : query.is('segments', null);
      if (!before.end_time) query = query.is('end_time', null);
    }
    const { data, error } = await query.select(TIME_ENTRY_SELECT).maybeSingle();
    // The database's own locks on invoiced and approved time, said plainly.
    if (error && /^(Invoiced|Approved) time entry .* locked$/.test(error.message)) throw conflict(error.message, { reason: 'time_locked' });
    if (error) throw error;
    if (!data) throw conflict('This entry changed while it was being edited. Read it again, then retry.', { reason: 'entry_changed' });
    return data;
  };
  if (Object.keys(patch).length > 0) {
    const timeChanges = ['start_time', 'end_time', 'segments'].some((key) => key in patch) || (!!patch.work_type && patch.work_type !== (before.work_type || 'client'));
    updated = corrects && timeChanges ? await correctApproved(supabase, before, write) : await write();
  } else {
    const { data, error } = await supabase
      .from('project_time_entries')
      .select(TIME_ENTRY_SELECT)
      .eq('id', entryId)
      .eq('project_id', id)
      .is('deleted_at', null)
      .single();
    if (error) throw error;
    updated = data;
  }

  if (taskIds !== undefined) {
    await replaceEntryTaskLinks(supabase, entryId, taskIds);
  }
  const data = taskIds !== undefined
    ? { ...mapTimeEntryRow(updated), task_ids: [...new Set(taskIds)] }
    : mapTimeEntryRow(updated);

  logAudit(supabase, {
    method: 'PATCH',
    endpoint: `/api/v1/projects/${id}/time-entries/${entryId}`,
    entityType: 'time_entry',
    entityId: entryId,
    apiKeyId,
    teamMemberId,
    requestBody: body,
    beforeSnapshot: before,
    afterSnapshot: data,
    statusCode: 200,
  });

  // Use after() so the promise reliably resolves on serverless
  // platforms; a bare .catch() can be killed when the response sends.
  if (budgetAlertsEnabled(access)) after(() => evaluateBudgetAlerts(id));

  return success(sanitizeTimeEntryForAccess(data as unknown as Record<string, unknown>, access, 'api'));
}, { schema: updateTimeEntrySchema, permission: ['time.manage_own', 'time.manage_all'] });

export const DELETE = withApi(async ({ supabase, params, apiKeyId, teamMemberId, access, scopes }) => {
  const { id, entryId } = params as any;

  const { data: before } = await supabase
    .from('project_time_entries')
    .select('*')
    .eq('id', entryId)
    .eq('project_id', id)
    .is('deleted_at', null)
    .maybeSingle();

  if (!before) throw notFound('Time entry');
  if (!timeReach(access, scopes, teamMemberId).canChange(before)) throw notFound('Time entry');
  if (!apiKeyAllows(access, scopes, 'time.manage_all') && before.approval_status === 'approved') {
    throw badRequest('Approved time cannot be deleted');
  }

  await trashForApi(supabase, 'project_time_entries', entryId, teamMemberId, 'Time entry');

  logAudit(supabase, {
    method: 'DELETE',
    endpoint: `/api/v1/projects/${id}/time-entries/${entryId}`,
    entityType: 'time_entry',
    entityId: entryId,
    apiKeyId,
    teamMemberId,
    beforeSnapshot: before,
    statusCode: 200,
  });

  return success({ deleted: true });
}, { permission: ['time.manage_own', 'time.manage_all'] });
