'use client';

import { GroupLabel } from '@/components/ui/GroupLabel';
import { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import { Task } from '@/lib/types';
import { TaskRow, TaskRowDesktop, listGrid } from '@/components/tasks/TaskRow';
import { SubtaskRow } from '@/components/tasks/SubtaskRow';
import type { SubtaskMatch } from '@/components/tasks/TaskCard';
import { LayoutGrid, ArrowUp, ArrowDown, ArrowUpDown, ChevronDown, Plus } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { IconButton } from '@/components/ui/IconButton';
import { Button } from '@/components/ui/Button';
import { byDueDate, doneFolded, doneToggledKey, sectionGroups, type SectionFacts } from '@/lib/project-rows';
import { PROJECT_SECTION_LABEL, type ProjectSectionView } from '@/lib/project-sections';
import { SectionGroupHeader } from '@/components/project-sections/SectionGroupHeader';

type SortField = 'title' | 'priority' | 'due_date' | 'updated';
type SortDir = 'asc' | 'desc';

const PRIORITY_ORDER: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };

// Board column order, so list and board tell the same story. Backlog comes
// last, folded, the way the board keeps it below To Do.
const STATUS_GROUPS: { key: Task['status']; label: string; dot: string }[] = [
  { key: 'todo', label: 'To do', dot: 'bg-zinc-300' },
  { key: 'in_progress', label: 'In progress', dot: 'bg-brand-500' },
  { key: 'in_review', label: 'In review', dot: 'bg-amber-500' },
  { key: 'done', label: 'Done', dot: 'bg-emerald-500' },
  { key: 'backlog', label: 'Backlog', dot: 'border border-dashed border-zinc-400' },
];

interface ListViewProps {
  tasks: Task[];
  editable: (task: Task) => boolean;
  priorityColumn: boolean;
  updatedColumn: boolean;
  /** Group by these sections, by due date, with each one's finished tasks folded.
   * An empty map is one plain list: the tasks of a single section. */
  sections?: ReadonlyMap<string, string>;
  sectionInfo?: ReadonlyMap<string, { section: ProjectSectionView; facts: SectionFacts }>;
  finishedSections: Set<string>;
  /** Finished sections with nothing left in them step aside until asked for. */
  finishedAway?: { ids: ReadonlySet<string>; shown: boolean; toggle: () => void };
  onNewSection?: () => void;
  selectVisible?: { all: boolean; busy: boolean; toggle: () => void };
  inline?: { key: string; form: React.ReactNode };
  onAdd?: (sectionId: string | null) => void;
  onMoveSection?: (task: Task, sectionId: string | null) => void;
  onEditSection?: (sectionId: string) => void;
  collapsed: Set<string>;
  toggleGroup: (group: string) => void;
  matchingChildren?: Map<string, Task[]>;
  onViewTask?: (task: Task) => void;
  onDeleteTask?: (id: string) => void;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
  onStatusChange?: (taskId: string, newStatus: Task['status'], targetIndex?: number) => void;
  onReorder?: (taskId: string, newSortOrder: number) => void;
  /** Parents shown only because of matching subtasks, by parent id (a filtered list). */
  subtaskMatches?: Map<string, SubtaskMatch>;
}

interface ListDropIndicator {
  group: string;
  index: number;
}

// Same edge auto-scroll dials as the board. The list scrolls with the page,
// so the drag scrolls the window instead of an inner container.
const SCROLL_EDGE_PX = 72;
const SCROLL_MAX_STEP_PX = 16;

export function ListView({ tasks, editable, sections, sectionInfo, finishedAway, onNewSection, priorityColumn, updatedColumn, selectVisible, inline, onAdd, onEditSection, onMoveSection, finishedSections, collapsed, toggleGroup, matchingChildren, onViewTask, onDeleteTask, selectedIds, onToggleSelect, onStatusChange, onReorder, subtaskMatches }: ListViewProps) {
  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dropIndicator, setDropIndicator] = useState<ListDropIndicator | null>(null);
  const draggedTaskIdRef = useRef<string | null>(null);
  const dragPointerYRef = useRef<number | null>(null);
  const autoScrollRafRef = useRef<number | null>(null);

  // Dragging reorders the MANUAL order (sort_order, the same order the board
  // shows). Under a column sort the visual order is derived, so a drop there
  // would land somewhere other than where the row was released; rows are
  // simply not draggable until the sort is cleared (third click on the
  // active header).
  const plain = sections?.size === 0;
  const canDrag = sortField === null && (sections ? !!onMoveSection : Boolean(onReorder || onStatusChange));

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      if (sortDir === 'asc') {
        setSortDir('desc');
      } else {
        // Third click returns to manual order, where dragging lives.
        setSortField(null);
        setSortDir('asc');
      }
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const autoScrollStep = useCallback(function scrollWhileDragging() {
    const y = dragPointerYRef.current;
    if (y === null) {
      autoScrollRafRef.current = null;
      return;
    }
    const fromTop = y;
    const fromBottom = window.innerHeight - y;
    if (fromTop < SCROLL_EDGE_PX) {
      window.scrollBy(0, -SCROLL_MAX_STEP_PX * Math.min(1, 1 - fromTop / SCROLL_EDGE_PX));
    } else if (fromBottom < SCROLL_EDGE_PX) {
      window.scrollBy(0, SCROLL_MAX_STEP_PX * Math.min(1, 1 - fromBottom / SCROLL_EDGE_PX));
    }
    autoScrollRafRef.current = requestAnimationFrame(scrollWhileDragging);
  }, []);

  const trackDragPointer = useCallback((e: React.DragEvent) => {
    dragPointerYRef.current = e.clientY;
    if (autoScrollRafRef.current === null) {
      autoScrollRafRef.current = requestAnimationFrame(autoScrollStep);
    }
  }, [autoScrollStep]);

  const stopAutoScroll = useCallback(() => {
    dragPointerYRef.current = null;
    if (autoScrollRafRef.current !== null) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = null;
    }
  }, []);

  useEffect(() => stopAutoScroll, [stopAutoScroll]);

  const handleRowDragStart = (e: React.DragEvent, taskId: string) => {
    draggedTaskIdRef.current = taskId;
    setDraggedTaskId(taskId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', taskId);
  };

  const handleRowDragEnd = () => {
    draggedTaskIdRef.current = null;
    setDraggedTaskId(null);
    setDropIndicator(null);
    stopAutoScroll();
  };

  const sortedTasks = useMemo(() => {
    // Manual mode: the board's exact per-group order (sort_order), so the
    // two views tell the same story and drag indices mean the same thing.
    // Inside a section, what is due first comes first.
    if (!sortField && sections) return [...tasks].sort(byDueDate);
    if (!sortField) return [...tasks].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    return [...tasks].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'title':
          cmp = a.title.localeCompare(b.title);
          break;
        case 'priority':
          cmp = (PRIORITY_ORDER[a.priority] ?? 99) - (PRIORITY_ORDER[b.priority] ?? 99);
          break;
        case 'due_date': {
          const left = a.due_date || a.start_date;
          const right = b.due_date || b.start_date;
          if (!left || !right) return Number(!left) - Number(!right);
          cmp = left.localeCompare(right);
          break;
        }
        case 'updated':
          cmp = new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime();
          break;
      }
      return sortDir === 'desc' ? -cmp : cmp;
    });
  }, [tasks, sortField, sortDir, sections]);

  const groups = sections ? sectionGroups(sortedTasks, sections)
    // Work outside every section shows while there is some, or while a row could be dropped there.
    .filter(g => plain || g.key === inline?.key || g.tasks.length > 0 || (g.key === 'none' ? !!draggedTaskId : !matchingChildren))
    .filter(g => !finishedAway?.ids.has(g.key) || finishedAway.shown || !!matchingChildren) : STATUS_GROUPS
    .map(g => ({ ...g, tasks: sortedTasks.filter(t => t.status === g.key) }))
    // Backlog stays even when empty: its header is where a row is dropped to shelve it.
    .filter(g => g.tasks.length > 0 || g.key === 'backlog');

  // Inside a section: what is open, then one line that opens what is finished.
  const rowsOf = (group: { key: string; tasks: Task[] }): (Task | 'done')[] => {
    if (!sections) return group.tasks;
    const finished = group.tasks.filter(t => t.status === 'done');
    const open = group.tasks.filter(t => t.status !== 'done');
    // Filters show every match, so nothing found sits behind a fold.
    if (!finished.length || matchingChildren && !collapsed.has('completed')) return [...open, ...finished];
    return [...open, 'done', ...(doneFolded(group.key, collapsed) ? [] : finished)];
  };

  const groupTasksOf = (group: string) =>
    groups.find(g => g.key === group)?.tasks ?? [];

  const handleRowDragOver = (e: React.DragEvent, group: string, rowIndex: number) => {
    if (sections || !canDrag || !draggedTaskIdRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    trackDragPointer(e);

    const rect = e.currentTarget.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const insertIndex = e.clientY < midY ? rowIndex : rowIndex + 1;

    // Suppress the indicator for no-op positions (directly above or below
    // the dragged row), same as the board.
    const dragId = draggedTaskIdRef.current;
    const groupTasks = groupTasksOf(group);
    const dragIdx = groupTasks.findIndex(t => t.id === dragId);
    if (dragIdx !== -1 && (insertIndex === dragIdx || insertIndex === dragIdx + 1)) {
      setDropIndicator(null);
      return;
    }
    setDropIndicator({ group, index: insertIndex });
  };

  const handleGroupDragOver = (e: React.DragEvent, group: string) => {
    if (!canDrag || !draggedTaskIdRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    trackDragPointer(e);
    if (!dropIndicator || dropIndicator.group !== group) {
      setDropIndicator({ group, index: groupTasksOf(group).length });
    }
  };

  const handleGroupDragLeave = (e: React.DragEvent) => {
    const relatedTarget = e.relatedTarget as HTMLElement;
    const currentTarget = e.currentTarget as HTMLElement;
    if (!currentTarget.contains(relatedTarget)) {
      setDropIndicator(null);
    }
  };

  const handleGroupDrop = (e: React.DragEvent, group: string) => {
    if (!canDrag) return;
    e.preventDefault();
    const taskId = e.dataTransfer.getData('text/plain');
    const task = tasks.find(t => t.id === taskId);
    if (!task || !editable(task) || draggedTaskIdRef.current !== taskId) return;
    if (sections) {
      if (!finishedSections.has(group) && !groupTasksOf(group).includes(task)) {
        onMoveSection?.(task, group === 'none' ? null : group);
      }
      setDropIndicator(null);
      return;
    }

    if (task.status === group && onReorder && dropIndicator) {
      const groupTasks = groupTasksOf(group);
      const currentIndex = groupTasks.findIndex(t => t.id === taskId);
      let targetIndex = dropIndicator.index;
      if (currentIndex < targetIndex) targetIndex--;
      if (currentIndex !== targetIndex && targetIndex >= 0) {
        onReorder(taskId, targetIndex);
      }
    } else if (task.status !== group && onStatusChange) {
      const targetIndex = dropIndicator ? dropIndicator.index : groupTasksOf(group).length;
      onStatusChange(taskId, group as Task['status'], targetIndex);
    }
    setDropIndicator(null);
  };

  const rowIndicator = (
    <div className="flex items-center gap-1.5 py-0.5 px-4" aria-hidden="true">
      <div className="w-2 h-2 rounded-full bg-brand-500 flex-shrink-0" />
      <div className="h-0.5 bg-brand-500 flex-1 rounded-full" />
    </div>
  );

  if (!sections && tasks.length === 0) {
    return (
      <div className="glass-card rounded-xl flex flex-col items-center justify-center p-5 py-10 text-center">
        <div className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center mb-3">
          <LayoutGrid size={18} className="text-zinc-500" />
        </div>
        <p className="text-sm font-medium text-zinc-400">No tasks found</p>
        <p className="text-xs text-zinc-500 mt-1">Try adjusting your filters</p>
      </div>
    );
  }

  const SortIcon = ({ field }: { field: SortField }) => {
    if (sortField !== field) return <ArrowUpDown size={12} className="text-zinc-600" />;
    return sortDir === 'asc'
      ? <ArrowUp size={12} className="text-brand-300" />
      : <ArrowDown size={12} className="text-brand-300" />;
  };

  const SortHeader = ({ field, hint, children, className = '' }: { field: SortField; hint: string; children?: React.ReactNode; className?: string }) => (
    <Tooltip content={hint}>
      <button
        type="button"
        onClick={() => handleSort(field)}
        className={`flex items-center gap-1 text-left text-[11px] font-semibold text-zinc-400 hover:text-zinc-300 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 rounded ${className}`}
      >
        {children}
        <SortIcon field={field} />
      </button>
    </Tooltip>
  );

  return (
    <div className="glass-card rounded-xl overflow-hidden">
      {/* Header: same grid template as every row. Cell order mirrors
          TaskRowDesktop exactly. */}
      <div className={`hidden lg:grid ${listGrid(priorityColumn, updatedColumn)} py-2.5 border-b border-white/[0.06]`}>
        <div className="flex items-center">
          {selectVisible && <Checkbox size="sm" checked={selectVisible.all} disabled={selectVisible.busy}
            indeterminate={!!selectedIds?.size && !selectVisible.all}
            ariaLabel={selectVisible.all ? 'Deselect all' : 'Select visible'} onChange={selectVisible.toggle} />}
        </div>
        <SortHeader field="title" hint="Sort alphabetically by title; third click returns to your manual order">Task</SortHeader>
        <Tooltip content="Who the task is assigned to">
          <span className="text-[11px] font-semibold text-zinc-400 cursor-default">Assignees</span>
        </Tooltip>
        {priorityColumn && <SortHeader field="priority" hint="Sort by priority, urgent first">Priority</SortHeader>}
        {updatedColumn && <div className="hidden xl:flex">
          <SortHeader field="updated" hint="Sort by last activity on the task">Updated</SortHeader>
        </div>}
        <SortHeader field="due_date" hint="Sort by deadline, or by start if there’s no deadline. Undated tasks come last.">Dates</SortHeader>
        <div />
      </div>

      {groups.map(group => (
        <div
          key={group.key}
          onDragOver={(e) => handleGroupDragOver(e, group.key)}
          onDragLeave={handleGroupDragLeave}
          onDrop={(e) => handleGroupDrop(e, group.key)}
          className={
            // The HEADER carries the group's line (below), so it is present
            // whether the group is open or closed. This wrapper border only
            // exists to seal an OPEN group's rows before whatever follows,
            // the next header or the card edge.
            (!collapsed.has(group.key) ? 'border-b border-white/[0.08]' : '')
            // A drag over a group the task is not in highlights the whole
            // group as the drop target, collapsed ones included: dropping on
            // a folded Done is a one-gesture status change.
            + (draggedTaskId && dropIndicator?.group === group.key
               && tasks.find(t => t.id === draggedTaskId)?.status !== group.key
               ? ' bg-brand-500/10' : '')
          }
        >
          {/* A quiet section label, not a boxed bar: no background and no
              border of its own, so the group reads as structure instead of
              competing with the rows for attention. */}
          {!plain && sectionInfo?.has(group.key) ? (
            <SectionGroupHeader
              {...sectionInfo.get(group.key)!}
              matching={matchingChildren ? group.tasks.length : null}
              open={!collapsed.has(group.key)}
              onToggle={() => toggleGroup(group.key)}
              onEdit={onEditSection && (() => onEditSection(group.key))}
              onAdd={onAdd && !finishedSections.has(group.key) ? () => {
                if (collapsed.has(group.key)) toggleGroup(group.key);
                onAdd(group.key);
              } : undefined}
            />
          ) : !plain && (
          <div className="flex items-center gap-1 pr-2 border-b border-white/[0.08]">
          <button
            type="button"
            onClick={() => toggleGroup(group.key)}
            aria-expanded={!collapsed.has(group.key)}
            className="flex min-w-0 flex-1 items-center gap-2 px-4 py-3 text-left transition-colors hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500"
          >
            <ChevronDown
              size={14}
              className={`text-zinc-500 transition-transform ${collapsed.has(group.key) ? '-rotate-90' : ''}`}
              aria-hidden="true"
            />
            {!sections && <span className={`w-2 h-2 rounded-full ${group.dot}`} aria-hidden="true" />}
            <span className="flex min-w-0 items-center gap-2">
            <GroupLabel as="span" className="min-w-0 break-words">{group.label}</GroupLabel>
            <span className="shrink-0 text-xs text-zinc-500 tabular-nums">
              {matchingChildren && sections ? `${group.tasks.length} matching` : group.tasks.length}
            </span>
            </span>
          </button>
          {sections && onAdd && (
            <IconButton icon={<Plus />} label={`Add task to ${group.label}`} onClick={() => {
              if (collapsed.has(group.key)) toggleGroup(group.key);
              onAdd(null);
            }} />
          )}
          </div>
          )}
          {sections && inline?.key === group.key && inline.form}
          {sections && finishedSections.has(group.key) && group.tasks.some(t => t.status !== 'done') && (
            <p className="px-4 py-2 text-xs text-amber-300">This {PROJECT_SECTION_LABEL.lower} is done but has unfinished work.</p>
          )}

          {!collapsed.has(group.key) && (
            <div className="divide-y divide-white/[0.04]">
              {rowsOf(group).map((task, rowIndex) => task === 'done' ? (
                <button key="done" type="button" aria-expanded={!doneFolded(group.key, collapsed)} onClick={() => toggleGroup(doneToggledKey(group.key))}
                  className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs font-medium text-zinc-400 transition-colors hover:bg-white/[0.03] hover:text-zinc-200 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500">
                  <ChevronDown size={14} className={`text-zinc-500 transition-transform motion-reduce:transition-none ${doneFolded(group.key, collapsed) ? '-rotate-90' : ''}`} aria-hidden="true" />
                  {group.tasks.filter(t => t.status === 'done').length} done
                </button>
              ) : (
                <div key={task.id}>
                  {draggedTaskId
                    && dropIndicator?.group === group.key
                    && dropIndicator.index === rowIndex
                    && draggedTaskId !== task.id
                    && rowIndicator}
                  <div
                    draggable={canDrag && editable(task)}
                    onDragStart={e => { if (canDrag && editable(task)) handleRowDragStart(e, task.id); else e.preventDefault(); }}
                    onDragEnd={handleRowDragEnd}
                    onDragOver={(e) => handleRowDragOver(e, group.key, rowIndex)}
                    className={`transition-opacity duration-150 ${draggedTaskId === task.id ? 'opacity-40' : ''} ${canDrag && editable(task) ? 'cursor-grab active:cursor-grabbing' : ''}`}
                  >
                    <TaskRow
                      showStatus={!!sections}
                      priorityColumn={priorityColumn}
                      updatedColumn={updatedColumn}
                      task={task}
                      onView={onViewTask}
                      onDelete={onDeleteTask}
                      matchLabel={subtaskMatches?.get(task.id)?.label}
                    />
                    <TaskRowDesktop
                      showStatus={!!sections}
                      priorityColumn={priorityColumn}
                      updatedColumn={updatedColumn}
                      task={task}
                      matchLabel={subtaskMatches?.get(task.id)?.label}
                      onView={onViewTask}
                      onDelete={onDeleteTask}
                      selected={selectedIds?.has(task.id)}
                      onToggleSelect={subtaskMatches?.has(task.id) ? undefined : onToggleSelect}
                    />
                  </div>
                  {matchingChildren?.get(task.id)?.map(child => (
                    <SubtaskRow key={child.id} task={child} parent={task}
                      className="pl-6 sm:pl-12" onOpen={t => onViewTask?.(t)} />
                  ))}
                </div>
              ))}
              {draggedTaskId
                && dropIndicator?.group === group.key
                && dropIndicator.index >= group.tasks.length
                && rowIndicator}
            </div>
          )}
        </div>
      ))}
      {!plain && !matchingChildren && (onNewSection || !!finishedAway?.ids.size) && (
        <div className="flex flex-wrap items-center gap-1 px-2 py-1.5">
          {onNewSection && <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={onNewSection}>New {PROJECT_SECTION_LABEL.lower}</Button>}
          {!!finishedAway?.ids.size && (
            <Button variant="ghost" size="sm" className="ml-auto" aria-expanded={finishedAway.shown} onClick={finishedAway.toggle}>
              {finishedAway.shown ? 'Hide' : 'Show'} {finishedAway.ids.size} done {finishedAway.ids.size === 1 ? PROJECT_SECTION_LABEL.lower : PROJECT_SECTION_LABEL.lowerPlural}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
