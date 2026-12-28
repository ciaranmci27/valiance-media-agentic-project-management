'use client';

import { useRef, useState } from 'react';
import { Calendar, CircleAlert, Check, Edit, Trash2, UserRound } from 'lucide-react';
import { useReadinessWarning } from './useReadinessWarning';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useTaskWarmer } from '@/lib/reads';
import type { Task } from '@/lib/types';
import { canBeAssignedInProject } from '@/lib/access-control';
import { subtaskRights } from '@/lib/my-task-rows';
import { taskIsOverdue } from '@/lib/project-metrics';
import { TASK_STATUS_LABELS } from '@/lib/task-copy';
import { formatCalendarDay } from '@/lib/time-format';
import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { useAskAiAction } from '@/components/chat/useAskAi';
import { Avatar, AvatarGroup } from '@/components/ui/Avatar';
import { PriorityBadge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { DateInput, useDateInputTrigger } from '@/components/ui/inputs/DateInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import { DelayedPill } from '@/components/delays/DelayedPill';
import { NewDatePanel } from '@/components/delays/NewDatePanel';
import { useSubtaskMenuActions } from './MakeSubtaskDialog';
import { SUBTASK_STATUS_RING } from './SubtaskRing';
import { PickField } from './TaskFields';

interface SubtaskRowProps {
  task: Task;
  parent: Task;
  onOpen: (task: Task) => void;
  className?: string;
  board?: boolean;
  unread?: boolean;
  context?: string;
  showPriority?: boolean;
  review?: () => void;
  /** Late in started work: a button that asks for its new date. */
  redate?: boolean;
}

const controlSize = 'min-h-9 min-w-8 pointer-coarse:min-h-10 pointer-coarse:min-w-10';
const focus = 'rounded-md hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500';

function BoardDateMenu({ dateLabel, actions, ...menu }: {
  label: string;
  triggerClassName: string;
  dateLabel: string;
  actions: RowAction[];
}) {
  const { triggerRef, openPicker, disabled } = useDateInputTrigger();
  return (
    <RowActionsMenu
      {...menu}
      triggerRef={triggerRef}
      actions={[
        { label: dateLabel, icon: <Calendar size={14} />, onClick: openPicker, disabled },
        ...(disabled ? actions.map(action => ({ ...action, disabled: true })) : actions),
      ]}
    />
  );
}

export function SubtaskRow({ task, parent, onOpen, className = '', board = false, unread, context, showPriority, review, redate }: SubtaskRowProps) {
  const { allTasks, team, getProject, updateTask, deleteTask, taskUnread } = useApp();
  const { access, teamMemberId } = useAuth();
  const warm = useTaskWarmer();
  const undo = useUndoTrash();
  const rights = subtaskRights(access, teamMemberId, task, parent);
  const project = getProject(task.project_id);
  const people = team.filter(member => task.assignee_ids.includes(member.id));
  const names = people.map(member => member.name).join(', ') || 'Unassigned';
  const done = task.status === 'done';
  const overdue = taskIsOverdue(task);
  const [draft, setDraft] = useState<string | null>(null);
  const title = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  /** A step of started work getting later: what moves with it, and why, before it is saved. */
  const [newDate, setNewDate] = useState<{ due?: string } | null>(null);
  const ask = useAskAiAction(task);
  const move = useSubtaskMenuActions(task, rights.edit);
  const actions: RowAction[] = [
    ...(rights.edit ? [{ label: 'Rename', icon: <Edit size={14} />, onClick: () => setDraft(task.title) }] : []),
    ...ask,
    ...move.actions,
  ];
  if (rights.trash) actions.push({
    label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', divider: true,
    onClick: async () => {
      if (await deleteTask(task.id)) undo('tasks', task.id, { message: 'Subtask moved to Trash' });
    },
  });

  const pending = useRef(false);
  const save = async (changes: Partial<Task>) => {
    if (pending.current) return false;
    pending.current = true;
    setSaving(true);
    try {
      return await updateTask(task.id, changes);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const finishRename = async (cancel = false, restoreFocus = false) => {
    if (saving) return;
    const value = draft?.trim();
    if (!cancel && value && value !== task.title && !await save({ title: value })) return;
    setDraft(null);
    if (restoreFocus) requestAnimationFrame(() => title.current?.focus());
  };
  const readiness = useReadinessWarning(task.id, allTasks, () => rights.edit && !saving ? [task] : [], ({ status }) => void save({ status }));
  const status = TASK_STATUS_LABELS[task.status];
  const dueLabel = task.start_date && task.start_date === task.due_date ? 'Start and due' : 'Due';
  const date = task.due_date ? formatCalendarDay(task.due_date) : 'Add due date';
  const due = task.due_date ? `${dueLabel} ${date}${overdue ? ', overdue' : ''}` : date;
  const details = task.start_date && task.start_date !== task.due_date
    ? `${status} · Start ${formatCalendarDay(task.start_date)}` : status;
  const dateClass = `max-w-24 px-1 text-center text-xs [overflow-wrap:anywhere] ${overdue ? 'text-red-300' : 'text-zinc-400'}`;
  const changed = unread || taskUnread(task);
  const menu = {
    label: `More actions for ${task.title}`,
    triggerClassName: `flex items-center justify-center ${controlSize}`,
  };
  const dateProps = {
    compact: { label: date }, clearable: true, disabled: saving,
    minDate: task.start_date || undefined, value: task.due_date || '',
    onChange: (value: string) => {
      if (task.template_run_id && !done && task.due_date && value > task.due_date.slice(0, 10)) setNewDate({ due: value });
      else void save({ due_date: value || null });
    },
  };
  return (
    <div className={`@container min-w-0 rounded-lg hover:bg-white/[0.03] ${className}`} aria-busy={saving}>
      {readiness.dialog}
      <div className="flex flex-wrap items-center px-0.5">
        <div className={`flex min-w-0 items-center ${board ? 'flex-[1_1_5.5rem]' : 'flex-[1_1_10rem]'}`}>
          <Tooltip content={details} className="shrink-0">
            <button
              type="button"
              disabled={!rights.edit || saving}
              aria-label={`Mark "${task.title}" ${done ? 'not done' : 'done'}`}
              aria-pressed={done}
              onClick={() => readiness.ask({ status: done ? 'todo' : 'done' })}
              className={`flex size-8 pointer-coarse:size-10 items-center justify-center ${focus}`}
            >
              <span className={`flex h-4 w-4 items-center justify-center rounded-full ${done ? 'bg-emerald-500' : SUBTASK_STATUS_RING[task.status]}`}>
                {done && <Check size={12} strokeWidth={3} className="text-white" aria-hidden="true" />}
              </span>
            </button>
          </Tooltip>
          {draft !== null && rights.edit ? (
            <TextInput
              className="min-w-0 flex-1"
              autoFocus
              aria-label="Rename subtask"
              value={draft}
              readOnly={saving}
              onChange={setDraft}
              onBlur={() => void finishRename()}
              onKeyDown={event => {
                if (event.key !== 'Escape' && event.key !== 'Enter') return;
                event.stopPropagation();
                event.preventDefault();
                void finishRename(event.key === 'Escape', true);
              }}
            />
          ) : (
            <button
              ref={title}
              type="button"
              className={`@container min-w-0 flex-1 min-h-9 pointer-coarse:min-h-10 text-left px-1 py-1 ${focus}`}
              {...warm(task.id)}
              onClick={() => onOpen(task)}
              aria-keyshortcuts={rights.edit ? 'F2' : undefined}
              onKeyDown={event => {
                if (event.key === 'F2' && rights.edit && !saving) {
                  event.preventDefault();
                  setDraft(task.title);
                }
              }}
            >
              <span className={`${board ? 'line-clamp-3' : 'line-clamp-2'} [overflow-wrap:anywhere] text-sm ${done ? 'text-zinc-400 line-through' : 'text-zinc-200'}`}>
                {board && overdue && <CircleAlert size={13} role="img" aria-label="Overdue" className="mr-1 inline align-text-bottom text-red-300" />}
                {changed && <span className="text-brand-300">● <span className="sr-only">Updated </span></span>}
                {task.title}
              </span>
              <span className="sr-only"> {details}</span>
              {board && task.due_date && (
                <span className={`mt-0.5 flex items-center gap-1 text-xs ${overdue ? 'text-red-300' : 'text-zinc-400'}`}>
                  <Calendar size={12} aria-hidden="true" className="hidden shrink-0 @[7rem]:block" />
                  <span className="sr-only">{dueLabel} </span>{date}
                </span>
              )}
              {context && <span className="block text-xs text-zinc-400 [overflow-wrap:anywhere]">{context}</span>}
            </button>
          )}
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end">
          {review && <button type="button" className={`min-h-10 px-1 text-xs text-brand-300 ${focus}`} onClick={review}>Review</button>}
          <DelayedPill task={task} className="mr-1" />
          {redate && task.template_run_id && overdue && rights.edit && <Button variant="secondary" aria-label={`Set a new date for ${task.title}`} className="mr-1" onClick={() => setNewDate({})}>Set new date</Button>}
          {showPriority && <PriorityBadge priority={task.priority} />}
          {!board && (rights.edit ? (
            <DateInput {...dateProps} title={due} ariaLabel={`${task.title}, ${due}`} inputClassName={`${controlSize} ${dateClass}`} />
          ) : task.due_date && (
            <Tooltip content={due}>
              <span className={dateClass}>
                <span className="sr-only">{dueLabel} </span>{date}
                {overdue && <span className="sr-only">, overdue</span>}
              </span>
            </Tooltip>
          ))}
          <Tooltip content={names}>
            <PickField
              label={`Assignees for ${task.title}, ${names}`}
              className="flex min-w-8 justify-center pointer-coarse:min-w-10"
              triggerClassName={`flex items-center justify-center ${controlSize} text-zinc-400 ${focus}`}
              display={people.length ? <AvatarGroup users={people} max={2} size="xs" /> : <UserRound size={16} aria-label={names} />}
              multiple
              selected={task.assignee_ids}
              canEdit={rights.assign && !!project && !saving}
              options={rights.assign && project ? team.filter(member => task.assignee_ids.includes(member.id) || canBeAssignedInProject(member, project))
                .map(member => ({ value: member.id, label: member.name, leading: <Avatar name={member.name} src={member.avatar || undefined} size="xs" /> })) : []}
              onChange={assignee_ids => void save({ assignee_ids })}
            />
          </Tooltip>
          {draft === null && board && rights.edit ? (
            <DateInput {...dateProps}>
              <BoardDateMenu {...menu} actions={actions} dateLabel={task.due_date ? 'Change due date' : 'Add due date'} />
            </DateInput>
          ) : actions.length > 0 && !saving && draft === null && (
            <RowActionsMenu {...menu} actions={actions} />
          )}
        </div>
      </div>
      {move.dialog}
      {newDate && <NewDatePanel task={task} due={newDate.due} onClose={() => setNewDate(null)} />}
    </div>
  );
}
