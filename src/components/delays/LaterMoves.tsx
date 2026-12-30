'use client';

import { useState } from 'react';
import { DateChange, MoveList, type ShownMove } from '@/components/templates/run/RunEffects';
import { count } from '@/components/templates/run/run-words';
import { ShowMore } from '@/components/ui/ShowMore';

/** Shown at once; the rest on request, so the reason stays in reach. */
const FIRST = 4;

/** The other tasks a date moves later, and when the work finishes then, for someone about to say why. */
export function LaterMoves({ moves, hidden, finish = null }: {
  moves: readonly ShownMove[];
  /** Tasks that move and this person may not see. */
  hidden: number;
  finish?: { from: string; to: string } | null;
}) {
  const [shown, setShown] = useState(FIRST);
  const all = moves.length + hidden;
  if (!all) return null;
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-semibold text-white">Moves {count(all, 'other task')} later</h3>
      {moves.length > 0 && <MoveList moves={moves.slice(0, shown)} />}
      <ShowMore shown={shown} total={moves.length} step={moves.length - shown} noun="tasks" className="!py-0" onMore={() => setShown(moves.length)} />
      {hidden > 0 && <p className="text-xs text-zinc-400">{moves.length ? `And ${count(hidden, 'task')}` : count(hidden, 'task')} you can&apos;t see.</p>}
      {finish && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="text-zinc-400">Finishes</span>
          <DateChange from={finish.from} to={finish.to} />
        </p>
      )}
    </div>
  );
}
