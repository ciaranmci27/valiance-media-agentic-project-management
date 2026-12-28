import {
  DEFAULT_KEY_DATE, syncFields,
  type TaskTemplateView, type TemplateField, type TemplateKeyDate, type TemplatePriority, type TemplateRole, type TemplateSubtask, type TemplateTask,
} from './task-templates';
import type { DateLimit, DateRule, DayOff, InputUnit, TemplateInput } from './template-dates';
import { freshItemKey, uniqueKey } from './template-ui';

/**
 * A template while it is being edited: what the editor holds, how a saved
 * template opens into it, and what it sends back. Everything a template can
 * hold survives opening and saving, whether or not the screen shows it.
 */

/** A new template's first draft (a starter), in the template's own shape. */
export interface TemplateDraft {
  name: string;
  description: string;
  project_id: string | null;
  guidance?: string;
  key_dates?: TemplateKeyDate[];
  roles?: TemplateRole[];
  inputs?: TemplateInput[];
  day_off?: DayOff | null;
  fields: TemplateField[];
  items: TemplateTask[];
}

// ── The draft ───────────────────────────────────────────────────────────
// Tasks point at key dates, roles and lead times by their draft uid, so
// renaming a new one (whose key follows its label until it is saved) never
// strands a task. Saved keys never change: past runs read their dates by key.

/** What a step's date counts from: a key date by its draft uid ("date:<uid>"), or another step by its key ("step:<key>"). */
export type DraftSource = `date:${string}` | `step:${string}`;
export const dateSource = (uid: string): DraftSource => `date:${uid}`;
export const stepSource = (key: string): DraftSource => `step:${key}`;

/** A DateLimit whose source and lead time are the draft's own. */
export type DraftLag = Pick<DateLimit, 'weeks' | 'days' | 'calendar_days'> & { from: DraftSource; input?: { uid: string; sign: 1 | -1 } };
export type DraftRule = DraftLag & { not_before?: DraftLag[]; work_days?: number };
export type DraftInput = { uid: string; key: string; label: string; unit: InputUnit; default?: number | null; required?: boolean; saved: boolean };

export type DraftKeyDate = { uid: string; key: string; label: string; main: boolean; saved: boolean };
export type DraftRole = { uid: string; key: string; label: string; required: boolean; owner: boolean; default_member_id: string | null; saved: boolean };
export type DraftSub = { uid: string; key?: string; title: string; description: string; priority: TemplatePriority; tags: string[];
  assignee: TemplateTask['assignee']; roleUid: string | null; anchorUid: string | null; due_in_days: number | null;
  start_in_days?: number | null; milestone?: boolean; buffer_days?: number; date_rule?: DraftRule | null };
export type DraftTask = DraftSub & { key: string; depends_on: string[]; subtasks: DraftSub[] };

export const uid = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2));

export interface Draft {
  name: string;
  description: string;
  projectId: string | null;
  guidance: string;
  keyDates: DraftKeyDate[];
  roles: DraftRole[];
  inputs: DraftInput[];
  dayOff: DayOff | null;
  labels: TemplateField[];
  items: DraftTask[];
  /** Keys of steps taken out while it is open: a new step gets none of them, so one put back keeps its own. */
  spent?: string[];
}

/**
 * A template opened in the editor. `previous` is the draft it was saved from:
 * what is still there keeps its uid, so the open step stays open and nothing
 * on screen is rebuilt.
 */
export function draftOf(origin: TemplateDraft | TaskTemplateView | null, presetProject: string | null, previous?: Draft): Draft {
  const before = previous ? keysOfDraft(previous) : null;
  const uidFor = (kind: 'dates' | 'roles' | 'inputs' | 'steps', key: string | undefined) => (key && before?.[kind].get(key)) || uid();
  const keyDates: DraftKeyDate[] = (origin?.key_dates?.length ? origin.key_dates : [DEFAULT_KEY_DATE])
    .map((k, i, all) => ({ uid: uidFor('dates', k.key), key: k.key, label: k.label, main: 'main' in k && k.main ? true : !all.some((x) => 'main' in x && x.main) && i === 0, saved: true }));
  const roles: DraftRole[] = (origin?.roles ?? []).map((r) => ({
    uid: uidFor('roles', r.key), key: r.key, label: r.label, required: !!r.required, owner: !!r.owner, default_member_id: r.default_member_id ?? null, saved: true,
  }));
  const inputs: DraftInput[] = (origin?.inputs ?? []).map((input) => ({
    uid: uidFor('inputs', input.key), key: input.key, label: input.label, unit: input.unit ?? 'weeks',
    ...(input.default !== undefined ? { default: input.default } : {}), ...(input.required !== undefined ? { required: input.required } : {}), saved: true,
  }));
  const anchorUid = (key: string | undefined) => (key ? keyDates.find((k) => k.key === key)?.uid ?? null : null);
  const roleUid = (key: string | null | undefined) => (key ? roles.find((r) => r.key === key)?.uid ?? null : null);
  // A key date and a step never share a key (templateIssues refuses it), so what is not a key date is a step.
  const lag = ({ from, input, ...rest }: DateLimit): DraftLag => {
    const date = keyDates.find((k) => k.key === from);
    const lead = input && inputs.find((x) => x.key === input.key);
    return { ...rest, from: date ? dateSource(date.uid) : stepSource(from), ...(input ? { input: { uid: lead?.uid ?? input.key, sign: input.sign ?? 1 } } : {}) };
  };
  const rule = ({ not_before, work_days, ...main }: DateRule): DraftRule => ({
    ...lag(main), ...(not_before ? { not_before: not_before.map(lag) } : {}), ...(work_days ? { work_days } : {}),
  });
  const sub = (s: TemplateSubtask): DraftSub => ({
    uid: uidFor('steps', s.key), key: s.key, title: s.title, description: s.description ?? '', priority: s.priority ?? 'medium', tags: s.tags ?? [],
    start_in_days: s.start_in_days, milestone: s.milestone, buffer_days: s.buffer_days, date_rule: s.date_rule ? rule(s.date_rule) : null,
    assignee: s.assignee ?? null, roleUid: roleUid(s.role), anchorUid: anchorUid(s.anchor), due_in_days: s.due_in_days ?? null,
  });
  const taken = new Set<string>();
  for (const task of origin?.items ?? []) if (task.key) taken.add(task.key);
  const items: DraftTask[] = (origin?.items ?? []).map((task) => {
    const key = task.key ?? freshItemKey(taken);
    taken.add(key);
    return { ...sub(task), key, depends_on: task.depends_on ?? [], subtasks: (task.subtasks ?? []).map(sub) };
  });
  return {
    name: origin?.name ?? '',
    description: origin?.description ?? '',
    projectId: origin ? origin.project_id : presetProject,
    guidance: origin?.guidance ?? '',
    keyDates,
    roles,
    inputs,
    dayOff: origin?.day_off ?? null,
    labels: origin?.fields ?? [],
    items: items.length ? items : [blankTask(new Set())],
    ...(previous?.spent ? { spent: previous.spent } : {}),
  };
}

export const blankSub = (): DraftSub => ({ uid: uid(), title: '', description: '', priority: 'medium', tags: [], assignee: null, roleUid: null, anchorUid: null, due_in_days: null });
export const blankTask = (taken: ReadonlySet<string>): DraftTask => ({ ...blankSub(), key: freshItemKey(taken), depends_on: [], subtasks: [] });

/** The keys each key date and role will be saved with: saved ones keep theirs, new ones follow their label. */
function keysOf<T extends { uid: string; key: string; label: string; saved: boolean }>(list: readonly T[], fallback: string, reserved: Iterable<string> = []): Map<string, string> {
  const taken = new Set([...reserved, ...list.filter((x) => x.saved).map((x) => x.key)]);
  const out = new Map<string, string>();
  for (const x of list) {
    if (x.saved) { out.set(x.uid, x.key); continue; }
    const key = uniqueKey(x.label, taken, fallback);
    taken.add(key);
    out.set(x.uid, key);
  }
  return out;
}

/** Every step's and subtask's key: a new key date takes none of them, or a rule could not tell the two apart. */
const stepKeys = (draft: Draft) => draft.items.flatMap((task) => [task.key, ...task.subtasks.map((s) => s.key)]).filter((key): key is string => !!key);
const dateKeysOf = (draft: Draft) => keysOf(draft.keyDates, 'date', stepKeys(draft));

/** uid by the key each thing saves with. */
function keysOfDraft(draft: Draft) {
  const flip = (map: Map<string, string>) => new Map([...map].map(([id, key]) => [key, id]));
  return {
    dates: flip(dateKeysOf(draft)), roles: flip(keysOf(draft.roles, 'role')), inputs: flip(keysOf(draft.inputs, 'lead_time')),
    steps: new Map(draft.items.flatMap((task) => [task, ...task.subtasks]).flatMap((task) => (task.key ? [[task.key, task.uid] as const] : []))),
  };
}

/** A key for a new step: no other step's, and no key date's. */
export const freshStepKey = (draft: Draft) => freshItemKey(new Set([...stepKeys(draft), ...dateKeysOf(draft).values(), ...(draft.spent ?? [])]));

/** What a copy of a template is made from: everything it holds, under another name and place. */
export function copyOfTemplate(full: TaskTemplateView, change: { name: string; project_id: string | null }) {
  return {
    ...change, description: full.description, guidance: full.guidance ?? '', key_dates: full.key_dates, roles: full.roles,
    inputs: full.inputs ?? [], day_off: full.day_off ?? null, fields: full.fields, items: full.items,
  };
}

/** The template as it will be sent: what validate checks and save writes. */
export function documentOf(draft: Draft) {
  const dateKeys = dateKeysOf(draft);
  const roleKeys = keysOf(draft.roles, 'role');
  const inputKeys = keysOf(draft.inputs, 'lead_time');
  const inWeeks = new Set(draft.inputs.filter((input) => input.unit === 'weeks').map((input) => input.uid));
  const lag = ({ from, input, calendar_days, ...rest }: DraftLag): DateLimit => ({
    from: from.startsWith('date:') ? dateKeys.get(from.slice(5)) ?? from.slice(5) : from.slice(5),
    // 0 beside a lead time says it counts every day, which only one in days can.
    ...rest, ...(calendar_days === undefined || (calendar_days === 0 && input && inWeeks.has(input.uid)) ? {} : { calendar_days }),
    ...(input ? { input: { key: inputKeys.get(input.uid) ?? input.uid, sign: input.sign } } : {}),
  });
  const rule = ({ not_before, work_days, ...main }: DraftRule): DateRule => ({
    ...lag(main), ...(not_before?.length ? { not_before: not_before.map(lag) } : {}), ...(work_days ? { work_days } : {}),
  });
  const one = (task: DraftSub) => ({
    ...(task.key ? { key: task.key } : {}),
    title: task.title.trim(),
    description: task.description,
    priority: task.priority,
    tags: task.tags,
    // Behind a role stands whoever does it when the role has nobody.
    assignee: task.assignee,
    // A rule dates the step in place of its days from a key date.
    ...(task.date_rule ? { date_rule: rule(task.date_rule) } : {
      due_in_days: task.due_in_days,
      ...(task.start_in_days != null ? { start_in_days: task.start_in_days } : {}),
      ...(task.anchorUid && dateKeys.has(task.anchorUid) ? { anchor: dateKeys.get(task.anchorUid) } : {}),
    }),
    ...(task.milestone ? { milestone: true } : {}),
    ...(task.buffer_days ? { buffer_days: task.buffer_days } : {}),
    role: task.roleUid ? roleKeys.get(task.roleUid) ?? null : null,
  });
  const items = draft.items.map((task) => ({
    ...one(task),
    ...(task.depends_on.length ? { depends_on: task.depends_on } : {}),
    subtasks: task.subtasks.map(one),
  })) as TemplateTask[];
  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    project_id: draft.projectId,
    guidance: draft.guidance,
    key_dates: draft.keyDates.map((k) => ({ key: dateKeys.get(k.uid) as string, label: k.label.trim(), ...(k.main ? { main: true } : {}) })),
    roles: draft.roles.map((r) => ({
      key: roleKeys.get(r.uid) as string, label: r.label.trim(),
      ...(r.required ? { required: true } : {}), ...(r.owner ? { owner: true } : {}), ...(r.default_member_id ? { default_member_id: r.default_member_id } : {}),
    })),
    inputs: draft.inputs.map((input): TemplateInput => ({
      key: inputKeys.get(input.uid) as string, label: input.label.trim(), unit: input.unit,
      ...(input.default !== undefined ? { default: input.default } : {}), ...(input.required !== undefined ? { required: input.required } : {}),
    })),
    day_off: draft.dayOff,
    fields: syncFields(draft.labels, items),
    items,
  };
}

// ── Saving as it is edited ──────────────────────────────────────────────

/** What tells a step or subtask that has been saved: its key. */
export const savedSteps = (draft: Draft): ReadonlySet<string> => new Set(stepKeys(draft));

/**
 * What of a draft is ready to save. A row somebody just added and has not
 * named yet is left out, so it never holds up the rest; once anything counts
 * on it, it is sent, and what it misses is said. `at` turns a path in what is
 * sent into the same place in the draft.
 */
export function readyToSave(draft: Draft, saved: ReadonlySet<string>): { draft: Draft; at: (path: string) => string } {
  const everyone = draft.items.flatMap((task) => [task, ...task.subtasks]);
  const counted = new Set<string>(everyone.flatMap((task) => [task.date_rule, ...(task.date_rule?.not_before ?? [])]).flatMap((lag) => (lag ? [lag.from, ...(lag.input ? [`input:${lag.input.uid}`] : [])] : [])));
  for (const task of everyone) {
    if (task.anchorUid && !task.date_rule) counted.add(dateSource(task.anchorUid));
    if (task.roleUid) counted.add(`role:${task.roleUid}`);
  }
  for (const task of draft.items) for (const key of task.depends_on) counted.add(stepSource(key));
  const blank = (task: DraftSub) => !(task.key && saved.has(task.key)) && !task.title.trim() && !task.description.trim();
  const ready: Draft = {
    ...draft,
    keyDates: draft.keyDates.filter((k) => k.saved || k.main || k.label.trim() || counted.has(dateSource(k.uid))),
    roles: draft.roles.filter((role) => role.saved || role.owner || role.label.trim() || counted.has(`role:${role.uid}`)),
    inputs: draft.inputs.filter((input) => input.saved || input.label.trim() || counted.has(`input:${input.uid}`)),
    items: draft.items.filter((task) => !blank(task) || counted.has(stepSource(task.key)) || !task.subtasks.every(blank))
      .map((task) => (task.subtasks.some(blank) ? { ...task, subtasks: task.subtasks.filter((sub) => !blank(sub)) } : task)),
  };
  const lists = { items: [ready.items, draft.items], key_dates: [ready.keyDates, draft.keyDates], roles: [ready.roles, draft.roles], inputs: [ready.inputs, draft.inputs] } as const;
  const place = (sent: readonly { uid: string }[], all: readonly { uid: string }[], index: number) => (sent[index] ? all.findIndex((x) => x.uid === sent[index].uid) : index);
  const at = (path: string) => path.replace(/^(items|key_dates|roles|inputs)\[(\d+)\](?:\.subtasks\[(\d+)\])?/, (_all, list: keyof typeof lists, n: string, m?: string) => {
    const [sent, all] = lists[list];
    const index = place(sent, all, Number(n));
    if (m === undefined) return `${list}[${index}]`;
    return `${list}[${index}].subtasks[${place(ready.items[Number(n)]?.subtasks ?? [], draft.items[index]?.subtasks ?? [], Number(m))}]`;
  });
  return { draft: ready, at };
}

/**
 * The draft after what was `sent` of it is saved: the same words, edits made
 * meanwhile included, with the keys everything was saved under. Nothing on
 * screen changes.
 */
export function afterSave(now: Draft, sent: Draft, items: readonly TemplateTask[]): Draft {
  const keys = { keyDates: dateKeysOf(sent), roles: keysOf(sent.roles, 'role'), inputs: keysOf(sent.inputs, 'lead_time') };
  const subs = new Map(sent.items.flatMap((task, i) => task.subtasks.map((sub, j) => [sub.uid, items[i]?.subtasks?.[j]?.key] as const)));
  const keep = <T extends { uid: string; key: string; saved: boolean }>(list: readonly T[], saved: Map<string, string>) => list.map((x) => (!x.saved && saved.has(x.uid) ? { ...x, key: saved.get(x.uid)!, saved: true } : x));
  return {
    ...now, keyDates: keep(now.keyDates, keys.keyDates), roles: keep(now.roles, keys.roles), inputs: keep(now.inputs, keys.inputs),
    items: now.items.map((task) => (task.subtasks.some((sub) => !sub.key && subs.get(sub.uid)) ? { ...task, subtasks: task.subtasks.map((sub) => (sub.key ? sub : { ...sub, key: subs.get(sub.uid) })) } : task)),
  };
}

// ── Changing the draft ──────────────────────────────────────────────────

type Everyone = <T extends DraftSub>(task: T) => T;
/** The same change to every step and subtask. */
const everyStep = (items: readonly DraftTask[], change: Everyone): DraftTask[] => items.map((task) => {
  const next = change(task);
  return { ...next, subtasks: next.subtasks.map((s) => change(s)) };
});

/** Moves one entry of a list; out of range changes nothing. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Adds a step after another one (none: at the end). */
export function insertStep(draft: Draft, afterUid: string | null, step: Partial<DraftTask> = {}): { draft: Draft; uid: string } {
  const made: DraftTask = { ...blankSub(), depends_on: [], subtasks: [], ...step, uid: uid(), key: freshStepKey(draft) };
  const at = afterUid ? draft.items.findIndex((task) => task.uid === afterUid) + 1 : 0;
  const items = [...draft.items];
  items.splice(at || items.length, 0, made);
  return { draft: { ...draft, items }, uid: made.uid };
}

/** A copy of a step, right after it, with the same people, dates and waits. */
export function duplicateStep(draft: Draft, id: string): { draft: Draft; uid: string } {
  const source = draft.items.find((task) => task.uid === id)!;
  return insertStep(draft, id, {
    ...source, key: undefined, title: source.title && `${source.title} (copy)`.slice(0, 500),
    subtasks: source.subtasks.map((sub) => ({ ...sub, key: undefined, uid: uid() })),
  });
}

/**
 * Takes a step out. What waited on it no longer does; what counted from it
 * counts from what it counted from, with its own lag; a limit on it goes. The
 * same as withoutSteps, for a draft.
 */
export function removeStep(draft: Draft, id: string): Draft {
  const gone = draft.items.find((task) => task.uid === id);
  if (!gone) return draft;
  const from = stepSource(gone.key);
  const source = gone.date_rule?.from ?? dateSource(gone.anchorUid ?? draft.keyDates[0].uid);
  const items = draft.items.filter((task) => task !== gone).map((task) => ({ ...task, depends_on: task.depends_on.filter((key) => key !== gone.key) }));
  return {
    ...draft,
    spent: [...(draft.spent ?? []), ...[gone, ...gone.subtasks].flatMap((task) => task.key ?? [])],
    items: everyStep(items, (task) => {
      const rule = task.date_rule;
      if (!rule) return task;
      return { ...task, date_rule: { ...rule, from: rule.from === from ? source : rule.from, ...(rule.not_before ? { not_before: rule.not_before.filter((limit) => limit.from !== from) } : {}) } };
    }),
  };
}

/** Takes a key date out. What counted from it counts from the first one left. */
export function removeKeyDate(draft: Draft, id: string): Draft {
  const gone = draft.keyDates.find((k) => k.uid === id);
  const rest = draft.keyDates.filter((k) => k.uid !== id);
  if (!gone || !rest.length) return draft;
  if (gone.main) rest[0] = { ...rest[0], main: true };
  const from = dateSource(id);
  const to = dateSource(rest[0].uid);
  const relink = <T extends DraftLag>(lag: T): T => (lag.from === from ? { ...lag, from: to } : lag);
  return {
    ...draft, keyDates: rest,
    items: everyStep(draft.items, (task) => ({
      ...task,
      anchorUid: task.anchorUid === id ? null : task.anchorUid,
      date_rule: task.date_rule ? { ...relink(task.date_rule), ...(task.date_rule.not_before ? { not_before: task.date_rule.not_before.map(relink) } : {}) } : task.date_rule,
    })),
  };
}

export function removeRole(draft: Draft, id: string): Draft {
  return { ...draft, roles: draft.roles.filter((role) => role.uid !== id), items: everyStep(draft.items, (task) => (task.roleUid === id ? { ...task, roleUid: null } : task)) };
}

/** Takes a lead time out: steps keep the rest of what they count. */
export function removeInput(draft: Draft, id: string): Draft {
  const drop = <T extends DraftLag>(lag: T): T => {
    if (lag.input?.uid !== id) return lag;
    const rest = { ...lag };
    delete rest.input;
    return rest;
  };
  return {
    ...draft, inputs: draft.inputs.filter((input) => input.uid !== id),
    items: everyStep(draft.items, (task) => (task.date_rule
      ? { ...task, date_rule: { ...drop(task.date_rule), ...(task.date_rule.not_before ? { not_before: task.date_rule.not_before.map(drop) } : {}) } }
      : task)),
  };
}

/** How many steps use a lead time, their limits included. */
export const stepsUsingInput = (draft: Draft, id: string) => draft.items.flatMap((task) => [task, ...task.subtasks])
  .filter((task) => task.date_rule && [task.date_rule, ...(task.date_rule.not_before ?? [])].some((lag) => lag.input?.uid === id)).length;

// ── Undo ────────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
/** A value as text, whatever order its keys were set in. */
const textOf = (value: unknown) => JSON.stringify(value, (_key, part) => (isObj(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => (a < b ? -1 : 1))) : part));
const same = (a: unknown, b: unknown) => a === b || textOf(a) === textOf(b);
/** What tells an entry of a list from the others: its uid, or all of it. */
const idOf = (value: unknown) => (isObj(value) && typeof value.uid === 'string' ? value.uid : textOf(value));

/** `now` with what changed from `before` to `after` taken back. What has been edited since keeps the edit. */
function takeBack(before: unknown, after: unknown, now: unknown): unknown {
  if (same(before, after)) return now;
  if (same(now, after)) return before;
  // A save leaves an empty list out.
  if (Array.isArray(before) && Array.isArray(after) && now === undefined) now = [];
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(now)) {
    const was = new Map(before.map((entry) => [idOf(entry), entry]));
    const became = new Map(after.map((entry) => [idOf(entry), entry]));
    // Entries without an id of their own that only changed (a limit counting from something else) are matched by place.
    const swapped = before.length === after.length ? new Map(after.map((entry, i) => [idOf(entry), before[i]])) : null;
    const next = now.flatMap((entry) => {
      const id = idOf(entry);
      if (was.has(id)) return [became.has(id) ? takeBack(was.get(id), became.get(id), entry) : entry];
      if (!became.has(id)) return [entry];
      return swapped ? [swapped.get(id)] : [];
    });
    // An entry that only changed and has been edited since stays as edited; one that was taken out comes back.
    if (!swapped) before.forEach((entry, i) => {
      const id = idOf(entry);
      if (became.has(id) || next.some((other) => idOf(other) === id)) return;
      // After the nearest one that stood before it and is still there.
      let at = 0;
      for (let j = i - 1; j >= 0 && !at; j--) at = next.findIndex((other) => idOf(other) === idOf(before[j])) + 1;
      next.splice(at, 0, entry);
    });
    return next;
  }
  if (isObj(before) && isObj(after) && isObj(now)) {
    const next: Obj = { ...now };
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const value = takeBack(before[key], after[key], now[key]);
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    return next;
  }
  return now;
}

/**
 * Undoes one removal in a draft that has moved on: `before` and `after` are the
 * draft on either side of it. What was taken out comes back in its place, with
 * the waits, dates and roles that pointed at it. Every edit made since stays,
 * and what was taken out since stays out.
 */
function putBack(now: Draft, before: Draft, after: Draft): Draft {
  for (const [list, remove] of [['items', removeStep], ['keyDates', removeKeyDate], ['roles', removeRole], ['inputs', removeInput]] as const) {
    for (const { uid: id } of after[list]) {
      if (now[list].some((x) => x.uid === id)) continue;
      before = remove(before, id);
      after = remove(after, id);
    }
  }
  const next = takeBack(before, after, now) as Draft;
  // One main date: the one chosen since, or the one it was.
  const passedOn = (id: string) => before.keyDates.find((k) => k.uid === id)?.main === false && !!after.keyDates.find((k) => k.uid === id)?.main;
  const main = (now.keyDates.find((k) => k.main && !passedOn(k.uid)) ?? next.keyDates.find((k) => k.main) ?? next.keyDates[0]).uid;
  // A key that has since been saved for something else is given up for a new one.
  const free = <T extends { uid: string; key: string; saved: boolean }>(list: T[], current: readonly T[]) => list.map((x) => (
    x.saved && !current.some((y) => y.uid === x.uid) && current.some((y) => y.saved && y.key === x.key) ? { ...x, saved: false } : x));
  return {
    ...next, roles: free(next.roles, now.roles), inputs: free(next.inputs, now.inputs),
    keyDates: free(next.keyDates, now.keyDates).map((k) => (k.main === (k.uid === main) ? k : { ...k, main: k.uid === main })),
  };
}

/** Something taken out: the draft on either side of it. */
export interface Removal { before: Draft; after: Draft }

/**
 * Undoes one of the removals, given oldest first. The ones after it happened
 * to a draft without it, so they are made to have it too: undoing them in any
 * order ends in the same draft.
 */
export function undoRemoval(now: Draft, removals: readonly Removal[], index: number): { draft: Draft; removals: Removal[] } {
  const { before, after } = removals[index];
  return {
    draft: putBack(now, before, after),
    removals: removals.flatMap((later, i) => (i < index ? [later] : i === index ? [] : [{ before: putBack(later.before, before, after), after: putBack(later.after, before, after) }])),
  };
}
