'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { SquareCheck, Unlink } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import Modal from '@/components/ui/Modal';
import { Select } from '@/components/ui/inputs/Select';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { toast } from '@/components/ui/Toast';
import { useApp } from '@/lib/store';
import { taskPlace } from '@/lib/project-sections';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import type { Task } from '@/lib/types';
import { useDemo } from '@/lib/demo-context';
import { inboxClient } from '@/lib/communications/inbox-client';
import { FOCUS } from './thread-parts';
import { taskPath } from '@/lib/task-path';
import type { InboxLinkedTask, InboxThreadDetail, TaskLinkRelation } from '@/lib/communications/inbox-types';

type LinkResult = { task_id: string; message_id: string; relation: string; project_set: boolean };
/** Shows the link on the thread at once and runs the write behind it (ThreadView's changeNow); a failure is its to say. */
export type LinkRunner = (task: Omit<InboxLinkedTask, 'relation'>, relation: TaskLinkRelation, write: () => Promise<LinkResult>) => Promise<{ ok: true; value: LinkResult } | { ok: false }>;

const STATUS_LABELS: Record<string, string> = { backlog: 'Backlog', todo: 'To do', in_progress: 'In progress', in_review: 'In review', done: 'Done' };

const RELATIONS: { value: TaskLinkRelation; label: string; description: string }[] = [
  { value: 'related', label: 'About this task', description: 'The email is about it but asks for no change.' },
  { value: 'updated', label: 'Changes this task', description: 'It adds a request, a detail or a deadline.' },
  { value: 'created', label: 'Started this task', description: 'The task came from this email.' },
];

/**
 * Ties the thread to a task in any project the member can open: a task on a
 * project the thread is not filed on yet adds that project to it. Tasks it
 * already links are listed first, to open or unlink; the thread's own
 * projects list first in the search, then open tasks before done ones.
 */
export function LinkTaskDialog({ isOpen, onClose, detail, onLink, onUnlink }: {
  isOpen: boolean;
  onClose: () => void;
  detail: InboxThreadDetail;
  onLink: LinkRunner;
  onUnlink: (task: InboxLinkedTask) => void;
}) {
  const { tasks, projects } = useApp();
  const sections = useProjectSectionNames();
  const { isDemoMode } = useDemo();
  const [taskId, setTaskId] = useState('');
  const [relation, setRelation] = useState<TaskLinkRelation>('related');

  // Once each, however many of its emails link it.
  const linked = useMemo(() => new Map(detail.messages.flatMap((message) => message.linked_tasks).map((task) => [task.task_id, task])), [detail.messages]);
  const options = useMemo(() => {
    const place = (task: Task) => taskPlace(task.initiative_id ? sections.get(task.initiative_id) : null, projectName(task.project_id));
    const projectName = (id: string) => projects.find((project) => project.id === id)?.name ?? '';
    const filed = new Set(detail.projects.map((project) => project.id));
    return tasks
      .filter((task) => !linked.has(task.id))
      .sort((a, b) => Number(!filed.has(a.project_id)) - Number(!filed.has(b.project_id))
        || Number(a.status === 'done') - Number(b.status === 'done')
        || a.title.localeCompare(b.title))
      .map((task) => ({
        value: task.id,
        label: task.title,
        detail: `${place(task)} · ${STATUS_LABELS[task.status]}`,
        keywords: place(task),
      }));
  }, [tasks, projects, sections, linked, detail.projects]);

  const close = () => {
    setTaskId('');
    setRelation('related');
    onClose();
  };

  // The link shows on the thread the moment it is chosen; the dialog closes and the write runs behind it.
  const save = async () => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const chosen = relation;
    close();
    const linked = await onLink({
      task_id: task.id,
      by: 'person',
      title: task.title,
      status: task.status,
      project_id: task.project_id,
      project_name: projects.find((p) => p.id === task.project_id)?.name ?? null,
    }, chosen, () => inboxClient(isDemoMode).linkTask(detail.id, { task_id: task.id, relation: chosen }));
    if (linked.ok) toast('success', linked.value.project_set ? 'Linked, and it is now on that task\u2019s project too' : 'Linked to the task');
  };

  return (
    <Modal isOpen={isOpen} onClose={close} title="Link a task"
      size="lg"
      primaryAction={{ label: 'Link task', onClick: () => void save(), disabled: !taskId }}
    >
      <div className="space-y-5">
        {linked.size > 0 && (
          <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07]" aria-label="Linked tasks">
            {[...linked.values()].map((task) => (
              <li key={task.task_id} className="flex min-h-11 items-center gap-2.5 py-1 pl-3 pr-1.5 text-sm">
                <SquareCheck size={14} className="flex-shrink-0 text-emerald-300" aria-hidden="true" />
                {task.project_id && task.title !== null
                  ? <Link href={taskPath(task.task_id)} className={`min-w-0 flex-1 truncate rounded font-medium text-zinc-100 hover:text-brand-300 ${FOCUS}`}>{task.title}</Link>
                  : <span className="min-w-0 flex-1 truncate text-zinc-300">A task in another project</span>}
                <IconButton icon={<Unlink />} label={`Unlink ${task.title ?? 'this task'}`} onClick={() => onUnlink(task)} />
              </li>
            ))}
          </ul>
        )}
        <p className="sr-only">Choose a task this email is about, and how it relates.</p>
        <Select
          label="Task"
          visibleLabel="Task"
          value={taskId}
          onChange={setTaskId}
          options={options}
          searchable
          placeholder={options.length ? 'Search tasks' : 'No tasks to link'}
          emptyText="No matching tasks."
          helperText={detail.projects.length
            ? `Tasks in ${detail.projects.map((project) => project.name).join(', ')} list first. A task in another project adds that project here.`
            : 'It has no project yet: linking puts it on the task\u2019s project.'}
        />
        <RadioGroup
          label="How it relates"
          value={relation}
          onChange={setRelation}
          options={RELATIONS.map((option) => ({ value: option.value, label: option.label, description: option.description }))}
        />
      </div>
    </Modal>
  );
}
