'use client';

import { useRef, useState } from 'react';
import { Check, Edit, Trash2, UserRound } from 'lucide-react';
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
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import { useSubtaskMenuActions } from './MakeSubtaskDialog';
import { SUBTASK_STATUS_RING } from './SubtaskRing';
import { INLINE_DATE_CLASS, PickField } from './TaskFields';

interface SubtaskRowProps {
  task: Task;
  parent: Task;
  onOpen: (task: Task) => void;
  className?: string;
  unread?: boolean;
  context?: string;
  showPriority?: boolean;
  review?: () => void;
}

const focus = 'rounded-md hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500';

export function SubtaskRow({ task, parent, onOpen, className = '', unread, context, showPriority, review }: SubtaskRowProps) {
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
  const changed = unread || taskUnread(task);
  return (
    <div className={`@container min-w-0 rounded-lg hover:bg-white/[0.03] ${className}`} aria-busy={saving}>
      {readiness.dialog}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] @md:grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-x-1 px-1 py-0.5">
        <button
          type="button"
          disabled={!rights.edit || saving}
          aria-label={`Mark "${task.title}" ${done ? 'not done' : 'done'}`}
          aria-pressed={done}
          onClick={() => readiness.ask({ status: done ? 'todo' : 'done' })}
          className={`flex h-10 w-9 items-center justify-center ${focus}`}
        >
          <span className={`flex h-4 w-4 items-center justify-center rounded-full ${done ? 'bg-emerald-500' : SUBTASK_STATUS_RING[task.status]}`}>
            {done && <Check size={12} strokeWidth={3} className="text-white" aria-hidden="true" />}
          </span>
        </button>
        {draft !== null && rights.edit ? (
          <TextInput
            size="sm"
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
            className={`min-w-0 min-h-10 text-left px-1 ${focus}`}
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
            <span className={`block break-words text-sm ${done ? 'text-zinc-400 line-through' : 'text-zinc-200'}`}>
              {changed && <span className="text-brand-300">● <span className="sr-only">Updated </span></span>}
              {task.title}
            </span>
            <span className="block break-words text-xs text-zinc-400">
              {context || status}
              {task.start_date && task.start_date !== task.due_date && <span> · Start {formatCalendarDay(task.start_date)}</span>}
              {overdue && <span className="text-red-300"> · Overdue</span>}
            </span>
          </button>
        )}
        <div className="col-start-2 col-span-2 row-start-2 @md:col-start-3 @md:col-span-1 @md:row-start-1 flex flex-wrap items-center gap-x-2 pl-1">
          {review && <button type="button" className={`min-h-10 px-1 text-xs text-brand-300 ${focus}`} onClick={review}>Review</button>}
          {showPriority && <PriorityBadge priority={task.priority} />}
          {task.due_date && rights.edit && <span className="text-xs text-zinc-400">{dueLabel}</span>}
          {rights.edit ? (
            <DateInput
              size="sm"
              clearable
              disabled={saving}
              minDate={task.start_date || undefined}
              value={task.due_date || ''}
              placeholder="Add due date"
              ariaLabel={`${task.title}, ${task.due_date ? dueLabel + ' ' : ''}${date}`}
              onChange={value => void save({ due_date: value || null })}
              inputClassName={`${INLINE_DATE_CLASS} min-h-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${overdue ? '[&>span]:!text-red-300' : ''}`}
            />
          ) : task.due_date && <span className={`text-xs ${overdue ? 'text-red-300' : 'text-zinc-400'}`}>{dueLabel} {date}</span>}
          <Tooltip content={names}>
            <PickField
              label={`Assignees for ${task.title}, ${names}`}
              className="shrink-0"
              triggerClassName={`flex items-center justify-center min-h-10 min-w-10 text-zinc-400 ${focus}`}
              display={people.length ? <AvatarGroup users={people} max={2} size="xs" /> : <UserRound size={16} aria-label={names} />}
              multiple
              selected={task.assignee_ids}
              canEdit={rights.assign && !!project && !saving}
              options={rights.assign && project ? team.filter(member => task.assignee_ids.includes(member.id) || canBeAssignedInProject(member, project))
                .map(member => ({ value: member.id, label: member.name, leading: <Avatar name={member.name} src={member.avatar || undefined} size="xs" /> })) : []}
              onChange={assignee_ids => void save({ assignee_ids })}
            />
          </Tooltip>
        </div>
        {actions.length > 0 && !saving && draft === null && (
          <div className="col-start-3 row-start-1 @md:col-start-4">
            <RowActionsMenu actions={actions} label={`More actions for ${task.title}`} triggerClassName="min-h-10 min-w-10 flex items-center justify-center" />
          </div>
        )}
      </div>
      {move.dialog}
    </div>
  );
}
