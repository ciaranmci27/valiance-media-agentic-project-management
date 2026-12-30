import { parentsMatching, subtasksByParent } from './subtasks';
import type { FilterState, Task } from './types';

/** A matching child needs its parent for context in a List, never as a proxy for its date or permissions. */
export function projectRows(
  source: Task[],
  passes: ((task: Task, parent: Task) => boolean) | null,
  sections?: { sectioned: boolean; initiativeIds: readonly string[]; loading: boolean; failed: boolean },
) {
  // A missing map cannot distinguish a trashed section from one still loading.
  const needsSections = sections && (sections.sectioned || sections.initiativeIds.length > 0);
  const sectionState = needsSections && sections.loading ? 'loading'
    : needsSections && sections.failed ? 'failed' : 'ready';
  const tasks = sectionState === 'ready' ? source : [];
  const parents = new Map(tasks.filter(t => !t.parent_task_id).map(t => [t.id, t]));
  const calendar = tasks.filter(t => {
    const parent = t.parent_task_id ? parents.get(t.parent_task_id) : t;
    return parent && (!passes || passes(t, parent));
  });
  const direct = new Set(calendar.map(t => t.id));
  return {
    sectionState,
    ...parentsMatching(tasks, passes && (t => direct.has(t.id))),
    calendar,
    children: subtasksByParent(calendar),
  };
}

export function selectionFor(
  rows: ReturnType<typeof projectRows>,
  editable: (task: Task) => boolean,
  visible: (task: Task) => boolean,
) {
  return rows.parents.filter(t => !rows.throughSubtasks.has(t.id) && visible(t) && editable(t)).map(t => t.id);
}

/** Freeze the submitted targets. Bound writes and settle each one independently. */
export async function saveSelected(ids: string[], write: (id: string) => Promise<boolean>) {
  let next = 0;
  const results: boolean[] = [];
  async function worker() {
    while (next < ids.length) {
      const index = next++;
      try {
        results[index] = await write(ids[index]);
      } catch {
        results[index] = false;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(ids.length, 3) }, worker));
  return { saved: ids.filter((_, i) => results[i]), failed: ids.filter((_, i) => !results[i]) };
}

export function sectionKey(task: Task, sections: ReadonlyMap<string, string>) {
  return task.initiative_id && sections.has(task.initiative_id) ? task.initiative_id : 'none';
}

/** One section's finished tasks, opened or folded unlike the rest. */
export const doneToggledKey = (section: string) => 'done-toggled:' + section;

export function doneFolded(section: string, collapsed: ReadonlySet<string>) {
  return collapsed.has('completed') !== collapsed.has(doneToggledKey(section));
}

export function visibleInSection(task: Task, sections: ReadonlyMap<string, string>, collapsed: ReadonlySet<string>) {
  const key = sectionKey(task, sections);
  return !collapsed.has(key) && !(task.status === 'done' && doneFolded(key, collapsed));
}

/** What comes first by date: the deadline, or the start without one. Undated work comes last, oldest first. */
export function byDueDate(a: Task, b: Task) {
  const left = a.due_date || a.start_date;
  const right = b.due_date || b.start_date;
  if (left !== right) {
    if (!left || !right) return Number(!left) - Number(!right);
    const order = left.slice(0, 10).localeCompare(right.slice(0, 10));
    if (order) return order;
  }
  return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
}

export interface SectionFacts {
  done: number;
  total: number;
  /** The open task that is due first. Backlog is not next. */
  next: Task | null;
  fromTemplate: boolean;
}

/** Where each section stands, from every task in it the viewer can see, whatever the filters are. */
export function sectionFacts(tasks: Task[], sections: ReadonlyMap<string, string>) {
  const facts = new Map([...sections.keys()].map(id => [id, { done: 0, total: 0, next: null, fromTemplate: false } as SectionFacts]));
  for (const task of tasks) {
    const row = !task.parent_task_id && task.initiative_id ? facts.get(task.initiative_id) : undefined;
    if (!row) continue;
    row.total++;
    if (task.template_run_id) row.fromTemplate = true;
    if (task.status === 'done') row.done++;
    else if (task.status !== 'backlog' && (!row.next || byDueDate(task, row.next) < 0)) row.next = task;
  }
  return facts;
}

/** A finished section with nothing left in it steps aside. One with open work stays in sight. */
export function finishedAway(status: string, facts: SectionFacts | undefined) {
  return status === 'done' && (!facts || facts.done === facts.total);
}

/** Work a template started opens as a short row, a section made by hand opens with
 * its tasks. After that the viewer's own choice holds. */
export function sectionFolded(id: string, facts: SectionFacts | undefined, finished: boolean, remembered: Readonly<Record<string, boolean>>) {
  return Object.hasOwn(remembered, id) ? remembered[id] : finished || !!facts?.fromTemplate;
}
export function isFoldMemory(value: unknown): value is Record<string, boolean> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(item => typeof item === 'boolean');
}

export function sectionGroups(tasks: Task[], sections: ReadonlyMap<string, string>) {
  const groups = new Map([...sections, ['none', 'No section'] as const].map(([key, label]) =>
    [key, { key, label, dot: '', tasks: [] as Task[] }]));
  for (const task of tasks) groups.get(sectionKey(task, sections))!.tasks.push(task);
  return [...groups.values()];
}

/** Mine and Everyone are ordinary starting scopes. Only a narrower query
 * opens folded groups and archived work to show the results. */
export function revealTaskMatches(filters: FilterState, member: string | null) {
  const ids = filters.assigneeIds;
  return !!(filters.search || filters.unread || filters.priority.length || filters.status.length ||
    filters.tags.length || filters.initiativeIds?.length || (ids.length && (ids.length !== 1 || ids[0] !== member)));
}

export function calendarRows(tasks: Task[], reveal: boolean) {
  return reveal ? tasks : tasks.filter(t => t.status !== 'backlog' && (!t.parent_task_id || !!t.start_date || !!t.due_date));
}

interface CalendarMark<T = Task> {
  task: T;
  date: string;
  kind: 'Start' | 'Due' | 'Start and due';
}

export function taskDates<T extends Pick<Task, 'start_date' | 'due_date'>>(task: T): CalendarMark<T>[] {
  const start = task.start_date?.slice(0, 10);
  const due = task.due_date?.slice(0, 10);
  if (start && start === due) return [{ task, date: start, kind: 'Start and due' }];
  const marks: CalendarMark<T>[] = [];
  if (start) marks.push({ task, date: start, kind: 'Start' });
  if (due) marks.push({ task, date: due, kind: 'Due' });
  return marks;
}

/** A range has two entries but contributes once to the month's task count. */
export function calendarMonth(tasks: Task[], year: number, month: number) {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  const days: Record<number, CalendarMark[]> = {};
  let count = 0;
  for (const task of tasks) {
    const here = taskDates(task).filter(mark => mark.date.startsWith(prefix));
    if (here.length) count++;
    for (const mark of here) {
      const day = Number(mark.date.slice(8));
      (days[day] ??= []).push(mark);
    }
  }
  const priority = { urgent: 0, high: 1, medium: 2, low: 3 };
  for (const items of Object.values(days)) items.sort((a, b) => priority[a.task.priority] - priority[b.task.priority]);
  return { count, days };
}

/** Nearest to the visible month, independent of the order of the task list. */
export function otherMonthMatches(tasks: Task[], year: number, month: number) {
  const first = Date.UTC(year, month, 1);
  const last = Date.UTC(year, month + 1, 0);
  let count = 0;
  let nearest: string | null = null;
  let distance = Infinity;
  for (const task of tasks) {
    const dates = taskDates(task).map(({ date }) => ({ date, day: Date.parse(date) })).filter(item => Number.isFinite(item.day));
    if (!dates.length || dates.some(({ day }) => day >= first && day <= last)) continue;
    count++;
    for (const { date, day } of dates) {
      const gap = day < first ? first - day : day - last;
      if (gap < distance || (gap === distance && nearest && date < nearest)) {
        nearest = date;
        distance = gap;
      }
    }
  }
  return { count, nearest };
}
