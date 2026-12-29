'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { CornerDownRight, CornerLeftUp } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { Select } from '@/components/ui/inputs/Select';
import { toast } from '@/components/ui/Toast';
import type { RowAction } from '@/components/ui/RowActionsMenu';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { canEditTask, canManageAllTasks } from '@/lib/access-control';
import { TASK_STATUS_LABELS } from '@/lib/task-copy';
import { taskPlace } from '@/lib/project-sections';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import type { Task } from '@/lib/types';

/**
 * Moves a task under another task, Asana style: it becomes a subtask and
 * keeps its comments, files, people and history. Parents are top-level tasks
 * the member can work, in its own project first; tasks in other projects are
 * offered to whoever may manage every task, and moving there takes it along.
 */
export function MakeSubtaskDialog({ task, isOpen, onClose }: { task: Task; isOpen: boolean; onClose: () => void }) {
  const { tasks, projects, setTaskParent } = useApp();
  const { access, teamMemberId } = useAuth();
  const [parentId, setParentId] = useState('');
  const [saving, setSaving] = useState(false);
  const sections = useProjectSectionNames();
  const acrossProjects = canManageAllTasks(access);

  const options = useMemo(() => {
    const place = (task: Task) => taskPlace(task.initiative_id ? sections.get(task.initiative_id) : null, projectName(task.project_id));
    const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? '';
    return tasks
      .filter((candidate) => candidate.id !== task.id && !candidate.parent_task_id
        && (candidate.project_id === task.project_id || acrossProjects)
        && canEditTask(access, candidate, teamMemberId))
      .sort((a, b) => Number(a.project_id !== task.project_id) - Number(b.project_id !== task.project_id)
        || Number(a.status === 'done') - Number(b.status === 'done')
        || a.title.localeCompare(b.title))
      .map((candidate) => ({
        value: candidate.id,
        label: candidate.title,
        detail: `${place(candidate)} · ${TASK_STATUS_LABELS[candidate.status]}`,
        keywords: place(candidate),
      }));
  }, [tasks, projects, sections, task.id, task.project_id, acrossProjects, access, teamMemberId]);

  const parent = tasks.find((candidate) => candidate.id === parentId);
  const elsewhere = parent && parent.project_id !== task.project_id
    ? projects.find((project) => project.id === parent.project_id)?.name
    : null;

  const close = () => {
    setParentId('');
    onClose();
  };

  const save = async () => {
    if (!parent) return;
    setSaving(true);
    const ok = await setTaskParent(task.id, parent.id);
    setSaving(false);
    if (ok) {
      toast('success', `Now a subtask of "${parent.title}"`);
      close();
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={close} title="Make a subtask" size="lg" primaryAction={{ label: 'Make subtask', onClick: () => void save(), disabled: !parent, busy: saving }}>
      <div className="space-y-5">
        <Select
          label="Parent task"
          visibleLabel="Parent task"
          value={parentId}
          onChange={setParentId}
          options={options}
          searchable
          placeholder={options.length ? 'Search tasks' : 'No tasks to put it under'}
          emptyText="No matching tasks."
          helperText={elsewhere ? `That task is in ${elsewhere}: this one moves there with it.` : undefined}
        />
      </div>
    </Modal>
  );
}

/**
 * The task menu's "Make a subtask of..." and "Make top-level", with the dialog
 * the first one opens. A task with subtasks of its own cannot become one, so
 * it is not offered there.
 */
export function useSubtaskMenuActions(task: Task, canEdit: boolean): { actions: RowAction[]; dialog: ReactNode } {
  // allTasks: a subtask opened from a hidden project (Home project only mode) still names its parent.
  const { getSubtasks, setTaskParent, allTasks } = useApp();
  const { access, teamMemberId } = useAuth();
  const [open, setOpen] = useState(false);
  if (!canEdit) return { actions: [], dialog: null };

  const parent = task.parent_task_id ? allTasks.find((candidate) => candidate.id === task.parent_task_id) : undefined;
  // Working a subtask through its parent ends when it leaves the parent, so
  // only someone on the subtask itself (or managing every task) may promote it.
  const canPromote = canEditTask(access, task, teamMemberId);
  const actions: RowAction[] = task.parent_task_id
    ? canPromote ? [{
        label: 'Make top-level',
        icon: <CornerLeftUp size={14} aria-hidden="true" />,
        onClick: async () => {
          if (await setTaskParent(task.id, null)) {
            toast('success', parent ? `No longer a subtask of "${parent.title}"` : 'Now a top-level task');
          }
        },
      }] : []
    : getSubtasks(task.id).length === 0
      ? [{ label: 'Make a subtask of...', icon: <CornerDownRight size={14} aria-hidden="true" />, onClick: () => setOpen(true) }]
      : [];
  return {
    actions,
    // Mounted only while open: every board card carries this hook.
    dialog: open && !task.parent_task_id
      ? <MakeSubtaskDialog task={task} isOpen onClose={() => setOpen(false)} />
      : null,
  };
}
