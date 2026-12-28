import type { Task } from '@/lib/types';
import { Pill } from '@/components/ui/Pill';
import { Tooltip } from '@/components/ui/Tooltip';

/** Someone said this is late and nobody knows its new date yet. Why is on the task, for people who may read it. */
export const isDelayed = (task: Pick<Task, 'delayed_since' | 'status'>) => !!task.delayed_since && task.status !== 'done';

export function DelayedPill({ task, className }: { task: Pick<Task, 'delayed_since' | 'status'>; className?: string }) {
  if (!isDelayed(task)) return null;
  return (
    <Tooltip content="Late, without a new date yet" className={className}>
      <Pill tone="waiting">Delayed</Pill>
    </Tooltip>
  );
}
