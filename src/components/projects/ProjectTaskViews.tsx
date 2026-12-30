'use client';

import dynamic from 'next/dynamic';
import type { ScheduleTarget } from './ScheduleChangePanel';
import { useReadinessWarning } from '@/components/tasks/useReadinessWarning';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, FolderInput, LayoutGrid, LayoutTemplate, Plus, UserRound } from 'lucide-react';
import { defaultFilters, useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { projectSectionsRead } from '@/lib/reads';
import { PROJECT_SECTION_LABEL, sortProjectSections } from '@/lib/project-sections';
import { canBeAssignedInProject, canEditTask, canManageAllTasks, hasPermission } from '@/lib/access-control';
import type { Task, ViewMode } from '@/lib/types';
import { Popover } from '@/components/ui/Popover';
import { Avatar } from '@/components/ui/Avatar';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/components/ui/Toast';
import { TaskFilterControl, UNASSIGNED_FILTER_ID, NO_PROJECT_SECTION_FILTER_ID } from '@/components/tasks/TaskFilterControl';
import { TaskNotices } from '@/components/tasks/TaskUnread';
import type { SubtaskMatch } from '@/components/tasks/TaskCard';
import { useMedia } from '@/lib/use-media';
import { compatibility, type SavedView, type WorkspaceDefaults } from '@/lib/project-experience';
import { ProjectSectionPanel } from '@/components/project-sections/ProjectSectionPanel';
import { ProjectViewOptions } from './ProjectViewOptions';
import { useInlineProjectTask } from './InlineProjectTask';
import { calendarRows, finishedAway, isFoldMemory, projectRows, revealTaskMatches, saveSelected, sectionFacts, sectionFolded, selectionFor, visibleInSection } from '@/lib/project-rows';
import { subtaskMatchLabel } from '@/lib/subtasks';
import { NewTaskPanel } from '@/components/tasks/NewTaskPanel';
import { TaskMoveDialog } from '@/components/tasks/MoveTaskDialog';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ProjectTemplatesPanel } from '@/components/templates/ProjectTemplatesPanel';
import { BoardView } from '@/components/views/BoardView';
import { ListView } from '@/components/views/ListView';
import { CalendarView } from '@/components/views/CalendarView';
import { ProjectSectionNamesProvider } from '@/components/project-sections/ProjectSectionBits';
import { Bone, EmptyCard, Skeleton, TabToolbar, ToolbarButton } from './TabLayout';
import { restoreOrder, useUndoTrash } from './useUndoTrash';
import { useRemembered } from '@/lib/use-remembered';
import { NeedsApprovalDrafts } from '@/components/templates/TemplateDraftCards';
import { SectionTrashNotice } from '@/components/project-sections/SectionTrashNotice';

const ProjectTimeline = dynamic(() => import('./ProjectTimeline').then(module => module.ProjectTimeline));
const ScheduleChangePanel = dynamic(() => import('./ScheduleChangePanel').then(module => module.ScheduleChangePanel));

const NO_PROJECT_SECTIONS = new Map<string, string>();

/** What the finish-subtasks question says: which tasks are done, and how many subtasks are still open. */
function finishSubtasksMessage(parents: Task[], openCount: number): string {
  const done = parents.length === 1 ? `"${parents[0].title}" is done.` : `${parents.length} tasks are done.`;
  return `${done} ${openCount === 1 ? '1 subtask is' : `${openCount} subtasks are`} still open.`;
}

/**
 * A project's task views: the toolbar (search, Board, List and Calendar,
 * filters, Add task), the bulk menu for a list selection, and the views.
 * The project's Tasks tab shows every task; a section's Board passes a
 * predicate that keeps its tasks and the section new tasks start in.
 * Filters are the store's (the page sets them when it opens: on the
 * viewer's own tasks or everyone's, useBoardScope). Opening a
 * task and the single-task delete confirm belong to the page, which owns
 * the task panel.
 */
export function ProjectTaskViews({ projectId, active = true, defaults = compatibility, saved, linkedLayout, linkedGroup, onOpenView, onRemember, taskFilter, newTaskProjectSectionId = null, emptyTitle = 'No tasks yet', emptyDescription, mineNote = false, onOpenTask, onDeleteTask }: {
  projectId: string;
  active?: boolean;
  defaults?: WorkspaceDefaults;
  saved?: SavedView;
  linkedLayout?: ViewMode | null;
  linkedGroup?: WorkspaceDefaults['group'] | null;
  /** A layout, grouping or fold someone picked, to open the project the same way next time. */
  onRemember?: (choice: Partial<Pick<WorkspaceDefaults, 'layout' | 'group' | 'foldDone'>>) => void;
  onOpenView?: (id: string | null) => void;
  /** Say so while only the viewer's own tasks show, with a way to everyone's (the project's Tasks tab). */
  mineNote?: boolean;
  /** Which of the project's tasks these views show; all of them when left out. */
  taskFilter?: (task: Task) => boolean;
  /** The section a new task starts in (a section's own board). Its board shows no section filter or tags. */
  newTaskProjectSectionId?: string | null;
  emptyTitle?: string;
  emptyDescription?: { canCreate: string; cannot: string };
  onOpenTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
}) {
  const { isDemoMode } = useDemo();
  const { access, teamMemberId } = useAuth();
  const canManageTasks = canManageAllTasks(access);
  const canCreateTasks = hasPermission(access, 'tasks.create');
  const {
    getProject, getTasksByProject, getSubtasks, taskUnread, team, deleteTask, updateTask, reorderTasks, filters, setFilters, tasks,
  } = useApp();
  const project = getProject(projectId);
  const [planning, setPlanning] = useState<ScheduleTarget | null>(null);
  const scoped = !!newTaskProjectSectionId;

  const visit = JSON.stringify([projectId, saved?.id, linkedLayout, linkedGroup]);
  const [choice, setChoice] = useState<{ visit: string; layout?: ViewMode; group?: WorkspaceDefaults['group'] }>({ visit });
  if (choice.visit !== visit) setChoice({ visit });
  const viewMode = choice.layout ?? linkedLayout ?? saved?.start.layout ?? defaults.layout;
  // A saved view is its own arrangement: changing it leaves the project's usual one alone.
  const remember = saved ? undefined : onRemember;
  const setViewMode = (layout: ViewMode) => {
    setChoice({ ...choice, layout });
    remember?.({ layout });
  };
  const group = choice.group ?? linkedGroup ?? saved?.start.group ?? defaults.group;
  // One section's own list needs no grouping: what is due first, then what is done.
  const sectioned = viewMode === 'list' && (scoped || group === 'section');
  const [sectionPanel, setSectionPanel] = useState<string | null>(null);
  const canManageSections = hasPermission(access, 'initiatives.manage');
  // A new task being drafted in the side panel, with a calendar day's date when it came from one.
  const [newTask, setNewTask] = useState<{ dueDate?: string; status?: Task['status'] } | null>(null);
  const [showingTemplates, setShowingTemplates] = useState(false);
  const undoTrash = useUndoTrash();
  const desktop = useMedia('(min-width: 1024px)');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [showBulkMenu, setShowBulkMenu] = useState(false);
  const bulkMenuRef = useRef<HTMLDivElement>(null);
  // Clearing due dates wipes data with no undo, so it confirms first; it
  // already cost real due dates to an accidental click.
  const [confirmClearDueDates, setConfirmClearDueDates] = useState(false);
  const [bulkMove, setBulkMove] = useState(false);
  // Parents just moved to Done with subtasks still open, and those subtasks.
  const [finishSubtasks, setFinishSubtasks] = useState<{ parents: Task[]; subtaskIds: string[] } | null>(null);

  // The project's live sections: the filter's choices and the tags' names.
  // A section's own board needs neither.
  const sectionList = useRead(scoped ? null : projectSectionsRead(projectId, isDemoMode));
  const sections = useMemo(() => sortProjectSections(sectionList.data ?? []), [sectionList.data]);
  const projectSectionNames = useMemo(
    () => (scoped ? NO_PROJECT_SECTIONS : new Map(sections.map((section) => [section.id, section.name]))),
    [scoped, sections],
  );

  // Which sections this person folded or opened here, on this device.
  const [folds, setFolds] = useRemembered<Record<string, boolean>>(`section-folds:${teamMemberId}:${projectId}`, {}, isFoldMemory);
  const [showFinished, setShowFinished] = useState(false);

  const keep = taskFilter ?? (() => true);
  // The whole column, every task of the project: a drag resequences it all,
  // so tasks these views hide keep a valid, stable position.
  const columnTasks = getTasksByProject(projectId);
  // Unfiltered tasks for these views: the top-level ones they cover.
  const allProjectTasks = columnTasks.filter(keep);
  // With their subtasks, which open in the panel and which the filters find
  // through their parent. A subtask follows its parent, so it is in these
  // views when its parent is.
  const shownParentIds = new Set(allProjectTasks.map(t => t.id));
  const everyProjectTask = [
    ...allProjectTasks,
    ...tasks.filter(t => !!t.parent_task_id && shownParentIds.has(t.parent_task_id)),
  ];

  // Every active filter, tested together on one task at a time. Boards and
  // lists show top-level tasks only: a parent shows when it or one of its
  // subtasks passes, and its card names the subtasks that did
  // (lib/subtasks, parentsMatching).
  const initiativeIds = scoped ? [] : filters.initiativeIds ?? [];
  const search = filters.search.toLowerCase();
  const reveal = revealTaskMatches({ ...filters, initiativeIds }, teamMemberId);
  const filtering = reveal || filters.assigneeIds.length > 0;
  const passes = filtering ? (t: Task, parent: Task) => {
    if (filters.unread && !taskUnread(t)) return false;
    if (filters.status.length > 0 && !filters.status.includes(t.status)) return false;
    if (filters.priority.length > 0 && !filters.priority.includes(t.priority)) return false;
    if (filters.assigneeIds.length > 0
      && !(filters.assigneeIds.includes(UNASSIGNED_FILTER_ID) && t.assignee_ids.length === 0)
      && !t.assignee_ids.some(id => filters.assigneeIds.includes(id))) return false;
    if (initiativeIds.length > 0) {
      // A subtask follows its parent's section, so the parent's decides.
      // One in Trash reads as none, like everywhere else.
      const live = parent.initiative_id && projectSectionNames.has(parent.initiative_id) ? parent.initiative_id : null;
      if (!(live ? initiativeIds.includes(live) : initiativeIds.includes(NO_PROJECT_SECTION_FILTER_ID))) return false;
    }
    if (filters.tags.length > 0 && !t.tags.some(tag => filters.tags.includes(tag))) return false;
    if (search && !t.title.toLowerCase().includes(search) && !t.description.toLowerCase().includes(search)) return false;
    return true;
  } : null;
  const matches = projectRows(everyProjectTask, passes, {
    sectioned: sectioned && !scoped, initiativeIds, loading: sectionList.loading, failed: sectionList.failed,
  });
  const projectTasks = matches.parents;
  const completedCount = sectioned ? projectTasks.filter(task => task.status === 'done').length : 0;

  // Exactly the viewer's own tasks, as the Tasks tab opens for most people.
  const showingMine = mineNote && !!teamMemberId
    && filters.assigneeIds.length === 1 && filters.assigneeIds[0] === teamMemberId;
  const nothingMine = showingMine && !everyProjectTask.some((t) => t.assignee_ids.includes(teamMemberId!));
  const clearFilters = () => setFilters(defaultFilters);
  const noMatches = matches.sectionState === 'ready' && allProjectTasks.length > 0 && filtering && projectTasks.length === 0;

  // Parents shown only through their subtasks: which ones matched and why,
  // for the card. "2 yours" while the only filter is the viewer's own work.
  const onlyMine = !!teamMemberId && filters.assigneeIds.length === 1 && filters.assigneeIds[0] === teamMemberId
    && !filters.unread && filters.status.length === 0 && filters.priority.length === 0
    && initiativeIds.length === 0 && filters.tags.length === 0 && !search;
  const subtaskMatches = new Map<string, SubtaskMatch>();
  for (const [parentId, ids] of matches.throughSubtasks) {
    subtaskMatches.set(parentId, {
      ids,
      label: subtaskMatchLabel(ids.length, onlyMine),
      anyOpen: !!matches.children.get(parentId)?.some(t => t.status !== 'done'),
    });
  }

  // Changing the set the user is looking at starts a fresh selection, even
  // when returning to the previous search. Reconcile before showing any dialog.
  // Folding finished tasks is remembered as a default, and is not such a change.
  const scope = JSON.stringify([visit, active, group, projectId, newTaskProjectSectionId, teamMemberId, desktop, viewMode, filters]);
  const initialRows = () => ({
    scope, selected: new Set<string>(),
    collapsed: new Set<string>(reveal ? [] : [
      ...(!sectioned ? ['backlog'] : []),
      ...(defaults.foldDone ? [sectioned ? 'completed' : 'done'] : []),
    ]),
  });
  const [list, setList] = useState(initialRows);
  // Where each section stands counts all of its tasks, whatever the filters are.
  const facts = sectionFacts(scoped ? [] : allProjectTasks, projectSectionNames);
  const finishedSections = new Set(sections.filter(s => s.status === 'done').map(s => s.id));
  const away = new Set(sections.filter(s => finishedAway(s.status, facts.get(s.id))).map(s => s.id));
  const foldsSections = sectioned && !scoped && !reveal;
  const folded = (id: string) => sectionFolded(id, facts.get(id), finishedSections.has(id), folds) || (away.has(id) && !showFinished);
  const collapsed = foldsSections
    ? new Set([...list.collapsed, ...[...projectSectionNames.keys(), 'none'].filter(folded)]) : list.collapsed;
  const editable = (t: Task) => !matches.throughSubtasks.has(t.id) && canEditTask(access, t, teamMemberId);
  const selectableTaskIds = active && desktop && viewMode === 'list'
    ? selectionFor(matches, editable, t => sectioned
      ? visibleInSection(t, projectSectionNames, collapsed)
      : !collapsed.has(t.status))
    : [];
  const selectedTaskIds = new Set(selectableTaskIds.filter(id => list.selected.has(id)));
  if (scope !== list.scope || (!busy && selectedTaskIds.size !== list.selected.size)) {
    setList(scope !== list.scope ? initialRows() : { ...list, selected: selectedTaskIds });
    setShowBulkMenu(false);
    setConfirmClearDueDates(false);
    setBulkMove(false);
  }
  const setSelectedTaskIds = (selected: Set<string>) => setList({ ...list, selected });
  const toggleGroup = (key: string) => {
    if (foldsSections && (key === 'none' || projectSectionNames.has(key))) {
      setFolds({ ...folds, [key]: !folded(key) });
      return;
    }
    const next = new Set(list.collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setList({ ...list, collapsed: next });
    if (!reveal && (key === 'completed' || key === 'done')) remember?.({ foldDone: next.has(key) });
  };

  // Match what people can see when a project changes underneath a pending write.
  const liveVisit = useRef(visit);
  useLayoutEffect(() => {
    liveVisit.current = active ? visit : '';
    return () => { liveVisit.current = ''; };
  }, [active, visit]);

  const { begin, inline } = useInlineProjectTask(projectId, defaults.assignMe, canCreateTasks,
    sectionList.data ? projectSectionNames : undefined, task => {
      if (liveVisit.current === visit) onOpenTask(task.id);
    });

  const handleViewTask = (task: Task) => onOpenTask(task.id);

  // Recomputes sort_order for a status column after a drag. The drop index
  // refers to the filtered (visible) list, but the whole unfiltered column is
  // resequenced so hidden tasks keep a valid, stable position.
  const reorderColumn = (taskId: string, status: Task['status'], visibleIndex: number) => {
    const bySort = (a: Task, b: Task) => (a.sort_order ?? 0) - (b.sort_order ?? 0);
    const task = columnTasks.find(t => t.id === taskId);
    if (!task) return;

    const visibleSiblings = projectTasks
      .filter(t => t.id !== taskId && t.status === status && !t.parent_task_id)
      .sort(bySort);
    const allSiblings = columnTasks
      .filter(t => t.id !== taskId && t.status === status)
      .sort(bySort);

    // Map the visible drop position onto the unfiltered column: insert before
    // the visible task now at that position, or at the end of the column.
    const clamped = Math.min(visibleIndex, visibleSiblings.length);
    const anchor = visibleSiblings[clamped];
    const insertAt = anchor ? allSiblings.findIndex(t => t.id === anchor.id) : allSiblings.length;
    allSiblings.splice(insertAt, 0, task);

    // Each element still carries its pre-drag sort_order, so only rows whose
    // position actually changed are written
    reorderTasks(
      allSiblings
        .map((t, idx) => ({ task: t, sort_order: idx }))
        .filter(({ task: t, sort_order }) => (t.sort_order ?? 0) !== sort_order)
        .map(({ task: t, sort_order }) => ({ id: t.id, sort_order }))
    );
  };

  // Tasks moving to Done now whose subtasks are still open: the moves go
  // ahead at once (DESIGN.md Rule 6), then one question offers to finish
  // those subtasks too, as the task panel does.
  const askToFinishSubtasks = (taskIds: string[], newStatus: Task['status']) => {
    if (newStatus !== 'done' || liveVisit.current !== visit) return;
    const moving = taskIds
      .map(id => tasks.find(t => t.id === id))
      .filter((t): t is Task => !!t && t.status !== 'done');
    const open = moving.flatMap(t => getSubtasks(t.id).filter(s => s.status !== 'done' && canEditTask(access, s, teamMemberId, t)));
    if (open.length > 0) setFinishSubtasks({ parents: moving.filter(t => open.some(s => s.parent_task_id === t.id)), subtaskIds: open.map(s => s.id) });
  };

  const moveStatus = (taskId: string, newStatus: Task['status'], targetIndex?: number) => {
    const target = columnTasks.find(t => t.id === taskId);
    if (!target || !editable(target)) return;
    void updateTask(taskId, { status: newStatus }).then(saved => {
      if (saved) askToFinishSubtasks([taskId], newStatus);
    });

    // If a drop position was specified, reorder within the target column
    if (canManageTasks && targetIndex !== undefined) {
      reorderColumn(taskId, newStatus, targetIndex);
    }
  };

  const handleReorder = (taskId: string, newIndex: number) => {
    const task = columnTasks.find(t => t.id === taskId);
    if (!canManageTasks || !task) return;
    reorderColumn(taskId, task.status, newIndex);
  };

  const toggleTaskSelection = (taskId: string) => {
    if (writing.current || !selectableTaskIds.includes(taskId)) return;
    if (selectedTaskIds.has(taskId)) selectedTaskIds.delete(taskId);
    else selectedTaskIds.add(taskId);
    setSelectedTaskIds(selectedTaskIds);
  };

  const allSelectableSelected = selectableTaskIds.length > 0
    && selectableTaskIds.every(id => selectedTaskIds.has(id));

  const selectAllTasks = () => {
    setSelectedTaskIds(allSelectableSelected ? new Set() : new Set(selectableTaskIds));
  };

  // Every write is awaited, so the toast reports what actually saved. Tasks
  // that failed stay selected, ready for a retry on just those.
  const runBulk = async (verb: 'Updated' | 'Deleted', write: (id: string) => Promise<boolean>) => {
    if (writing.current || !selectedTaskIds.size) return [];
    writing.current = true;
    setBusy(true);
    setShowBulkMenu(false);
    const { saved: savedIds, failed: failedIds } = await saveSelected([...selectedTaskIds], write);
    writing.current = false;
    setBusy(false);
    // Optimistic updates can temporarily hide a row. Retry only in the
    // original selection, never a later visit with the same filters.
    setList(current => current === list ? { ...list, selected: new Set(failedIds) } : current);
    const saved = savedIds.length;
    const count = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;
    if (saved > 0 && verb === 'Deleted') {
      // Undo brings back every task this moved, parents before their subtasks.
      const moved = restoreOrder(savedIds.map((id) => ({ id, parentId: tasks.find((t) => t.id === id)?.parent_task_id ?? null })));
      const outcome = failedIds.length ? `. ${count(failedIds.length)} failed` : '';
      undoTrash('tasks', moved.map((m) => m.id), { message: `Moved ${count(saved)} to Trash${outcome}` });
    } else if (failedIds.length === 0) {
      toast('success', `${verb} ${count(saved)}`);
    } else if (saved === 0) {
      toast('error', verb === 'Deleted' ? `Couldn't move ${count(failedIds.length)} to Trash` : `Couldn't update ${count(failedIds.length)}`);
    } else {
      const done = verb === 'Deleted' ? `Moved ${count(saved)} to Trash` : `${verb} ${count(saved)}`;
      toast('error', `${done}. ${count(failedIds.length)} failed.`);
    }
    return savedIds;
  };

  // Acts at once with Undo (DESIGN.md Rule 6): no confirm before Trash.
  const bulkTrash = () => runBulk('Deleted', id => deleteTask(id, { silent: true }));

  const changeSelectedStatus = async (status: Task['status']) => {
    const saved = await runBulk('Updated', id => updateTask(id, { status }, { silent: true }));
    askToFinishSubtasks(saved, status);
  };

  const bulkUpdatePriority = (priority: Task['priority']) =>
    runBulk('Updated', id => updateTask(id, { priority }, { silent: true }));

  const bulkAssign = (memberId: string | null) =>
    runBulk('Updated', id => updateTask(id, { assignee_ids: memberId ? [memberId] : [] }, { silent: true }));

  const bulkSetDueDate = (date: string | null) =>
    runBulk('Updated', id => updateTask(id, { due_date: date }, { silent: true }));

  // A subtask follows its parent, so only top-level tasks change section from a selection.
  const bulkSetProjectSection = (sectionId: string | null) => {
    const topLevel = new Set(tasks.filter(t => selectedTaskIds.has(t.id) && !t.parent_task_id).map(t => t.id));
    return runBulk('Updated', id => (topLevel.has(id) ? updateTask(id, { initiative_id: sectionId }, { silent: true }) : Promise.resolve(true)));
  };

  // A subtask moves with its parent, so only top-level tasks move from a selection.
  const bulkMovable = canCreateTasks
    ? tasks.filter(t => selectedTaskIds.has(t.id) && !t.parent_task_id).map(t => ({ id: t.id, title: t.title, project_id: t.project_id }))
    : [];

  const readiness = useReadinessWarning(scope, tasks, id => id
    ? columnTasks.filter(task => task.id === id && editable(task))
    : tasks.filter(task => selectedTaskIds.has(task.id)), move => {
      if (move.id) moveStatus(move.id, move.status, move.position);
      else void changeSelectedStatus(move.status);
    });
  if (!project) return null;

  const handleStatusChange = (id: string, status: Task['status'], position?: number) => readiness.ask({ id, status, position });
  const bulkUpdateStatus = (status: Task['status']) => readiness.ask({ status });

  const clearSelection = () => {
    setSelectedTaskIds(new Set());
    setShowBulkMenu(false);
  };

  const liveProjectSections = sections.filter((section) => section.status !== 'done');

  return (
    <ProjectSectionNamesProvider names={projectSectionNames}>
      <TabToolbar
        search={{
          value: filters.search,
          onChange: v => setFilters({ ...filters, search: v }),
          placeholder: 'Search tasks',
        }}
        view={(
          <ProjectViewOptions projectId={projectId} layout={viewMode} onLayout={setViewMode} group={group}
            completed={completedCount ? {
              count: completedCount,
              visible: !collapsed.has('completed'),
              toggle: () => toggleGroup('completed'),
            } : undefined}
            onGroup={next => {
              setChoice({ ...choice, layout: 'list', group: next });
              remember?.({ layout: 'list', group: next });
            }}
            onOpenView={onOpenView && (id => {
              setChoice({ visit });
              // Reopening the same link does not change the URL or rerun the page's scope effect.
              if (saved && saved.id === id) setFilters({ ...defaultFilters, ...saved.filters,
                assigneeIds: saved.start.scope === 'mine' && teamMemberId ? [teamMemberId] : saved.filters.assigneeIds });
              onOpenView(id);
            })}
            onAddSection={() => setSectionPanel('new')} />
        )}
        extra={<>
          {/* Bulk Actions (desktop-only, like the selection that feeds it) */}
          {selectedTaskIds.size > 0 && (
            <div ref={bulkMenuRef} className="relative hidden lg:block">
              <button
                disabled={busy}
                aria-expanded={showBulkMenu}
                aria-haspopup="menu"
                onClick={() => setShowBulkMenu(!showBulkMenu)}
                className="h-9 flex items-center gap-2 px-3 text-sm bg-brand-500/15 text-brand-300 border border-brand-500/30 rounded-lg hover:bg-brand-500/15 transition-colors"
              >
                {selectedTaskIds.size} selected
                <ChevronRight size={14} className="rotate-90" />
              </button>
              <Popover
                anchorRef={bulkMenuRef}
                open={showBulkMenu}
                onClose={() => {
                  setShowBulkMenu(false);
                  bulkMenuRef.current?.querySelector('button')?.focus({ preventScroll: true });
                }}
                ignoreOutsideSelector='[role="dialog"][aria-label="Date picker"]'
                align="start"
                width={248}
                className="bg-surface-raised rounded-lg shadow-xl border border-white/[0.08] py-1 max-h-[70vh] overflow-y-auto"
              >
                {/* Same escape hatch the filter panel offers: back out of a
                    half-committed bulk edit in one click. */}
                <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/[0.06] mb-1">
                  <span className="text-xs font-medium text-zinc-300">{selectedTaskIds.size} selected</span>
                  <button
                    autoFocus
                    onClick={clearSelection}
                    className="text-xs text-brand-300 hover:text-brand-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 rounded"
                  >
                    Clear selection
                  </button>
                </div>
                <GroupLabel className="px-3 py-1.5">Set status</GroupLabel>
                <div className="grid grid-cols-2 gap-1 px-2 pb-1">
                  {(['backlog', 'todo', 'in_progress', 'in_review', 'done'] as const).map(s => (
                    <button key={s} onClick={() => bulkUpdateStatus(s)} className="text-left px-2 py-1.5 text-sm text-zinc-300 rounded-md hover:bg-white/[0.06]">
                      {s.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase())}
                    </button>
                  ))}
                </div>
                <div className="border-t border-white/[0.06] my-1" />
                <GroupLabel className="px-3 py-1.5">Set priority</GroupLabel>
                <div className="grid grid-cols-2 gap-1 px-2 pb-1">
                  {(['low', 'medium', 'high', 'urgent'] as const).map(p => (
                    <button key={p} onClick={() => bulkUpdatePriority(p)} className="text-left px-2 py-1.5 text-sm text-zinc-300 rounded-md hover:bg-white/[0.06]">
                      {p.charAt(0).toUpperCase() + p.slice(1)}
                    </button>
                  ))}
                </div>
                {canManageTasks && <>
                  <div className="border-t border-white/[0.06] my-1" />
                  <GroupLabel className="px-3 py-1.5">Assign to</GroupLabel>
                  {team.filter(m => canBeAssignedInProject(m, project)).map(member => (
                    <button key={member.id} onClick={() => bulkAssign(member.id)} className="w-full flex items-center gap-2 text-left px-3 py-1.5 text-sm text-zinc-300 hover:bg-white/[0.03]">
                      <Avatar name={member.name} src={member.avatar || undefined} size="xs" />
                      {member.name}
                    </button>
                  ))}
                  <button onClick={() => bulkAssign(null)} className="w-full text-left px-3 py-1.5 text-sm text-zinc-400 hover:bg-white/[0.03]">
                    Unassign all
                  </button>
                </>}
                {!scoped && liveProjectSections.length > 0 && <>
                  <div className="border-t border-white/[0.06] my-1" />
                  <GroupLabel className="px-3 py-1.5">{PROJECT_SECTION_LABEL.singular}</GroupLabel>
                  {liveProjectSections.map(section => (
                    <button key={section.id} onClick={() => bulkSetProjectSection(section.id)} className="w-full truncate text-left px-3 py-1.5 text-sm text-zinc-300 hover:bg-white/[0.03]">
                      {section.name}
                    </button>
                  ))}
                  <button onClick={() => bulkSetProjectSection(null)} className="w-full text-left px-3 py-1.5 text-sm text-zinc-400 hover:bg-white/[0.03]">
                    No {PROJECT_SECTION_LABEL.lower}
                  </button>
                </>}
                <div className="border-t border-white/[0.06] my-1" />
                <GroupLabel className="px-3 py-1.5">Due date</GroupLabel>
                <div className="px-3 pb-1.5">
                  <DateInput value="" onChange={v => { if (v) bulkSetDueDate(v); }} />
                </div>
                <button onClick={() => { setShowBulkMenu(false); setConfirmClearDueDates(true); }} className="w-full text-left px-3 py-1.5 text-sm text-zinc-400 hover:bg-white/[0.03]">
                  Clear due date
                </button>
                {bulkMovable.length > 0 && <>
                  <div className="border-t border-white/[0.06] my-1" />
                  <button onClick={() => { setShowBulkMenu(false); setBulkMove(true); }} className="w-full flex items-center gap-2 text-left px-3 py-1.5 text-sm text-zinc-300 hover:bg-white/[0.03]">
                    <FolderInput size={14} aria-hidden="true" />
                    {bulkMovable.length === selectedTaskIds.size ? 'Move to project...' : `Move ${bulkMovable.length} to project...`}
                  </button>
                </>}
                {canManageTasks && <>
                  <div className="border-t border-white/[0.06] my-1" />
                  <button onClick={() => void bulkTrash()} className="w-full text-left px-3 py-1.5 text-sm text-red-400 hover:bg-red-500/15">
                    Delete selected
                  </button>
                </>}
              </Popover>
              {bulkMove && bulkMovable.length > 0 && (
                <TaskMoveDialog
                  tasks={bulkMovable}
                  onClose={() => setBulkMove(false)}
                  onMoved={() => setSelectedTaskIds(new Set())}
                />
              )}
            </div>
          )}
        </>}
        actions={<>
          {(allProjectTasks.length > 0 || filtering) && <TaskFilterControl tasks={everyProjectTask} sections={scoped ? undefined : sections} />}
          {canCreateTasks && !scoped && <ToolbarButton icon={<LayoutTemplate />} label="Templates" variant="secondary" onClick={() => setShowingTemplates(true)} />}
        </>}
        primary={canCreateTasks && (
          <ToolbarButton icon={<Plus />} label="Add task" onClick={() => setNewTask({})} />
        )}
      />

      {!scoped && <><SectionTrashNotice projectId={projectId} /><NeedsApprovalDrafts projectId={projectId} /></>}
      <TaskNotices tasks={allProjectTasks} savedView={saved && onOpenView
        ? { name: saved.name, onReset: () => onOpenView(null) } : undefined} />
      {sectionPanel && canManageSections && (sectionPanel === 'new' || projectSectionNames.has(sectionPanel)) && (
        <ProjectSectionPanel projectId={projectId}
          section={sections.find(s => s.id === sectionPanel)}
          onClose={() => setSectionPanel(null)}
          onSaved={() => {
            if (sectionPanel === 'new') setChoice({ visit, layout: 'list', group: 'section' });
          }} />
      )}
      {/* Task Views */}
      {matches.sectionState === 'loading' ? (
        <Skeleton label="Loading sections" className="space-y-3"><Bone className="h-9 w-full" /><Bone className="h-12 w-full" /></Skeleton>
      ) : matches.sectionState === 'failed' ? (
        <EmptyState framed variant="error" title="Couldn’t load sections" onRetry={sectionList.reload} />
      ) : viewMode !== 'calendar' && allProjectTasks.length === 0 && !(sectioned && (projectSectionNames.size || inline)) ? (
        <EmptyCard
          icon={<LayoutGrid />}
          title={emptyTitle}
          description={canCreateTasks
            ? emptyDescription?.canCreate ?? 'Use Add task to create the first one.'
            : emptyDescription?.cannot ?? 'Tasks for this project will list here.'}
        />
      ) : noMatches && nothingMine && !reveal ? (
        <EmptyState
          framed
          icon={<UserRound />}
          title="Nothing assigned to you here"
          description="Tasks assigned to you in this project show here."
          action={<Button variant="secondary" size="sm" onClick={clearFilters}>Show everyone</Button>}
        />
      ) : noMatches ? (
        <EmptyState framed variant="filtered" title="No matching tasks" onClearFilters={clearFilters} />
      ) : (
        <>
          {viewMode === 'board' && (
            <BoardView
              minHeight={scoped ? 560 : undefined}
              onAddTask={canCreateTasks ? status => setNewTask({ status }) : undefined}
              editable={editable}
              foldDone={defaults.foldDone} showTags={defaults.showTags} showSection={defaults.showSection}
              revealMatches={reveal}
              tasks={projectTasks}
              onViewTask={handleViewTask}
              onDeleteTask={onDeleteTask}
              onStatusChange={handleStatusChange}
              onReorder={canManageTasks ? handleReorder : undefined}
              subtaskMatches={subtaskMatches}
            />
          )}

          {viewMode === 'list' && (
            <ListView
              editable={editable}
              sections={sectioned ? projectSectionNames : undefined}
              sectionInfo={sectioned ? new Map(sections.map(section => [section.id, { section, facts: facts.get(section.id)! }])) : undefined}
              finishedSections={finishedSections}
              finishedAway={{ ids: away, shown: showFinished, toggle: () => setShowFinished(!showFinished) }}
              onNewSection={canManageSections && !scoped ? () => setSectionPanel('new') : undefined}
              priorityColumn={defaults.priority} updatedColumn={defaults.updated}
              onEditSection={canManageSections ? setSectionPanel : undefined}
              inline={inline}
              onAdd={canCreateTasks ? begin : undefined}
              onMoveSection={canManageTasks && !scoped ? (task, id) => { void updateTask(task.id, { initiative_id: id }); } : undefined}
              tasks={projectTasks}
              onViewTask={handleViewTask}
              onDeleteTask={onDeleteTask}
              selectedIds={selectedTaskIds}
              selectVisible={selectableTaskIds.length ? { all: allSelectableSelected, toggle: selectAllTasks, busy } : undefined}
              onToggleSelect={busy ? undefined : toggleTaskSelection}
              collapsed={collapsed}
              toggleGroup={toggleGroup}
              matchingChildren={filtering && allProjectTasks.length ? matches.children : undefined}
              onStatusChange={handleStatusChange}
              onReorder={canManageTasks ? handleReorder : undefined}
              subtaskMatches={subtaskMatches}
            />
          )}

          {viewMode === 'timeline' && project && (
            <ProjectTimeline project={project} tasks={calendarRows(matches.calendar, reveal)} onOpen={handleViewTask}
              onPlan={(task, dates) => setPlanning({ task, dates })} />
          )}

          {viewMode === 'calendar' && (
            <CalendarView
              tasks={calendarRows(matches.calendar, reveal)}
              filtering={reveal}
              parents={new Map(projectTasks.map(t => [t.id, t.title]))}
              onViewTask={handleViewTask}
              onAddTask={canCreateTasks ? (date) => setNewTask({ dueDate: date }) : undefined}
            />
          )}
        </>
      )}

      {planning && canManageTasks && planning.task.project_id === projectId && (
        <ScheduleChangePanel target={planning} close={() => setPlanning(null)} />
      )}

      {/* A new task, drafted in the side panel; once made, its own panel takes over. */}
      {newTask && canCreateTasks && (
        <NewTaskPanel
          projectId={projectId}
          initialDueDate={newTask.dueDate}
          initialStatus={newTask.status}
          assignMe={defaults.assignMe}
          initialProjectSectionId={newTaskProjectSectionId}
          onClose={() => setNewTask(null)}
          onCreated={(task) => {
            setNewTask(null);
            onOpenTask(task.id);
          }}
        />
      )}

      {/* Add task offers templates. The layout menu also opens their project library. */}
      {showingTemplates && canCreateTasks && <ProjectTemplatesPanel projectId={projectId} onClose={() => setShowingTemplates(false)} />}


      {readiness.dialog}
      {/* Finishing a parent leaves its subtasks as they are; this offers to
          finish them too. Cancel keeps the move and the subtasks open. */}
      <ConfirmDialog
        isOpen={!!finishSubtasks}
        onClose={() => setFinishSubtasks(null)}
        onConfirm={() => {
          if (finishSubtasks) {
            const ids = new Set(finishSubtasks.subtaskIds);
            const actionable = tasks.filter(t => ids.has(t.id) && t.status !== 'done'
              && tasks.some(p => p.id === t.parent_task_id && p.status === 'done'
                && finishSubtasks.parents.some(saved => saved.id === p.id)
                && canEditTask(access, t, teamMemberId, p)));
            void saveSelected(actionable.map(t => t.id), id => updateTask(id, { status: 'done' }));
          }
          setFinishSubtasks(null);
        }}
        title={finishSubtasks && finishSubtasks.parents.length > 1 ? 'Finish their subtasks too?' : 'Finish its subtasks too?'}
        message={finishSubtasks ? finishSubtasksMessage(finishSubtasks.parents, finishSubtasks.subtaskIds.length) : ''}
        confirmLabel={finishSubtasks?.subtaskIds.length === 1 ? 'Finish it' : `Finish all ${finishSubtasks?.subtaskIds.length ?? ''}`}
        variant="default"
      />

      {/* Confirm Clear Due Dates: destructive but recoverable by re-entering
          dates, so the softer variant without double-confirm. */}
      <ConfirmDialog
        isOpen={confirmClearDueDates}
        onClose={() => setConfirmClearDueDates(false)}
        onConfirm={() => {
          setConfirmClearDueDates(false);
          bulkSetDueDate(null);
        }}
        title="Clear due dates?"
        message={`Remove due dates from ${selectedTaskIds.size} selected? ${projectTasks.filter(t => selectedTaskIds.has(t.id)).map(t => t.title).join(', ')}`}
        confirmLabel="Clear due dates"
        variant="default"
      />
    </ProjectSectionNamesProvider>
  );
}
