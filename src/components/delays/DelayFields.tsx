'use client';

import { useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { delayReasonsRead } from '@/lib/reads';
import {
  DELAY_DETAILS_MAX, delayProblem, WAITING_NAME_MAX, type DelayInput, type DelayReasonsView, type TaskDelay, type WaitingOnInput,
} from '@/lib/task-delays';
import type { TemplateRunChangeResult, TemplateRunView } from '@/lib/template-run-view';
import { EmptyState } from '@/components/ui/EmptyState';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';

/** Waiting on someone who is not on the team, by name. */
const OTHER = 'other';

interface Draft { reason: string; waiting: string; name: string; details: string }

const draftOf = (delay: TaskDelay | null): Draft => {
  const waiting = delay?.waiting_on;
  return {
    reason: delay?.reason?.id ?? '', details: delay?.details ?? '', name: waiting?.kind === 'other' ? waiting.name : '',
    waiting: !waiting ? '' : waiting.kind === 'other' ? OTHER : waiting.kind === 'role' ? `role:${waiting.role}` : `member:${waiting.member_id}`,
  };
};
const waitingOf = ({ waiting, name }: Draft): WaitingOnInput | null =>
  waiting === OTHER ? (name.trim() ? { name: name.trim() } : null)
    : waiting.startsWith('role:') ? { role: waiting.slice(5) } : waiting.startsWith('member:') ? { member_id: waiting.slice(7) } : null;

export interface DelayForm {
  draft: Draft;
  set: (change: Partial<Draft>) => void;
  view: DelayReasonsView | null;
  /** The reasons did not load. */
  failed: boolean;
  reload: () => void;
  /** What to send. Null: nothing was said. */
  input: DelayInput | null;
  dirty: boolean;
  /** A reason from the list is needed. */
  picks: boolean;
  /** What is missing before it can be saved. Null: nothing. */
  missing: { field: string; message: string } | null;
}

/**
 * Saying why something is late: a reason, who it waits on and the details.
 * must: something has to be said here. pick: a reason from the list does, as
 * when other tasks move later. Neither: only when the workspace asks every
 * time. Reads nothing until it is on.
 */
export function useDelayForm({ on = true, delay = null, unseen = false, must = false, pick = false }: { on?: boolean; delay?: TaskDelay | null; unseen?: boolean; must?: boolean; pick?: boolean } = {}): DelayForm {
  const { isDemoMode } = useDemo();
  const [start] = useState(() => draftOf(delay));
  const [draft, setDraft] = useState(start);
  const read = useRead(on ? delayReasonsRead(isDemoMode) : null);
  const view = read.data ?? null;
  const picks = pick || !!view?.settings.reason_required;
  const input = useMemo((): DelayInput | null => {
    const [waiting_on, details] = [waitingOf(draft), draft.details.trim()];
    return draft.reason || waiting_on || details ? { ...(draft.reason ? { reason_id: draft.reason } : {}), ...(waiting_on ? { waiting_on } : {}), ...(details ? { details } : {}) } : null;
  }, [draft]);
  const unread = !!delay?.has_details && delay.details === null;
  const missing = useMemo(() => {
    if (draft.waiting === OTHER && !draft.name.trim()) return { field: 'delay.waiting_on', message: 'Say who it waits on.' };
    if (!input && !must && !picks) return null;
    // What someone else said stays where nothing is filled in, so nothing more is needed.
    if (unseen && input) return null;
    // Details written before that this person may not read count: they stay unless new ones are written.
    const problem = view && delayProblem({ ...input, ...(unread && !input?.details ? { details: 'kept' } : {}) }, view.reasons, { ...view.settings, reason_required: picks });
    return problem ?? (input ? null : { field: 'delay.reason_id', message: 'Pick a reason, or say what happened.' });
  }, [draft, input, must, picks, view, unread, unseen]);
  return { draft, set: (change) => setDraft((current) => ({ ...current, ...change })), view, failed: read.failed && !view, reload: read.reload, input, missing, picks, dirty: JSON.stringify(draft) !== JSON.stringify(start) };
}

/**
 * Why a change that is not saved yet gets later. Asked only when it moves
 * other tasks later, or when the workspace asks every time: a date that holds
 * nobody up is saved without a word.
 */
export function useChangeReason(result: Pick<TemplateRunChangeResult, 'late' | 'needs_reason'> | null) {
  const pushes = !!result?.needs_reason;
  const form = useDelayForm({ on: pushes || !!result?.late, pick: pushes });
  const [told, setTold] = useState(false);
  const asks = pushes || (!!result?.late && !!form.view?.settings.reason_required);
  return {
    form, asks, told,
    /** Call before saving. False: something is missing, and the fields say what. */
    ready: () => {
      if (!asks || (form.view && !form.missing)) return true;
      setTold(true);
      return false;
    },
    /** To send with the change. */
    delay: asks && form.input ? { delay: form.input } : {},
  };
}

/** The three fields, the same wherever a delay is explained. */
export function DelayFields({ form, run, delay, unseen = false, disabled, told = false }: {
  form: DelayForm;
  /** The started work it is about: its roles can be waited on. */
  run?: Pick<TemplateRunView, 'roles'> | null;
  /** What was said before, when this puts it right. */
  delay?: TaskDelay | null;
  /** Someone said why already, and this person may not read it: what they leave stays. */
  unseen?: boolean;
  disabled?: boolean;
  /** Say what is missing: after a try to save. */
  told?: boolean;
}) {
  const { team } = useApp();
  const { draft, set, view, missing, picks } = form;
  const reasons = useMemo((): SelectOption[] => [
    ...(unseen ? [{ value: '', label: 'Keep what was said' }] : picks ? [] : [{ value: '', label: 'No reason' }]),
    ...(view?.reasons ?? []).filter((reason) => !reason.archived || reason.id === delay?.reason?.id).map((reason) => ({ value: reason.id, label: reason.name })),
  ], [view, delay, unseen, picks]);
  const people = useMemo((): SelectOption[] => {
    const members = team.filter((member) => member.status !== 'suspended').sort((a, b) => a.name.localeCompare(b.name));
    const waiting = delay?.waiting_on;
    const gone = waiting && waiting.kind !== 'other' && !(waiting.kind === 'role' ? run?.roles.some((role) => role.key === waiting.role) : members.some((member) => member.id === waiting.member_id));
    return [
      { value: '', label: unseen ? 'Keep what was said' : 'Nobody' }, { value: OTHER, label: 'Someone outside the team' },
      ...(run?.roles ?? []).map((role) => ({ value: `role:${role.key}`, label: role.label, detail: role.member_name ?? undefined, group: 'Roles' })),
      ...members.map((member) => ({ value: `member:${member.id}`, label: member.name, group: 'Team' })),
      ...(gone ? [{ value: waiting.kind === 'role' ? `role:${waiting.role}` : `member:${waiting.member_id}`, label: waiting.name }] : []),
    ];
  }, [team, run, delay, unseen]);
  const wrong = (field: string) => (told && missing?.field === field ? missing.message : undefined);
  const unread = !!delay?.has_details && delay.details === null;
  const detailsNeeded = !unread && !!view && (view.settings.details_required || !!view.reasons.find((reason) => reason.id === draft.reason)?.needs_details);
  if (form.failed) return <EmptyState compact variant="error" title="Could not load the reasons" onRetry={form.reload} />;
  return (
    <div className="space-y-4">
      <Select visibleLabel="Reason" value={draft.reason} onChange={(reason) => set({ reason })} options={reasons} searchable={reasons.length > 8} placeholder={view ? 'Pick a reason' : 'Loading reasons'}
        required={!unseen && picks} disabled={disabled || !view} error={wrong('delay.reason_id')} />
      <Select visibleLabel="Waiting on" value={draft.waiting} onChange={(waiting) => set({ waiting })} options={people} searchable={people.length > 8} disabled={disabled} />
      {draft.waiting === OTHER && (
        <TextInput label="Who" value={draft.name} onChange={(name) => set({ name })} maxLength={WAITING_NAME_MAX} placeholder="A supplier, a client" disabled={disabled} error={wrong('delay.waiting_on')} />
      )}
      <Textarea label="Details" value={draft.details} onChange={(details) => set({ details })} rows={3} maxLength={DELAY_DETAILS_MAX}
        placeholder={unseen ? 'Keep what was said' : undefined} description={unread ? 'Details were written already. Yours replace them, and empty keeps them.' : undefined} required={detailsNeeded} disabled={disabled} error={wrong('delay.details')} />
    </div>
  );
}
