'use client';

import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toLocalDateString } from '@/lib/date-utils';
import { readinessWarning } from '@/lib/project-scheduling';
import type { Task } from '@/lib/types';

type Move = { id?: string; status: Task['status']; position?: number };
type Pending = { move: Move; count: number; scope: string; ids: string[] };

/** Confirmation is bound to the IDs on screen. Re-evaluate edit rights and
 * selection before running it, without retaining the old store callback. */
export function useReadinessWarning(scope: string, tasks: Task[], resolve: (id?: string) => Task[], apply: (move: Move) => void) {
  const [pending, setPending] = useState<Pending>();
  const close = () => setPending(undefined);
  const targets = pending && pending.scope === scope ? resolve(pending.move.id) : [];
  const current = pending && targets.length === pending.ids.length && targets.every((task, i) => task.id === pending.ids[i]);
  if (pending && !current) close();

  const ask = (move: Move) => {
    const rows = resolve(move.id);
    if (!rows.length) return;
    const count = readinessWarning(rows, move.status, tasks, toLocalDateString());
    if (count) setPending({ move, count, ids: rows.map(row => row.id), scope });
    else apply(move);
  };
  const dialog = current && pending ? (
    <ConfirmDialog isOpen onClose={close} onConfirm={() => { close(); apply(pending.move); }}
      title={pending.count === 1 ? 'This task isn’t ready' : pending.count + ' tasks aren’t ready'}
      message="Check the start date and any unfinished or unavailable prerequisites. Changing status keeps those dependencies in place."
      confirmLabel="Change status anyway" />
  ) : null;
  return { ask, dialog };
}
