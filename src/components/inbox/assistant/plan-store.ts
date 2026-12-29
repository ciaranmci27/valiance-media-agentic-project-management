'use client';

import { useCallback, useSyncExternalStore } from 'react';
import type { ApprovePlanUndo, InboxHabitQuestion, InboxPlanItem, PlanItemChange, PlanLineEdits, StartedWork } from '@/lib/communications/inbox-types';
import type { LivePlan, PlanLine } from '@/lib/communications/live-plan';

/**
 * What a person has done to each conversation's plan and not approved yet:
 * the lines they unticked, the dates and people they changed, and what is on
 * its way. Kept per conversation for as long as the app is open and never
 * saved, so the card under the email and the peek in the list are one plan,
 * and switching emails loses nothing.
 */
export interface PlanDraft {
  off: readonly string[];
  /** Each edit with what the line said when it was made: a line the agent changed since takes its new words over the edit. */
  edits: Readonly<Record<string, { next: PlanLineEdits; from: PlanLineEdits }>>;
  /** An approval is on its way: a second press does nothing. */
  approving: boolean;
  /** The plan as it was approved, held on screen while its ticks fill in and before it folds. */
  going: LivePlan | null;
  /** What a button here asked for, and what the conversation showed then: it is on its way until that changes. */
  asked: { what: 'plan' | 'draft'; at: number; was: string | null } | null;
  /** Any other button of the card is saving. */
  saving: boolean;
  /** The last approval's receipt, for its exact Undo. */
  receipt: ApprovePlanUndo | null;
  started: StartedWork[] | null;
  /** The newest email when somebody pressed "I replied": the reply is settled until another one comes in. */
  repliedTo: string | null;
  /** Lines the last approval could not do, by id, with why. */
  failed: Readonly<Record<string, string>>;
  note: { text: string; undo: (() => void) | null } | null;
  /** The habit answered yes, kept so the card can say so and take it back. */
  habit: InboxHabitQuestion | null;
  lit: readonly string[];
}

const FRESH: PlanDraft = {
  off: [], edits: {}, approving: false, going: null, asked: null, saving: false, receipt: null, started: null, repliedTo: null, failed: {}, note: null, habit: null, lit: [],
};

const drafts = new Map<string, PlanDraft>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const planDraft = (threadId: string | null): PlanDraft => (threadId ? drafts.get(threadId) ?? FRESH : FRESH);

export function changeDraft(threadId: string, change: Partial<PlanDraft> | ((now: PlanDraft) => Partial<PlanDraft>)) {
  const now = planDraft(threadId);
  drafts.set(threadId, { ...now, ...(typeof change === 'function' ? change(now) : change) });
  listeners.forEach((listener) => listener());
}

export function usePlanDraft(threadId: string | null): PlanDraft {
  return useSyncExternalStore(subscribe, useCallback(() => planDraft(threadId), [threadId]), () => FRESH);
}

/** How many lines were approved here since the app was opened, for a list row's "3 added". Null when none were. */
export function useApproved(threadId: string): number | null {
  const count = useCallback(() => planDraft(threadId).receipt?.approved.length ?? null, [threadId]);
  return useSyncExternalStore(subscribe, count, () => null);
}

/** How long a line stays pointed at. */
const LIT_MS = 2200;
const litTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Points at these lines for a moment, wherever the plan shows. Pointing again starts over. */
export function lightLines(threadId: string, ids: readonly string[]) {
  clearTimeout(litTimers.get(threadId));
  changeDraft(threadId, { lit: ids });
  litTimers.set(threadId, setTimeout(() => {
    litTimers.delete(threadId);
    changeDraft(threadId, { lit: [] });
  }, LIT_MS));
}

/** For tests only. */
export function __resetPlanDraftsForTests() {
  litTimers.forEach((timer) => clearTimeout(timer));
  litTimers.clear();
  drafts.clear();
}

// -- The rules, pure ---------------------------------------------------------

/** Unticking a task unticks its steps; ticking a step ticks its task, which it cannot go in without. */
export function toggled(off: readonly string[], lines: readonly PlanLine[], id: string): string[] {
  const line = lines.find(({ item, steps }) => item.id === id || steps.some((step) => step.id === id));
  if (!line) return [...off];
  const isStep = line.item.id !== id;
  if (off.includes(id)) {
    const on = isStep ? [id, line.item.id] : [id, ...line.steps.map((step) => step.id)];
    return off.filter((other) => !on.includes(other));
  }
  return [...new Set([...off, id, ...(isStep ? [] : line.steps.map((step) => step.id))])];
}

const changed = (item: InboxPlanItem, field: PlanItemChange['field']) => item.changes?.find((change) => change.field === field)?.to ?? null;

/** What a line says now in the fields a person can change. */
export function editable(item: InboxPlanItem): Required<PlanLineEdits> {
  return {
    due_date: item.type === 'update_task' ? changed(item, 'due_date') : item.due_date ?? null,
    remind_on: item.type === 'update_reminder' ? changed(item, 'remind_on') : item.remind_on ?? null,
    remind_at: item.type === 'update_reminder' ? changed(item, 'remind_at') : item.remind_at ?? null,
    suggested_assignee_id: item.suggested_assignee?.id ?? null,
    project_id: item.project_id ?? '',
  };
}

/** One more edit on a line. An edit that puts back what the agent said is no edit at all. */
export function edited(edits: PlanDraft['edits'], item: InboxPlanItem, next: PlanLineEdits): PlanDraft['edits'] {
  const now = editable(item);
  const merged = { ...standing(edits[item.id], now), ...next };
  const kept = Object.fromEntries(Object.entries(merged).filter(([field, value]) => value !== undefined && value !== now[field as keyof PlanLineEdits])) as PlanLineEdits;
  const { [item.id]: _before, ...others } = edits;
  void _before;
  if (!Object.keys(kept).length) return others;
  return { ...others, [item.id]: { next: kept, from: Object.fromEntries(Object.keys(kept).map((field) => [field, now[field as keyof PlanLineEdits]])) as PlanLineEdits } };
}

/** The part of an edit that still holds: a field the agent changed since goes back to the agent's. */
function standing(edit: PlanDraft['edits'][string] | undefined, now: Required<PlanLineEdits>): PlanLineEdits {
  if (!edit) return {};
  return Object.fromEntries(Object.entries(edit.next).filter(([field]) => edit.from[field as keyof PlanLineEdits] === now[field as keyof PlanLineEdits])) as PlanLineEdits;
}

/**
 * The ticks and edits that still belong to these lines. A quiet refresh keeps
 * them; a line that is gone takes its own with it.
 */
export function draftFor(draft: Pick<PlanDraft, 'off' | 'edits'>, items: readonly InboxPlanItem[]): { off: ReadonlySet<string>; edits: Record<string, PlanLineEdits> } {
  const edits: Record<string, PlanLineEdits> = {};
  for (const item of items) {
    const kept = standing(draft.edits[item.id], editable(item));
    if (Object.keys(kept).length) edits[item.id] = kept;
  }
  const here = new Set(items.map((item) => item.id));
  return { off: new Set(draft.off.filter((id) => here.has(id))), edits };
}
