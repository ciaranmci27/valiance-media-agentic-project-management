'use client';

import { useMemo, useState } from 'react';
import Modal from '@/components/ui/Modal';
import { Select } from '@/components/ui/inputs/Select';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { toast } from '@/components/ui/Toast';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { inboxClient } from '@/lib/communications/inbox-client';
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
 * already links are left out; the thread's own projects list first, then
 * open tasks before done ones.
 */
export function LinkTaskDialog({ isOpen, onClose, detail, onLink }: {
  isOpen: boolean;
  onClose: () => void;
  detail: InboxThreadDetail;
  onLink: LinkRunner;
}) {
  const { tasks, projects } = useApp();
  const { isDemoMode } = useDemo();
  const [taskId, setTaskId] = useState('');
  const [relation, setRelation] = useState<TaskLinkRelation>('related');

  const linked = useMemo(() => new Set(detail.messages.flatMap((message) => message.linked_tasks.map((task) => task.task_id))), [detail.messages]);
  const options = useMemo(() => {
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
        detail: `${projectName(task.project_id)} · ${STATUS_LABELS[task.status]}`,
        keywords: projectName(task.project_id),
      }));
  }, [tasks, projects, linked, detail.projects]);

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
    if (linked.ok) toast('success', linked.value.project_set ? 'Linked, and the thread is now filed on that task\'s project too' : 'Linked to the task');
  };

  return (
    <Modal isOpen={isOpen} onClose={close} title="Link a task"
      size="lg"
      primaryAction={{ label: 'Link task', onClick: () => void save(), disabled: !taskId }}
    >
      <div className="space-y-5">
        <p className="sr-only">Choose a task this thread is about, and how it relates.</p>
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
            ? `Tasks in ${detail.projects.map((project) => project.name).join(', ')} list first. A task in another project adds that project to the thread.`
            : 'This thread has no project yet: linking files it on the task\'s project.'}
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
