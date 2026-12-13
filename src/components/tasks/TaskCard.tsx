'use client';

import { Pill } from '@/components/ui/Pill';
import { useId, useState } from 'react';
import { Task } from '@/lib/types';
import { ProjectSectionTag, useTaskProjectSectionName } from '@/components/project-sections/ProjectSectionBits';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { PriorityBadge, StatusBadge } from '@/components/ui/Badge';
import { Avatar, AvatarGroup } from '@/components/ui/Avatar';
import { Calendar, Check, ChevronDown, History, MessageSquare, Paperclip, Trash2, Lock, FileQuestion, ArrowRight, ClipboardCopy, Link2, Hash, PanelRight, BellRing, Plus, CircleCheck, Bot, UserRound, Repeat, LockOpen } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { parseDateOnly, isDateOverdue } from '@/lib/date-utils';
import { hasPermission, canEditTask, canManageAllTasks, isModuleEnabled } from '@/lib/access-control';
import { TASK_STATUS_LABELS, taskAsText, taskUrl, copyText } from '@/lib/task-copy';
import { nextReminderFor, reminderGroup, whenLabel } from '@/lib/reminders';
import { TaskLinkCountBadges, useTaskLinkCounts } from '@/components/inbox/TaskSourceEmails';
import { useTaskFileCount } from './task-file-counts';
import { TaskRepeatIcon } from '@/components/schedules/TaskRepeatIcon';
import { useOpenQuestions, useTaskWarmer } from '@/lib/reads';
import { QuestionCard } from '@/components/questions/QuestionCard';
import { UnreadLabel, useCardUnread } from './TaskUnread';
import { subtaskProgress } from '@/lib/subtasks';
import { createdLabel, lastActivityAt, taskTimesTooltip, timeAgo } from '@/lib/task-times';
import { formatCalendarDay } from '@/lib/time-format';
import { useAskAiAction } from '@/components/chat/useAskAi';
import { useSubtaskMenuActions } from './MakeSubtaskDialog';
import { useMoveTaskMenuAction } from './MoveTaskDialog';
import { SubtaskRing, SUBTASK_STATUS_RING as STATUS_RING } from './SubtaskRing';
import { claimUntil, liveClaim, occurrenceLabel } from '@/lib/claims';
import { previewText } from '@/lib/link-text';

interface TaskCardProps {
  task: Task;
  onView?: (task: Task) => void;
  onDelete?: (id: string) => void;
  /** Move to another column without dragging: the keyboard and touch path. */
  onMove?: (taskId: string, status: Task['status']) => void;
  /** Set when a filter shows this card only because of some of its subtasks. */
  subtaskMatch?: SubtaskMatch;
}

/**
 * Why a filtered board shows a parent: the subtasks that matched, the quiet
 * line saying so ("2 yours"), and whether any of them is still open (a Done
 * parent then stays out of Archive).
 */
export interface SubtaskMatch {
  ids: string[];
  label: string;
  anyOpen: boolean;
}

const MOVE_ORDER: Task['status'][] = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];

// One line in the card's panel: an icon, what it is, and its value on the right.
const PANEL_ROW = 'grid w-full grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2 text-xs';

const shortDate = (date: string) => formatCalendarDay(date);
const longDate = (date: string) => formatCalendarDay(date, { weekday: true });
const daysOverdue = (date: string) => Math.max(1, Math.round((Date.now() - parseDateOnly(date).getTime()) / 86_400_000));
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

// Which cards have their subtasks open, kept per browser so the board looks
// the same when you come back.
const OPEN_TRAYS_KEY = 'board:open-subtask-trays';
// Cards render only once tasks have loaded in the browser, so reading
// storage on the first render cannot disagree with a server render.
function useTrayOpen(taskId: string): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return (JSON.parse(localStorage.getItem(OPEN_TRAYS_KEY) || '[]') as string[]).includes(taskId);
    } catch {
      // Storage unavailable: trays start closed.
      return false;
    }
  });
  const set = (next: boolean) => {
    setOpen(next);
    try {
      const ids = new Set(JSON.parse(localStorage.getItem(OPEN_TRAYS_KEY) || '[]') as string[]);
      if (next) ids.add(taskId); else ids.delete(taskId);
      localStorage.setItem(OPEN_TRAYS_KEY, JSON.stringify([...ids]));
    } catch {
      // Not remembered; it still opens.
    }
  };
  return [open, set];
}

export function TaskCard({ task, onView, onDelete, onMove, subtaskMatch }: TaskCardProps) {
  const { team, tasks, getProject, reminders, getSubtasks, getTaskUpdate, addSubtask, updateTask, releaseTaskClaim } = useApp();
  const cardUnread = useCardUnread();
  const { teamMemberId, access } = useAuth();
  const trayId = useId();
  const [savedTrayOpen, setSavedTrayOpen] = useTrayOpen(task.id);
  // A card a filter found through its subtasks opens its tray for that view
  // only, never touching the saved state: clearing the filter puts the tray
  // back as it was. Closing it holds for the same matches.
  const matchKey = subtaskMatch?.ids.join(',') ?? '';
  const [closedForMatch, setClosedForMatch] = useState<string | null>(null);
  const autoOpen = !!matchKey && closedForMatch !== matchKey;
  const trayOpen = matchKey ? autoOpen : savedTrayOpen;
  const toggleTray = () => {
    if (matchKey) setClosedForMatch(autoOpen ? matchKey : null);
    else setSavedTrayOpen(!savedTrayOpen);
  };
  const matchedIds = new Set(subtaskMatch?.ids ?? []);
  // Phones show the matching subtasks first and the rest behind "Show N more".
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newSubtask, setNewSubtask] = useState('');

  const isAgentsEnabled = isModuleEnabled(access, 'agents');
  const canManageAgents = hasPermission(access, 'agents.manage');

  const assignees = team.filter(m => task.assignee_ids.includes(m.id));
  const nameOf = (id: string) => team.find(m => m.id === id)?.name;
  // Boards show top-level tasks, but a card's access still follows a parent when it has one.
  const parent = task.parent_task_id ? tasks.find(t => t.id === task.parent_task_id) : undefined;
  const canEdit = canEditTask(access, task, teamMemberId, parent);
  // The section it is in, named; a subtask names its parent instead, which carries it.
  const projectSectionName = useTaskProjectSectionName(task);
  const showProjectSection = !!projectSectionName && !parent;
  const canDelete = canManageAllTasks(access);
  const subtaskList = getSubtasks(task.id);
  const subtasks = subtaskProgress(subtaskList);
  const openSubtasks = subtaskList.filter(s => s.status !== 'done');
  const doneSubtasks = subtaskList.filter(s => s.status === 'done');
  // In a filtered view the matching done ones show without asking.
  const shownDone = showDone ? doneSubtasks : doneSubtasks.filter(s => matchedIds.has(s.id));
  const hiddenDone = doneSubtasks.length - shownDone.length;
  const unmatchedShown = matchedIds.size > 0 ? [...openSubtasks, ...shownDone].filter(s => !matchedIds.has(s.id)).length : 0;
  // Done with work still open under it: the card warns.
  const doneWithOpen = task.status === 'done' ? openSubtasks.length : 0;
  const loudPriority = task.priority === 'high' || task.priority === 'urgent';
  const needsSpec = isAgentsEnabled && canManageAgents && task.ai_readiness === 'needs_spec';
  const openBlockers = task.status === 'done' ? [] : (task.blocked_by_ids || [])
    .map(id => tasks.find(t => t.id === id))
    .filter((t): t is Task => !!t && t.status !== 'done');
  const unread = !!cardUnread(task);
  // An incident that keeps happening, and who is working on the task right now.
  const repeats = occurrenceLabel(task);
  const claim = liveClaim(task, team);
  const claimByAgent = !!claim && team.find(m => m.id === claim.memberId)?.role === 'agent';
  const hasBadges = unread || loudPriority || needsSpec || !!repeats || doneWithOpen > 0;
  const linkCounts = useTaskLinkCounts(task.id);
  const fileCount = useTaskFileCount(task.id);
  const warmTask = useTaskWarmer();
  // A question on the task still open: the card shows the oldest, answerable in place.
  const openQuestion = useOpenQuestions().find(q => q.task_id === task.id) ?? null;

  const dueOverdue = !!task.due_date && isDateOverdue(task.due_date) && task.status !== 'done' && task.status !== 'backlog';
  // The step the task is waiting on. A done task's reminders close with it.
  const next = task.status !== 'done' ? nextReminderFor(reminders, task.id) : null;
  const nextOverdue = next ? reminderGroup(next.next) === 'overdue' : false;
  const nextWhen = next ? whenLabel(next.next) : null;
  const hasPanel = subtasks.total > 0 || !!next || openBlockers.length > 0 || !!task.due_date || !!claim;
  // The footer always carries when anything last happened; created is on hover.
  const lastAt = lastActivityAt(task, subtaskList, getTaskUpdate(task.id));

  const subtaskMenu = useSubtaskMenuActions(task, canEdit);
  const moveMenu = useMoveTaskMenuAction(task, canEdit);
  const askAi = useAskAiAction(task);
  const actions: RowAction[] = [
    ...(onView ? [{ label: 'Open', icon: <PanelRight size={14} />, onClick: () => onView(task) }] : []),
    ...askAi,
    ...(canEdit && onMove
      ? MOVE_ORDER.filter(s => s !== task.status).map((status, i) => ({
          label: `Move to ${TASK_STATUS_LABELS[status]}`,
          icon: <ArrowRight size={14} />,
          onClick: () => onMove(task.id, status),
          divider: i === 0,
        }))
      : []),
    ...[...subtaskMenu.actions, ...moveMenu.actions].map((action, i) => ({ ...action, divider: i === 0 })),
    // A stuck claim: whoever may manage every task can end it.
    ...(claim && canDelete
      ? [{ label: 'Release claim', icon: <LockOpen size={14} />, onClick: () => { void releaseTaskClaim(task.id); }, divider: true }]
      : []),
    {
      label: 'Copy details',
      icon: <ClipboardCopy size={14} />,
      onClick: () => copyText(taskAsText(task, { projectName: getProject(task.project_id)?.name, team, tasks }), 'Task details'),
      divider: true,
    },
    { label: 'Copy link', icon: <Link2 size={14} />, onClick: () => copyText(taskUrl(task.id), 'Task link') },
    { label: 'Copy ID', icon: <Hash size={14} />, onClick: () => copyText(task.id, 'Task ID') },
    ...(canDelete && onDelete
      ? [{ label: 'Move to Trash', icon: <Trash2 size={14} />, onClick: () => onDelete(task.id), variant: 'danger' as const, divider: true }]
      : []),
  ];

  const submitSubtask = () => {
    const title = newSubtask.trim();
    if (!title) return;
    void addSubtask(task.id, title);
    setNewSubtask('');
  };

  const subtaskRow = (subtask: Task) => {
    const done = subtask.status === 'done';
    const late = !!subtask.due_date && !done && isDateOverdue(subtask.due_date);
    const people = subtask.assignee_ids.map(nameOf).filter((name): name is string => !!name);
    const first = team.find(m => m.id === subtask.assignee_ids[0]);
    // Its own status, named when it differs from the parent's (a done one shows its check instead).
    const ownStatus = !done && subtask.status !== task.status;
    // In a filtered view the matching rows stand out and the rest step back;
    // on phones the rest wait behind "Show N more".
    const dimmed = matchedIds.size > 0 && !matchedIds.has(subtask.id);
    const detail = [
      TASK_STATUS_LABELS[subtask.status],
      subtask.due_date ? `due ${longDate(subtask.due_date)}${late ? ', overdue' : ''}` : null,
      people.length ? people.join(', ') : 'No one assigned',
    ].filter(Boolean).join(' · ');
    return (
      <li
        key={subtask.id}
        className={`group/row grid-cols-[auto_minmax(0,1fr)] items-center gap-2 rounded-[10px] px-2.5 py-2 text-xs transition-[background-color,opacity] hover:bg-white/[0.07] ${
          dimmed ? `opacity-60 hover:opacity-100 bg-white/[0.02] ${showUnmatched ? 'grid' : 'hidden lg:grid'}` : `grid ${matchedIds.size > 0 ? 'bg-white/[0.07]' : 'bg-white/[0.04]'}`
        }`}
      >
        {/* The circle finishes it (or reopens it) right here; its ring keeps the status colour. */}
        {canEdit ? (
          <Tooltip content={done ? 'Mark not done' : 'Mark done'}>
            <button
              type="button"
              onClick={() => updateTask(subtask.id, { status: done ? 'todo' : 'done' })}
              aria-label={done ? `Mark "${subtask.title}" not done` : `Mark "${subtask.title}" done`}
              aria-pressed={done}
              className="-m-1 flex rounded-full p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <span className={`flex h-3.5 w-3.5 items-center justify-center rounded-full transition-colors ${done ? 'bg-emerald-500' : `${STATUS_RING[subtask.status]} hover:border-emerald-400`}`}>
                {done
                  ? <Check size={10} strokeWidth={3} className="text-white" aria-hidden="true" />
                  : <Check size={9} strokeWidth={3} className="text-emerald-400 opacity-0 transition-opacity group-hover/row:opacity-60" aria-hidden="true" />}
              </span>
            </button>
          </Tooltip>
        ) : (
          <span className={`flex h-3.5 w-3.5 items-center justify-center rounded-full ${done ? 'bg-emerald-500' : STATUS_RING[subtask.status]}`} aria-hidden="true">
            {done && <Check size={10} strokeWidth={3} className="text-white" />}
          </span>
        )}
        <button
          type="button"
          onClick={() => onView?.(subtask)}
          className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-2 rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <Tooltip content={<span className="block max-w-[240px] whitespace-normal">{detail}</span>} className="min-w-0 max-w-full justify-self-start">
            <span className={`min-w-0 truncate ${done ? 'text-zinc-500 line-through' : 'text-zinc-200'}`}>
              {subtask.title}
              <span className="sr-only">, {detail}</span>
            </span>
          </Tooltip>
          {ownStatus ? <span aria-hidden="true"><StatusBadge status={subtask.status} tooltip={false} /></span> : <span aria-hidden="true" />}
          <span className={late ? 'text-red-300' : 'text-zinc-400'} aria-hidden="true">
            {subtask.due_date ? shortDate(subtask.due_date) : ''}
          </span>
          {first ? <Avatar name={first.name} src={first.avatar || undefined} size="xs" /> : <span aria-hidden="true" />}
        </button>
      </li>
    );
  };

  return (
    <>
    {/* A div with a button role, not a <button>: the card holds its own menu
        button, and a native button cannot start an HTML5 drag in Firefox. */}
    <div
      role="button"
      tabIndex={0}
      className={`relative z-[1] glass-card ${unread ? 'is-unread' : ''} rounded-[14px] p-3.5 hover:shadow-md hover:border-white/[0.12] transition-[box-shadow,border-color] duration-150 group cursor-pointer focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400`}
      onClick={() => onView?.(task)}
      {...warmTask(task.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onView?.(task);
      }}
    >
      {/* Shown on hover, and whenever focus is inside the card, so the
          keyboard reaches it too. Pinned to the corner so a card with no
          badges starts with its title. */}
      <RowActionsMenu
        actions={actions}
        label={`Actions for ${task.title}`}
        triggerClassName="absolute right-2 top-2 lg:right-3 lg:top-3 lg:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100"
      />

      {/* Only what asks for attention: unread, urgent or high priority, a
          missing spec. Blockers live in the panel. */}
      {hasBadges && (
        <div className="flex items-center gap-1.5 flex-wrap mb-2 pr-7">
          <UnreadLabel task={task} />
          {doneWithOpen > 0 && (
            <Tooltip content="Done, with subtasks still open">
              <Pill tone="waiting" dot>{plural(doneWithOpen, 'open subtask')}</Pill>
            </Tooltip>
          )}
          {loudPriority && <PriorityBadge priority={task.priority} />}
          {needsSpec && (
            <Tooltip content="Meant for an agent; needs a spec before it can start">
              <Pill tone="info" icon={<FileQuestion />}>Needs spec</Pill>
            </Tooltip>
          )}
          {repeats && (
            <Tooltip content="The same problem was reported again while this task was open">
              <Pill tone="waiting" icon={<Repeat />}>{repeats}</Pill>
            </Tooltip>
          )}
        </div>
      )}

      {showProjectSection && projectSectionName && (
        <div className={`mb-1 flex min-w-0 ${hasBadges ? '' : 'pr-7'}`}>
          <ProjectSectionTag name={projectSectionName} />
        </div>
      )}
      <h3 className={`font-medium text-white text-sm leading-snug mb-1 break-words line-clamp-2 ${hasBadges || showProjectSection ? '' : 'pr-7'}`}>
        {task.title}
      </h3>

      {task.description && (
        <p className="text-xs leading-relaxed text-zinc-400 break-words line-clamp-2">{previewText(task.description)}</p>
      )}

      {/* Where the work stands, one row per thing that applies. */}
      {hasPanel && (
        <div className="mt-3 grid gap-[7px] rounded-[10px] bg-white/[0.04] px-3 py-2.5">
          {subtasks.total > 0 && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); toggleTray(); }}
              aria-expanded={trayOpen}
              aria-controls={trayId}
              className={`${PANEL_ROW} group/subtasks cursor-pointer rounded text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500`}
            >
              <SubtaskRing done={subtasks.done} total={subtasks.total} />
              <span className="flex min-w-0 items-center gap-1 text-zinc-200 transition-colors group-hover/subtasks:text-white">
                {/* Why a filter shows this card: some of its subtasks matched.
                    The label takes the word's place, so a narrow card never
                    cuts it off; the ring and count still say these are subtasks. */}
                {subtaskMatch
                  ? <span className="truncate text-brand-300"><span className="sr-only">Subtasks: </span>{subtaskMatch.label}</span>
                  : <span className="truncate">Subtasks</span>}
                {/* Says it opens: on hover (and while open) where there is a
                    pointer, always on touch screens, which have no hover. */}
                <ChevronDown
                  size={13}
                  aria-hidden="true"
                  className={`flex-shrink-0 text-zinc-400 transition-[opacity,transform] duration-150 motion-reduce:transition-none ${
                    trayOpen
                      ? 'rotate-180 opacity-100'
                      : 'opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/subtasks:opacity-100 [@media(hover:hover)]:group-focus-visible/subtasks:opacity-100'
                  }`}
                />
              </span>
              <span className={`transition-colors ${subtasks.done === subtasks.total ? 'text-emerald-300' : 'text-zinc-400 group-hover/subtasks:text-zinc-200'}`}>
                {subtasks.done} of {subtasks.total}<span className="sr-only"> done</span>
              </span>
            </button>
          )}
          {next && (
            <div className={PANEL_ROW}>
              <BellRing size={15} className="text-brand-300" aria-hidden="true" />
              <Tooltip
                className="min-w-0 max-w-full justify-self-start"
                content={(
                <span className="block max-w-[240px] whitespace-normal">
                  <span className="block">Next step: {next.next.title}</span>
                  <span className="block text-zinc-400">
                    {nextWhen ? (nextOverdue ? `Overdue: ${nextWhen}` : nextWhen) : 'No date'}
                    {next.open > 1 ? ` · ${next.open - 1} more waiting` : ''}
                  </span>
                </span>
                )}
              >
                <span className="min-w-0 truncate text-zinc-200"><span className="sr-only">Next step: </span>{next.next.title}</span>
              </Tooltip>
              <span className={nextOverdue ? 'text-red-300' : 'text-zinc-400'}>
                {nextWhen}{next.open > 1 ? `${nextWhen ? ' · ' : ''}+${next.open - 1}` : ''}
              </span>
            </div>
          )}
          {openBlockers.length > 0 && (
            <div className={PANEL_ROW}>
              <Lock size={15} className="text-amber-300" aria-hidden="true" />
              <Tooltip
                className="min-w-0 max-w-full justify-self-start"
                content={(
                <span className="block max-w-[240px] whitespace-normal">
                  <span className="block">Blocked by:</span>
                  {openBlockers.map(blocker => (
                    <span key={blocker.id} className="block text-zinc-400">{blocker.title} ({TASK_STATUS_LABELS[blocker.status]})</span>
                  ))}
                </span>
                )}
              >
                <span className="min-w-0 truncate text-zinc-200">Waiting on {openBlockers[0].title}</span>
              </Tooltip>
              <span className="text-zinc-400">{openBlockers.length}<span className="sr-only"> open {openBlockers.length === 1 ? 'blocker' : 'blockers'}</span></span>
            </div>
          )}
          {claim && (
            <div className={PANEL_ROW}>
              {claimByAgent
                ? <Bot size={15} className="text-brand-300" aria-hidden="true" />
                : <UserRound size={15} className="text-brand-300" aria-hidden="true" />}
              <Tooltip content={<span className="block max-w-[240px] whitespace-normal">{claimUntil(claim)}</span>} className="min-w-0 max-w-full justify-self-start">
                <span className="min-w-0 truncate text-zinc-200">{claim.name} is working on this</span>
              </Tooltip>
              <span className="text-zinc-400">{claim.since ? `since ${claim.since}` : ''}</span>
            </div>
          )}
          {task.due_date && (
            <div className={PANEL_ROW}>
              <Calendar size={15} className={dueOverdue ? 'text-red-300' : 'text-zinc-400'} aria-hidden="true" />
              <span className="truncate text-zinc-200">Due</span>
              <Tooltip content={`Due ${longDate(task.due_date)}${dueOverdue ? ` · ${plural(daysOverdue(task.due_date), 'day')} overdue` : ''}`}>
                <span className={dueOverdue ? 'text-red-300' : 'text-zinc-400'}>
                  {shortDate(task.due_date)}{dueOverdue && <span className="sr-only">, overdue</span>}
                </span>
              </Tooltip>
            </div>
          )}
        </div>
      )}

      {openQuestion && <QuestionCard key={openQuestion.id} question={openQuestion} variant="card" />}

        <div className="mt-3 flex items-center justify-between gap-2 text-xs text-zinc-400">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {task.comments.length > 0 && (
              <Tooltip content={plural(task.comments.length, 'comment')}>
                <span className="flex items-center gap-1">
                  <MessageSquare size={14} aria-hidden="true" />
                  <span className="sr-only">{plural(task.comments.length, 'comment')}</span>
                  <span aria-hidden="true">{task.comments.length}</span>
                </span>
              </Tooltip>
            )}
            <TaskLinkCountBadges counts={linkCounts} className="flex items-center gap-1" iconSize={14} />
            {fileCount > 0 && (
              <Tooltip content={plural(fileCount, 'file')}>
                <span className="flex items-center gap-1">
                  <Paperclip size={14} aria-hidden="true" />
                  <span className="sr-only">{plural(fileCount, 'file')}</span>
                  <span aria-hidden="true">{fileCount}</span>
                </span>
              </Tooltip>
            )}
            {!task.parent_task_id && <TaskRepeatIcon taskId={task.id} />}
            <Tooltip content={taskTimesTooltip(task.created_at, lastAt)} className="flex-shrink-0">
              <span className="flex items-center gap-1 whitespace-nowrap">
                <History size={14} aria-hidden="true" />
                <span className="sr-only">Updated </span>
                <time dateTime={lastAt}>{timeAgo(lastAt)}</time>
                <span className="sr-only">. {createdLabel(task.created_at)}</span>
              </span>
            </Tooltip>
            {task.tags.length > 0 && (
              <Tooltip content={`Tags: ${task.tags.join(', ')}`} className="min-w-0 max-w-full">
                <span className="truncate text-zinc-400">
                  <span className="sr-only">Tags: {task.tags.join(', ')}</span>
                  <span aria-hidden="true">#{task.tags[0]}{task.tags.length > 1 ? ` +${task.tags.length - 1}` : ''}</span>
                </span>
              </Tooltip>
            )}
          </div>
          {assignees.length > 0 && (
            <Tooltip content={`Assigned to ${assignees.map(a => a.name).join(', ')}`} className="flex-shrink-0">
              <AvatarGroup users={assignees} max={3} size="xs" />
            </Tooltip>
          )}
        </div>
    </div>

    {/* The subtasks slide out from under the card. Outside the card, so a
        click here never opens the parent. */}
    {subtaskList.length > 0 && (
      <div
        id={trayId}
        inert={!trayOpen}
        className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${trayOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}
      >
        <div className="min-h-0 overflow-hidden">
          <section
            aria-label={`Subtasks of ${task.title}`}
            className="-mt-px mx-3 rounded-b-[14px] border border-t-0 border-white/[0.08] bg-white/[0.025] px-2 pb-2 pt-2.5"
          >
            <ul className="grid gap-1.5">
              {openSubtasks.map(subtaskRow)}
              {shownDone.map(subtaskRow)}
            </ul>
            {adding && (
              <form
                className="mt-1.5"
                onSubmit={(e) => { e.preventDefault(); submitSubtask(); }}
              >
                <TextInput
                  value={newSubtask}
                  onChange={setNewSubtask}
                  placeholder="Subtask title"
                  aria-label={`New subtask of ${task.title}`}
                  size="sm"
                  autoFocus
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setAdding(false); setNewSubtask(''); } }}
                  onBlur={() => { if (!newSubtask.trim()) setAdding(false); }}
                />
              </form>
            )}
            {(doneSubtasks.length > 0 || (canEdit && !adding) || (unmatchedShown > 0 && !showUnmatched)) && (
              <div className="mt-1.5 flex items-center justify-between px-1">
                {unmatchedShown > 0 && !showUnmatched ? (
                  <button
                    type="button"
                    onClick={() => setShowUnmatched(true)}
                    className="flex items-center gap-1 rounded py-0.5 text-xs text-zinc-400 hover:text-zinc-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 lg:hidden"
                  >
                    <ChevronDown size={13} aria-hidden="true" />
                    Show {unmatchedShown} more
                  </button>
                ) : null}
                {doneSubtasks.length > 0 && (hiddenDone > 0 || showDone) ? (
                  <button
                    type="button"
                    onClick={() => setShowDone(!showDone)}
                    aria-expanded={showDone}
                    className="flex items-center gap-1 rounded py-0.5 text-xs text-zinc-400 hover:text-zinc-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <CircleCheck size={13} aria-hidden="true" />
                    {showDone ? 'Hide done' : `Show ${hiddenDone} done`}
                  </button>
                ) : <span />}
                {canEdit && !adding && (
                  <button
                    type="button"
                    onClick={() => setAdding(true)}
                    className="flex items-center gap-1 rounded py-0.5 text-xs text-zinc-400 hover:text-zinc-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <Plus size={13} aria-hidden="true" />
                    Add subtask
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    )}
    {/* Outside the card: a click in the dialog must not open the card. */}
    {subtaskMenu.dialog}
    {moveMenu.dialog}
    </>
  );
}
