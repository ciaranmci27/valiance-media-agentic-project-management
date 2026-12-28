import {
  DEFAULT_KEY_DATE, TEMPLATE_DESCRIPTION_MAX, TEMPLATE_DUE_DAYS_MAX, TEMPLATE_FIELDS_MAX, TEMPLATE_ITEMS_MAX, TEMPLATE_NAME_MAX, TEMPLATE_SUBTASKS_MAX,
  TEMPLATE_TAGS_MAX, TEMPLATE_TASKS_MAX, TEMPLATE_TASK_DESCRIPTION_MAX, TEMPLATE_TITLE_MAX, isCalendarDate, placeholdersIn, syncFields,
  type TemplateSubtask, type TemplateTask,
} from './task-templates';
import type { TemplateDraft } from './template-editor';
import { startFromWorkDays, WORK_DAYS_MAX, type DateLimit } from './template-dates';
import { addDays, daysBetween, MONDAY_TO_FRIDAY, workCalendar, type WorkingDays } from './work-calendar';

/** A task of a section, as much of it as a template keeps. */
export interface SectionTask {
  id: string;
  title: string;
  description?: string | null;
  priority?: string | null;
  tags?: string[] | null;
  assignee_ids?: string[];
  start_date?: string | null;
  due_date?: string | null;
  milestone?: boolean | null;
  buffer_days?: number | null;
  sort_order?: number | null;
  parent_task_id?: string | null;
  blocked_by_ids?: string[];
}

export interface SectionTemplate {
  /** The template it would make, ready to edit. Nothing is saved. */
  template: TemplateDraft;
  /** What a template could not keep, in words. */
  notes: string[];
}

const day = (value: string | null | undefined) => {
  const date = value ? String(value).slice(0, 10) : '';
  return isCalendarDate(date) ? date : null;
};
const some = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);

/**
 * A section's tasks as a template: a task that waits on another keeps its
 * distance from it, the rest count from the start date, and run from the same
 * date it makes the same dates again. Whole weeks are kept as weeks and other
 * gaps as working days where they are, so another start date still works.
 */
export function templateFromSection(args: {
  section: { name: string; description?: string | null; project_id: string; start_date?: string | null };
  tasks: readonly SectionTask[];
  calendar?: WorkingDays | null;
  /** People who can still be given work; left out, everyone counts. */
  active?: ReadonlySet<string>;
}): SectionTemplate {
  const calendar = args.calendar?.weekdays?.length ? args.calendar : MONDAY_TO_FRIDAY;
  const work = workCalendar(calendar);
  const notes: string[] = [];
  const dates = new Map(args.tasks.map((task) => {
    const due = day(task.due_date);
    const start = day(task.start_date);
    return [task.id, { due, start: start && due && start <= due ? start : null }];
  }));
  const first = (task: SectionTask) => dates.get(task.id)?.start ?? dates.get(task.id)?.due ?? '9999';
  const byDate = (a: SectionTask, b: SectionTask) => first(a).localeCompare(first(b)) || (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id.localeCompare(b.id);

  const allTops = args.tasks.filter((task) => !task.parent_task_id).sort(byDate);
  const tops = allTops.slice(0, TEMPLATE_ITEMS_MAX);
  if (allTops.length > tops.length) notes.push(`A template holds ${TEMPLATE_ITEMS_MAX} steps. The last ${some(allTops.length - tops.length, 'task was', 'tasks were')} left out.`);
  const keys = new Map(tops.map((task, i) => [task.id, `t${i + 1}`]));
  const topById = new Map(tops.map((task) => [task.id, task]));
  let room = TEMPLATE_TASKS_MAX - tops.length;
  let leftSubtasks = 0;
  const kids = new Map(tops.map((task) => {
    const all = args.tasks.filter((child) => child.parent_task_id === task.id).sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || byDate(a, b));
    const kept = all.slice(0, Math.min(TEMPLATE_SUBTASKS_MAX, Math.max(0, room)));
    room -= kept.length;
    leftSubtasks += all.length - kept.length;
    return [task.id, kept];
  }));
  if (leftSubtasks) notes.push(`${some(leftSubtasks, 'subtask was', 'subtasks were')} left out: a template has room for ${TEMPLATE_SUBTASKS_MAX} on a step and ${TEMPLATE_TASKS_MAX} tasks in all.`);

  const kept = tops.flatMap((task) => [task, ...(kids.get(task.id) ?? [])]);
  const known = kept.flatMap((task) => [dates.get(task.id)?.start, dates.get(task.id)?.due]).filter((date): date is string => !!date).sort();
  const sectionStart = day(args.section.start_date);
  const start = known[0] && sectionStart && sectionStart < known[0] && daysBetween(sectionStart, known[0]) <= TEMPLATE_DUE_DAYS_MAX ? sectionStart : known[0] ?? null;

  // Waits, without any that would go round in a circle.
  let circular = 0;
  let outside = 0;
  const waits = new Map<string, string[]>();
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set([from]);
    // A Set takes in what is added while it is read.
    for (const id of seen) {
      if (id === to) return true;
      for (const next of waits.get(id) ?? []) seen.add(next);
    }
    return false;
  };
  for (const task of kept) {
    const given = [...new Set(task.blocked_by_ids ?? [])];
    const inside = task.parent_task_id ? [] : given.filter((id) => topById.has(id));
    outside += given.length - inside.length;
    for (const id of inside) {
      if (reaches(id, task.id)) circular += 1;
      else waits.set(task.id, [...(waits.get(task.id) ?? []), id]);
    }
  }
  if (outside) notes.push(`${some(outside, 'wait was', 'waits were')} left out: a step can only wait on another step, not on a subtask or work elsewhere.`);
  if (circular) notes.push(`${some(circular, 'wait was', 'waits were')} left out because the tasks wait on each other.`);

  const lag = (from: string, to: string): Pick<DateLimit, 'weeks' | 'days' | 'calendar_days'> => {
    const gap = daysBetween(from, to);
    if (gap > 0 && gap % 7 === 0 && work.isWorkday(to)) return { weeks: gap / 7 };
    if (gap > 0 && work.isWorkday(to)) return { days: work.count(addDays(from, 1), addDays(to, 1)) };
    return { calendar_days: gap };
  };
  /** The step its date counts from: of those it waits on, the last to finish before it. */
  const sourceOf = (task: SectionTask) => {
    const due = dates.get(task.id)?.due;
    if (!due) return null;
    return (waits.get(task.id) ?? []).flatMap((id) => {
      const at = dates.get(id)?.due;
      return at && at <= due ? [{ id, at }] : [];
    }).sort((a, b) => b.at.localeCompare(a.at) || keys.get(a.id)!.localeCompare(keys.get(b.id)!))[0] ?? null;
  };
  const datesOf = (task: SectionTask, source: { id: string; at: string } | null): Partial<TemplateSubtask> => {
    const own = dates.get(task.id)!;
    if (!own.due || !start) return { due_in_days: null };
    if (source && source.at <= own.due) {
      const taken = own.start ? work.count(own.start, addDays(own.due, 1)) : 0;
      return { date_rule: { from: keys.get(source.id)!, ...lag(source.at, own.due), ...(taken >= 1 && taken <= WORK_DAYS_MAX && startFromWorkDays(own.due, taken, calendar) ? { work_days: taken } : {}) } };
    }
    return { due_in_days: daysBetween(start, own.due), ...(own.start ? { start_in_days: daysBetween(start, own.start) } : {}) };
  };

  let more = 0;
  let gone = 0;
  let cut = 0;
  const contentOf = (task: SectionTask): Pick<TemplateSubtask, 'title' | 'description' | 'priority' | 'tags' | 'assignee' | 'milestone' | 'buffer_days'> => {
    const people = (task.assignee_ids ?? []).filter((id) => !args.active || args.active.has(id));
    gone += (task.assignee_ids ?? []).length - people.length;
    if (people.length > 1) more += 1;
    if ((task.description ?? '').length > TEMPLATE_TASK_DESCRIPTION_MAX) cut += 1;
    return {
      title: (task.title.trim() || 'Untitled').slice(0, TEMPLATE_TITLE_MAX),
      description: (task.description ?? '').slice(0, TEMPLATE_TASK_DESCRIPTION_MAX),
      priority: (PRIORITIES.has(task.priority ?? '') ? task.priority : 'medium') as TemplateTask['priority'],
      tags: (task.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag && tag.length <= 50).slice(0, TEMPLATE_TAGS_MAX),
      assignee: people[0] ?? null,
      ...(task.milestone ? { milestone: true } : {}),
      ...(task.buffer_days ? { buffer_days: Math.min(365, task.buffer_days) } : {}),
    };
  };
  const items: TemplateTask[] = tops.map((task) => {
    const source = sourceOf(task);
    const depends = (waits.get(task.id) ?? []).map((id) => keys.get(id)!);
    return {
      due_in_days: null, ...contentOf(task), key: keys.get(task.id)!, ...datesOf(task, source),
      ...(depends.length ? { depends_on: depends } : {}),
      // Its subtasks move with it: they count from the same place.
      subtasks: (kids.get(task.id) ?? []).map((child, i) => ({ due_in_days: null, ...contentOf(child), key: `${keys.get(task.id)}.${i + 1}`, ...datesOf(child, source) })),
    };
  });
  if (more) notes.push(`${some(more, 'task had', 'tasks had')} more than one person. The first is kept.`);
  if (gone) notes.push(`${some(gone, 'person is', 'people are')} no longer active, so their tasks have nobody yet.`);
  if (cut) notes.push(`${some(cut, 'description was', 'descriptions were')} shortened to ${TEMPLATE_TASK_DESCRIPTION_MAX.toLocaleString('en-US')} characters.`);
  if (kept.length && !known.length) notes.push('Its tasks have no due dates, so the steps have none yet.');

  // Text that happens to look like a fill-in ({name}) asks for it; past the limit it stays as it was typed.
  let asks = new Set<string>();
  for (const item of items.flatMap((task) => [task, ...task.subtasks])) {
    const next = new Set([...asks, ...placeholdersIn(`${item.title} ${item.description}`)]);
    if (next.size > TEMPLATE_FIELDS_MAX) { item.title = item.title.replaceAll('{', '('); item.description = item.description.replaceAll('{', '('); }
    else asks = next;
  }
  const onDayOff = known.some((date) => !work.isWorkday(date));
  if (onDayOff) notes.push('Some of its dates are days off, so dates on days off are kept where they land.');
  return {
    template: {
      name: args.section.name.trim().slice(0, TEMPLATE_NAME_MAX), description: (args.section.description ?? '').trim().slice(0, TEMPLATE_DESCRIPTION_MAX),
      project_id: args.section.project_id, key_dates: [{ ...DEFAULT_KEY_DATE }], ...(onDayOff ? { day_off: 'keep' as const } : {}),
      fields: syncFields([], items), items,
    },
    notes,
  };
}
