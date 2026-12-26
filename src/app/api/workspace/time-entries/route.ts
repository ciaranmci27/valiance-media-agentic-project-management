import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/fetch-all';
import { accessAllows, accessAllowsProject, requireSessionAccess, sanitizeTimeEntryForAccess } from '@/lib/api/access';
import { ApiError } from '@/lib/api/errors';
import { fetchMemberBillingMultiplier, resolveProjectHourlyRate } from '@/lib/supabase/queries';
import { correctApproved, hasOwnBillingRate, holdBinds, holdMessage, keepOneRunning, newTimeWorkType, readEntryHold, readEntryHolds } from '@/lib/api/time-entries';
import { approvedEntryLocked } from '@/lib/time-entry-lock';
import { applyTimerAction, runningSince, sameClock, type TimerAction } from '@/lib/time-entry-utils';
import { moveToTrash, postgrestList, TRASH_ERROR_STATUS, trashedProjectIds, TrashError } from '@/lib/supabase/trash';
import { replaceEntryTaskLinks, withLiveTaskIds } from '@/lib/api/task-guards';

type Segments = Array<{ start: string; end: string | null }>;

type EntryPatch = {
  member_id?: string;
  start_time?: string;
  end_time?: string | null;
  segments?: Segments;
  description?: string;
  work_type?: 'client' | 'internal';
  task_ids?: string[];
};

type EntryRow = Record<string, unknown> & {
  id: string; project_id: string; member_id: string; start_time: string; end_time: string | null; segments: Segments; instance_id?: string | null;
  description: string; work_type: 'client' | 'internal' | null; approval_status: string | null; approved_at: string | null; approved_by: string | null;
  submitted_at: string | null; deleted_at: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIONS: readonly string[] = ['pause', 'resume', 'stop', 'stop_at', 'reopen'] satisfies TimerAction[];
/** Timer moments come from the person's own clock (they can arrive late); one this far ahead is a wrong clock. */
const CLOCK_AHEAD_MS = 10 * 60_000;
const CLOCK_AHEAD = 'The clock on this device is ahead. Set it right, then try again.';
const CHANGED = 'This entry changed since you opened it. Check it, then try again.';
const NOT_FOUND = 'Time entry not found';
const STARTED_AFTER = 'This timer was started again after that, so it is still running. If you only just pressed it, check the clock on this device.';

// Every linked task must belong to the entry's project.
async function validateTaskLinks(
  service: SupabaseClient,
  taskIds: string[],
  projectId: string,
): Promise<string | null> {
  const uniqueIds = [...new Set(taskIds)];
  if (uniqueIds.length === 0) return null;
  const { data: tasks } = await service.from('tasks').select('id, project_id').in('id', uniqueIds).is('deleted_at', null);
  const found = new Map((tasks || []).map((t: { id: string; project_id: string }) => [t.id, t.project_id]));
  for (const id of uniqueIds) {
    if (found.get(id) !== projectId) return 'task_ids must reference existing tasks in this project';
  }
  return null;
}


function withTaskIds({ time_entry_tasks, ...entry }: EntryRow & { time_entry_tasks?: Array<{ task_id: string }> | null }) {
  return { ...entry, task_ids: (time_entry_tasks ?? []).map((link) => link.task_id) };
}

function responseError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

// Guards against malformed timing that would feed negative or double-counted
// hours into payroll: an end before its start, or overlapping work segments.
function validateEntryTiming(
  startTime: string,
  endTime: string | null | undefined,
  segments: Array<{ start: string; end: string | null }> | undefined,
): string | null {
  const start = Date.parse(startTime);
  if (Number.isNaN(start)) return 'Invalid start time';
  if (endTime != null) {
    const end = Date.parse(endTime);
    if (Number.isNaN(end)) return 'Invalid end time';
    if (end < start) return 'End time must not be before start time';
  }
  if (segments !== undefined) {
    if (!Array.isArray(segments) || segments.length === 0) return 'Segments must be a non-empty list';
    const closed: Array<[number, number]> = [];
    for (const seg of segments) {
      const segStart = Date.parse(seg?.start);
      if (Number.isNaN(segStart)) return 'Invalid segment start time';
      if (seg?.end == null) continue; // an open (still-running) segment
      const segEnd = Date.parse(seg.end);
      if (Number.isNaN(segEnd)) return 'Invalid segment end time';
      if (segEnd < segStart) return 'Segment end must not be before its start';
      closed.push([segStart, segEnd]);
    }
    closed.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < closed.length; i += 1) {
      if (closed[i][0] < closed[i - 1][1]) return 'Time segments must not overlap';
    }
  }
  return null;
}

export async function GET(request: Request) {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { access, memberId, service } = auth.data;
  const projectId = new URL(request.url).searchParams.get('project_id');
  if (projectId && !accessAllowsProject(access, projectId)) return responseError('Project access denied', 403);

  const canManageAll = accessAllows(access, 'time.manage_all', 'app');
  const canReadAll = accessAllows(access, 'time.read_all', 'app') || canManageAll;
  if (!canReadAll && !accessAllows(access, 'time.manage_own', 'app')) return responseError('Forbidden', 403);

  const scopedToProjects = !accessAllows(access, 'projects.read_all', 'app');
  if (scopedToProjects && access.project_ids.length === 0) return NextResponse.json({ data: [] });
  // Time moved to Trash, or on a project in Trash, is out of reach.
  const trashed = await trashedProjectIds(service);
  const entriesPage = (from: number, to: number, count: 'exact' | undefined) => {
    let query = service.from('project_time_entries').select('*, time_entry_tasks ( task_id )', { count }).is('deleted_at', null);
    if (trashed.length) query = query.not('project_id', 'in', postgrestList(trashed));
    if (projectId) query = query.eq('project_id', projectId);
    if (!canReadAll) query = query.eq('member_id', memberId);
    if (scopedToProjects) query = query.in('project_id', access.project_ids);
    return query.order('start_time', { ascending: false }).order('id').range(from, to);
  };

  let data;
  let holds;
  try {
    [data, holds] = await Promise.all([fetchAllRows(entriesPage), readEntryHolds(service)]);
  } catch (error) {
    return responseError(error instanceof Error ? error.message : 'Failed to load time entries', 500);
  }
  // Links to tasks in Trash wait for their restore; they are not shown.
  const entries = await withLiveTaskIds(service, data.map((entry) => withTaskIds(entry)));
  return NextResponse.json({
    data: entries.map((entry) => {
      const hold = holds.get(entry.id) ?? null;
      // Whether someone else was paid is theirs and their managers' to know.
      const held = hold?.by === 'payout' && entry.member_id !== memberId && !canManageAll ? null : hold;
      return sanitizeTimeEntryForAccess({ ...entry, held }, access);
    }),
  });
}

/** A thrown refusal as this route's answer; anything else is a server error. */
function failure(error: unknown) {
  if (error instanceof ApiError) return responseError(error.message, error.statusCode);
  const message = (error as { message?: string } | null)?.message ?? 'Could not save this time';
  // The database's own locks on invoiced and approved time, said plainly.
  if (/^Invoiced time entry .* locked$/.test(message)) return responseError('On an invoice. Only the description and linked tasks can change.', 409);
  if (/^Approved time entry .* locked$/.test(message)) return responseError('This time is approved. Only its own member can correct when it was worked.', 409);
  return responseError(message, 500);
}

// includes-deleted: callers check deleted_at, so a deleted entry's id is refused rather than used twice
const entryById = async (service: SupabaseClient, id: string) => {
  const { data, error } = await service.from('project_time_entries').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data as EntryRow | null;
};

/** Writes an entry only while its clock is still what was read; null when something else moved it. */
async function writeEntry(service: SupabaseClient, before: EntryRow, patch: Record<string, unknown>): Promise<EntryRow | null> {
  let query = service.from('project_time_entries').update(patch).eq('id', before.id).is('deleted_at', null).eq('segments', JSON.stringify(before.segments));
  // A finished entry's end is the end of its last stretch, compared above.
  query = before.end_time === null ? query.is('end_time', null) : query.not('end_time', 'is', null);
  const { data, error } = await query.select('*').maybeSingle();
  if (error) throw error;
  return data as EntryRow | null;
}

/**
 * Starting a timer where this person still has an open one on the same
 * project: the older session is finished where the new one begins. When the
 * open one began later (a start that arrived late), the new entry is the
 * older one and ends there. Answers when the new entry ends, if it already did.
 */
async function finishOlderOnProject(service: SupabaseClient, projectId: string, memberId: string, start: string, id?: string): Promise<{ endsAt: string | null; finished: EntryRow | null }> {
  const { data, error } = await service.from('project_time_entries').select('*')
    .eq('project_id', projectId).eq('member_id', memberId).is('end_time', null).is('deleted_at', null);
  if (error) throw error;
  // The same start sent twice at once finds itself here: it is not an older timer.
  const open = ((data ?? []) as EntryRow[]).find((row) => !row.instance_id && row.id !== id);
  if (!open) return { endsAt: null, finished: null };
  const later = open.segments.find((segment) => Date.parse(segment.start) > Date.parse(start));
  if (later) return { endsAt: later.start, finished: null };
  const { end_time, segments } = applyTimerAction(open, 'stop', start);
  return { endsAt: null, finished: await writeEntry(service, open, { end_time, segments }) };
}

/** An answer: the entry, and the person's other timers this changed (`paused_timers`), for the screen to follow. */
function answer(entry: Record<string, unknown>, others: Array<Record<string, unknown>>, access: Parameters<typeof sanitizeTimeEntryForAccess>[1], status = 200) {
  const paused = others.filter((row) => row.id !== entry.id).map((row) => sanitizeTimeEntryForAccess(row, access));
  return NextResponse.json({ data: { ...sanitizeTimeEntryForAccess(entry, access), ...(paused.length ? { paused_timers: paused } : {}) } }, { status });
}

async function withTasks(service: SupabaseClient, row: EntryRow) {
  const { data, error } = await service.from('time_entry_tasks').select('task_id').eq('time_entry_id', row.id);
  if (error) throw error;
  const [entry] = await withLiveTaskIds(service, [{ ...row, task_ids: (data ?? []).map((link) => link.task_id as string) }]);
  return entry;
}

export async function POST(request: Request) {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { access, memberId, service } = auth.data;
  if (!accessAllows(access, 'time.manage_own', 'app') && !accessAllows(access, 'time.manage_all', 'app')) return responseError('Forbidden', 403);
  const body = await request.json() as EntryPatch & { id?: string; project_id?: string };
  if (!body.project_id || !body.start_time) return responseError('Project and start time are required');
  if (body.id !== undefined && !UUID.test(body.id)) return responseError('id must be a uuid', 422);
  if (!accessAllowsProject(access, body.project_id)) return responseError('Project access denied', 403);
  const postTimingError = validateEntryTiming(body.start_time, body.end_time, body.segments);
  if (postTimingError) return responseError(postTimingError, 422);
  const live = (body.end_time ?? null) === null;
  if (live && Date.parse(body.start_time) > Date.now() + CLOCK_AHEAD_MS) return responseError(CLOCK_AHEAD, 422);

  const targetMemberId = accessAllows(access, 'time.manage_all', 'app') && body.member_id ? body.member_id : memberId;
  const taskIds = [...new Set(Array.isArray(body.task_ids) ? body.task_ids : [])];
  try {
    // Sent before (a dropped connection, a reload): the same entry, once.
    const sent = body.id ? await entryById(service, body.id) : null;
    if (sent) return await answerSentAgain(sent);

    const { data: project, error: projectError } = await service
      .from('projects')
      .select('id, hourly_tracking, time_tracking_enabled, hourly_rate')
      .eq('id', body.project_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (projectError || !project) return responseError('Project not found', 404);
    if (!(project as { time_tracking_enabled?: boolean }).time_tracking_enabled && !project.hourly_tracking) {
      return responseError('Time tracking is not enabled for this project');
    }
    const { data: targetMember } = await service.from('team_members').select('id, status, role').eq('id', targetMemberId).maybeSingle();
    if (!targetMember || targetMember.status !== 'active') return responseError('Active team member not found', 422);
    if (targetMemberId !== memberId) {
      const { data: assignment } = await service.from('project_members').select('project_id').eq('project_id', body.project_id).eq('member_id', targetMemberId).maybeSingle();
      if (!assignment) return responseError('Team member is not assigned to this project', 422);
    }
    const agent = targetMember.role === 'agent';
    // An agent's timers follow its own rules: one per project, never moved by another start.
    if (live && agent) {
      const { data: running } = await service.from('project_time_entries').select('id').eq('project_id', body.project_id)
        .eq('member_id', targetMemberId).is('end_time', null).is('deleted_at', null).limit(1).maybeSingle();
      if (running) return responseError('A timer is already running for this member on this project', 409);
    }
    if (taskIds.length > 0) {
      const taskLinkError = await validateTaskLinks(service, taskIds, body.project_id);
      if (taskLinkError) return responseError(taskLinkError, 422);
    }
    const [hourlyRate, billingMultiplier, workType] = await Promise.all([
      resolveProjectHourlyRate(service, body.project_id, body.start_time, Number(project.hourly_rate) || undefined),
      fetchMemberBillingMultiplier(service, targetMemberId),
      body.work_type ?? newTimeWorkType(service, body.project_id),
    ]);
    const payload = {
      ...(body.id ? { id: body.id } : {}),
      project_id: body.project_id,
      member_id: targetMemberId,
      start_time: body.start_time,
      end_time: body.end_time ?? null,
      segments: body.segments || [{ start: body.start_time, end: body.end_time ?? null }],
      hourly_rate: hourlyRate,
      description: body.description || '',
      work_type: workType,
      billing_multiplier: billingMultiplier,
    };
    const others: EntryRow[] = [];
    let entry: EntryRow | null = null;
    for (let attempt = 0; !entry; attempt++) {
      let row: typeof payload = payload;
      if (live && !agent) {
        const { endsAt, finished } = await finishOlderOnProject(service, body.project_id, targetMemberId, body.start_time, body.id);
        if (finished) others.push(finished);
        if (endsAt) row = { ...payload, end_time: endsAt, segments: [{ start: body.start_time, end: endsAt }] };
      }
      const inserted = await service.from('project_time_entries').insert(row).select('*').single();
      entry = inserted.data as EntryRow | null;
      if (!inserted.error) break;
      // Two at once: the same entry sent twice, or another start on this project. Look again.
      if (inserted.error.code !== '23505' || attempt >= 3) throw inserted.error;
      const twin = body.id ? await entryById(service, body.id) : null;
      if (twin) return await answerSentAgain(twin);
    }
    if (taskIds.length > 0) await replaceEntryTaskLinks(service, entry!.id, taskIds);
    if (live && !agent) others.push(...await keepOneRunning(service, targetMemberId) as EntryRow[]);
    // A start that arrived after a newer one is paused itself.
    const now = others.find((row) => row.id === entry!.id) ?? entry!;
    return answer({ ...now, task_ids: taskIds }, others, access, 201);
  } catch (error) {
    return failure(error);
  }

  async function answerSentAgain(sent: EntryRow) {
    if (sent.deleted_at || sent.project_id !== body.project_id || sent.member_id !== targetMemberId) return responseError('This entry id is already used', 409);
    let row = sent;
    // It was saved, the person never heard, and they have finished it since: the finished entry is what they sent now.
    if (sent.end_time === null && body.end_time) {
      const { start_time, end_time, segments, description, work_type } = body;
      row = await writeEntry(service, sent, {
        start_time, end_time, segments: segments || [{ start: start_time, end: end_time }],
        ...(description === undefined ? {} : { description }), ...(work_type ? { work_type } : {}),
      }) ?? await entryById(service, sent.id) ?? sent;
      if (row.deleted_at) return responseError(NOT_FOUND, 404);
      if (taskIds.length > 0) {
        const taskLinkError = await validateTaskLinks(service, taskIds, sent.project_id);
        if (taskLinkError) return responseError(taskLinkError, 422);
        await replaceEntryTaskLinks(service, sent.id, taskIds);
      }
    }
    return answer(await withTasks(service, row), [], access);
  }
}

export async function PATCH(request: Request) {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { access, memberId, service } = auth.data;
  if (!accessAllows(access, 'time.manage_own', 'app') && !accessAllows(access, 'time.manage_all', 'app')) return responseError('Forbidden', 403);
  const body = await request.json() as EntryPatch & {
    id?: string;
    /** A timer button and the moment it was pressed. Replayed or late, it changes nothing newer. */
    action?: TimerAction;
    at?: string;
    /** The clock the edit was made from; the edit is refused when it moved since. */
    from?: Pick<EntryRow, 'start_time' | 'end_time' | 'segments'>;
  };
  if (!body.id) return responseError('Time entry id is required');
  const canManageAll = accessAllows(access, 'time.manage_all', 'app');
  try {
    const existing = await entryById(service, body.id);
    if (!existing || existing.deleted_at) return responseError(NOT_FOUND, 404);
    const own = existing.member_id === memberId;
    if (!canManageAll && !own) return responseError('Forbidden', 403);
    if (!accessAllowsProject(access, existing.project_id)) return responseError('Project access denied', 403);
    return body.action ? await press(existing, own) : await edit(existing, own);
  } catch (error) {
    return failure(error);
  }

  async function openOnProject(entry: EntryRow) {
    const { data, error } = await service.from('project_time_entries').select('id').eq('project_id', entry.project_id).eq('member_id', entry.member_id)
      .is('end_time', null).is('deleted_at', null).neq('id', entry.id).limit(1).maybeSingle();
    if (error) throw error;
    return !!data;
  }

  /** Pause, Resume, Stop, Stop at a time, and Resume on a stopped entry. */
  async function press(first: EntryRow, own: boolean) {
    const { action, at, description } = body;
    if (!ACTIONS.includes(action!)) return responseError('Unknown timer action', 422);
    const time = Date.parse(at ?? '');
    if (Number.isNaN(time)) return responseError('at must be the time of the action', 422);
    if (time > Date.now() + CLOCK_AHEAD_MS) return responseError(CLOCK_AHEAD, 422);
    let row = first;
    for (let attempt = 0; attempt < 4; attempt++) {
      const next = applyTimerAction(row, action!, new Date(time).toISOString());
      if (next === row && action === 'stop_at' && row.end_time === null) return responseError('Pick a time after the timer started', 422);
      // From before its last start: a late press, or a device whose clock is behind. It still runs, so say so.
      if (next === row && (action === 'pause' || action === 'stop') && runningSince(row) !== null) return responseError(STARTED_AFTER, 409);
      if (action === 'reopen' && next !== row) {
        const hold = await readEntryHold(service, row.id);
        if (holdBinds(hold, own, canManageAll)) return responseError(holdMessage(hold), 409);
        if (await openOnProject(row)) return responseError('A timer is already running for this member on this project', 409);
      }
      const patch = {
        ...(next === row ? {} : { end_time: next.end_time, segments: next.segments }),
        ...(description === undefined || description === row.description ? {} : { description }),
      };
      const saved = Object.keys(patch).length ? await writeEntry(service, row, patch) : row;
      if (saved) {
        const started = next !== row && runningSince(next) !== null;
        const others = started ? await keepOneRunning(service, saved.member_id) as EntryRow[] : [];
        return answer(await withTasks(service, others.find((other) => other.id === saved.id) ?? saved), others, access);
      }
      // Something else wrote it in between: press on what it is now.
      const again = await entryById(service, row.id);
      if (!again || again.deleted_at) return responseError(NOT_FOUND, 404);
      row = again;
    }
    return responseError(CHANGED, 409);
  }

  async function edit(existing: EntryRow, own: boolean) {
    const clock = {
      start_time: body.start_time ?? existing.start_time,
      end_time: body.end_time === undefined ? existing.end_time : body.end_time,
      segments: body.segments ?? existing.segments,
    };
    const timed = body.start_time !== undefined || body.end_time !== undefined || body.segments !== undefined;
    if (timed) {
      const patchTimingError = validateEntryTiming(clock.start_time, clock.end_time, clock.segments?.length ? clock.segments : undefined);
      if (patchTimingError) return responseError(patchTimingError, 422);
      // A finished entry has no running stretch.
      const last = clock.segments?.[clock.segments.length - 1];
      if (clock.end_time !== null && last?.end === null) clock.segments = [...clock.segments.slice(0, -1), { ...last, end: clock.end_time }];
    }
    // Only what really changes counts: an editor sends every field it shows.
    const retimed = timed && !sameClock(clock, existing);
    const retyped = !!body.work_type && body.work_type !== (existing.work_type || 'client');
    const moved = canManageAll && !!body.member_id && body.member_id !== existing.member_id;
    if (retimed && body.from && !sameClock(existing, body.from)) return responseError(CHANGED, 409);
    if (retimed || retyped || moved) {
      const hold = await readEntryHold(service, existing.id);
      const typeOnly = retyped && !retimed && !moved;
      if (holdBinds(hold, own, canManageAll) && !(typeOnly && hold.by === 'cancelled')) return responseError(holdMessage(hold), 409);
    }
    const reopened = retimed && clock.end_time === null && existing.end_time !== null;
    if (reopened && await openOnProject(existing)) return responseError('A timer is already running for this member on this project', 409);

    const taskIds: string[] | undefined = Array.isArray(body.task_ids) ? body.task_ids : undefined;
    if (taskIds !== undefined && taskIds.length > 0) {
      const taskLinkError = await validateTaskLinks(service, taskIds, existing.project_id);
      if (taskLinkError) return responseError(taskLinkError, 422);
    }
    const patch: Record<string, unknown> = {
      ...(retimed ? clock : {}),
      ...(retyped ? { work_type: body.work_type } : {}),
      ...(body.description === undefined ? {} : { description: body.description }),
    };
    if (moved) {
      const { data: targetMember } = await service.from('team_members').select('id, status').eq('id', body.member_id!).maybeSingle();
      if (!targetMember || targetMember.status !== 'active') return responseError('Active team member not found', 422);
      if (body.member_id !== memberId) {
        const { data: assignment } = await service.from('project_members').select('project_id').eq('project_id', existing.project_id).eq('member_id', body.member_id!).maybeSingle();
        if (!assignment) return responseError('Team member is not assigned to this project', 422);
      }
      patch.member_id = body.member_id;
    }
    // A new start can fall under another rate of the project; an agent billing at its own rate keeps it.
    if (retimed && Date.parse(clock.start_time) !== Date.parse(existing.start_time) && !(await hasOwnBillingRate(service, existing.member_id))) {
      patch.hourly_rate = await resolveProjectHourlyRate(service, existing.project_id, clock.start_time);
    }

    let saved: EntryRow | null = existing;
    if (Object.keys(patch).length > 0) {
      const write = (approval: Record<string, unknown> = {}) => (retimed
        ? writeEntry(service, existing, { ...patch, ...approval })
        : service.from('project_time_entries').update({ ...patch, ...approval }).eq('id', existing.id).is('deleted_at', null).select('*').maybeSingle()
          .then(({ data, error }) => { if (error) throw error; return data as EntryRow | null; }));
      const corrects = own && !moved && !reopened && (retimed || retyped) && existing.approval_status === 'approved'
        && approvedEntryLocked(access) && access.role !== 'owner';
      saved = corrects
        ? await correctApproved(service, existing, async (approval) => {
            const row = await write(approval);
            if (!row) throw new ApiError(409, 'CONFLICT', CHANGED);
            return row;
          })
        : await write();
    }
    if (!saved) return responseError(CHANGED, 409);
    if (taskIds !== undefined) await replaceEntryTaskLinks(service, existing.id, taskIds);
    const others = retimed && runningSince(clock) !== null && runningSince(existing) === null ? await keepOneRunning(service, existing.member_id) as EntryRow[] : [];
    return answer(await withTasks(service, others.find((row) => row.id === saved!.id) ?? saved), others, access);
  }
}

export async function DELETE(request: Request) {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { access, memberId, service, client } = auth.data;
  if (!accessAllows(access, 'time.manage_own', 'app') && !accessAllows(access, 'time.manage_all', 'app')) return responseError('Forbidden', 403);
  const id = new URL(request.url).searchParams.get('id');
  if (!id) return responseError('Time entry id is required');

  const { data: existing } = await service
    .from('project_time_entries')
    .select('id, project_id, member_id, approval_status')
    .eq('id', id)
    .is('deleted_at', null)
    .maybeSingle();
  if (!existing) return responseError('Time entry not found', 404);
  const canManageAll = accessAllows(access, 'time.manage_all', 'app');
  if (!canManageAll && existing.member_id !== memberId) return responseError('Forbidden', 403);
  if (!canManageAll && existing.approval_status === 'approved') return responseError('Approved time cannot be deleted', 409);
  if (!accessAllowsProject(access, existing.project_id)) return responseError('Project access denied', 403);
  // Moves it to Trash as the signed-in member (the database checks the same
  // rules, stamps them and writes the audit row). Time on an invoice or in a
  // payout is refused with the reason.
  try {
    await moveToTrash(client, 'project_time_entries', id);
  } catch (error) {
    if (error instanceof TrashError) {
      return responseError(error.message, TRASH_ERROR_STATUS[error.reason]);
    }
    return responseError(error instanceof Error ? error.message : 'Failed to delete time entry', 500);
  }
  return new NextResponse(null, { status: 204 });
}
