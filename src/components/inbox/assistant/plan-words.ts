/**
 * The words on the assistant's card: what each line of a plan does, what an
 * approval did, and where a conversation stands. Pure, so the card, the
 * list's peek and the tests say the same thing.
 */
import { checkReason } from '@/lib/communications/plan-item-kinds';
import { waitingForSort } from '@/lib/communications/inbox-waiting';
import { livePlan } from '@/lib/communications/live-plan';
import type { InboxLinkedTask, InboxPlanItem, InboxReminder, InboxThreadDetail, PlanItemChange, PlanLineEdits } from '@/lib/communications/inbox-types';
import { sentenceCase } from '@/components/ui/Pill';
import { appLocale } from '@/lib/region';
import { taskPath } from '@/lib/task-path';
import { formatCalendarDay } from '@/lib/time-format';
import { appTimeZone, dayKeyIn } from '@/lib/time-zone';

/** What a line makes, at a glance: its icon's kind (LineMark draws it) and the icon's name. */
export type LineKind = 'task' | 'change' | 'date' | 'comment' | 'files' | 'link' | 'reminder' | 'reminder_done' | 'lead' | 'contact' | 'note' | 'mail' | 'mute' | 'project' | 'undo' | 'other';
export const LINE_KIND_LABEL: Record<LineKind, string> = {
  task: 'New task',
  change: 'Change to a task',
  date: 'New date on a task',
  comment: 'Comment on a task',
  files: 'Files for a task',
  link: 'Link to a task',
  reminder: 'Reminder',
  reminder_done: 'Reminder to tick off',
  lead: 'New lead',
  contact: 'New contact',
  note: 'Note to keep',
  mail: 'Address to remember',
  mute: 'Mute',
  project: 'Project',
  undo: 'Undo',
  other: 'Change',
};

const changeOf = (item: InboxPlanItem, field: PlanItemChange['field']) => item.changes?.find((change) => change.field === field);

export function lineKind(item: InboxPlanItem): LineKind {
  switch (item.type) {
    case 'create_task': return 'task';
    case 'update_task': return changeOf(item, 'due_date') ? 'date' : 'change';
    case 'comment': return 'comment';
    case 'attach_file': return 'files';
    case 'link_task': return 'link';
    case 'add_reminder': case 'update_reminder': return 'reminder';
    case 'complete_reminder': return 'reminder_done';
    case 'create_lead': return 'lead';
    case 'create_contact': return 'contact';
    case 'log_interaction': case 'add_context': return 'note';
    case 'propose_mapping': return 'mail';
    case 'mute_conversation': return 'mute';
    case 'file_project': return 'project';
    case 'revert_item': return 'undo';
    default: return 'other';
  }
}

/** A line in three parts, so what it is about can stand out: "Move ", "Brand guidelines", "". */
export interface LineWords {
  before: string;
  /** What it works on, by name. Null when the words are the thing itself (a new task). */
  name: string | null;
  after: string;
  /** Said quietly after it: where a lead works, or what else a change does. */
  extra: string | null;
}

const words = (before: string, name: string | null = null, after = '', extra: string | null = null): LineWords => ({ before, name, after, extra });

/** The part of the server's line after its colon ("Tick off reminder: Call Dana"), for kinds it names no other way. */
const afterColon = (label: string): string | null => /^[^:]{1,80}:\s+(\S[\s\S]*)$/.exec(label)?.[1].trim() ?? null;

/** The first words a reminder starts with when it reads as something to do. */
const TO_DO = /^(add|answer|ask|book|bring|buy|call|cancel|chase|check|close|confirm|draft|email|find|finish|fix|follow|get|give|invite|join|let|look|make|meet|message|move|order|pay|ping|pick|plan|post|prepare|read|remind|renew|reply|review|schedule|send|set|share|sign|start|submit|talk|tell|test|thank|update|upload|write)\b/i;

const list = (parts: readonly string[]) => (parts.length < 2 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

const files = (count: number | undefined) => (count === 1 ? 'a file' : count ? `${count} files` : 'files');

/** One field of a change to a task, as the line's main words, and as what it says when another change comes first. */
function taskChange(change: PlanItemChange, name: string): { main: LineWords; also: string } {
  const to = change.to ?? '';
  switch (change.field) {
    case 'due_date': return change.to
      ? { main: words('Move ', name), also: `due ${lineDay(to)}` }
      : { main: words('Take the date off ', name), also: 'no date' };
    case 'status': return to === 'done'
      ? { main: words('Mark ', name, ' as done'), also: 'done' }
      : { main: words('Mark ', name, ` as ${sentenceCase(to).toLowerCase()}`), also: sentenceCase(to).toLowerCase() };
    case 'priority': return { main: words('Make ', name, ` ${to} priority`), also: `${to} priority` };
    case 'project': return { main: words('Move ', name, ` to ${change.to ?? 'another project'}`), also: `to ${change.to ?? 'another project'}` };
    case 'title': return { main: words('Rename ', name, ` to “${to}”`), also: `renamed to “${to}”` };
    case 'description': return { main: words('Update the description of ', name), also: 'new description' };
    default: return { main: words('Update ', name), also: '' };
  }
}

/** What approving a line does, in the words its row shows. */
export function lineWords(item: InboxPlanItem): LineWords {
  const target = item.target_title ?? null;
  switch (item.type) {
    case 'create_task': return words(item.title || afterColon(item.label) || item.label, null, '', item.under_task?.title ? `under ${item.under_task.title}` : null);
    case 'update_task': {
      const name = target ?? 'a task';
      const [first, ...rest] = item.changes ?? [];
      if (!first) return words('Update ', name);
      return { ...taskChange(first, name).main, extra: rest.map((change) => taskChange(change, name).also).filter(Boolean).join(', ') || null };
    }
    case 'comment': return words('Comment on ', target ?? 'a task');
    case 'attach_file': return words(`Attach ${files(item.file_count)} to `, target ?? 'a task');
    case 'link_task': return words('Link this to ', target ?? 'a task');
    case 'add_reminder': {
      const title = item.title || afterColon(item.label) || item.label;
      // "Remind you to reply to Monica", but "Remind you: Crest invoice" when it is not something to do.
      return TO_DO.test(title) ? words(`Remind you to ${title.charAt(0).toLowerCase()}${title.slice(1)}`) : words(`Remind you: ${title}`);
    }
    case 'update_reminder': {
      const name = target ?? afterColon(item.label);
      const moves = !!changeOf(item, 'remind_on') || !!changeOf(item, 'remind_at');
      return name ? words(moves ? 'Move the reminder ' : 'Update the reminder ', name) : words(moves ? 'Move a reminder' : 'Update a reminder');
    }
    case 'complete_reminder': {
      const name = target ?? afterColon(item.label);
      return name ? words('Tick off the reminder ', name) : words('Tick off a reminder');
    }
    case 'create_lead': return words('Add ', item.lead?.name || afterColon(item.label) || 'someone', ' as a lead', item.lead?.company ?? null);
    case 'create_contact': return words('Save ', item.contact?.name || afterColon(item.label) || 'someone', ' as a contact', item.contact?.company ?? null);
    case 'log_interaction': return words('Add a note to a lead: ', afterColon(item.label));
    case 'add_context': return words('Keep a note for ', item.project_name ?? 'the project');
    case 'mute_conversation': return words('Mute this conversation');
    case 'file_project': return words('File this under ', item.project_name ?? 'a project');
    case 'revert_item': return words('Undo an earlier change');
    // "Remember grace@bloomwell.example for Bloomwell" is the server's own line already.
    default: return words(item.label);
  }
}

/** The line as one string, for labels and messages. */
export function lineText(item: InboxPlanItem): string {
  const { before, name, after } = lineWords(item);
  return `${before}${name ?? ''}${after}`;
}

/** What a line is called in a label ("Include: Brand guidelines"): the thing itself. */
export function lineName(item: InboxPlanItem): string {
  return lineWords(item).name ?? (item.type === 'add_reminder' ? item.title : null) ?? lineText(item);
}

/** A day as a line says it: "Today", "Jan 8", with the year when it is another one. */
export function lineDay(day: string, now: Date = new Date()): string {
  return day === dayKeyIn(now, appTimeZone()) ? 'Today' : formatCalendarDay(day, { now });
}

/** A time of day (HH:MM) in the workspace's clock: "9:00 AM" or "09:00". */
export function clockWords(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return new Intl.DateTimeFormat(appLocale(), { hour: 'numeric', minute: '2-digit' }).format(new Date(2000, 0, 1, hours, minutes));
}

/** Which date a line carries, and whether it can be changed here. */
export interface LineDate {
  field: 'due_date' | 'remind_on';
  /** What it moves from, when it moves something and that is known. */
  from: string | null;
  to: string | null;
  time: string | null;
  /** A move needs a day to move to; a new task or reminder may have none. */
  clearable: boolean;
}
export function lineDate(item: InboxPlanItem): LineDate | null {
  if (item.type === 'create_task') return { field: 'due_date', from: null, to: item.due_date ?? null, time: null, clearable: true };
  if (item.type === 'add_reminder') return { field: 'remind_on', from: null, to: item.remind_on ?? null, time: item.remind_at ?? null, clearable: true };
  const change = item.type === 'update_task' ? changeOf(item, 'due_date') : item.type === 'update_reminder' ? changeOf(item, 'remind_on') : undefined;
  if (!change?.to) return null;
  return {
    field: item.type === 'update_task' ? 'due_date' : 'remind_on',
    from: change.from ?? null, to: change.to, time: changeOf(item, 'remind_at')?.to ?? null, clearable: false,
  };
}

/** Who a line is for: whoever a new task goes to, or whoever has the task it changes. */
export function lineWho(item: InboxPlanItem): { id: string; name: string } | null {
  return item.type === 'create_task' ? item.suggested_assignee ?? null : item.target_assignees?.[0] ?? null;
}

/** A person's edits laid over a line, so it reads as it will be approved. */
export function withEdits(item: InboxPlanItem, edits: PlanLineEdits | undefined, nameOf: (memberId: string) => string | null): InboxPlanItem {
  if (!edits) return item;
  const next: InboxPlanItem = { ...item };
  const moved = edits.due_date !== undefined ? 'due_date' as const : edits.remind_on !== undefined ? 'remind_on' as const : null;
  if (item.changes && moved) {
    next.changes = item.changes.map((change) => (change.field === moved ? { ...change, to: edits[moved] ?? null } : change));
  } else {
    if (edits.due_date !== undefined) next.due_date = edits.due_date;
    if (edits.remind_on !== undefined) next.remind_on = edits.remind_on;
    if (edits.remind_at !== undefined) next.remind_at = edits.remind_at;
  }
  if (edits.suggested_assignee_id !== undefined) {
    next.suggested_assignee = edits.suggested_assignee_id
      ? { id: edits.suggested_assignee_id, name: nameOf(edits.suggested_assignee_id) ?? item.suggested_assignee?.name ?? 'Someone' } : undefined;
  }
  return next;
}

/** What a line's details say, under the words: its text, the quiet facts, what to check and the words it comes from. */
export interface LineDetails {
  text: string | null;
  facts: string[];
  check: string | null;
  quote: string | null;
  /** The existing task it works on. */
  taskHref: string | null;
}
export function lineDetails(item: InboxPlanItem): LineDetails | null {
  const fact = (value: string | null | undefined) => (value ? sentenceCase(value) : null);
  const details: LineDetails = {
    // A note for a project carries its words in the server's line.
    text: item.body?.trim() || (item.type === 'add_context' ? afterColon(item.label) : null),
    facts: [
      item.section ? `Section: ${item.section.name}` : null,
      item.priority ? `${fact(item.priority)} priority` : null,
      fact(item.target_status),
      item.type === 'create_task' && item.project_name ? item.project_name : null,
      item.contact?.email ?? null,
    ].filter((value): value is string => !!value),
    check: checkReason(item),
    quote: item.evidence?.trim() || null,
    taskHref: item.type !== 'create_task' && item.task_id && item.target_title ? taskPath(item.task_id) : null,
  };
  return details.text || details.facts.length || details.check || details.quote || details.taskHref ? details : null;
}

// -- What was done ----------------------------------------------------------

/** Filing the agent did beside the plan: said in one quiet line, never as work that was added. */
const FILING: ReadonlySet<string> = new Set(['file_project', 'link_task', 'attach_file', 'add_context', 'propose_mapping', 'mute_conversation']);
/** Only what it applied on its own: approved by a person, the same thing is part of what was added, and its Undo. */
const isFiling = (item: InboxPlanItem) => item.state === 'done' && FILING.has(item.type);

/** One thing on the added line's list. */
export interface AddedThing {
  key: string;
  kind: LineKind;
  text: string;
  href: string | null;
}

export interface Added {
  things: AddedThing[];
  /** "3 tasks added, 1 date moved" */
  words: string;
  /** A person approved these: their undo is the approval's. Empty when the agent did it all on its own. */
  approved: InboxPlanItem[];
}

const COUNTED: Partial<Record<LineKind, [string, string]>> = {
  task: ['task added', 'tasks added'],
  date: ['date moved', 'dates moved'],
  change: ['task changed', 'tasks changed'],
  comment: ['comment added', 'comments added'],
  files: ['task got its files', 'tasks got their files'],
  link: ['task linked', 'tasks linked'],
  reminder: ['reminder set', 'reminders set'],
  reminder_done: ['reminder ticked off', 'reminders ticked off'],
  lead: ['lead added', 'leads added'],
  contact: ['contact saved', 'contacts saved'],
  note: ['note added', 'notes added'],
};
const COUNT_ORDER = Object.keys(COUNTED) as LineKind[];

/** "3 tasks added, 1 date moved" from what each thing was. */
export function addedWords(kinds: readonly LineKind[]): string {
  const known = COUNT_ORDER.map((kind) => [kind, kinds.filter((k) => k === kind).length] as const).filter(([, n]) => n > 0)
    .map(([kind, n]) => `${n} ${COUNTED[kind]![n === 1 ? 0 : 1]}`);
  const other = kinds.filter((kind) => !COUNTED[kind]).length;
  return [...known, ...(other ? [`${other} ${other === 1 ? 'change' : 'changes'} made`] : [])].join(', ');
}

/** What an email read before plans existed left behind: the tasks the agent linked and the reminders it set. */
function olderWork(detail: InboxThreadDetail, agentIds: ReadonlySet<string>): { tasks: InboxLinkedTask[]; reminders: InboxReminder[] } {
  const tasks = new Map<string, InboxLinkedTask>();
  const reminders = new Map<string, InboxReminder>();
  for (const message of detail.messages) {
    if (message.plan) continue;
    for (const task of message.linked_tasks) if (task.by === 'agent') tasks.set(task.task_id, task);
    for (const reminder of message.reminders) if (reminder.created_by && agentIds.has(reminder.created_by)) reminders.set(reminder.id, reminder);
  }
  return { tasks: [...tasks.values()], reminders: [...reminders.values()] };
}

/** Everything that came of this conversation, for the one line that says so. Null when nothing did. */
export function addedHere(detail: InboxThreadDetail, applied: readonly InboxPlanItem[], agentIds: ReadonlySet<string>): Added | null {
  const items = applied.filter((item) => !isFiling(item));
  const older = olderWork(detail, agentIds);
  const things: AddedThing[] = [
    ...items.map((item) => ({ key: item.id, kind: lineKind(item), text: lineText(item), href: item.task_id ? taskPath(item.task_id) : null })),
    ...older.tasks.map((task) => ({
      key: `task:${task.task_id}`,
      kind: (task.relation === 'created' ? 'task' : task.relation === 'updated' ? 'change' : 'link') as LineKind,
      text: task.title ?? 'A task in another project',
      href: task.title !== null && task.project_id ? taskPath(task.task_id) : null,
    })),
    ...older.reminders.map((reminder) => ({ key: `reminder:${reminder.id}`, kind: 'reminder' as LineKind, text: reminder.title, href: reminder.task_id ? taskPath(reminder.task_id) : null })),
  ];
  if (!things.length) return null;
  return { things, words: addedWords(things.map((thing) => thing.kind)), approved: items.filter((item) => item.state === 'accepted') };
}

/** "Filed under Crest, linked to Brand guidelines, saved 2 files": what the agent filed on its own. */
export function filedWords(applied: readonly InboxPlanItem[]): string | null {
  const filed = applied.filter(isFiling);
  const named = (type: string, name: (item: InboxPlanItem) => string | null | undefined) =>
    [...new Set(filed.filter((item) => item.type === type).map(name).filter((value): value is string => !!value))];
  const projects = named('file_project', (item) => item.project_name);
  const tasks = named('link_task', (item) => item.target_title);
  const saved = filed.filter((item) => item.type === 'attach_file').reduce((total, item) => total + (item.file_count ?? 0), 0);
  const notes = named('add_context', (item) => item.project_name);
  const addresses = named('propose_mapping', (item) => /^Remember (\S+)/.exec(item.label)?.[1]);
  const parts = [
    projects.length ? `filed under ${list(projects)}` : '',
    tasks.length ? `linked to ${list(tasks)}` : '',
    saved ? `saved ${saved} ${saved === 1 ? 'file' : 'files'}` : '',
    notes.length ? `kept a note for ${list(notes)}` : '',
    addresses.length ? `remembered ${list(addresses)}` : '',
    filed.some((item) => item.type === 'mute_conversation') ? 'muted this conversation' : '',
  ].filter(Boolean).join(', ');
  return parts ? parts.charAt(0).toUpperCase() + parts.slice(1) : null;
}

/** "5 suggestions not approved": what Done set aside. */
export function leftWords(count: number): string {
  return `${count} ${count === 1 ? 'suggestion' : 'suggestions'} not approved`;
}

/** The first name of whoever wrote it, for "Paste it into your own email to Rachel." */
export function replyTo(detail: InboxThreadDetail): string | null {
  const newest = detail.messages[detail.messages.length - 1];
  const name = (newest?.original_sender?.name || newest?.from?.name || '').trim();
  return name ? name.split(/\s+/)[0] : null;
}

/** Who a suspicious email claims to be: "This may not be Crest" asks "Is it really from Crest?". */
export function claimedName(detail: InboxThreadDetail): string | null {
  return /^This may not be (?!who it says$)(.+)$/.exec(detail.impostor?.label ?? '')?.[1] ?? null;
}

/** What a conversation with no plan says: why it was not read, what the agent made of it, or why nothing is needed. */
export function quietWords(detail: InboxThreadDetail): string {
  if (detail.unread) return detail.unread.reason;
  // Nobody read the newest one, so nothing may be said about it but that.
  if (detail.messages[detail.messages.length - 1]?.status === 'new') return `${waitingForSort(detail.inbox.sorting_state)}.`;
  return livePlan(detail).summary ?? detail.quiet_reason ?? 'Nothing needed.';
}
