import type { LateBy } from './task-delays';
import { movesLater, type TemplateRunChangeResult, type TemplateRunMove } from './template-run-view';

/**
 * An edit that is saved, while the later dates of other tasks wait until
 * someone says why. Kept by the store for the one window that asks
 * (components/delays/DateQuestionsHost.tsx), so several edits at once make
 * one question.
 */
export interface DateQuestion {
  task_id: string;
  title: string;
  run_id: string;
  /** The date it has now. Null: it is finished. */
  due_date: string | null;
  late: LateBy | null;
  /** Other tasks that would move later, and how many more this person may not see. None: only the workspace asks. */
  moves: TemplateRunMove[];
  hidden: number;
  finish: { from: string | null; to: string | null };
}

/** What saving a step's own date answered. */
export type SettleAnswer = Pick<TemplateRunChangeResult, 'change_id' | 'moved' | 'waiting' | 'hidden' | 'finish' | 'late' | 'needs_reason'>;

/** The questions once a step's edit was answered: asked, asked again with what is true now, or no longer. */
export function afterEdit(questions: readonly DateQuestion[], task: Pick<DateQuestion, 'task_id' | 'title' | 'run_id' | 'due_date'>, answer: SettleAnswer | null): DateQuestion[] {
  const others = questions.filter((question) => question.task_id !== task.task_id);
  if (!answer?.needs_reason) return others.length === questions.length ? questions as DateQuestion[] : others;
  // Something moved already, so nothing but the reason is missing.
  const waits = !answer.change_id;
  return [...others, { ...task, late: answer.late, moves: waits ? answer.waiting.filter(movesLater) : [], hidden: waits ? answer.hidden : 0, finish: { from: answer.finish.from, to: answer.finish.to } }];
}

export const datesWait = (question: Pick<DateQuestion, 'moves' | 'hidden'>): boolean => question.moves.length + question.hidden > 0;

/** The questions as one: every task that moves once, on the latest date any of them gives it, and each piece of work's finish. */
export function asOneQuestion(questions: readonly DateQuestion[]): { moves: TemplateRunMove[]; hidden: number; finishes: { run_id: string; from: string; to: string }[] } {
  const moves = new Map<string, TemplateRunMove>();
  const hidden = new Map<string, number>();
  const finishes = new Map<string, { run_id: string; from: string; to: string }>();
  for (const question of questions) {
    for (const move of question.moves) if (!moves.has(move.task_id) || moves.get(move.task_id)!.to! < move.to!) moves.set(move.task_id, move);
    // The same tasks can wait on two edits, and nobody says which: never more than the most one of them holds.
    hidden.set(question.run_id, Math.max(hidden.get(question.run_id) ?? 0, question.hidden));
    const { from, to } = question.finish;
    const had = finishes.get(question.run_id);
    if (from && to && to > from) finishes.set(question.run_id, { run_id: question.run_id, from: had && had.from < from ? had.from : from, to: had && had.to > to ? had.to : to });
  }
  return { moves: [...moves.values()].sort((a, b) => a.to!.localeCompare(b.to!)), hidden: [...hidden.values()].reduce((sum, n) => sum + n, 0), finishes: [...finishes.values()] };
}

/** Whose waiting dates to tell the person responsible about: one message for each piece of work, for the edit that holds up the most. */
export function oneEachRun(questions: readonly DateQuestion[]): DateQuestion[] {
  const most = new Map<string, DateQuestion>();
  for (const question of questions.filter(datesWait)) {
    const had = most.get(question.run_id);
    if (!had || question.moves.length + question.hidden > had.moves.length + had.hidden) most.set(question.run_id, question);
  }
  return [...most.values()];
}
