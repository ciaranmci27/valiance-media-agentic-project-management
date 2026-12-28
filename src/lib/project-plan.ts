import { z } from 'zod';
import { calendarDate } from './schemas/shared';
import { projectDays, type WorkspaceDays } from './working-days';
import { defaultCalendar, previewSchedule, type ScheduleCalendar, type ScheduleTask } from './project-scheduling';

const date = calendarDate.nullable();
const request = z.object({
  project: z.string().uuid(),
  change: z.object({ id: z.string().uuid(), start_date: date, due_date: date }).strict(),
  original: z.object({ start_date: date, due_date: date }).strict(),
  reason: z.string().trim().max(1000),
});
export const scheduleRequest = z.discriminatedUnion('action', [
  request.extend({ action: z.literal('preview') }).strict(),
  request.extend({ action: z.literal('apply'), version: z.string().length(64) }).strict(),
  z.object({ project: z.string().uuid(), action: z.literal('undo'), batch: z.string().uuid() }).strict(),
]);
// v1 carries the project in the route. The body cannot redirect an approved
// operation to another project.
export const scheduleAction = z.discriminatedUnion('action', [
  scheduleRequest.options[0].omit({ project: true }),
  scheduleRequest.options[1].omit({ project: true }),
  scheduleRequest.options[2].omit({ project: true }),
]);
export type PlanRequest = z.output<typeof scheduleRequest>;
export type Snapshot = { calendar: ScheduleCalendar | null; tasks: ScheduleTask[] };

export function presentPlan(state: Snapshot, change: Exclude<PlanRequest, {action:'undo'}>['change'], workspace: WorkspaceDays | null) {
  const calendar = projectDays(state.calendar, workspace) ?? defaultCalendar;
  const { moves, conflicts } = previewSchedule(state.tasks, change, calendar);
  const byId = new Map(state.tasks.map(task => [task.id, task]));
  const rows = moves.flatMap(move => {
    const before = byId.get(move.id);
    if (!before || ((before.start_date ?? null) === move.start_date && before.due_date === move.due_date)) return [];
    return [{ ...move, title: before.title, fromStart: before.start_date ?? null, fromDue: before.due_date }];
  });
  return {
    policy: calendar.policy,
    moves: rows,
    conflicts: conflicts.map(issue => ({ ...issue, title: byId.get(issue.id)?.title ?? 'Unavailable task' })),
    allowed: !!rows.length && (calendar.policy === 'warn' || !conflicts.length),
  };
}
export type PresentedPlan = ReturnType<typeof presentPlan> & { version: string };
