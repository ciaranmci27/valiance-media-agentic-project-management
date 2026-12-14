'use client';

import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Task } from '@/lib/types';
import { useApp } from '@/lib/store';
import { subtaskProgress } from '@/lib/subtasks';
import { SubtaskRing } from './SubtaskRing';
import { SubtaskRow } from './SubtaskRow';

/** Only the rest of a parent's work goes in its tray. Matching children
 * already have rows of their own in their respective bands. */
export function MyTaskSubtasks({
  parent, visibleIds, open, onToggle, onOpenTask,
}: {
  parent: Task;
  visibleIds: ReadonlySet<string>;
  open: boolean;
  onToggle: () => void;
  onOpenTask: (id: string) => void;
}) {
  const { getSubtasks } = useApp();
  const trayId = useId();
  const subtasks = getSubtasks(parent.id);
  const other = subtasks.filter(s => !visibleIds.has(s.id));
  if (!other.length) return null;
  const progress = subtaskProgress(subtasks);
  const ordered = [...other.filter(s => s.status !== 'done'), ...other.filter(s => s.status === 'done')];

  return (
    <div className="pb-2">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={trayId}
        className="group/subtasks flex flex-wrap items-center gap-2 ml-[52px] px-2 py-1 rounded text-xs text-zinc-400 hover:text-zinc-200 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
      >
        <SubtaskRing done={progress.done} total={progress.total} size={14} />
        <span className="tabular-nums">
          <span className={progress.done === progress.total ? 'text-emerald-300' : ''}>{progress.done} of {progress.total}</span> subtasks done
        </span>
        {other.length !== subtasks.length && <span>{open ? 'Hide' : 'Show'} {other.length} other{other.length === 1 ? '' : 's'}</span>}
        <ChevronDown size={13} aria-hidden="true" className={`transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ul id={trayId} aria-label={`Subtasks of ${parent.title}`} className="mx-2 sm:ml-[44px] sm:mr-4 my-1 rounded-[10px] bg-white/[0.04] divide-y divide-white/[0.06] p-1">
          {ordered.map(task => (
            <li key={task.id}>
              <SubtaskRow task={task} parent={parent} onOpen={child => onOpenTask(child.id)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
