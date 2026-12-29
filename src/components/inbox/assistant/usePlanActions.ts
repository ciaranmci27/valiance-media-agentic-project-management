'use client';

import { useCallback, useMemo } from 'react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import type { InboxPlanItem, InboxThreadDetail } from '@/lib/communications/inbox-types';
import { livePlan, type LivePlan } from '@/lib/communications/live-plan';
import { answer, answerHabit, approve, ask, changeProject, copied, replied, senderIs, settleLine, undoApprove, type Acting, type Me } from './plan-moves';
import { changeDraft, draftFor, edited, lightLines, toggled, usePlanDraft } from './plan-store';
import { withEdits } from './plan-words';
import { busyWords, isReplied } from './status';
import type { PlanActions, PlanActionsOptions, PlanPerson } from './types';

const linesOf = (plan: LivePlan | null): InboxPlanItem[] => plan?.waiting.flatMap(({ item, steps }) => [item, ...steps]) ?? [];

/** Everything a person does to a conversation's plan, once, for its card and for the list's peek. */
export function usePlanActions(detail: InboxThreadDetail | null, { isDemo, canTriage, reload }: PlanActionsOptions): PlanActions {
  const { team } = useApp();
  const { teamMemberId } = useAuth();
  const threadId = detail?.id ?? null;
  const draft = usePlanDraft(threadId);
  const now = useMemo(() => (detail ? livePlan(detail) : null), [detail]);
  const plan = draft.going ?? now;
  const items = useMemo(() => linesOf(plan), [plan]);
  const { off, edits } = useMemo(() => draftFor(draft, items), [draft, items]);
  const people = useMemo((): PlanPerson[] => team.map((member) => ({
    id: member.id, name: member.name, ...(member.avatar ? { avatar: member.avatar } : {}),
    agent: member.role === 'agent', takesTasks: member.role !== 'guest' && (member.status ?? 'active') === 'active',
  })), [team]);
  const ticked = useMemo(() => {
    const nameOf = (id: string) => people.find((person) => person.id === id)?.name ?? null;
    return items.filter((item) => !off.has(item.id)).map((item) => withEdits(item, edits[item.id], nameOf));
  }, [items, off, edits, people]);
  const me = useMemo((): Me => {
    const person = people.find((member) => member.id === teamMemberId);
    return person ? { id: person.id, name: person.name } : null;
  }, [people, teamMemberId]);

  const acting = (): Acting | null => (detail && canTriage ? { isDemo, detail, me, reload } : null);
  /** Runs an action when this person may act here and the conversation is loaded. */
  const act = (run: (on: Acting) => unknown) => () => { const on = acting(); if (on) void run(on); };
  const light = useCallback((ids: readonly string[]) => { if (threadId) lightLines(threadId, ids); }, [threadId]);

  return {
    threadId,
    plan,
    canAct: canTriage && !!detail,
    off,
    toggle: (id) => { if (threadId) changeDraft(threadId, (d) => ({ off: toggled([...draftFor(d, items).off], plan?.waiting ?? [], id) })); },
    edits,
    edit: (id, next) => {
      const item = items.find((line) => line.id === id);
      if (threadId && item) changeDraft(threadId, (d) => ({ edits: edited(d.edits, item, next) }));
    },
    ticked,
    approve: act((on) => approve(on, plan!, ticked, items.filter((item) => off.has(item.id)).map((item) => item.id), edits)),
    going: !!draft.going,
    undoApprove: (mode) => act((on) => undoApprove(on, mode))(),
    started: draft.started,
    leaveStarted: () => { if (threadId) changeDraft(threadId, { started: null }); },
    replied: act(replied),
    answered: !!detail && isReplied(detail, draft.repliedTo),
    makePlan: act((on) => ask(on, 'plan')),
    draft: act((on) => ask(on, 'draft')),
    copied: act(copied),
    answer: (picks) => act((on) => answer(on, picks))(),
    senderIs: (verdict) => act((on) => senderIs(on, verdict))(),
    retry: (item) => act((on) => settleLine(on, item, 'accept'))(),
    leaveOut: (item) => act((on) => settleLine(on, item, 'dismiss'))(),
    habit: draft.habit ? { question: draft.habit, answer: 'yes' } : detail?.habit ? { question: detail.habit, answer: null } : null,
    answerHabit: (reply) => act((on) => answerHabit(on, reply))(),
    changeProject: (project) => act((on) => changeProject(on, project))(),
    note: draft.note,
    busy: detail ? busyWords(detail, draft.asked) : null,
    saving: draft.saving,
    failures: draft.failed,
    people,
    lit: useMemo(() => new Set(draft.lit), [draft.lit]),
    light,
  };
}
