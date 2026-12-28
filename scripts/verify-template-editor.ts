/**
 * The template editor's rules (src/lib/template-editor.ts, template-due.ts):
 * thousands of made-up templates are opened, read back unchanged, edited the
 * way the screen edits them, and checked by the rules the server checks with.
 *
 *   npm run test:template-editor            (about 10 seconds)
 *   TEMPLATE_EDITOR_SEED=7 TEMPLATE_EDITOR_COUNT=20000 npm run test:template-editor
 */
import { isDeepStrictEqual } from 'node:util';
import { planRun, templateDocumentSchema, templateIssues, withoutSteps, type TaskTemplateView, type TemplateDocument, type TemplateSubtask, type TemplateTask } from '../src/lib/task-templates';
import type { DateLimit, TemplateInput } from '../src/lib/template-dates';
import {
  afterSave, blankSub, dateSource, documentOf, draftOf, duplicateStep, insertStep, moved, readyToSave, removeInput, removeKeyDate, removeRole, removeStep, savedSteps, stepSource, stepsUsingInput, undoRemoval,
  type Draft, type DraftSub, type Removal,
} from '../src/lib/template-editor';
import { demoTemplateAt, demoTemplateNow, demoTemplates, saveDemoTemplate } from '../src/lib/template-demo';
import { countsFrom, directionOf, dueOf, duePatch, dueText, inputsFor, lagOf, partsOf, suggestedSource, unitsLeft, type Due, type LagPart } from '../src/lib/template-due';

type Loose = Record<string, unknown>;
let passed = 0;
const failures: string[] = [];
const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++;
  else if (failures.length < 40) failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
};

// A small seeded generator, so a failure can be run again.
let state = Number(process.env.TEMPLATE_EDITOR_SEED ?? 20261226) >>> 0;
const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const chance = (p: number) => random() < p;
const pick = <T,>(list: readonly T[]): T => list[int(0, list.length - 1)];

function makeTemplate(): TemplateDocument {
  const dates = Array.from({ length: int(1, 4) }, (_, i) => ({ key: i || chance(0.7) ? `date_${i}` : 'start', label: `Date ${i}` }));
  const main = int(0, dates.length - 1);
  const roles = Array.from({ length: int(0, 3) }, (_, i) => ({ key: `role_${i}`, label: `Role ${i}`, ...(chance(0.4) ? { required: true } : {}) }));
  const inputs: TemplateInput[] = Array.from({ length: int(0, 3) }, (_, i) => ({
    key: `lead_${i}`, label: `Lead ${i}`, unit: pick(['weeks', 'days'] as const), ...(chance(0.6) ? { default: int(0, 9) } : {}), ...(chance(0.3) ? { required: false } : {}),
  }));
  const count = int(1, 8);
  const lag = (i: number): DateLimit => {
    const from = i && chance(0.7) ? `t${int(0, i - 1)}` : pick(dates).key;
    const calendar = chance(0.25);
    const usable = calendar ? inputs.filter((x) => x.unit === 'days') : inputs;
    return {
      from,
      ...(calendar ? { calendar_days: int(-9, 9) } : { ...(chance(0.6) ? { weeks: int(-20, 40) / 4 } : {}), ...(chance(0.6) ? { days: int(-9, 9) } : {}) }),
      ...(usable.length && chance(0.4) ? { input: { key: pick(usable).key, sign: pick([1, -1] as const) } } : {}),
    };
  };
  const dated = (i: number): Partial<TemplateSubtask> => {
    if (chance(0.5)) return { date_rule: { ...lag(i), ...(chance(0.3) ? { not_before: Array.from({ length: int(1, 2) }, () => lag(i)) } : {}), ...(chance(0.4) ? { work_days: int(1, 20) } : {}) } };
    if (chance(0.2)) return {};
    const due = int(-30, 30);
    return { anchor: pick(dates).key, ...(chance(0.85) ? { due_in_days: due } : {}), ...(chance(0.3) ? { start_in_days: due - int(0, 20) } : {}) };
  };
  const task = (i: number, title: string): TemplateSubtask => ({
    title, description: '', priority: pick(['low', 'medium', 'high', 'urgent'] as const), tags: chance(0.3) ? ['one'] : [], assignee: null,
    ...(roles.length && chance(0.4) ? { role: pick(roles).key } : {}), ...(chance(0.1) ? { milestone: true } : {}), ...(chance(0.1) ? { buffer_days: int(1, 9) } : {}), ...dated(i),
  } as TemplateSubtask);
  const items = Array.from({ length: count }, (_, i) => ({
    ...task(i, `Step ${i}`), key: `t${i}`,
    ...(i && chance(0.5) ? { depends_on: [...new Set([`t${int(0, i - 1)}`, `t${int(0, i - 1)}`])] } : {}),
    subtasks: Array.from({ length: chance(0.3) ? int(1, 3) : 0 }, (_unused, j) => ({ ...task(i, `Part ${i}.${j}`), key: `t${i}.${j}` })),
  })) as TemplateTask[];
  // Steps in any order: what one counts from may come after it.
  if (chance(0.3)) items.sort(() => random() - 0.5);
  return templateDocumentSchema.parse({ name: 'Craft fair', items, key_dates: dates.map((d, i) => (i === main ? { ...d, main: true } : d)), roles, inputs });
}

const view = (doc: TemplateDocument) => ({ ...doc, id: 'x', version: 1 }) as unknown as TaskTemplateView;
const open = (doc: TemplateDocument, previous?: Draft) => draftOf(view(doc), null, previous);
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
/** The dates every step gets, by key. */
const datesOf = (doc: { items: TemplateTask[]; key_dates?: { key: string }[]; inputs?: TemplateInput[] | null }) => {
  const keyDates = Object.fromEntries((doc.key_dates ?? []).map((k, i) => [k.key, `2031-0${i + 3}-07`]));
  const plan = planRun(doc.items, {
    keyDates, defaultAnchor: doc.key_dates?.[0]?.key, values: {}, runnerId: null, inputs: doc.inputs, dayOff: 'next',
    inputValues: Object.fromEntries((doc.inputs ?? []).map((input, i) => [input.key, input.default ?? i + 1])),
  });
  return Object.fromEntries(plan.flatMap((t) => [t, ...t.subtasks]).map((t) => [t.key, [t.due_date, t.start_date ?? null]]));
};
const everyone = (draft: Draft): DraftSub[] => draft.items.flatMap((t) => [t, ...t.subtasks]);
const patchStep = (draft: Draft, uid: string, patch: Partial<DraftSub>): Draft => ({
  ...draft, items: draft.items.map((t) => ({ ...(t.uid === uid ? { ...t, ...patch } : t), subtasks: t.subtasks.map((s) => (s.uid === uid ? { ...s, ...patch } : s)) })),
});
const withDue = (draft: Draft, step: DraftSub, change: Partial<Due>) => patchStep(draft, step.uid, duePatch(step, { ...dueOf(step, draft.keyDates), ...change }));

const differences = (a: unknown, b: unknown, path = ''): string[] => (isDeepStrictEqual(a, b) ? []
  : a && b && typeof a === 'object' && typeof b === 'object' ? [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => differences((a as Loose)[key], (b as Loose)[key], `${path}.${key}`))
    : [`${path}: ${JSON.stringify(a)} for ${JSON.stringify(b)}`]);
const blankish = { title: 'Added since', due_in_days: 4 };
const wanted = Number(process.env.TEMPLATE_EDITOR_COUNT ?? 600);
const began = Date.now();
let edits = 0;
for (let n = 0; n < wanted; n++) {
  const doc = makeTemplate();
  if (n < 200) check('the made-up templates are ones the server takes', templateIssues(doc).length === 0, templateIssues(doc)[0]);
  const draft = open(doc);
  const sent = documentOf(draft);

  // Opening and sending back changes nothing.
  const again = documentOf(open(templateDocumentSchema.parse(sent)));
  check('opening and saving twice sends the same template', isDeepStrictEqual(plain(sent), plain(again)));
  check('what was saved is what is sent', isDeepStrictEqual(datesOf(doc), datesOf(sent)) && isDeepStrictEqual(plain(doc.inputs ?? []), plain(sent.inputs))
    && doc.items.every((item, i) => !item.date_rule || isDeepStrictEqual(plain({ ...item.date_rule, ...(item.date_rule.not_before?.length ? {} : { not_before: undefined }) }), plain(sent.items[i].date_rule))), { from: doc.items, to: sent.items });

  // The date control: reading a step and writing it back dates it the same.
  for (const step of everyone(draft)) {
    const due = dueOf(step, draft.keyDates);
    const back = documentOf(patchStep(draft, step.uid, duePatch(step, due)));
    check('the date control writes back what it read', isDeepStrictEqual(datesOf(back), datesOf(sent)), { step: step.title, due, before: step.date_rule ?? step.due_in_days });
    const text = dueText(due, { source: (from) => from, input: (uid) => uid });
    check('every rule reads in words', !/undefined|NaN|null/.test(text) && (due.from ? text !== 'No due date' : text === 'No due date'), text);
    edits++;
  }

  // Taking a step out is the same as leaving it out of a run.
  if (draft.items.length > 1) {
    const gone = pick(draft.items);
    const removed = documentOf(removeStep(draft, gone.uid));
    const skipped = withoutSteps(sent.items, new Set([gone.key]), sent.key_dates[0].key);
    check('removing a step dates the rest as leaving it out does', isDeepStrictEqual(datesOf(removed), datesOf({ ...sent, items: skipped })), { gone: gone.key, removed: removed.items });
    check('removing a step leaves a template that can be saved', templateIssues(removed).length === 0, templateIssues(removed)[0]);
  }
  // Key dates, roles and lead times out.
  if (draft.keyDates.length > 1) {
    const less = documentOf(removeKeyDate(draft, pick(draft.keyDates).uid));
    check('removing a key date leaves a template that can be saved, with one main date', templateIssues(less).length === 0 && less.key_dates.filter((k) => 'main' in k).length === 1, templateIssues(less)[0]);
    check('every step dated before still is', (Object.entries(datesOf(sent)) as [string, unknown[]][]).every(([key, [was]]) => !was || !!datesOf(less)[key][0]));
  } else check('the last key date stays', removeKeyDate(draft, draft.keyDates[0].uid) === draft);
  for (const role of draft.roles) check('removing a role leaves a template that can be saved', templateIssues(documentOf(removeRole(draft, role.uid))).length === 0);
  for (const input of draft.inputs) {
    const less = removeInput(draft, input.uid);
    check('removing a lead time leaves a template that can be saved and no step using it', templateIssues(documentOf(less)).length === 0 && stepsUsingInput(less, input.uid) === 0, templateIssues(documentOf(less))[0]);
  }

  // Undo puts back what was taken out and nothing else, whatever was edited or saved since.
  const takeOut = (from: Draft): Draft => pick([
    ...(from.items.length > 1 ? [() => removeStep(from, pick(from.items).uid)] : []),
    ...(from.keyDates.length > 1 ? [() => removeKeyDate(from, pick(from.keyDates).uid)] : []),
    ...(from.roles.length ? [() => removeRole(from, pick(from.roles).uid)] : []),
    ...(from.inputs.length ? [() => removeInput(from, pick(from.inputs).uid)] : []),
    () => from,
  ])();
  const less = takeOut(draft);
  const stays = less.items.filter(() => chance(0.5)).map((t) => t.uid);
  const more = { ...blankish, uid: `new-${n}` };
  const edit = (from: Draft): Draft => {
    const next = { ...from, name: 'Edited', items: from.items.map((t) => (stays.includes(t.uid) ? { ...t, title: `${t.title}!`, priority: 'urgent' as const, tags: ['edited'] } : t)) };
    const made = insertStep(next, null, more);
    return { ...made.draft, items: made.draft.items.map((t) => (t.uid === made.uid ? { ...t, uid: more.uid } : t)) };
  };
  const sentBy = (from: Draft) => plain(documentOf(from));
  const undone = undoRemoval(less, [{ before: draft, after: less }], 0).draft;
  check('an undo at once is the template as it was', isDeepStrictEqual(sentBy(undone), plain(sent)), { undone: sentBy(undone), was: plain(sent) });
  const kept = undoRemoval(edit(less), [{ before: draft, after: less }], 0).draft;
  const sorted = (from: Draft) => { const d = sentBy(from) as { items: { key: string }[] }; return { ...d, items: [...d.items].sort((a, b) => (a.key < b.key ? -1 : 1)) }; };
  check('an undo keeps every edit made since', isDeepStrictEqual(sorted(kept), sorted(edit(draft))), { kept: sorted(kept), want: sorted(edit(draft)) });
  const savedSince = open(templateDocumentSchema.parse(documentOf(edit(less))), edit(less));
  const resaved = sorted(undoRemoval(savedSince, [{ before: draft, after: less }], 0).draft);
  check('and so does one after a save', isDeepStrictEqual(resaved, sorted(edit(draft))), differences(resaved, sorted(edit(draft))));
  let bare = draft;
  let removals: Removal[] = [];
  for (let i = int(2, 5); i > 0; i--) { const was = bare; bare = takeOut(was); if (bare !== was) removals.push({ before: was, after: bare }); }
  const taken = removals.length;
  while (removals.length) ({ draft: bare, removals } = undoRemoval(bare, removals, int(0, removals.length - 1)));
  check('several undone in any order end where they began', isDeepStrictEqual(sentBy(bare), plain(sent)), { taken, bare: sentBy(bare), was: plain(sent) });

  // Adding, copying and moving.
  const after = pick(draft.items);
  const added = insertStep(draft, after.uid, { title: 'New step' });
  const at = added.draft.items.findIndex((t) => t.uid === added.uid);
  check('a new step goes right after the one it was added to, with a key of its own', added.draft.items[at - 1].uid === after.uid && new Set(everyone(added.draft).map((s) => s.key)).size === everyone(added.draft).length);
  const copy = duplicateStep(draft, after.uid);
  const copied = documentOf(copy.draft);
  check('a copy can be saved and has the same dates', templateIssues(copied).filter((issue) => issue.code !== 'too_many_tasks').length === 0
    && isDeepStrictEqual(datesOf(copied)[copy.draft.items.find((t) => t.uid === copy.uid)!.key], datesOf(sent)[after.key]), templateIssues(copied)[0]);
  const order = documentOf({ ...draft, items: moved(draft.items, int(0, draft.items.length - 1), int(0, draft.items.length - 1)) });
  check('the order of steps never changes a date', isDeepStrictEqual(datesOf(order), datesOf(sent)));

  // Any date the control can make can be saved.
  let current = added.draft;
  for (let edit = 0; edit < 4; edit++) {
    const step = pick(everyone(current));
    const own = current.items.find((t) => t.uid === step.uid || t.subtasks.some((s) => s.uid === step.uid))!;
    const blocked = own.uid === step.uid ? countsFrom(current, own.key) : new Set<string>();
    const sources = [...current.keyDates.map((k) => dateSource(k.uid)), ...current.items.filter((t) => !blocked.has(t.key)).map((t) => stepSource(t.key))];
    const parts: LagPart[] = [];
    for (let more = int(0, 3); more > 0; more--) {
      const units = unitsLeft(parts, null, current.inputs);
      if (!units.length) break;
      const unit = pick(units);
      const input = unit === 'input' ? pick(inputsFor(parts, current.inputs)) : null;
      parts.push(input ? { unit, count: pick([1, -1]), inputUid: input.uid } : { unit, count: pick([1, -1]) * int(1, 12) });
    }
    const limits = chance(0.3) ? [lagOf(pick(sources), chance(0.5) ? [{ unit: 'days', count: int(1, 9) }] : [])] : [];
    current = withDue(current, step, { from: chance(0.1) ? null : pick(sources), parts, calendar: chance(0.5), limits, workDays: chance(0.3) ? int(1, 9) : null, startInDays: null });
    const issues = templateIssues(documentOf(current));
    check('every date the control offers can be saved', issues.length === 0, { issue: issues[0], parts });
    const read = dueOf(everyone(current).find((s) => s.uid === step.uid)!, current.keyDates);
    if (read.from) check('the control reads back the amounts it wrote', [...read.parts].sort((a, b) => a.unit.localeCompare(b.unit)).map((p) => `${p.unit}${p.count}${p.inputUid ?? ''}`).join() === [...parts].sort((a, b) => a.unit.localeCompare(b.unit)).map((p) => `${p.unit}${p.count}${p.inputUid ?? ''}`).join(), { parts, read: read.parts });
    edits++;
  }

  // Saved, then shown again: what was open is still open.
  const saved = open(templateDocumentSchema.parse(documentOf(current)), current);
  check('after a save every step, key date, role and lead time is still the same one on screen', isDeepStrictEqual(saved.items.map((t) => t.uid), current.items.map((t) => t.uid))
    && isDeepStrictEqual(saved.keyDates.map((k) => k.uid), current.keyDates.map((k) => k.uid)) && isDeepStrictEqual(saved.inputs.map((k) => k.uid), current.inputs.map((k) => k.uid)));
}

// ── Fixed cases ──────────────────────────────────────────────────────────
const start = open(templateDocumentSchema.parse({ name: 'Craft fair', items: [
  { key: 't1', title: 'Book the hall', due_in_days: 3 },
  { key: 't2', title: 'Print the posters', due_in_days: 10, start_in_days: 5 },
] }));
const [hall, posters] = start.items;
const names = { source: (from: string) => (from.startsWith('date:') ? 'Start date' : start.items.find((t) => t.key === from.slice(5))!.title), input: () => 'Printer' };

// A step that needs nothing more than days from a key date is saved as it always was.
const later = documentOf(withDue(start, hall, { parts: [{ unit: 'calendar_days', count: 4 }] }));
check('days from a key date stay plain days', later.items[0].due_in_days === 4 && !later.items[0].date_rule, later.items[0]);
const chained = withDue(start, posters, { from: stepSource('t1'), parts: [{ unit: 'weeks', count: 1 }] });
const chainedDoc = documentOf(chained);
check('counted from another step it becomes a rule, and keeps about how long it takes', isDeepStrictEqual(plain(chainedDoc.items[1].date_rule), { from: 't1', weeks: 1, work_days: 5 }) && chainedDoc.items[1].start_in_days === undefined && templateIssues(chainedDoc).length === 0, chainedDoc.items[1]);
check('and back to days from a key date it is plain again', documentOf(withDue(chained, chained.items[1], { from: dateSource(start.keyDates[0].uid), parts: [{ unit: 'calendar_days', count: 10 }], workDays: null })).items[1].due_in_days === 10);
const none = documentOf(withDue(start, posters, { from: null }));
check('no due date keeps the start', none.items[1].due_in_days === null && none.items[1].start_in_days === 5, none.items[1]);

// Words.
const say = (due: Partial<Due>) => dueText({ from: stepSource('t1'), parts: [], calendar: false, limits: [], workDays: null, startInDays: null, ...due }, names);
const words: [string, string][] = [
  [say({ from: null }), 'No due date'],
  [say({}), 'Same day as Book the hall'],
  [say({ parts: [{ unit: 'weeks', count: 1 }] }), '1 week after Book the hall'],
  [say({ parts: [{ unit: 'weeks', count: 2.5 }, { unit: 'days', count: 3 }] }), '2.5 weeks and 3 working days after Book the hall'],
  [say({ parts: [{ unit: 'weeks', count: -2 }, { unit: 'days', count: 1 }] }), '2 weeks less 1 working day before Book the hall'],
  [say({ parts: [{ unit: 'input', count: -1, inputUid: 'p' }] }), 'Printer lead time before Book the hall'],
  [say({ parts: [{ unit: 'days', count: 2 }], limits: [{ from: dateSource('d') }, { from: stepSource('t2'), weeks: 1 }] }), '2 working days after Book the hall, not before Start date or 1 week after Print the posters'],
];
for (const [got, expected] of words) check(`reads "${expected}"`, got === expected, got);
check('which way it goes is read from its first amount', directionOf([]) === 'on' && directionOf([{ unit: 'weeks', count: -1 }, { unit: 'days', count: 3 }]) === 'before');

// Amounts that cannot be added together are not offered.
const weeksLead = { uid: 'w', unit: 'weeks' as const }; const daysLead = { uid: 'd', unit: 'days' as const };
check('calendar days are not offered beside weeks', !unitsLeft([{ unit: 'weeks', count: 1 }], null, []).includes('calendar_days'));
check('calendar days are not offered beside a lead time in weeks, and are beside one in days', !unitsLeft([{ unit: 'input', count: 1, inputUid: 'w' }], null, [weeksLead, daysLead]).includes('calendar_days')
  && unitsLeft([{ unit: 'input', count: 1, inputUid: 'd' }], null, [weeksLead, daysLead]).includes('calendar_days'));
check('only a lead time in days is offered beside calendar days', isDeepStrictEqual(inputsFor([{ unit: 'calendar_days', count: 1 }], [weeksLead, daysLead]), [daysLead]));
check('a lead time counted in calendar days says so', isDeepStrictEqual(lagOf('step:t1', [{ unit: 'input', count: 1, inputUid: 'd' }], true), { from: 'step:t1', input: { uid: 'd', sign: 1 }, calendar_days: 0 }) && partsOf({ calendar_days: 0, input: { uid: 'd', sign: 1 } }).length === 1);

// A step that counted calendar days, then took a lead time; then the lead time became one in weeks.
const everyDay: Draft = { ...start, inputs: [{ uid: 'p', key: 'printing', label: 'Printing', unit: 'days', saved: true }] };
const counted = withDue(everyDay, everyDay.items[1], { from: stepSource('t1'), parts: [{ unit: 'input', count: 1, inputUid: 'p' }], calendar: true, limits: [lagOf(stepSource('t1'), [{ unit: 'input', count: 1, inputUid: 'p' }], true)] });
const inWeeks = documentOf({ ...counted, inputs: counted.inputs.map((input) => ({ ...input, unit: 'weeks' as const })) });
check('a lead time in days can count weekends too', documentOf(counted).items[1].date_rule?.calendar_days === 0 && templateIssues(documentOf(counted)).length === 0);
check('a lead time in weeks never does, whichever way it became one', inWeeks.items[1].date_rule?.calendar_days === undefined && templateIssues(inWeeks).length === 0, templateIssues(inWeeks));

// New names never clash or strand a step.
const clash: Draft = { ...start, keyDates: [...start.keyDates, { uid: 'new', key: '', label: 'T1', main: false, saved: false }] };
const clashed = withDue(clash, clash.items[1], { from: dateSource('new'), parts: [{ unit: 'weeks', count: -1 }] });
const clashDoc = documentOf(clashed);
check('a key date named like a step gets another key', clashDoc.key_dates[1].key !== 't1' && clashDoc.items[1].date_rule?.from === clashDoc.key_dates[1].key && templateIssues(clashDoc).length === 0, clashDoc.key_dates);
const renamed = documentOf({ ...clashed, keyDates: clashed.keyDates.map((k) => (k.uid === 'new' ? { ...k, label: 'Opening day' } : k)) });
check('renaming a new key date takes its steps along', renamed.key_dates[1].key === 'opening_day' && renamed.items[1].date_rule?.from === 'opening_day');
const lead: Draft = { ...start, inputs: [{ uid: 'l', key: '', label: 'Printer', unit: 'weeks', saved: false }] };
const leadDoc = documentOf(withDue(lead, lead.items[1], { from: stepSource('t1'), parts: [{ unit: 'input', count: 1, inputUid: 'l' }] }));
check('a new lead time can be used before it is saved', leadDoc.inputs[0].key === 'printer' && leadDoc.items[1].date_rule?.input?.key === 'printer' && templateIssues(leadDoc).length === 0, leadDoc.inputs);
const unlabelled = insertStep({ ...start, keyDates: [...start.keyDates, { uid: 'x', key: 't3', label: 'T3', main: false, saved: true }] }, null);
check('a new step takes no key date\'s key', !['t1', 't2', 't3'].includes(unlabelled.draft.items.at(-1)!.key));

// What a step may count from.
const grown = insertStep(chained, null).draft;
const three = withDue(grown, grown.items[2], { from: stepSource('t2'), parts: [] });
check('a step is never offered one that counts from it', three.items[2].key === 't3' && isDeepStrictEqual([...countsFrom(three, 't1')].sort(), ['t1', 't2', 't3']) && isDeepStrictEqual([...countsFrom(three, 't3')], ['t3']));
check('the step before is suggested when it has a date, else the main key date', suggestedSource(three, 1) === 'step:t1' && suggestedSource(three, 0) === dateSource(start.keyDates[0].uid)
  && suggestedSource(withDue(start, hall, { from: null }), 1) === dateSource(start.keyDates[0].uid));
check('moving past either end changes nothing', isDeepStrictEqual(moved([1, 2, 3], 0, -1), [1, 2, 3]) && isDeepStrictEqual(moved([1, 2, 3], 2, 3), [1, 2, 3]) && isDeepStrictEqual(moved([1, 2, 3], 0, 2), [2, 3, 1]));
const blank = draftOf(null, null);
check('a new template opens with one empty step', blank.items.length === 1 && blank.items[0].key === 't1' && blank.keyDates[0].key === 'start');

// ── Saving as it is edited ──────────────────────────────────────────────
for (let n = 0; n < 400; n++) {
  const saved = open(makeTemplate());
  const steps = savedSteps(saved);
  const before = JSON.stringify(documentOf(saved));
  check('an untouched template has nothing to save', JSON.stringify(documentOf(readyToSave(saved, steps).draft)) === before);
  // Rows nobody has named yet, anywhere.
  let draft = saved;
  for (let i = int(1, 3); i; i--) draft = insertStep(draft, chance(0.7) ? pick(draft.items).uid : null).draft;
  draft = { ...draft, items: draft.items.map((task) => (chance(0.4) ? { ...task, subtasks: [...task.subtasks.slice(0, 1), blankSub(), ...task.subtasks.slice(1)] } : task)),
    roles: [...draft.roles, { uid: 'r', key: '', label: ' ', required: true, owner: false, default_member_id: null, saved: false }],
    inputs: [{ uid: 'i', key: '', label: '', unit: 'weeks' as const, saved: false }, ...draft.inputs], keyDates: [...draft.keyDates, { uid: 'd', key: '', label: '', main: false, saved: false }] };
  const { draft: ready, at } = readyToSave(draft, steps);
  check('rows without a name yet never hold up a save', JSON.stringify(documentOf(ready)) === before, { ready: documentOf(ready), before });
  const places = ready.items.every((task, i) => at(`items[${i}].title`) === `items[${draft.items.findIndex((x) => x.uid === task.uid)}].title`
    && task.subtasks.every((subtask, j) => { const step = draft.items.findIndex((x) => x.uid === task.uid); return at(`items[${i}].subtasks[${j}].title`) === `items[${step}].subtasks[${draft.items[step].subtasks.findIndex((x) => x.uid === subtask.uid)}].title`; }))
    && ready.inputs.every((input, i) => at(`inputs[${i}].label`) === `inputs[${draft.inputs.findIndex((x) => x.uid === input.uid)}].label`);
  check('a problem is said at its own row, whatever was left out above it', places && at('name') === 'name' && at('items') === 'items');
  // Named while the save before it was on its way: the words stay, and so do the keys.
  const typed: Draft = { ...draft, roles: draft.roles.map((role) => (role.uid === 'r' ? { ...role, label: 'Cook' } : role)), items: draft.items.map((task) => ({ ...task, title: task.title || 'Typed ', subtasks: task.subtasks.map((s) => ({ ...s, title: s.title || 'Sub ' })) })) };
  const sent = readyToSave(typed, steps).draft;
  const answer = documentOf(sent).items.map((task, i) => ({ ...task, subtasks: (task.subtasks ?? []).map((s, j) => ({ ...s, key: s.key ?? `new.${i}.${j}` })) })) as TemplateTask[];
  const later: Draft = { ...typed, name: 'Changed since', roles: typed.roles.map((role) => (role.uid === 'r' ? { ...role, label: 'Head cook' } : role)) };
  const landed = afterSave(later, sent, answer);
  check('a save changes no words, and new edits stay', landed.name === 'Changed since' && landed.items.every((task, i) => task.title === later.items[i].title && task.subtasks.every((s, j) => s.title === later.items[i].subtasks[j].title)));
  const role = landed.roles.find((x) => x.uid === 'r')!;
  check('what was saved keeps the key it was saved under, renamed or not', role.saved && role.key === 'cook' && role.label === 'Head cook' && landed.items.every((task) => task.subtasks.every((s) => !!s.key)), role);
  const settled = afterSave(sent, sent, answer);
  check('nothing is left to save after a save', JSON.stringify(documentOf(readyToSave(settled, savedSteps(settled)).draft)) === JSON.stringify(documentOf(settled)));
}
{
  const saved = open({ name: 'A', description: '', project_id: null, guidance: '', key_dates: [{ key: 'start', label: 'Start' }], roles: [], inputs: [], day_off: null, fields: [], items: [{ key: 'a', title: 'One' }, { key: 'b', title: 'Two' }] } as unknown as TemplateDocument);
  const steps = savedSteps(saved);
  const sentOf = (draft: Draft) => documentOf(readyToSave(draft, steps).draft);
  check('a saved step whose name was cleared is not dropped: it is said', sentOf(patchStep(saved, saved.items[0].uid, { title: '' })).items.length === 2);
  const added = insertStep(saved, null);
  check('a new step with only a description is not dropped', sentOf(patchStep(added.draft, added.uid, { description: 'Bring the keys' })).items.length === 3);
  const waited = { ...added.draft, items: added.draft.items.map((task, i) => (i ? task : { ...task, depends_on: [added.draft.items[2].key] })) };
  check('nor one another step waits on', sentOf(waited).items.length === 3);
  const roled = patchStep({ ...saved, roles: [{ uid: 'r', key: '', label: '', required: false, owner: false, default_member_id: null, saved: false }] }, saved.items[0].uid, { roleUid: 'r' });
  check('nor a role a step uses', sentOf(roled).roles.length === 1 && !templateDocumentSchema.safeParse(sentOf(roled)).success);
}

// The demo keeps edits for the visit, and started work keeps the version it started with.
{
  const first = demoTemplates()[0];
  const as = (name: string) => saveDemoTemplate(first.id, { ...documentOf(draftOf(demoTemplateNow(first.id)!, null)), name });
  const [one, two] = [as('Once'), as('Twice')];
  check('demo: a save is the newest version everywhere', demoTemplateNow(first.id)?.name === 'Twice' && demoTemplates()[0].name === 'Twice' && two.version === first.version + 2);
  check('demo: started work has the version it started with', demoTemplateAt(first.id, one.version)?.name === 'Once');
  check('demo: what the demo came with had the template it came with', demoTemplateAt(first.id)?.name === first.name && demoTemplateAt(first.id, first.version)?.name === first.name);
}

if (failures.length) {
  console.error(`template-editor: ${passed} passed, some failed\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`template-editor: ${passed} checks passed (${wanted} templates, ${edits} date edits, ${((Date.now() - began) / 1000).toFixed(1)} s)`);
