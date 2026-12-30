import type { SupabaseClient } from '@supabase/supabase-js';
import type { SectionLogDelay } from '@/lib/section-log';
import { workingDaysBetween } from '@/lib/template-run';
import { MONDAY_TO_FRIDAY } from '@/lib/work-calendar';
import { projectDays } from '@/lib/working-days';
import { callerHolds, type AgentCaller } from './agent-owners';
import { delayFor, delayRecordsOfRuns, delayRecordsOfTasks, delaySight, delaysMissing, type DelayRecord } from './task-delays';
import { readAll } from './read-all';
import { readWorkspaceDays } from './working-days';

type Row = Record<string, unknown>;

async function inChunks(ids: Iterable<string | null>, read: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<Row[]> {
  const all = [...new Set([...ids].filter((id): id is string => !!id))];
  const out: Row[] = [];
  for (let i = 0; i < all.length; i += 100) {
    const { data, error } = await read(all.slice(i, i + 100));
    if (error) throw error;
    out.push(...((data ?? []) as Row[]));
  }
  return out;
}

/** The delays that belong in a section's log, newest first: of the work a template started in it, and of its own tasks. */
async function delaysIn(service: SupabaseClient, projectId: string, sectionId: string): Promise<DelayRecord[]> {
  const [own, joined, plain] = await Promise.all([
    service.from('task_template_runs').select('id').eq('initiative_id', sectionId),
    service.from('task_template_runs').select('id').eq('project_id', projectId).eq('snapshot->>existing_initiative_id', sectionId),
    readAll<Row>((from, to) => service.from('task_delays').select('task_id').eq('project_id', projectId).is('run_id', null).order('id').range(from, to))
      .then((data) => ({ data, error: null }), (error) => ({ data: null, error })),
  ]);
  const failed = own.error ?? joined.error ?? plain.error;
  // Before the database update nothing was said yet.
  if (failed) { if (delaysMissing(failed)) return []; throw failed; }
  const runs = [...new Set([...(own.data ?? []), ...(joined.data ?? [])].map((row) => (row as { id: string }).id))];
  const tasks = await inChunks((plain.data ?? []).map((row) => (row as { task_id: string | null }).task_id), (ids) => service.from('tasks').select('id').eq('initiative_id', sectionId).is('deleted_at', null).in('id', ids));
  const [ofRuns, ofTasks] = await Promise.all([delayRecordsOfRuns(service, runs), delayRecordsOfTasks(service, tasks.map((task) => task.id as string))]);
  return [...ofRuns, ...ofTasks.filter((delay) => !delay.run_id)].filter((delay) => !delay.undone);
}

/** How many other tasks a change moved later. */
function movedLater(change: Row, but: string | null): number {
  const tasks = (ops: unknown) => ((ops as { tasks?: Row[] } | null)?.tasks ?? []);
  const before = new Map(tasks(change.undo).map((task) => [task.task_id, task.due_date as string | null | undefined]));
  return tasks(change.applied).filter((task) => {
    const was = before.get(task.task_id);
    return task.task_id !== but && !!was && !!task.due_date && (task.due_date as string) > was;
  }).length;
}

/**
 * The delays a reader finds in a section's log. Nothing without View delays.
 * Someone who reads only their own tasks gets the delays of those, and not
 * what else moved.
 */
export async function sectionDelays(service: SupabaseClient, caller: AgentCaller, projectId: string, sectionId: string): Promise<SectionLogDelay[]> {
  const sight = delaySight(caller);
  const all = callerHolds(caller, 'tasks.read') || callerHolds(caller, 'tasks.manage_all');
  if (sight === 'none' || (!all && !callerHolds(caller, 'tasks.read_assigned'))) return [];
  const found = await delaysIn(service, projectId, sectionId);
  if (!found.length) return [];
  const [tasks, changes, days] = await Promise.all([
    inChunks(found.map((delay) => delay.task_id), (ids) => service.from('tasks').select('id, title, parent_task_id, created_by, deleted_at').in('id', ids)), // includes-deleted: what was late stays in the record
    all ? inChunks(found.map((delay) => delay.change_id), (ids) => service.from('task_template_run_changes').select('id, applied, undo, finish_from, finish_to').in('id', ids)) : [],
    all ? Promise.all([readWorkspaceDays(service), service.from('projects').select('schedule_calendar').eq('id', projectId).maybeSingle()]) : null,
  ]);
  if (days?.[1].error) throw days[1].error;
  const calendar = (days && projectDays((days[1].data as Row | null)?.schedule_calendar as never, days[0].calendar)) || MONDAY_TO_FRIDAY;
  const mine = all ? null : new Set((await inChunks(tasks.flatMap((task) => [task.id as string, task.parent_task_id as string | null]),
    (ids) => service.from('task_assignees').select('task_id').eq('member_id', caller.memberId).in('task_id', ids))).map((row) => row.task_id as string));
  const taskAt = new Map(tasks.map((task) => [task.id as string, task]));
  const changeAt = new Map(changes.map((change) => [change.id as string, change]));
  return found.flatMap((record): SectionLogDelay[] => {
    const task = record.task_id ? taskAt.get(record.task_id) : undefined;
    if (mine && !(task && !task.deleted_at && (task.created_by === caller.memberId || mine.has(task.id as string) || mine.has(task.parent_task_id as string)))) return [];
    const delay = delayFor(sight, record)!;
    const change = delay.change_id ? changeAt.get(delay.change_id) : undefined;
    const [from, to] = [change?.finish_from, change?.finish_to].map((value) => (value ? String(value).slice(0, 10) : null));
    return [{
      id: delay.id, kind: 'delay', automatic: true, initiative_id: sectionId,
      task_id: delay.task_id, task_title: (task?.title as string | undefined) ?? null, run_id: delay.run_id,
      reason: delay.reason, waiting_on: delay.waiting_on, details: delay.details, has_details: delay.has_details, days: delay.days, due_from: delay.due_from, due_to: delay.due_to,
      moved_later: change ? movedLater(change, delay.task_id) : null,
      finish_days: from && to ? workingDaysBetween(from, to, calendar) : null,
      created_by: delay.by?.id ?? null, created_by_name: delay.by?.name ?? null, created_at: delay.first_said_at ?? delay.created_at,
    }];
  }).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id));
}
