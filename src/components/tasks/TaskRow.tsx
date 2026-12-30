'use client';

import { DelayedPill } from '@/components/delays/DelayedPill';
import { Pill } from '@/components/ui/Pill';
import { Task } from '@/lib/types';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { StatusBadge, PriorityBadge, TaskTypeBadge } from '@/components/ui/Badge';
import { AvatarGroup } from '@/components/ui/Avatar';
import { CheckSquare, MessageSquare, MoreHorizontal, Paperclip, Trash2, Clock, Lock, FileQuestion } from 'lucide-react';
import { useState, useRef } from 'react';
import { Popover } from '@/components/ui/Popover';
import { TaskLinkCountBadges, useTaskLinkCounts } from '@/components/inbox/TaskSourceEmails';
import { UnreadLabel } from './TaskUnread';
import { ProjectSectionTag, useTaskProjectSectionName } from '@/components/project-sections/ProjectSectionBits';
import { subtaskProgress } from '@/lib/subtasks';
import { lastActivityAt, taskTimesTooltip, timeAgo } from '@/lib/task-times';
import { useTaskWarmer } from '@/lib/reads';
import { useTaskFileCount } from './task-file-counts';
import { TaskRepeatIcon } from '@/components/schedules/TaskRepeatIcon';
import { useMoveTaskMenuAction } from './MoveTaskDialog';
import { useAskAiAction } from '@/components/chat/useAskAi';
import { Tooltip } from '@/components/ui/Tooltip';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { TaskDates } from './TaskDates';
import { hasPermission, canEditTask, canManageAllTasks, isModuleEnabled } from '@/lib/access-control';
import { previewText } from '@/lib/link-text';

/**
 * The ONE column template the list header and every row share. The old
 * layout was two hand-maintained flex stacks whose widths drifted until the
 * row grew an Updated column the header never heard about, shifting every
 * label after Comments onto the wrong data. A shared grid makes that class
 * of bug impossible: hidden-below-xl cells (Tags, Updated) drop out of the
 * grid flow on both sides at once, so alignment holds at every breakpoint.
 *
 * Columns: select | title | assignees | priority | updated(xl) | due |
 * menu. Status is conveyed by the list's group headers. Tags, counts, and
 * state chips render inline after the title only when they exist: a
 * dedicated column for any of them sat empty on most rows and left its
 * header floating over dead space.
 */
export function listGrid(priority: boolean, updated: boolean) {
  const regular = priority ? 'grid-cols-[16px_minmax(0,1fr)_80px_88px_112px_32px]' : 'grid-cols-[16px_minmax(0,1fr)_80px_112px_32px]';
  const wide = priority ? 'xl:grid-cols-[16px_minmax(0,1fr)_80px_88px_84px_112px_32px]' : 'xl:grid-cols-[16px_minmax(0,1fr)_80px_84px_112px_32px]';
  return `items-center gap-x-4 px-4 ${regular} ${updated ? wide : ''}`;
}

interface TaskRowProps {
  showStatus?: boolean;
  priorityColumn?: boolean;
  updatedColumn?: boolean;
  task: Task;
  onView?: (task: Task) => void;
  onDelete?: (id: string) => void;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
  /** Why a filter shows this row: some of its subtasks matched ("2 yours"). */
  matchLabel?: string;
}

export function TaskRow({ task, showStatus, priorityColumn = true, updatedColumn = true, onView, onDelete, matchLabel }: TaskRowProps) {
  const { team, tasks, getSubtasks, getTaskUpdate } = useApp();
  const warmTask = useTaskWarmer();
  const { teamMemberId, access } = useAuth();
  const [showMenu, setShowMenu] = useState(false);
  const linkCounts = useTaskLinkCounts(task.id);
  const fileCount = useTaskFileCount(task.id);
  const menuBtnRef = useRef<HTMLButtonElement>(null);

  const isAgentsEnabled = isModuleEnabled(access, 'agents');
  const canManageAgents = hasPermission(access, 'agents.manage');

  const assignees = team.filter(m => task.assignee_ids.includes(m.id));
  // A subtask listed on its own (My Tasks, a filtered list) names its parent.
  const parent = task.parent_task_id ? tasks.find(t => t.id === task.parent_task_id) : undefined;
  const canEdit = canEditTask(access, task, teamMemberId, parent);
  // The section it is in, named; a subtask names its parent instead, which carries it.
  const projectSectionName = useTaskProjectSectionName(task);
  const canDelete = canManageAllTasks(access);
  const moveMenu = useMoveTaskMenuAction(task, canEdit);
  const menuActions = [...useAskAiAction(task), ...moveMenu.actions];

  const childTasks = getSubtasks(task.id);
  const subtasks = subtaskProgress(childTasks);
  const lastAt = lastActivityAt(task, childTasks, getTaskUpdate(task.id));

  // Mobile card view. The list container draws the dividers, so the card
  // itself has no border: a border here doubled up into a heavy double rule.
  return (
    <>
    <div
      className="lg:hidden p-3 hover:bg-white/[0.03] transition-colors cursor-pointer"
      onClick={() => onView?.(task)}
      {...warmTask(task.id)}
    >
      <div className="flex items-start gap-3">
        {/* Status indicator */}
        <div className="pt-1">
          <div className={`w-2.5 h-2.5 rounded-full ${
            task.status === 'done' ? 'bg-emerald-500' :
            task.status === 'in_progress' ? 'bg-brand-500' :
            task.status === 'in_review' ? 'bg-amber-500' :
            task.status === 'backlog' ? 'border border-dashed border-zinc-400' :
            'bg-zinc-300'
          }`} />
        </div>

        {/* Main content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 break-words font-medium text-white text-sm leading-tight">
              {parent && (
                <span className="block mb-0.5 text-xs font-normal text-zinc-400 truncate">
                  <span className="sr-only">Subtask of </span><span aria-hidden="true">In </span>{parent.title}
                </span>
              )}
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onView?.(task); }}
                className="max-w-full rounded text-left hover:text-brand-300 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
              >
                {task.title}
              </button>
              <span className="mt-1 flex"><UnreadLabel task={task} /></span>
            </h3>
            {(menuActions.length > 0 || canDelete) && <button
              ref={menuBtnRef}
              onClick={(e) => { e.stopPropagation(); setShowMenu(!showMenu); }}
              className="p-1 rounded text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.06] flex-shrink-0"
              aria-label="Task actions"
            >
              <MoreHorizontal size={16} />
            </button>}
          </div>

          {task.description && (
            <p className="hidden sm:line-clamp-1 text-xs text-zinc-400 mt-1">{previewText(task.description)}</p>
          )}

          {!showStatus && projectSectionName && !parent && (
            <div className="mt-1.5 flex min-w-0"><ProjectSectionTag name={projectSectionName} /></div>
          )}

          {/* Tags */}
          {task.tags.length > 0 && (
            <div className="hidden sm:flex flex-wrap gap-1 mt-2">
              {task.tags.slice(0, 3).map((tag) => (
                <span
                  key={tag}
                  className="max-w-full truncate px-1.5 py-0.5 text-[11px] bg-white/[0.06] text-zinc-300 rounded"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}

          {/* Meta info row; assignees lead it rather than sitting on a
              lonely row of their own below. */}
          <div className="flex items-center gap-x-2 gap-y-1.5 sm:gap-3 mt-1.5 flex-wrap">
            {assignees.length > 0 && (
              <AvatarGroup users={assignees} max={3} size="xs" />
            )}
            {priorityColumn && <span className={task.priority === 'medium' || task.priority === 'low' ? 'hidden sm:inline-flex' : 'inline-flex'}><PriorityBadge priority={task.priority} /></span>}
            <StatusBadge status={task.status} />
            {isAgentsEnabled && canManageAgents && task.task_type && (
              <TaskTypeBadge taskType={task.task_type} />
            )}
            {isAgentsEnabled && canManageAgents && task.ai_readiness === 'needs_spec' && (
              <Pill tone="info">
                <FileQuestion size={10} aria-hidden="true" />
                Needs spec
              </Pill>
            )}
            {task.status !== 'done' && (task.blocked_by_ids || []).some(id => tasks.find(t => t.id === id)?.status !== 'done') && (
              <Pill tone="waiting">
                <Lock size={10} />
                Blocked
              </Pill>
            )}

            <DelayedPill task={task} />

            <TaskDates task={task} />

            {subtasks.total > 0 && (
              <span className="text-xs text-zinc-400 flex items-center gap-1">
                <CheckSquare size={12} aria-hidden="true" />
                {subtasks.done}/{subtasks.total}<span className="sr-only"> subtasks done</span>
                {matchLabel && <span className="text-brand-300">· {matchLabel}</span>}
              </span>
            )}

            {task.comments.length > 0 && (
              <span className="text-xs text-zinc-400 flex items-center gap-1">
                <MessageSquare size={12} />
                {task.comments.length}
              </span>
            )}

            <TaskLinkCountBadges counts={linkCounts} className="text-xs text-zinc-400 flex items-center gap-1" iconSize={12} />

            {fileCount > 0 && (
              <span className="text-xs text-zinc-400 flex items-center gap-1">
                <Paperclip size={12} aria-hidden="true" />
                <span className="sr-only">{fileCount} file{fileCount === 1 ? '' : 's'}</span>
                <span aria-hidden="true">{fileCount}</span>
              </span>
            )}

            {!task.parent_task_id && <TaskRepeatIcon taskId={task.id} size={12} className="text-zinc-400" />}

            {updatedColumn && <Tooltip content={taskTimesTooltip(task.created_at, lastAt)}>
              <span className="text-xs text-zinc-500 hidden sm:flex items-center gap-1 whitespace-nowrap">
                <Clock size={12} />
                {timeAgo(lastAt)}
              </span>
            </Tooltip>}
          </div>

        </div>
      </div>

      {/* Actions menu */}
      {(canDelete || menuActions.length > 0) && (
        <Popover
          anchorRef={menuBtnRef}
          open={showMenu}
          onClose={() => setShowMenu(false)}
          align="end"
          width={176}
          className="bg-surface-raised rounded-lg shadow-xl border border-white/[0.08] py-1"
        >
          {menuActions.map((action) => (
            <button
              key={action.label}
              onClick={(e) => { e.stopPropagation(); setShowMenu(false); action.onClick(); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-zinc-200 hover:bg-white/[0.06]"
            >
              {action.icon}
              {action.label}
            </button>
          ))}
          {canDelete && <button
            onClick={(e) => { e.stopPropagation(); onDelete?.(task.id); setShowMenu(false); }}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-400 hover:bg-red-500/15"
          >
            <Trash2 size={14} />
            Delete
          </button>}
        </Popover>
      )}
    </div>
    {/* Outside the row: a click in the dialog must not open the task. */}
    {moveMenu.dialog}
    </>
  );
}

/* Desktop table row view. Every cell below maps 1:1, in order, onto
   listGrid. Add or remove a column there and here together. */
export function TaskRowDesktop({ task, showStatus, priorityColumn = true, updatedColumn = true, onView, onDelete, selected, onToggleSelect, matchLabel }: TaskRowProps) {
  const { team, tasks, getSubtasks, getTaskUpdate } = useApp();
  const warmTask = useTaskWarmer();
  const { teamMemberId, access } = useAuth();
  const [showMenu, setShowMenu] = useState(false);
  const linkCounts = useTaskLinkCounts(task.id);
  const fileCount = useTaskFileCount(task.id);
  const menuBtnRef = useRef<HTMLButtonElement>(null);

  const isAgentsEnabled = isModuleEnabled(access, 'agents');
  const canManageAgents = hasPermission(access, 'agents.manage');

  const assignees = team.filter(m => task.assignee_ids.includes(m.id));
  // A subtask listed on its own (My Tasks, a filtered list) names its parent.
  const parent = task.parent_task_id ? tasks.find(t => t.id === task.parent_task_id) : undefined;
  const canEdit = canEditTask(access, task, teamMemberId, parent);
  // The section it is in, named; a subtask names its parent instead, which carries it.
  const projectSectionName = useTaskProjectSectionName(task);
  const canDelete = canManageAllTasks(access);
  const moveMenu = useMoveTaskMenuAction(task, canEdit);
  const menuActions = [...useAskAiAction(task), ...moveMenu.actions];

  const childTasks = getSubtasks(task.id);
  const subtasks = subtaskProgress(childTasks);
  const lastAt = lastActivityAt(task, childTasks, getTaskUpdate(task.id));
  const isBlocked = task.status !== 'done' && (task.blocked_by_ids || []).some(id => tasks.find(t => t.id === id)?.status !== 'done');
  // Only a task meant for the dev agent and still waiting on its spec is
  // flagged; a person's task (most tasks) carries no readiness chip.
  const showSpecChip = isAgentsEnabled && canManageAgents && task.ai_readiness === 'needs_spec';

  // Every bulk action edits the task, so only rows the viewer can edit are
  // selectable; a read-only row never joins a bulk edit it would fail.
  const selectable = !!onToggleSelect && canEdit;

  // The row surface toggles SELECTION (the checkbox is a small target and
  // selection is the bulk-action gesture); the title alone opens the task.
  // Rows without selection keep click-to-open everywhere.
  const handleRowClick = () => {
    if (selectable) onToggleSelect?.(task.id);
    else onView?.(task);
  };

  return (
    <>
    <div
      className={`hidden lg:grid ${listGrid(priorityColumn, updatedColumn)} py-2.5 bg-surface-raised hover:bg-white/[0.03] transition-colors group cursor-pointer ${selected ? 'bg-brand-500/[0.06]' : ''}`}
      onClick={handleRowClick}
      {...warmTask(task.id)}
    >
      {/* Select */}
      <div className="flex items-center">
        {selectable && (
          <span onClick={(e) => e.stopPropagation()} className="inline-flex">
            <Checkbox
              size="sm"
              checked={selected || false}
              onChange={() => onToggleSelect?.(task.id)}
              ariaLabel={`Select ${task.title}`}
            />
          </span>
        )}
      </div>

      {/* Title, one line, with meta that only appears when it exists. The
          description belongs to the detail panel: in a scanning view it was
          a wall of prose that drowned the titles. */}
      <div className="min-w-0 flex items-center gap-2">
        <h3 className="min-w-0">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onView?.(task); }}
            className="flex max-w-full items-center gap-1.5 font-medium text-white text-sm text-left hover:text-brand-300 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 rounded"
          >
            <span className="truncate">{task.title}</span>
          </button>
        </h3>
        {parent && (
          <span className="min-w-0 shrink-[4] truncate text-xs text-zinc-500">
            <span className="sr-only">Subtask of </span><span aria-hidden="true">in </span>{parent.title}
          </span>
        )}
        {showStatus && <StatusBadge status={task.status} />}
        {!showStatus && projectSectionName && !parent && <ProjectSectionTag name={projectSectionName} className="shrink-[4] max-w-[180px]" />}
        <span className="min-w-4 shrink-[30] empty:hidden"><UnreadLabel task={task} /></span>
        {isBlocked && (
          <Tooltip content="Blocked by another task">
            <Pill tone="waiting">
              <Lock size={10} />
            </Pill>
          </Tooltip>
        )}
        <DelayedPill task={task} className="flex-shrink-0" />
        {showSpecChip && (
          <Tooltip content="Needs spec: meant for the dev agent, spec not written yet">
            <span role="img" aria-label="Needs spec" className="inline-flex flex-shrink-0">
              <Pill tone="info" icon={<FileQuestion />}>{null}</Pill>
            </span>
          </Tooltip>
        )}
        {subtasks.total > 0 && (
          <Tooltip content={`${subtasks.done} of ${subtasks.total} subtasks complete`}>
            <span className="flex items-center gap-1 text-xs text-zinc-500 flex-shrink-0 cursor-default">
              <CheckSquare size={12} aria-hidden="true" />
              {subtasks.done}/{subtasks.total}<span className="sr-only"> subtasks done</span>
              {matchLabel && <span className="text-brand-300">· {matchLabel}</span>}
            </span>
          </Tooltip>
        )}
        {task.comments.length > 0 && (
          <Tooltip content={`${task.comments.length} comment${task.comments.length === 1 ? '' : 's'}`}>
            <span className="flex items-center gap-1 text-xs text-zinc-500 flex-shrink-0 cursor-default">
              <MessageSquare size={12} />
              {task.comments.length}
            </span>
          </Tooltip>
        )}
        <TaskLinkCountBadges counts={linkCounts} className="flex items-center gap-1 text-xs text-zinc-500 flex-shrink-0 cursor-default" iconSize={12} />
        {fileCount > 0 && (
          <Tooltip content={`${fileCount} file${fileCount === 1 ? '' : 's'}`}>
            <span className="flex items-center gap-1 text-xs text-zinc-500 flex-shrink-0 cursor-default">
              <Paperclip size={12} aria-hidden="true" />
              <span className="sr-only">{fileCount} file{fileCount === 1 ? '' : 's'}</span>
              <span aria-hidden="true">{fileCount}</span>
            </span>
          </Tooltip>
        )}
        {!task.parent_task_id && <TaskRepeatIcon taskId={task.id} size={12} className="text-zinc-500" />}
        {task.tags.slice(0, 2).map(tag => (
          <span
            key={tag}
            className="px-1.5 py-0.5 text-[11px] bg-white/[0.06] text-zinc-400 rounded min-w-7 shrink-[10] truncate max-w-[80px]"
          >
            {tag}
          </span>
        ))}
        {task.tags.length > 2 && (
          <Tooltip content={task.tags.slice(2).join(', ')}>
            <span className="text-[11px] text-zinc-500 flex-shrink-0 cursor-default">+{task.tags.length - 2}</span>
          </Tooltip>
        )}
      </div>

      {/* Assignees */}
      <div className="flex">
        {assignees.length > 0 && (
          <Tooltip content={`Assigned to ${assignees.map(a => a.name).join(', ')}`}>
            <AvatarGroup users={assignees} max={2} size="xs" />
          </Tooltip>
        )}
      </div>

      {/* Priority */}
      {priorityColumn && <div className="overflow-hidden">
        <PriorityBadge priority={task.priority} />
      </div>}

      {/* Updated (xl only) */}
      {updatedColumn && <div className="hidden xl:block">
        <Tooltip content={taskTimesTooltip(task.created_at, lastAt)}>
          <span className="text-xs text-zinc-500 whitespace-nowrap">
            {timeAgo(lastAt)}
          </span>
        </Tooltip>
      </div>}

      <div><TaskDates task={task} /></div>

      {/* Actions */}
      <div className="relative">
        {(canDelete || menuActions.length > 0) && <>
          <button
            ref={menuBtnRef}
            onClick={(e) => { e.stopPropagation(); setShowMenu(!showMenu); }}
            className="p-1.5 rounded text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.06] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-all"
            aria-label="Task actions"
          >
            <MoreHorizontal size={16} />
          </button>

          <Popover
            anchorRef={menuBtnRef}
            open={showMenu}
            onClose={() => setShowMenu(false)}
            align="end"
            width={176}
            className="bg-surface-raised rounded-lg shadow-xl border border-white/[0.08] py-1"
          >
            {menuActions.map((action) => (
              <button
                key={action.label}
                onClick={(e) => { e.stopPropagation(); setShowMenu(false); action.onClick(); }}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-zinc-200 hover:bg-white/[0.06]"
              >
                {action.icon}
                {action.label}
              </button>
            ))}
            {canDelete && <button
              onClick={(e) => { e.stopPropagation(); onDelete?.(task.id); setShowMenu(false); }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-400 hover:bg-red-500/15"
            >
              <Trash2 size={14} />
              Delete
            </button>}
          </Popover>
        </>}
      </div>
    </div>
    {/* Outside the row: a click in the dialog must not select or open it. */}
    {moveMenu.dialog}
    </>
  );
}
