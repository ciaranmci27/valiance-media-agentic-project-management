'use client';

import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, setReadData } from '@/lib/query-cache';
import { taskTemplateRead, TEMPLATE_TABLES } from '@/lib/reads';
import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { RUNNER, templateWarnings, type TaskTemplateView, type TemplateSubtask } from '@/lib/task-templates';
import { createDemoTemplate, saveDemoTemplate } from '@/lib/template-demo';
import { canWriteTemplateIn, localTemplateIssues, schedulesAtRiskLines, type ScreenIssue, type SchedulesAtRisk, type StoppedSchedules } from '@/lib/template-ui';
import { afterSave, documentOf, draftOf, readyToSave, savedSteps, undoRemoval, type Draft, type DraftSource, type DraftSub, type DraftTask, type Removal, type TemplateDraft } from '@/lib/template-editor';
import type { Names } from '@/lib/template-due';
import type { SelectOption } from '@/components/ui/inputs/Select';
import { toast } from '@/components/ui/Toast';

interface Checked {
  key: string;
  errors: ScreenIssue[];
  canSave: boolean;
  stops?: StoppedSchedules | null;
  atRisk?: SchedulesAtRisk | null;
}
type ValidateAnswer = { errors: ScreenIssue[]; can_save: boolean; stops_schedules: StoppedSchedules | null; schedules_at_risk?: SchedulesAtRisk | null };
const checkedOf = (key: string, answer: ValidateAnswer): Checked => ({ key, errors: answer.errors, canSave: answer.can_save, stops: answer.stops_schedules, atRisk: answer.schedules_at_risk ?? null });

/** What a save can leave a schedule without: anything each run is asked for. */
const askedFor = (doc: ReturnType<typeof documentOf>) => JSON.stringify([doc.roles, doc.fields, doc.inputs]);

/**
 * A template while someone edits it: the draft, what is wrong with it, and
 * saving it. A template that exists saves by itself (AutoSave on the page):
 * nothing on screen is held or rebuilt by a save, and typing goes on through
 * it. A new one is made when its maker says so. A save never lands on top of
 * someone else's: it carries the version it was made on, and a newer one is
 * offered instead (conflict). Every screen of the template page reads and
 * changes the one draft here.
 */
export function useTemplateEditor({ template, starter, presetProject, onCreated }: {
  template: TaskTemplateView | null;
  starter: TemplateDraft | null;
  presetProject: string | null;
  /** A new template was saved. */
  onCreated: (template: TaskTemplateView) => void;
}) {
  const { team } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const editable = template ? (template.can_edit ?? canWriteTemplateIn(access, template.project_id)) || isDemoMode : true;
  const [draft, setDraft] = useState<Draft>(() => draftOf(template ?? starter, presetProject));
  const change = (next: (current: Draft) => Draft) => setDraft(next);
  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const doc = useMemo(() => documentOf(draft), [draft]);
  // What was last saved, and the steps that were in it.
  const start = () => ({ key: JSON.stringify(documentOf(draft)), steps: template ? savedSteps(draft) : new Set<string>() as ReadonlySet<string> });
  const [baseline, setBaseline] = useState(start);
  // What a save sends. A new template is checked whole, its empty rows too.
  const { draft: readyDraft, at } = useMemo(() => (template ? readyToSave(draft, baseline.steps) : { draft, at: (path: string) => path }), [draft, baseline.steps, template]);
  const ready = useMemo(() => documentOf(readyDraft), [readyDraft]);
  const readyKey = useMemo(() => JSON.stringify(ready), [ready]);
  const dirty = editable && readyKey !== baseline.key;
  const adding = readyDraft !== draft && JSON.stringify(doc) !== readyKey;

  // The version these edits were made on.
  const [baseVersion, setBaseVersion] = useState(template?.version);
  const [conflict, setConflict] = useState<{ version: number; by: string | null } | null>(null);
  // A new key date, role or lead time being named: what it is saved under for good comes from its name, so it waits for the whole of it.
  const [naming, setNaming] = useState<string | null>(null);
  const halfNamed = !!template && [...draft.keyDates, ...draft.roles, ...draft.inputs].some((row) => row.uid === naming && !row.saved && !!row.label.trim());
  // Moving it to one project stops its schedules elsewhere: held until that is looked up, and asked about.
  const [move, setMove] = useState<{ from: string | null; stops: StoppedSchedules | null } | null>(null);
  const [mineStops, setMineStops] = useState<StoppedSchedules | null>(null);
  // What was taken out and can still be put back, oldest first. It holds for
  // this draft and what it is saved as, not for another version put in its place.
  const removals = useRef<(Removal & { dismiss: () => void })[]>([]);
  const forgetRemovals = () => {
    removals.current.forEach((removal) => removal.dismiss());
    removals.current = [];
  };
  useEffect(() => forgetRemovals, []);
  /** Takes something out at once, with an Undo that puts back only that: every edit made since stays. */
  const takeOut = (message: string, next: (current: Draft) => Draft) => {
    const after = next(draft);
    setDraft(after);
    const dismiss = toast('success', message, { action: { label: 'Undo', onClick: () => {
      const all = removals.current;
      const at = all.findIndex((removal) => removal.dismiss === dismiss);
      if (at < 0) return;
      setDraft((now) => undoRemoval(now, all, at).draft);
      const rest = all.filter((_, i) => i !== at);
      removals.current = undoRemoval(draft, all, at).removals.map((removal, i) => ({ ...removal, dismiss: rest[i].dismiss }));
    } } });
    removals.current.push({ before: draft, after, dismiss });
  };
  const show = (next: TaskTemplateView) => {
    const fresh = draftOf(next, null, draft);
    setDraft(fresh);
    setBaseline({ key: JSON.stringify(documentOf(fresh)), steps: savedSteps(fresh) });
    setBaseVersion(next.version);
    setAttempted(false);
    setFormError(null);
  };
  // Someone else saved it while it was open: with nothing changed here, show theirs. An answer older than the last
  // save here is not news, and nor is one while a save is on its way: an edit taken back in the meantime looks like no edit.
  const follow = useEffectEvent((next: TaskTemplateView) => { forgetRemovals(); show(next); });
  useEffect(() => {
    if (!template || template.version <= (baseVersion ?? 0) || busy || dirty || adding || conflict) return;
    follow(template);
  }, [template, baseVersion, busy, dirty, adding, conflict]);

  // ── What is wrong with it ─────────────────────────────────────────────
  const local = useMemo(() => localTemplateIssues(ready), [ready]);
  const warnings = useMemo(() => templateWarnings(ready).map((issue) => ({ ...issue, path: at(issue.path) })), [ready, at]);
  const [server, setServer] = useState<Checked | null>(null);
  const creating = !template;
  const check = async (asked: Partial<typeof ready>): Promise<Checked> => checkedOf(JSON.stringify(asked), await workspaceApi<ValidateAnswer>('/api/workspace/task-templates/validate', {
    method: 'POST', body: { template: asked, ...(template ? { template_id: template.id } : {}) },
  }));
  // A new one is checked as it is written. A template that exists is checked by the save itself.
  const checkNew = useEffectEvent(() => check(ready));
  useEffect(() => {
    if (!creating || isDemoMode) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const answer = await checkNew();
        if (!cancelled) setServer(answer);
      } catch {
        // Offline or refused: the rules checked here still stand, and saving says what is wrong.
      }
    }, 450);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [readyKey, creating, isDemoMode]);
  const checked = server?.key === readyKey ? server : null;
  const issues = useMemo(() => (checked?.errors ?? local).map((issue) => ({ ...issue, path: at(issue.path) })), [checked, local, at]);
  const canSaveHere = checked?.canSave ?? true;
  const blocked = issues.length > 0 || !canSaveHere;
  // Said once the person has stopped: a name being retyped is empty for a moment.
  const waiting = !creating && dirty && blocked;
  if (!creating && attempted && !waiting) setAttempted(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setAttempted(true), 1200);
    return () => window.clearTimeout(timer);
  }, [waiting, readyKey]);

  // Empty required boxes stay quiet until then, or until a new one is created.
  const quiet = (issue: ScreenIssue) => !attempted && (issue.code === 'required' || /Name is required|needs a title|needs a label/.test(issue.message));
  const shown = issues.filter((issue) => !quiet(issue));
  const titleOf = (key: string) => draft.items.find((t) => t.key === key)?.title.trim() || 'an untitled step';
  const messageOf = (issue: ScreenIssue) => {
    if (!issue.cycle) return issue.message;
    const names = [...new Set(issue.cycle)].map((key) => `"${titleOf(key)}"`);
    if (names.length === 1) return issue.code === 'date_rule_cycle' ? 'A step cannot be dated from itself' : 'A step cannot wait on itself';
    return `${names.join(issue.code === 'date_rule_cycle' ? ' is dated from ' : ' waits on ')}, which leads back to ${names[0]}`;
  };
  const errorAt = (...paths: string[]) => {
    const found = shown.find((issue) => paths.includes(issue.path));
    return found && messageOf(found);
  };
  const issuesUnder = (prefix: string) => shown.filter((issue) => issue.path === prefix || issue.path.startsWith(`${prefix}.`) || issue.path.startsWith(`${prefix}[`));
  const warningsUnder = (prefix: string) => warnings.filter((issue) => issue.path === prefix || issue.path.startsWith(`${prefix}.`) || issue.path.startsWith(`${prefix}[`));

  // ── Saving ────────────────────────────────────────────────────────────
  const landed = (result: TaskTemplateView) => {
    setReadData(taskTemplateRead(result.id, isDemoMode), () => result);
    invalidateTables([...TEMPLATE_TABLES]);
  };
  /** A refusal lists every problem with its path, the same as validate. */
  const refused = (error: unknown) => (error instanceof WorkspaceApiError ? error.details as { errors?: ScreenIssue[]; reason?: string; current?: { version: number; updated_by_name: string | null } } | undefined : undefined);

  const create = async () => {
    setAttempted(true);
    setFormError(null);
    if (!canSaveHere) setFormError('You cannot make a template for that project.');
    if (blocked || busy) return;
    setBusy(true);
    try {
      const result = isDemoMode ? createDemoTemplate(ready) : await workspaceApi<TaskTemplateView>('/api/workspace/task-templates', { method: 'POST', body: ready });
      landed(result);
      show(result);
      toast('success', `${result.name} is ready to use`);
      onCreated(result);
    } catch (error) {
      const errors = refused(error)?.errors;
      if (errors?.length) setServer({ key: readyKey, errors, canSave: true });
      setFormError(error instanceof Error ? error.message : 'Could not create the template');
    } finally {
      setBusy(false);
    }
  };

  // The page says at its top what did not save, which may be far from where someone types: they are told once.
  const told = useRef(false);
  const toTop = { label: 'Show', onClick: () => window.scrollTo({ top: 0, behavior: 'smooth' }) };
  // Schedules already said to need something, so the next letter typed does not say it again.
  const warned = useRef(new Set<string>());
  /** Saves what is ready. false: it did not land, and why is on screen. */
  const save = async (over?: number): Promise<boolean> => {
    if (!template) return false;
    setBusy(true);
    try {
      const atRisk = isDemoMode || askedFor(ready) === askedFor(JSON.parse(baseline.key)) ? null : await check(ready).then((answer) => answer.atRisk, () => null);
      const result = isDemoMode ? saveDemoTemplate(template.id, ready)
        : await workspaceApi<TaskTemplateView>(`/api/workspace/task-templates/${template.id}`, { method: 'PATCH', 
          // Kept over another version, that one has to stay: this is a version of its own.
          body: { ...ready, expected_version: over ?? baseVersion, autosave: over === undefined } });
      const sent = afterSave(readyDraft, readyDraft, result.items);
      setDraft((now) => afterSave(now, readyDraft, result.items));
      setBaseline({ key: JSON.stringify(documentOf(sent)), steps: savedSteps(sent) });
      setBaseVersion(result.version);
      setConflict(null);
      told.current = false;
      landed(result);
      const news = atRisk ? [...atRisk.schedules.map((schedule) => schedule.id), ...(atRisk.hidden ? ['hidden'] : [])].filter((id) => !warned.current.has(id)) : [];
      if (atRisk && news.length) {
        news.forEach((id) => warned.current.add(id));
        toast('warning', `${atRisk.total === 1 ? 'A schedule' : `${atRisk.total} schedules`} cannot run until ${atRisk.total === 1 ? 'it is' : 'they are'} updated. ${schedulesAtRiskLines(atRisk).join(' ')}`, { duration: 12000 });
      }
      return true;
    } catch (error) {
      const details = refused(error);
      if (details?.reason === 'template_changed' && details.current) {
        setConflict({ version: details.current.version, by: details.current.updated_by_name });
        toast('warning', `${details.current.updated_by_name ?? 'Someone'} changed this template too. Pick which one to keep.`, { action: toTop });
        return false;
      }
      if (details?.errors?.length) setServer({ key: readyKey, errors: details.errors, canSave: true });
      else if (!told.current && window.scrollY > 200) {
        told.current = true;
        toast('error', 'Your last edits did not save. They are still here.', { action: toTop });
      }
      throw error;
    } finally {
      setBusy(false);
    }
  };

  /** Where it can be used. One project stops its schedules in the others: asked before anything is saved. */
  const asked = useRef(0);
  const moveTo = async (projectId: string | null) => {
    if (projectId === draft.projectId) return;
    // Picked again before the last one was looked up: only this one counts, and it goes back to where it was before both.
    const turn = ++asked.current;
    const from = move ? move.from : draft.projectId;
    set({ projectId });
    if (!template || !projectId || isDemoMode || projectId === template.project_id) { setMove(null); return; }
    setMove({ from, stops: null });
    try {
      const { stops } = await check({ project_id: projectId });
      if (turn === asked.current) setMove(stops ? { from, stops } : null);
    } catch {
      if (turn !== asked.current) return;
      set({ projectId: from });
      setMove(null);
      toast('error', 'Could not check its schedules, so it stays where it was. Try again.');
    }
  };
  const stops = move?.stops ?? mineStops;
  const keepSchedules = () => {
    if (move) set({ projectId: move.from });
    setMove(null);
    setMineStops(null);
  };
  const stopSchedules = () => {
    setMove(null);
    if (!mineStops) return;
    setMineStops(null);
    void keepMine();
  };
  const keepMine = async () => {
    try {
      await save(conflict?.version);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save the template');
    }
  };

  /**
   * Someone saved it first and this version wins. Theirs may have moved the
   * template or it may have new schedules, so what saving stops is read again
   * and asked about.
   */
  const saveMine = async () => {
    if (!conflict || !template) return;
    setFormError(null);
    setBusy(true);
    let answer: Checked;
    try {
      answer = await check({ project_id: ready.project_id });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not save the template');
      return;
    } finally {
      setBusy(false);
    }
    if (answer.stops) setMineStops(answer.stops);
    else await keepMine();
  };

  /** Someone saved it first: show theirs, giving up the edits here. */
  const openTheirs = async () => {
    if (!template) return;
    setBusy(true);
    try {
      const latest = await workspaceApi<TaskTemplateView>(`/api/workspace/task-templates/${template.id}`);
      setReadData(taskTemplateRead(latest.id), () => latest);
      forgetRemovals();
      show(latest);
      setConflict(null);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Could not open the latest version');
    } finally {
      setBusy(false);
    }
  };

  /** Gives up what could not be saved. */
  const discard = () => template && replace(template);
  /** Shows another version in place of what is here. */
  const replace = (next: TaskTemplateView) => {
    setConflict(null);
    forgetRemovals();
    show(next);
  };

  // ── People and names ──────────────────────────────────────────────────
  const memberOptions: SelectOption[] = useMemo(() => {
    const people = team.filter((m) => m.status !== 'suspended').sort((a, b) => a.name.localeCompare(b.name));
    return [
      ...people.filter((m) => m.role !== 'agent').map((m) => ({ value: m.id, label: m.name, group: 'People' })),
      ...people.filter((m) => m.role === 'agent').map((m) => ({ value: m.id, label: m.name, group: 'Agents' })),
    ];
  }, [team]);
  const whoOptions: SelectOption[] = [
    { value: '', label: 'Nobody' },
    { value: RUNNER, label: 'Whoever starts it' },
    ...draft.roles.map((r) => ({ value: `role:${r.uid}`, label: r.label.trim() || 'Unnamed role', group: 'Roles' })),
    ...memberOptions,
  ];
  const whoValue = (task: DraftSub) => (task.roleUid ? `role:${task.roleUid}` : task.assignee ?? '');
  const whoPatch = (value: string): Partial<DraftSub> => (value.startsWith('role:')
    ? { roleUid: value.slice(5), assignee: null }
    : { roleUid: null, assignee: (value || null) as TemplateSubtask['assignee'] });
  const whoLabel = (task: DraftSub) => whoOptions.find((o) => o.value === whoValue(task))?.label ?? 'Someone who left';

  const names: Names = {
    source: (from: DraftSource) => (from.startsWith('date:')
      ? draft.keyDates.find((k) => k.uid === from.slice(5))?.label.trim() || 'the key date'
      : draft.items.find((t) => t.key === from.slice(5))?.title.trim() || 'an untitled step'),
    input: (id: string) => draft.inputs.find((input) => input.uid === id)?.label.trim() || 'Unnamed',
  };

  const patchTask = (id: string, patch: Partial<DraftTask>) => setDraft((d) => ({ ...d, items: d.items.map((t) => (t.uid === id ? { ...t, ...patch } : t)) }));
  const patchSub = (taskId: string, subId: string, patch: Partial<DraftSub>) => setDraft((d) => ({
    ...d, items: d.items.map((t) => (t.uid !== taskId ? t : { ...t, subtasks: t.subtasks.map((s) => (s.uid === subId ? { ...s, ...patch } : s)) })),
  }));

  return {
    template, editable, isDemoMode, draft, doc, set, change, takeOut, patchTask, patchSub, setNaming,
    ready, dirty, busy, blocked, shown, formError,
    /** Nothing is saved while it waits for an answer. */
    held: blocked || halfNamed || !!conflict || !!move,
    errorAt, issuesUnder, warningsUnder, messageOf,
    conflict, saveMine, openTheirs, discard, replace, save, create,
    moveTo, stops, keepSchedules, stopSchedules,
    memberOptions, whoOptions, whoValue, whoPatch, whoLabel, names,
  };
}

export type TemplateEditorState = ReturnType<typeof useTemplateEditor>;
