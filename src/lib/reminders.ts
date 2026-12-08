import type { Reminder } from '@/lib/types';
import { parseDateOnly } from '@/lib/date-utils';
import { appLocale } from '@/lib/region';
import { canBeAssignedInProject } from '@/lib/access-control';

/**
 * How reminders read on screen: when each is due, which group it sits in,
 * and which one is a task's next step. Dates are the viewer's local days;
 * a dated reminder with no time is due at 8 am (the bell's hour).
 */

export const DEFAULT_REMINDER_HOUR = 8;

/** A local day as YYYY-MM-DD. */
export function dayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(key: string, days: number): string {
  const date = parseDateOnly(key);
  date.setDate(date.getDate() + days);
  return dayKey(date);
}

/** The coming Monday (a week from today when today is Monday). */
export function nextMonday(from: Date): string {
  const offset = ((8 - from.getDay()) % 7) || 7;
  return addDays(dayKey(from), offset);
}

/** "14:30:00" or "14:30" to "2:30 pm", or "14:30" where the workspace locale uses a 24-hour clock. */
export function timeLabel(time: string): string {
  const [h, m] = time.split(':').map(Number);
  const cycle = new Intl.DateTimeFormat(appLocale(), { hour: 'numeric' }).resolvedOptions().hourCycle;
  if (cycle === 'h23' || cycle === 'h24') return `${String(h).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`;
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/** "14:30:00" to "14:30", the TimeInput's format. */
export function toTimeInput(time: string | null): string {
  return time ? time.slice(0, 5) : '';
}

/** The moment a dated reminder is due, in the viewer's local time. */
export function dueMoment(reminder: Pick<Reminder, 'remind_on' | 'remind_at'>): Date | null {
  if (!reminder.remind_on) return null;
  const date = parseDateOnly(reminder.remind_on);
  const [h, m] = (reminder.remind_at ?? `${DEFAULT_REMINDER_HOUR}:00`).split(':').map(Number);
  date.setHours(h, m || 0, 0, 0);
  return date;
}

export type ReminderGroup = 'overdue' | 'today' | 'upcoming' | 'no_date' | 'done';

export const REMINDER_GROUP_LABELS: Record<ReminderGroup, string> = {
  overdue: 'Overdue',
  today: 'Today',
  upcoming: 'Upcoming',
  no_date: 'No date',
  done: 'Done',
};

export function reminderGroup(reminder: Reminder, now: Date = new Date()): ReminderGroup {
  if (reminder.status === 'done') return 'done';
  if (!reminder.remind_on) return 'no_date';
  const today = dayKey(now);
  if (reminder.remind_on < today) return 'overdue';
  if (reminder.remind_on > today) return 'upcoming';
  // Today: a set time that has passed is overdue; the default 8 am is not,
  // so "today" stays today all day.
  if (reminder.remind_at && (dueMoment(reminder)?.getTime() ?? 0) < now.getTime()) return 'overdue';
  return 'today';
}

/** Short "when" for a reminder: "Today 2:30 pm", "Tomorrow", "Fri", "Oct 30". */
export function whenLabel(reminder: Pick<Reminder, 'remind_on' | 'remind_at'>, now: Date = new Date()): string | null {
  if (!reminder.remind_on) return null;
  const today = dayKey(now);
  const date = parseDateOnly(reminder.remind_on);
  let label: string;
  if (reminder.remind_on === today) label = 'Today';
  else if (reminder.remind_on === addDays(today, 1)) label = 'Tomorrow';
  else if (reminder.remind_on === addDays(today, -1)) label = 'Yesterday';
  else if (reminder.remind_on > today && reminder.remind_on < addDays(today, 7)) {
    label = date.toLocaleDateString(appLocale(), { weekday: 'short' });
  } else {
    label = date.toLocaleDateString(appLocale(), {
      month: 'short', day: 'numeric',
      ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    });
  }
  return reminder.remind_at ? `${label} ${timeLabel(reminder.remind_at)}` : label;
}

/**
 * Open reminders in the order they matter: dated ones by when they are due,
 * then undated ones oldest first. Done ones, newest first.
 */
export function compareReminders(a: Reminder, b: Reminder): number {
  if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
  if (a.status === 'done') return (b.completed_at ?? '').localeCompare(a.completed_at ?? '');
  const ad = dueMoment(a)?.getTime();
  const bd = dueMoment(b)?.getTime();
  if (ad !== undefined && bd !== undefined && ad !== bd) return ad - bd;
  if (ad !== undefined && bd === undefined) return -1;
  if (ad === undefined && bd !== undefined) return 1;
  return a.created_at.localeCompare(b.created_at);
}

/** The step that moves a task forward: its most pressing open reminder. */
export function nextReminderFor(reminders: Reminder[], taskId: string): { next: Reminder; open: number } | null {
  const open = reminders.filter(r => r.task_id === taskId && r.status === 'open').sort(compareReminders);
  return open.length ? { next: open[0], open: open.length } : null;
}

/** Someone a reminder on a task or project can be for. */
export interface ReminderOwnerChoice {
  id: string;
  name: string;
  avatar?: string | null;
  isMe: boolean;
  isAgent: boolean;
}

type OwnerCandidate = Parameters<typeof canBeAssignedInProject>[0] & { name: string; avatar?: string | null; role?: string };

/**
 * Who the viewer can give a reminder to, for the "For" picker: themselves
 * first, then the people and agents who can open its project (the rule a
 * task's assignees follow), people before agents, by name. Null when there
 * is nothing to pick: a standalone reminder (always the writer's own), or a
 * viewer who may only write their own (the API lets only agents and task
 * managers name someone else, so neither does the screen). The current
 * owner stays listed even if they no longer qualify, so the choice shows.
 */
export function reminderOwnerChoices(input: {
  meId: string | null;
  canGiveOthers: boolean;
  project: { member_ids: string[] } | null | undefined;
  team: readonly OwnerCandidate[];
  currentOwnerId?: string | null;
}): ReminderOwnerChoice[] | null {
  const { meId, canGiveOthers, project, team, currentOwnerId } = input;
  if (!meId || !project || !canGiveOthers) return null;
  const others = team
    .filter((m) => m.id !== meId && (m.id === currentOwnerId || canBeAssignedInProject(m, project)))
    .sort((a, b) => Number(a.role === 'agent') - Number(b.role === 'agent') || a.name.localeCompare(b.name));
  const me = team.find((m) => m.id === meId);
  const choice = (m: OwnerCandidate, isMe: boolean): ReminderOwnerChoice => ({ id: m.id, name: m.name, avatar: m.avatar ?? null, isMe, isAgent: m.role === 'agent' });
  return [
    me ? choice(me, true) : { id: meId, name: 'Me', avatar: null, isMe: true, isAgent: false },
    ...others.map((m) => choice(m, false)),
  ];
}
