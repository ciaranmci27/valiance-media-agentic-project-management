'use client';

import { useMemo } from 'react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { addOptimistic, invalidateTables, peekRead, setReadData, type OptimisticHandle } from '@/lib/query-cache';
import { blockedCommentsRead, decidedQuestionsRead, mySnoozesRead, openQuestionsRead } from '@/lib/reads';
import { demoDecidedQuestions } from '@/lib/demo-agents-home';
import { demoMarkDone, demoMarkGroupDone, demoMarkGroupRead, demoMarkRead, demoSnooze, demoUnsnooze } from '@/lib/demo-notifications';
import type { QuestionView } from '@/lib/questions';
import type { NotificationScope, Snooze, SnoozeKind } from '@/lib/notifications';
import type { AiReadiness } from '@/lib/types';
import { enqueue, type OutboxOutcome } from '@/lib/action-outbox';

/**
 * The one action layer for what waits on a person: answer a question,
 * approve or reject an approval, withdraw one, accept or decline a
 * suggestion, reply to an agent stuck on a task, snooze anything, and mark notifications read or done. Every
 * surface (a question card, Needs you rows, My Tasks, the notifications
 * page, later the bell's popover) acts through these, so each action has
 * one behaviour everywhere. Headless: no markup, no toasts.
 *
 * - Who may act is decided on the server (the question routes, row
 *   security on suggestions and notifications); nothing here decides it.
 * - optimistic (the default) takes the item off every list at once and puts
 *   it back if the server refuses; a card that shows its own outcome line
 *   passes 'in-place': the question reads as decided wherever it shows (its
 *   card says the outcome, and every count and Needs you list drops it in
 *   the same frame), and comes back open if the server refuses. Either way
 *   a decision joins the Decided list at once. Both are optimistic changes
 *   on the read cache (query-cache.ts), so a refresh that lands meanwhile
 *   never brings the question back.
 * - Someone else got there first (409): the item leaves, and the result
 *   says who handled it ("Already answered by Mia."), never an error.
 * - Answers, decisions and withdrawals go through the action outbox
 *   (lib/action-outbox.ts): saved in this browser before they are sent, so
 *   leaving the page mid-request loses nothing, and sent once however often
 *   they are replayed (Idempotency-Key).
 */

export type ActionResult<T> =
  | { status: 'done'; data: T }
  /** Decided, withdrawn or reviewed meanwhile by someone else: the item has left. */
  | { status: 'handled'; message: string }
  | { status: 'failed'; message: string };

export interface ActionOptions {
  /** Take the item off the lists before the server answers (default true), or show it decided where it is ('in-place'). */
  optimistic?: boolean | 'in-place';
}

import { ActionError, sendJson } from '@/lib/send-json';

export { ActionError, sendJson };

function failure<T>(error: unknown, fallback: string): ActionResult<T> {
  if (error instanceof ActionError && error.status === 409) return { status: 'handled', message: error.message };
  return { status: 'failed', message: error instanceof Error && error.message ? error.message : fallback };
}

/**
 * A question settled before the server answers, on every read that shows
 * it: off the open list (or shown as settled there, 'in-place'), and a
 * decision onto the Decided list. Idempotent, so the server's own answer,
 * which already holds it, is left as it is.
 */
export function openQuestionsAfter(open: readonly QuestionView[], settled: QuestionView, mode: true | 'in-place'): QuestionView[] {
  if (mode === 'in-place') return open.map((q) => (q.id === settled.id && q.status === 'open' ? settled : q));
  return open.some((q) => q.id === settled.id) ? open.filter((q) => q.id !== settled.id) : [...open];
}

export function decidedQuestionsAfter(decided: readonly QuestionView[], settled: QuestionView): QuestionView[] {
  return decided.some((q) => q.id === settled.id) ? [...decided] : [settled, ...decided];
}

function settleQuestion(settled: QuestionView, mode: true | 'in-place'): { open: OptimisticHandle; decided: OptimisticHandle | null } {
  const openKey = openQuestionsRead(false).key;
  const decidedKey = decidedQuestionsRead(false).key;
  return {
    open: addOptimistic({ applies: (key) => key === openKey, apply: (data) => openQuestionsAfter((data as QuestionView[] | undefined) ?? [], settled, mode) }),
    decided: settled.status === 'answered'
      ? addOptimistic({ applies: (key) => key === decidedKey, apply: (data) => decidedQuestionsAfter((data as QuestionView[] | undefined) ?? [], settled) })
      : null,
  };
}

/** Ends a settled question's changes by how the server answered: kept when it is settled, taken off when it was refused. */
function endSettle(handles: ReturnType<typeof settleQuestion> | null, result: ActionResult<unknown>) {
  if (!handles) return;
  if (result.status === 'failed') {
    handles.open.rollback();
    handles.decided?.rollback();
    return;
  }
  handles.open.commit();
  // Settled by someone else: it leaves the open list, and Decided reads theirs.
  if (result.status === 'handled') handles.decided?.rollback();
  else handles.decided?.commit();
}

/** The question as it reads once decided: what a card shows the moment an answer is sent. */
export function decidedView(question: QuestionView, memberId: string | null, body: { choice?: string; text?: string }): QuestionView {
  const now = new Date().toISOString();
  return {
    ...question,
    status: 'answered',
    answer_choice: body.choice ?? null,
    answer_text: body.text ?? null,
    answered_by: memberId,
    answered_by_name: null,
    answered_at: now,
    can_answer: false,
    can_cancel: false,
    ...(question.kind === 'approval' ? { decision: body.choice === 'approve' ? 'approved' : 'rejected', decided_by: memberId, decided_via: 'app' } : {}),
  };
}

/** The demo writes nothing: a decision moves the question from the open list to Decided in the browser. */
export function demoDecide(question: QuestionView, memberId: string | null, body: { choice?: string; text?: string }): QuestionView {
  const decided = decidedView(question, memberId, body);
  setReadData(openQuestionsRead(true), (open) => (open ?? []).filter((q) => q.id !== question.id));
  setReadData(decidedQuestionsRead(true), (list) => [decided, ...(list ?? demoDecidedQuestions())]);
  return decided;
}

const QUESTION_TABLES = ['questions', 'team_member_notifications'];
export const QUESTION_OUTBOX_KIND = 'question';

/** An outbox outcome as the action layer answers it. */
function asResult<T>(outcome: OutboxOutcome, fallback: string): ActionResult<T> {
  if (outcome.status === 'done') return { status: 'done', data: outcome.data as T };
  if (outcome.status === 'handled') return { status: 'handled', message: outcome.message };
  return { status: 'failed', message: outcome.status === 'failed' ? outcome.message : fallback };
}

export interface NeedsYouActions {
  /** Answers a question: a choice, words, or both. */
  answer: (question: QuestionView, body: { choice?: string; text?: string }, options?: ActionOptions) => Promise<ActionResult<QuestionView>>;
  /** Approves or rejects an approval, with an optional note. */
  decide: (question: QuestionView, decision: 'approve' | 'reject', note?: string, options?: ActionOptions) => Promise<ActionResult<QuestionView>>;
  /** Withdraws a question or approval request (the asker, the Owner or a team manager). */
  cancel: (question: QuestionView, options?: ActionOptions) => Promise<ActionResult<QuestionView>>;
  /** Accepts a suggested task, making the task. */
  acceptSuggestion: (id: string, overrides?: SuggestionOverrides) => Promise<ActionResult<true>>;
  /** Declines a suggestion: quietly, or with a reason the agent learns from. */
  declineSuggestion: (id: string, reason?: string) => Promise<ActionResult<true>>;
  /** Replies to an agent's blocked comment on its task: the reply answers it, so it leaves Needs you. */
  replyToBlocked: (block: { taskId: string; commentId: string }, text: string) => Promise<ActionResult<true>>;
  /** Hides an item until a time. */
  snooze: (kind: SnoozeKind, id: string, until: Date) => Promise<ActionResult<Snooze>>;
  /** Brings a snoozed item back now. */
  unsnooze: (kind: SnoozeKind, id: string) => Promise<ActionResult<true>>;
  /** Marks notifications read (every unread one in the scope with 'all', one group's with { group }). */
  markRead: (ids: readonly string[] | 'all' | { group: string }, scope?: NotificationScope) => Promise<ActionResult<true>>;
  /** Marks notifications done, read too (every open Update in the scope with 'all', one group's with { group }), or not done again. */
  markDone: (ids: readonly string[] | 'all' | { group: string }, done?: boolean, scope?: NotificationScope) => Promise<ActionResult<{ updated: number }>>;
}

export type SuggestionOverrides = { priority?: string; assigned_to?: string | null; due_date?: string | null; project_id?: string; task_type?: string | null; ai_readiness?: AiReadiness | null };

/** What the action layer acts with: who, whether this is the demo, and the store's suggestion writes. */
export interface ActionDeps {
  isDemoMode: boolean;
  teamMemberId: string | null;
  approveSuggestion: (id: string, overrides: SuggestionOverrides, reviewedBy: string) => Promise<boolean>;
  declineSuggestion: (id: string, reviewedBy: string) => Promise<boolean>;
  rejectSuggestion: (id: string, reason: string | undefined, reviewedBy: string) => Promise<boolean>;
  /** The store's comment write (optimistic on the task; answers whether the server kept it). */
  addComment: (taskId: string, text: string, userId: string) => Promise<boolean>;
}

/** The action layer for the signed-in person. */
export function useNeedsYouActions(): NeedsYouActions {
  const { approveSuggestion, declineSuggestion, rejectSuggestion, addComment } = useApp();
  const { teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  return useMemo(
    () => createNeedsYouActions({ isDemoMode, teamMemberId: teamMemberId ?? null, approveSuggestion, declineSuggestion, rejectSuggestion, addComment }),
    [approveSuggestion, declineSuggestion, rejectSuggestion, addComment, teamMemberId, isDemoMode],
  );
}

/** The actions, outside React (the hook memoizes them; tests call this directly). */
export function createNeedsYouActions(deps: ActionDeps): NeedsYouActions {
  const { isDemoMode, teamMemberId, approveSuggestion, declineSuggestion, rejectSuggestion, addComment } = deps;
  const decideQuestion = async (question: QuestionView, body: { choice?: string; text?: string }, options: ActionOptions = {}): Promise<ActionResult<QuestionView>> => {
    if (isDemoMode) return { status: 'done', data: demoDecide(question, teamMemberId ?? null, body) };
    const mode = options.optimistic ?? true;
    const handles = mode === false ? null : settleQuestion(decidedView(question, teamMemberId ?? null, body), mode);
    // Live sync refreshes the lists too; the outbox reads them again once it is done (or handled elsewhere).
    const label = question.kind === 'approval' ? (body.choice === 'approve' ? 'Approve' : body.choice === 'reject' ? 'Reject' : 'Answer') : 'Answer';
    const outcome = await enqueue({
      kind: QUESTION_OUTBOX_KIND, action: 'answer', targets: [question.id], url: `/api/workspace/questions/${question.id}/answer`,
      body, tables: QUESTION_TABLES, label, silent: true,
    }).result;
    const result = asResult<QuestionView>(outcome, 'Could not send the answer');
    endSettle(handles, result);
    return result;
  };

  const actions: NeedsYouActions = {
    answer: decideQuestion,
    decide: (question, decision, note, options) =>
      decideQuestion(question, { choice: decision, ...(note?.trim() ? { text: note.trim() } : {}) }, options),
    cancel: async (question, options = {}) => {
      if (isDemoMode) {
        setReadData(openQuestionsRead(true), (open) => (open ?? []).filter((q) => q.id !== question.id));
        return { status: 'done', data: { ...question, status: 'cancelled' } };
      }
      const mode = options.optimistic ?? true;
      const handles = mode === false ? null : settleQuestion({ ...question, status: 'cancelled', can_answer: false, can_cancel: false }, mode);
      const outcome = await enqueue({
        kind: QUESTION_OUTBOX_KIND, action: 'cancel', targets: [question.id], url: `/api/workspace/questions/${question.id}/cancel`,
        body: {}, tables: QUESTION_TABLES, label: question.kind === 'approval' ? 'Cancel request' : 'Cancel question', silent: true,
      }).result;
      const result = asResult<QuestionView>(outcome, 'Could not cancel the question');
      endSettle(handles, result);
      return result;
    },
    // The store's suggestion writes show at once and go through the outbox:
    // a refusal comes back on its row with Retry, so done here means sent.
    acceptSuggestion: async (id, overrides = {}) => (await approveSuggestion(id, overrides, teamMemberId || ''))
      ? { status: 'done', data: true }
      : { status: 'failed', message: 'Could not approve the suggestion' },
    declineSuggestion: async (id, reason) => {
      const ok = reason?.trim()
        ? await rejectSuggestion(id, reason.trim(), teamMemberId || '')
        : await declineSuggestion(id, teamMemberId || '');
      return ok ? { status: 'done', data: true } : { status: 'failed', message: 'Could not decline the suggestion' };
    },
    replyToBlocked: async ({ taskId, commentId }, text) => {
      const words = text.trim();
      if (!words) return { status: 'failed', message: 'Write a reply first' };
      if (!teamMemberId) return { status: 'failed', message: 'Sign in to reply' };
      // The demo works its blocks out from its tasks, so the reply itself clears it there.
      const read = isDemoMode ? null : blockedCommentsRead();
      const before = read ? peekRead(read) : undefined;
      if (read) setReadData(read, (list) => (list ?? []).filter((b) => b.comment_id !== commentId));
      const ok = await addComment(taskId, words, teamMemberId);
      if (!ok) {
        if (read) setReadData(read, () => before ?? []);
        return { status: 'failed', message: 'Could not send the reply' };
      }
      if (read) invalidateTables(['task_comments']);
      return { status: 'done', data: true };
    },
    snooze: async (kind, id, until) => {
      const snooze: Snooze = { item_kind: kind, item_id: id, until: until.toISOString() };
      const read = mySnoozesRead(isDemoMode);
      const before = peekRead(read);
      const put = (list: Snooze[] | undefined) => [...(list ?? []).filter((s) => !(s.item_kind === kind && s.item_id === id)), snooze];
      if (isDemoMode) {
        demoSnooze(snooze);
        setReadData(read, put);
        invalidateTables(['member_snoozes']);
        return { status: 'done', data: snooze };
      }
      setReadData(read, put);
      try {
        const data = await sendJson<Snooze>('/api/workspace/notifications/snoozes', snooze);
        invalidateTables(['member_snoozes']);
        return { status: 'done', data };
      } catch (error) {
        setReadData(read, () => before ?? []);
        return failure<Snooze>(error, 'Could not snooze it');
      }
    },
    unsnooze: async (kind, id) => {
      const read = mySnoozesRead(isDemoMode);
      const before = peekRead(read);
      setReadData(read, (list) => (list ?? []).filter((s) => !(s.item_kind === kind && s.item_id === id)));
      if (isDemoMode) {
        demoUnsnooze(kind, id);
        invalidateTables(['member_snoozes']);
        return { status: 'done', data: true };
      }
      try {
        await sendJson('/api/workspace/notifications/snoozes', { item_kind: kind, item_id: id }, 'DELETE');
        invalidateTables(['member_snoozes']);
        return { status: 'done', data: true };
      } catch (error) {
        setReadData(read, () => before ?? []);
        return failure<true>(error, 'Could not bring it back');
      }
    },
    markRead: async (ids, scope = 'all') => {
      const scopeQuery = scope === 'all' ? '' : `?scope=${scope}`;
      if (isDemoMode) {
        if (typeof ids === 'object' && 'group' in ids) demoMarkGroupRead(ids.group, scope);
        else demoMarkRead(ids, scope);
      } else if (typeof ids === 'object' && 'group' in ids) {
        try {
          await sendJson(`/api/workspace/notifications${scopeQuery}`, { group_key: ids.group });
        } catch {
          invalidateTables(['team_member_notifications']);
          return { status: 'failed', message: 'Could not mark it read' };
        }
      } else {
        // Through the API layer: the person's own notifications only, every unread one in the scope or those named.
        try {
          await sendJson(`/api/workspace/notifications${scopeQuery}`, ids === 'all' ? { all: true } : { ids: [...(ids as readonly string[])] });
        } catch {
          invalidateTables(['team_member_notifications']);
          return { status: 'failed', message: 'Could not mark it read' };
        }
      }
      // Written after the write commits, so every read refetches the new truth.
      invalidateTables(['team_member_notifications']);
      return { status: 'done', data: true };
    },
    markDone: async (ids, done = true, scope = 'all') => {
      if (isDemoMode) {
        if (typeof ids === 'object' && 'group' in ids) demoMarkGroupDone(ids.group, scope);
        else demoMarkDone(ids, done, scope);
        invalidateTables(['team_member_notifications']);
        return { status: 'done', data: { updated: ids === 'all' || !Array.isArray(ids) ? 0 : ids.length } };
      }
      try {
        const body = ids === 'all' ? { all: true } : 'group' in ids ? { group_key: ids.group } : { ids: [...ids], done };
        const data = await sendJson<{ updated: number }>(`/api/workspace/notifications/done${scope === 'all' ? '' : `?scope=${scope}`}`, body);
        invalidateTables(['team_member_notifications']);
        return { status: 'done', data };
      } catch (error) {
        invalidateTables(['team_member_notifications']);
        return failure<{ updated: number }>(error, 'Could not mark it done');
      }
    },
  };
  return actions;
}
