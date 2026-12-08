'use client';

import { useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, Bell, ChevronDown, Link2, ListChecks, PenLine, Square, Ungroup as UngroupIcon, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import Modal from '@/components/ui/Modal';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { Select } from '@/components/ui/inputs/Select';
import { PendingFailure, PendingMark } from '@/components/ui/PendingMark';
import { SelectCheckbox } from '@/components/ui/SelectionBar';
import { usePending } from '@/lib/action-outbox';
import { useApp } from '@/lib/store';
import { ICONS } from '@/lib/icons';
import { appLocale } from '@/lib/region';
import { formatCalendarDay } from '@/lib/time-format';
import { taskPath } from '@/lib/task-path';
import { checkReason, planItemKind, type PlanGroup } from '@/lib/communications/plan-item-kinds';
import type { InboxPlanItem, PlanItemChange } from '@/lib/communications/inbox-types';
import type { PlanItemEdits } from '@/lib/communications/inbox-client';

/**
 * The agent's waiting suggestions as its card lists them: each row says what
 * adding it does, in words, with from and to for every change ("Due Fri 12
 * Dec to Mon 15 Dec"), its project, who it is for and anything to check, and
 * offers one verb for its kind (Add, Apply, Remind, Add lead, File) with
 * Change and Skip in its menu. A group (a new task with its subtasks) is one
 * block. Change opens a short dialog: title, due date, project, who it is for
 * and what it goes under; a reminder's date and time.
 */

/** Each section's mark; a new group in plan-item-kinds.ts needs one here. */
export const GROUP_ICON: Record<PlanGroup, (size: number, className?: string) => ReactNode> = {
  task: (size, className = 'text-zinc-400') => <Square size={size} className={className} aria-hidden="true" />,
  existing: (size, className = 'text-zinc-400') => <Link2 size={size} className={className} aria-hidden="true" />,
  reminder: (size, className = 'text-amber-300') => <Bell size={size} className={className} aria-hidden="true" />,
  lead: (size, className = 'text-zinc-400') => <ICONS.lead size={size} className={className} aria-hidden="true" />,
  other: (size, className = 'text-zinc-400') => <ListChecks size={size} className={className} aria-hidden="true" />,
};

/**
 * Everything Change may send with an Add: the accept route's edits
 * (acceptPlanItemSchema), less the task an update aims at, which Change never
 * picks. parent_item null is Ungroup: a top-level task in its project.
 */
export type ChangeEdits = Omit<PlanItemEdits, 'task_id'>;

/** A calendar day as rows say it: "Fri, Dec 12" in the workspace's locale. */
export function dayWords(date: string): string {
  return formatCalendarDay(date, { weekday: true });
}

/** A time of day (HH:MM) in the workspace's clock: "9:00 AM" or "09:00". */
export function clockWords(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return new Intl.DateTimeFormat(appLocale(), { hour: 'numeric', minute: '2-digit' }).format(new Date(2000, 0, 1, hours, minutes));
}

const PRIORITY_WORDS: Record<string, string> = { low: 'low', medium: 'medium', high: 'high', urgent: 'urgent' };
const STATUS_WORDS: Record<string, string> = { in_review: 'In review', done: 'Done', todo: 'To do', in_progress: 'In progress', backlog: 'Backlog' };

/** One field's change in words: "Due Fri, Dec 12 to Mon, Dec 15", "Priority medium to high". */
function changeWords(change: PlanItemChange): string {
  const known = change.from !== undefined;
  switch (change.field) {
    case 'due_date': {
      const to = change.to ? dayWords(change.to) : 'no due date';
      if (!known) return change.to ? `Due ${to}` : 'Due date cleared';
      return `Due ${change.from ? dayWords(change.from) : 'no date'} to ${to}`;
    }
    case 'priority': {
      const to = PRIORITY_WORDS[change.to ?? ''] ?? change.to ?? 'none';
      return known ? `Priority ${PRIORITY_WORDS[change.from ?? ''] ?? change.from ?? 'none'} to ${to}` : `Priority to ${to}`;
    }
    case 'project':
      return known && change.from ? `Moves from ${change.from} to ${change.to ?? 'another project'}` : `Moves to ${change.to ?? 'another project'}`;
    case 'status':
      return `Status to ${STATUS_WORDS[change.to ?? ''] ?? change.to}`;
    case 'description':
      return 'New description';
    case 'title':
      return `Renamed to "${change.to}"`;
    case 'notes':
      return 'New notes';
    case 'remind_on':
      return change.to ? `Reminder moves to ${dayWords(change.to)}` : 'Reminder date cleared';
    case 'remind_at':
      return change.to ? `At ${clockWords(change.to)}` : 'Any time that day';
  }
}

/** When a reminder goes off, in words: "Tue, Dec 9, 9:00 AM", or that it has no date. */
function remindWords(on: string | null | undefined, at: string | null | undefined): string {
  if (!on) return 'No date yet';
  return at ? `${dayWords(on)}, ${clockWords(at)}` : dayWords(on);
}

/** A task's name as a link to it, when it can be opened. */
function TaskName({ id, projectId, children }: { id: string | null; projectId: string | null; children: ReactNode }) {
  if (!id || !projectId) return <>{children}</>;
  return (
    <Link href={taskPath(id)} className="rounded underline decoration-white/20 underline-offset-2 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {children}
    </Link>
  );
}

/** What a suggestion does, as its row's headline: the thing itself, with the task it works on linked. */
export function SuggestionHeadline({ item }: { item: InboxPlanItem }) {
  const target = item.target_title;
  const onTask = (verb: string, fallback: string) => (target
    ? <>{verb} <TaskName id={item.task_id} projectId={item.project_id}>{target}</TaskName></>
    : <>{fallback}</>);
  switch (item.type) {
    case 'create_task':
    case 'add_reminder':
      return <>{item.title || item.label}</>;
    case 'update_task':
      return onTask('Change', item.label);
    case 'comment':
      return onTask('Comment on', 'Comment on a task');
    case 'attach_file': {
      const files = item.file_count && item.file_count !== 1 ? `${item.file_count} files` : item.file_count === 1 ? '1 file' : 'Files';
      return onTask(`Attach ${files} to`, item.label);
    }
    case 'link_task':
      return onTask('Link this email to', item.label);
    case 'create_lead':
      return <>{item.lead ? `Lead: ${[item.lead.name, item.lead.company].filter(Boolean).join(', ')}` : item.label}</>;
    default:
      return <>{item.label}</>;
  }
}

/** The plain-text headline, for labels and toasts. */
export function headlineText(item: InboxPlanItem): string {
  if (item.type === 'create_task' || item.type === 'add_reminder') return item.title || item.label;
  if (item.type === 'create_lead' && item.lead) return `Lead: ${[item.lead.name, item.lead.company].filter(Boolean).join(', ')}`;
  return item.label;
}

/** The row's detail line: dates from and to, the project (always), who it is for, what it goes under. */
export function suggestionMeta(item: InboxPlanItem, options: { inGroup?: boolean } = {}): string[] {
  const parts: string[] = [];
  if (item.type === 'create_task') {
    if (item.due_date) parts.push(`Due ${dayWords(item.due_date)}`);
    if (item.under_task && !options.inGroup) parts.push(`Under ${item.under_task.title ?? 'an open task'}`);
    if (item.parent_title && !options.inGroup) parts.push(`Subtask of ${item.parent_title}`);
  }
  if (item.type === 'add_reminder') parts.push(item.remind_on ? `Reminds ${remindWords(item.remind_on, item.remind_at)}` : remindWords(null, null));
  const changes = item.changes ?? [];
  const day = changes.find((change) => change.field === 'remind_on');
  const time = changes.find((change) => change.field === 'remind_at');
  // A reminder's new day and time read as one: "Moves to Thu, Dec 10, 2:00 PM".
  if (day?.to) parts.push(`Moves to ${remindWords(day.to, time?.to ?? null)}`);
  for (const change of changes) if (!(day?.to && (change === day || change === time))) parts.push(changeWords(change));
  if (item.suggested_assignee) parts.push(`For: ${item.suggested_assignee.name}`);
  // A group's piece goes in its parent's project, which the parent row already names; filing names it in its headline.
  if (item.project_name && !options.inGroup && !NAMES_PROJECT.includes(item.type)) parts.push(item.project_name);
  return parts;
}

/** Kinds whose headline already names the project. */
const NAMES_PROJECT = ['file_project', 'propose_mapping', 'add_context'];

/** A body longer than this folds to three lines with "Show more". */
const BODY_FOLD = 220;

export interface SuggestionHandlers {
  /** Adds it (with Change's edits); absent for someone who only views. */
  accept?: (item: InboxPlanItem, edits?: ChangeEdits) => void;
  skip?: (item: InboxPlanItem) => void;
  /** Opens Change for it. */
  change?: (item: InboxPlanItem) => void;
}

/**
 * One waiting suggestion. Its verb acts at once (the outbox saves it behind
 * the scenes); Change and Skip sit in its menu, with anything else the row
 * offers (a group's Ungroup and Skip all). A refusal shows under it with Retry.
 */
export function SuggestionRow({ item, handlers, busy, inGroup = false, verb, verbTip, extra = [], select, children }: {
  item: InboxPlanItem;
  handlers: SuggestionHandlers;
  /** Something card-wide runs (Nothing to do): its buttons wait. */
  busy: boolean;
  /** A piece of a group, shown under its parent: a step in, without "Subtask of". */
  inGroup?: boolean;
  /** The verb button's words, when not the kind's own. */
  verb?: string;
  verbTip?: string;
  /** More of the menu, after Change and Skip. */
  extra?: RowAction[];
  select?: { checked: boolean; onToggle: (range: boolean) => void };
  /** A group's pieces, listed under it. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pending = usePending(item.id);
  const kind = planItemKind(item.type);
  const name = headlineText(item);
  const reason = checkReason(item);
  const meta = suggestionMeta(item, { inGroup });
  const long = (item.body?.length ?? 0) > BODY_FOLD;
  const accepting = item.state === 'accepting';
  const changeable = !!handlers.change && (item.type === 'create_task' || item.type === 'add_reminder');
  const actions: RowAction[] = [
    ...(changeable ? [{ label: 'Change', icon: <PenLine size={14} aria-hidden="true" />, onClick: () => handlers.change!(item) }] : []),
    ...(handlers.skip ? [{ label: 'Skip', icon: <X size={14} aria-hidden="true" />, onClick: () => handlers.skip!(item) }] : []),
    ...extra,
  ];
  const verbButton = handlers.accept && (
    <Button size="sm" variant="secondary" disabled={busy || accepting} onClick={() => handlers.accept!(item)} aria-label={`${verb ?? kind.verb}: ${name}`}>
      {verb ?? kind.verb}
    </Button>
  );
  return (
    <li className={`min-w-0 ${inGroup ? 'py-2.5' : 'px-3 py-2.5'} ${select?.checked ? 'bg-brand-500/[0.06]' : ''}`}>
      <div className={`flex flex-wrap items-start gap-x-3 gap-y-2 ${inGroup ? 'ml-6 border-l border-white/[0.08] pl-3' : ''}`}>
        {select && <SelectCheckbox className="mt-0.5" checked={select.checked} label={name} onToggle={select.onToggle} />}
        {!select && <span className="mt-0.5 flex w-4 flex-shrink-0 justify-center" aria-hidden="true">{GROUP_ICON[kind.group](13)}</span>}
        {/* Phones: the words take the row and the buttons wrap under them. */}
        <div className={`min-w-0 ${select ? 'flex-1' : 'flex-1 basis-[calc(100%-2rem)] sm:basis-0'}`}>
          <p className="break-words text-sm font-medium leading-snug text-zinc-100 [overflow-wrap:anywhere]"><SuggestionHeadline item={item} /></p>
          {meta.length > 0 && <p className="mt-0.5 break-words text-[11px] leading-snug text-zinc-400">{meta.join(' · ')}</p>}
          {reason && (
            <p className="mt-1 flex items-start gap-1.5 break-words text-xs text-amber-300 [overflow-wrap:anywhere]">
              <AlertTriangle size={12} className="mt-px flex-shrink-0" aria-hidden="true" />
              <span className="min-w-0"><span className="sr-only">Check this: </span>{reason}</span>
            </p>
          )}
          {item.body && (
            <div className="mt-1">
              <p className={`whitespace-pre-line break-words text-xs leading-relaxed text-zinc-300 [overflow-wrap:anywhere] ${long && !open ? 'line-clamp-3' : ''}`}>{item.body}</p>
              {long && (
                <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open}
                  className="mt-0.5 rounded text-[11px] font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  {open ? 'Show less' : 'Show more'}
                </button>
              )}
            </div>
          )}
          {item.evidence && (
            <p className="mt-1 break-words text-[11px] italic text-zinc-400 [overflow-wrap:anywhere]">
              <span className="not-italic text-zinc-400">Said: </span>{item.evidence}
            </p>
          )}
        </div>
        {!select && (handlers.accept || actions.length > 0) && (
          <span className="ml-auto flex flex-shrink-0 items-center gap-1">
            <PendingMark pending={pending} />
            {verbButton && (verbTip ? <Tooltip content={verbTip}>{verbButton}</Tooltip> : verbButton)}
            {actions.length > 0 && !accepting && <RowActionsMenu actions={actions} label={`More for ${name}`} />}
          </span>
        )}
        {select && <span className="ml-auto flex-shrink-0"><PendingMark pending={pending} /></span>}
      </div>
      <PendingFailure pending={pending} className={`mt-2 ${inGroup ? 'ml-6' : ''}`} />
      {children}
    </li>
  );
}

/**
 * A new task and its subtasks, as one block: the parent's Add adds it with
 * every subtask still waiting; its menu changes it, ungroups the lot (each
 * then its own task) or skips them all. Each subtask has its own menu.
 */
export function SuggestionGroup({ parent, pieces, handlers, busy, onUngroup, select }: {
  parent: InboxPlanItem;
  pieces: InboxPlanItem[];
  handlers: SuggestionHandlers;
  busy: boolean;
  onUngroup?: () => void;
  select?: (item: InboxPlanItem) => { checked: boolean; onToggle: (range: boolean) => void } | undefined;
}) {
  const waiting = pieces.filter((piece) => piece.state === 'pending');
  const extra: RowAction[] = [
    ...(onUngroup ? [{ label: 'Ungroup', icon: <UngroupIcon size={14} aria-hidden="true" />, description: 'Each becomes a task of its own', onClick: onUngroup }] : []),
    ...(handlers.skip && waiting.length ? [{ label: 'Skip all', icon: <X size={14} aria-hidden="true" />, description: 'This task and its subtasks', onClick: () => handlers.skip!(parent), divider: true }] : []),
  ];
  // Skip all on the parent takes its waiting subtasks with it (the server's dismiss): the plain Skip would too, so only one is offered.
  const parentHandlers: SuggestionHandlers = waiting.length ? { ...handlers, skip: undefined } : handlers;
  return (
    <SuggestionRow
      item={parent}
      handlers={parentHandlers}
      busy={busy}
      extra={extra}
      verbTip={waiting.length ? `Adds it with its ${waiting.length === 1 ? 'subtask' : `${waiting.length} subtasks`}` : undefined}
      select={select?.(parent)}
    >
      {pieces.length > 0 && (
        <ul className="mt-1 -mb-2.5 divide-y divide-white/[0.04]" aria-label={`Subtasks of ${headlineText(parent)}`}>
          {pieces.map((piece) => (
            <SuggestionRow key={piece.id} item={piece} handlers={handlers} busy={busy} inGroup select={select?.(piece)} />
          ))}
        </ul>
      )}
    </SuggestionRow>
  );
}

/**
 * Change before adding: a task's title, due date, project, who it is for
 * and what it goes under; a reminder's title, date and time. Its one button
 * adds it as changed.
 */
export function ChangeSuggestionDialog({ item, groupParent, onClose, onAdd }: {
  item: InboxPlanItem;
  /** The group's parent, for a subtask: Under offers it. */
  groupParent: InboxPlanItem | null;
  onClose: () => void;
  onAdd: (item: InboxPlanItem, edits: ChangeEdits) => void;
}) {
  const { visibleProjects, team, tasks } = useApp();
  const isTask = item.type === 'create_task';
  const hasPieces = isTask && !item.parent_item_id && !!groupParent && groupParent.id === item.id;
  const [title, setTitle] = useState(item.title ?? '');
  const [due, setDue] = useState(item.due_date ?? '');
  const [projectId, setProjectId] = useState(item.project_id ?? '');
  const [assignee, setAssignee] = useState(item.suggested_assignee?.id ?? '');
  // Under: "group" (the parent it was suggested with), "" (top level), or an open task's id.
  const startUnder = item.parent_item_id ? 'group' : item.under_task?.id ?? '';
  const [under, setUnder] = useState(startUnder);
  const [remindOn, setRemindOn] = useState(item.remind_on ?? '');
  const [remindAt, setRemindAt] = useState(item.remind_at ?? '');

  const projectOptions = useMemo(() => visibleProjects
    .filter((project) => project.status !== 'archived' && project.status !== 'completed' || project.id === item.project_id)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((project) => ({ value: project.id, label: project.name })), [visibleProjects, item.project_id]);
  const peopleOptions = useMemo(() => [
    { value: '', label: 'As the inbox sets it', detail: 'Its usual assignee' },
    ...team.filter((member) => (member.status ?? 'active') === 'active' && member.role !== 'guest')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((member) => ({ value: member.id, label: member.name, detail: member.role === 'agent' ? 'Agent' : member.title ?? undefined })),
  ], [team]);
  const underOptions = useMemo(() => {
    const open = tasks.filter((task) => task.project_id === projectId && !task.parent_task_id && task.status !== 'done')
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((task) => ({ value: task.id, label: task.title }));
    const parentHere = item.parent_item_id && groupParent && groupParent.project_id === projectId;
    const suggestedHere = item.under_task && !open.some((task) => task.value === item.under_task!.id)
      ? [{ value: item.under_task.id, label: item.under_task.title ?? 'The task it was suggested under' }] : [];
    return [
      { value: '', label: 'Nothing: a task of its own' },
      ...(parentHere ? [{ value: 'group', label: headlineText(groupParent), detail: 'Suggested with it' }] : []),
      ...suggestedHere,
      ...open,
    ];
  }, [tasks, projectId, item.parent_item_id, item.under_task, groupParent]);

  const pickProject = (value: string) => {
    setProjectId(value);
    // What it went under lives in the old project: it starts as a task of its own there.
    if (value !== item.project_id) setUnder('');
    else setUnder(startUnder);
  };

  const add = () => {
    const edits: ChangeEdits = {};
    if (title.trim() && title.trim() !== (item.title ?? '')) edits.title = title.trim();
    if (isTask) {
      if ((due || null) !== (item.due_date ?? null)) edits.due_date = due || null;
      if (projectId && projectId !== item.project_id) edits.project_id = projectId;
      if ((assignee || null) !== (item.suggested_assignee?.id ?? null)) edits.suggested_assignee_id = assignee || null;
      if (under !== startUnder) {
        if (under === 'group') { /* as suggested */ } else if (under === '') {
          if (item.parent_item_id) edits.parent_item = null;
          else edits.parent_task_id = null;
        } else edits.parent_task_id = under;
      }
    } else {
      if ((remindOn || null) !== (item.remind_on ?? null)) edits.remind_on = remindOn || null;
      if (remindOn && (remindAt || null) !== (item.remind_at ?? null)) edits.remind_at = remindAt || null;
    }
    onAdd(item, edits);
    onClose();
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={isTask ? 'Change this task' : 'Change this reminder'}
      size="md"
      primaryAction={{ label: isTask ? (hasPieces ? 'Add with subtasks' : 'Add task') : 'Set reminder', onClick: add, disabled: !title.trim() || (isTask && !projectId) }}
    >
      <div className="space-y-4">
        <TextInput label="Title" value={title} onChange={setTitle} maxLength={500} autoFocus />
        {isTask ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <DateInput label="Due" value={due} onChange={setDue} clearable />
              <Select label="For" visibleLabel="For" value={assignee} onChange={setAssignee} options={peopleOptions} searchable placeholder="Search people" emptyText="No one matches." />
            </div>
            <Select label="Project" visibleLabel="Project" value={projectId} onChange={pickProject} options={projectOptions} searchable placeholder="Search projects" emptyText="No matching projects."
              helperText={hasPieces ? 'Its subtasks move with it.' : item.parent_item_id && under === 'group' ? 'A subtask stays in its parent\'s project. Moving it makes it a task of its own.' : undefined} />
            {!hasPieces && (
              <Select label="Under" visibleLabel="Under" value={under} onChange={setUnder} options={underOptions} searchable placeholder="Search open tasks" emptyText="No open task matches."
                helperText="An open task of the project, or nothing to make it a task of its own." />
            )}
          </>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <DateInput label="Date" value={remindOn} onChange={setRemindOn} clearable />
            <TimeInput label="Time" value={remindAt} onChange={setRemindAt} disabled={!remindOn} />
          </div>
        )}
      </div>
    </Modal>
  );
}

/**
 * What the policy did not let happen, folded under the card: each with its
 * reason in plain words. Nothing to act on; it says why it is not there.
 */
export function NotDoneList({ items, className = '' }: { items: InboxPlanItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <div className={`min-w-0 ${className}`}>
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open}
        className="inline-flex items-center gap-1 rounded text-[11px] font-medium text-zinc-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
        <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        Not done
        <span className="tabular-nums text-zinc-400">({items.length})</span>
      </button>
      {open && (
        <ul className="mt-1.5 divide-y divide-white/[0.05] overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.02]" aria-label="Not done">
          {items.map((item) => (
            <li key={item.id} className="flex min-w-0 items-start gap-2.5 px-3 py-2">
              <span className="mt-0.5 flex w-4 flex-shrink-0 justify-center" aria-hidden="true">{GROUP_ICON[planItemKind(item.type).group](13, 'text-zinc-500')}</span>
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm leading-snug text-zinc-300 [overflow-wrap:anywhere]">{headlineText(item)}</p>
                <p className="mt-0.5 break-words text-[11px] leading-snug text-zinc-400 [overflow-wrap:anywhere]">{item.decision_reason ?? 'Not allowed here.'}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
