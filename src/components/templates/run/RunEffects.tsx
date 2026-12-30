'use client';

import type { ReactNode } from 'react';
import { ArrowRight, CalendarClock, RefreshCw } from 'lucide-react';
import type { TemplateRunMove, TemplateRunView } from '@/lib/template-run-view';
import { Button } from '@/components/ui/Button';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { SkeletonRows } from '@/components/ui/Skeleton';
import type { RunPreview } from './useTemplateRun';
import { count, friendlyDays, runDay } from './run-words';

const LIST = 'divide-y divide-white/[0.06] rounded-lg bg-white/[0.03]';

export function DateChange({ from, to, late = false }: { from: string | null; to: string | null; late?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 tabular-nums">
      <span className="text-zinc-400">{from ? runDay(from) : 'No date'}</span>
      <ArrowRight size={12} className="text-zinc-500" role="img" aria-label="to" />
      <span className={`font-medium ${late ? 'text-amber-300' : 'text-zinc-100'}`}>{to ? runDay(to) : 'No date'}</span>
    </span>
  );
}

/** A move as a list shows it. What a refusal names has no start dates. */
export type ShownMove = Pick<TemplateRunMove, 'task_id' | 'title' | 'from' | 'to'> & Partial<TemplateRunMove>;

export function MoveList({ moves, past }: { moves: readonly ShownMove[]; past?: ReadonlySet<string> }) {
  return (
    <ul className={LIST}>
      {moves.map((move) => {
        const startOnly = !move.from && !move.to;
        return (
          <li key={move.task_id} className="px-3 py-2">
            <p className="break-words text-sm text-zinc-100">{move.title}</p>
            <p className="mt-0.5 text-xs">{startOnly && <span className="text-zinc-400">Starts </span>}
              <DateChange from={(startOnly ? move.start_from : move.from) ?? null} to={(startOnly ? move.start_to : move.to) ?? null} late={!!move.step && past?.has(move.step)} /></p>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * What a change to started work does, before it is saved: when it finishes,
 * what moves, and what keeps its own date. The same words wherever a change
 * is made.
 */
export function RunEffects({ run, preview, own, following, onFollow, inOrder = false, children }: {
  run: TemplateRunView;
  preview: RunPreview;
  /** Steps the person is changing here, which the list of what moves leaves out. */
  own?: ReadonlySet<string>;
  /** Steps with a date set by hand that go back to the template's. */
  following?: ReadonlySet<string>;
  onFollow?: (step: string, on: boolean) => void;
  /** A step due before one it waits on stops the change, not only warns. */
  inOrder?: boolean;
  /** More about this change, above the lists. */
  children?: ReactNode;
}) {
  const { result, problem, error, retry } = preview;
  if (problem) return <p role="alert" className="rounded-lg bg-red-500/[0.12] px-3 py-2.5 text-sm text-red-300">{friendlyDays(problem.message)}</p>;
  if (error) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 rounded-lg bg-red-500/[0.12] px-3 py-2.5 text-sm text-red-300">
        {error}
        <Button variant="secondary" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (!result) return <SkeletonRows label="Working out the dates" rows={3} className={`${LIST} -mx-0`} />;
  const moves = result.moved.filter((move) => !own?.has(move.step));
  const past = new Set(result.warnings.filter((warning) => warning.code === 'date_in_past').map((warning) => warning.step));
  const others = result.warnings.filter((warning) => warning.code !== 'date_in_past');
  const conflicts = result.date_warnings.filter((warning) => !warning.existing);
  // Ticked ones stay in the list, so they can be unticked.
  const kept = [
    ...result.kept,
    ...[...(following ?? [])].filter((key) => !result.kept.some((entry) => entry.step === key)).flatMap((key) => {
      const step = run.steps.find((entry) => entry.key === key);
      return step ? [{ step: key, task_id: step.task_id ?? key, title: step.title ?? 'A step', reason: 'hand_set' as const, due_date: step.due_date, rule_date: result.moved.find((move) => move.step === key)?.to ?? step.rule_date }] : [];
    }),
  ];
  const finishMoves = result.finish.from !== result.finish.to;
  return (
    <div className="space-y-4">
      {result.finish.to && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="text-zinc-400">Finishes</span>
          {finishMoves ? <DateChange from={result.finish.from} to={result.finish.to} /> : <span className="font-medium text-zinc-100">{runDay(result.finish.to)}</span>}
          {!finishMoves && <span className="text-xs text-zinc-400">No change</span>}
        </p>
      )}
      {children}
      {(past.size > 0 || others.length > 0 || conflicts.length > 0) && (
        <ul role="status" className="space-y-1 rounded-lg bg-amber-500/[0.12] px-3 py-2.5 text-xs text-amber-300">
          {past.size > 0 && <li className="flex gap-2"><CalendarClock size={14} className="flex-shrink-0" aria-hidden="true" />{count(past.size, 'step')} would be due before today.</li>}
          {others.map((warning) => <li key={`${warning.code}:${warning.step}`} className="break-words">{friendlyDays(warning.message)}</li>)}
          {conflicts.map((warning) => <li key={`${warning.code}:${warning.keys.join('>')}`} className="break-words">{friendlyDays(warning.message)}.</li>)}
          {inOrder && conflicts.length > 0 && <li>Pick dates that keep these in order.</li>}
        </ul>
      )}
      {moves.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-medium text-zinc-300">Moves {count(moves.length, own?.size ? 'other step' : 'step')}</h4>
          <MoveList moves={moves} past={past} />
        </div>
      )}
      {result.waiting.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-medium text-zinc-300">{run.owner?.name ?? 'Its owner'} decides on {count(result.waiting.length, 'earlier date')}</h4>
          <MoveList moves={result.waiting} />
        </div>
      )}
      {!moves.length && !result.waiting.length && !result.hidden && <p className="text-sm text-zinc-400">{own?.size ? 'Nothing else moves.' : 'No step moves.'}</p>}
      {result.hidden > 0 && <p className="text-xs text-zinc-400">{moves.length ? 'Also moves' : 'Moves'} {count(result.hidden, 'step')} you can&apos;t see.</p>}
      {kept.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-medium text-zinc-300">{kept.length === 1 ? 'Keeps its date' : `${kept.length} keep their dates`}</h4>
          <ul className={LIST}>
            {kept.map((entry) => {
              const fixed = entry.reason === 'fixed';
              const now = entry.due_date ? runDay(entry.due_date) : 'No date';
              const words = fixed ? `${now}. Fixed on the task.` : `${now}, set by hand.${entry.rule_date ? ` The template says ${runDay(entry.rule_date)}.` : ''}`;
              return (
                <li key={entry.task_id} className="px-3 py-2">
                  {onFollow && !fixed && entry.rule_date
                    ? <Checkbox size="sm" checked={!!following?.has(entry.step)} onChange={(on) => onFollow(entry.step, on)} label={<span className="break-words text-sm text-zinc-100">Move {entry.title} too</span>} description={words} />
                    : <><p className="break-words text-sm text-zinc-100">{entry.title}</p><p className="mt-0.5 text-xs text-zinc-400">{words}</p></>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
