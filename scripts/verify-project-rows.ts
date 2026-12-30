import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TabToolbar } from '../src/components/projects/TabLayout';
import { SaveBar } from '../src/components/ui/SaveBar';
import { TextInput } from '../src/components/ui/inputs/TextInput';
import { projectRows, selectionFor, saveSelected } from '../src/lib/project-rows';
import type { Task } from '../src/lib/types';

// Consequential updates stay explicit and scroll with the form.
const projectActions = (dirty: boolean) => renderToStaticMarkup(createElement(SaveBar, {
  dirty, form: 'project', saveLabel: 'Update project', onDiscard: () => {},
}));
assert.equal(projectActions(false), '');
assert.match(projectActions(true), /Update project/);
assert.doesNotMatch(projectActions(true), /\b(sticky|fixed)\b/);

const searchToolbar = (value: string) => renderToStaticMarkup(createElement(TabToolbar, {
  search: { value, placeholder: 'Search tasks', onChange: () => {} },
}));
assert.match(searchToolbar(''), /type="search"/);
assert.doesNotMatch(searchToolbar(''), /aria-label="Clear search"/);
assert.equal(searchToolbar('Launch').match(/aria-label="Clear search"/g)?.length, 1);
for (const props of [{ readOnly: true }, { disabled: true }, { clearable: false }]) {
  assert.doesNotMatch(renderToStaticMarkup(createElement(TextInput, {
    type: 'search', value: 'Launch', onChange: () => {}, ...props,
  })), /aria-label="Clear search"/);
}

const row = (id: string, patch: Partial<Task> = {}) => ({ id, status: 'todo', parent_task_id: null, ...patch } as Task);
const parent = row('launch', { status: 'done', initiative_id: 'spring', due_date: '2026-03-01' });
const child = row('review', { parent_task_id: 'launch', due_date: '2026-02-10' });
const hidden = row('hidden', { status: 'backlog' });
const tasks = [parent, child, hidden, row('active'), row('read-only')];
// An unresolved section map must never turn assigned tasks into bulk targets for No section.
for (const loading of [true, false]) {
  const read = { loading, failed: !loading };
  for (const initiativeIds of [['spring'], ['__no_initiative__']]) {
    const pending = projectRows(tasks, () => true, { ...read, sectioned: false, initiativeIds });
    assert.deepEqual(selectionFor(pending, () => true, () => true), []);
    assert.deepEqual(pending.calendar, []);
    assert.equal(pending.sectionState, loading ? 'loading' : 'failed');
  }
  assert.deepEqual(projectRows(tasks, null, { ...read, sectioned: true, initiativeIds: [] }).parents, []);
  assert.deepEqual(projectRows(tasks, null, { ...read, sectioned: false, initiativeIds: [] }).calendar, tasks);
}
const retry = projectRows(tasks, (_, p) => p.initiative_id === 'spring', {
  sectioned: false, initiativeIds: ['spring'], loading: false, failed: false,
});
assert.equal(retry.sectionState, 'ready');
assert.deepEqual(selectionFor(retry, () => true, () => true), ['launch']);

const match = projectRows(tasks, (t, p) => t.id === 'review' && p.initiative_id === 'spring');
assert.deepEqual(match.calendar, [child]);
assert.deepEqual(match.children.get('launch'), [child]);
assert.deepEqual(match.parents, [parent]);
const editable = (t: Task) => t.id !== 'read-only';
assert.deepEqual(selectionFor(match, editable, () => true), []);
const all = projectRows(tasks, null);
assert.deepEqual(all.calendar, tasks);
assert.deepEqual(selectionFor(all, editable, t => t.status === 'todo'), ['active']);
assert.deepEqual(selectionFor(all, editable, () => false), []);
assert.deepEqual(selectionFor(all, editable, () => true), ['launch', 'hidden', 'active']);
assert.deepEqual(projectRows([child], null).calendar, []);
assert.deepEqual(projectRows(tasks, t => t.id !== 'active').children.get('launch'), [child]);
async function verify() {
  let current = 0;
  const saved = await saveSelected(['a', 'b', 'c', 'd', 'e'], async id => {
    current++;
    assert.ok(current <= 3);
    await Promise.resolve();
    current--;
    if (id === 'b') throw Error('offline');
    return id !== 'c';
  });
  assert.deepEqual(saved, { saved: ['a', 'd', 'e'], failed: ['b', 'c'] });
  console.log('Project row, visibility and bulk write checks passed');
}
void verify();

import { sectionGroups, sectionKey, visibleInSection } from '../src/lib/project-rows';
const names = new Map([['spring', 'Spring'], ['empty', 'Empty']]);
const orphan = row('lost', { initiative_id: 'removed' });
const groups = sectionGroups([parent, orphan], names);
assert.deepEqual(groups.map(g => [g.label, g.tasks.length]), [['Spring', 1], ['Empty', 0], ['No section', 1]]);
assert.equal(sectionKey(orphan, names), 'none');
assert.equal(visibleInSection(parent, names, new Set(['spring'])), false);
assert.equal(visibleInSection(parent, names, new Set(['completed'])), false);
assert.equal(visibleInSection(orphan, names, new Set(['completed'])), true);

import { calendarRows, calendarMonth, otherMonthMatches, revealTaskMatches } from '../src/lib/project-rows';
const mine = { assigneeIds: ['me'], search: '', priority: [], tags: [], status: [] };
assert.equal(revealTaskMatches(mine, 'me'), false);
assert.equal(revealTaskMatches({ ...mine, assigneeIds: [] }, 'me'), false);
assert.equal(revealTaskMatches({ ...mine, status: ['done'] }, 'me'), true);
assert.equal(revealTaskMatches({ ...mine, search: 'review' }, 'me'), true);
assert.equal(revealTaskMatches({ ...mine, assigneeIds: ['other'] }, 'me'), true);
const undated = row('undated', { parent_task_id: 'launch' });
const plain = row('top');
const agenda = [hidden, parent, child, undated, plain];
assert.deepEqual(calendarRows(agenda, false), [parent, child, plain]);
assert.deepEqual(calendarRows(agenda, true), agenda);
const starting = row('start-only', { parent_task_id: 'launch', start_date: '2026-02-01' });
const crossing = row('crossing', { start_date: '2026-02-27', due_date: '2026-03-02' });
const sameDay = row('same', { start_date: '2026-02-09', due_date: '2026-02-09' });
const span = row('span', { start_date: '2026-02-03', due_date: '2026-02-06' });
assert.deepEqual(calendarRows([starting, undated], false), [starting]);
import { TaskDates } from '../src/components/tasks/TaskDates';
const renderedDates = (task: Task) => renderToStaticMarkup(createElement(TaskDates, { task }));
assert.match(renderedDates(starting), /Start /);
assert.doesNotMatch(renderedDates(starting), /Overdue|Due /);
assert.match(renderedDates(span), /Start .*Due /);
assert.equal(renderedDates(sameDay).match(/<time/g)?.length, 1);
assert.equal(renderedDates(undated), '');
const feb = calendarMonth([starting, crossing, sameDay, span, undated], 2026, 1);
assert.equal(feb.count, 4);
assert.deepEqual(Object.values(feb.days).flat().map(({ task, kind }) => [task.id, kind]), [
  ['start-only', 'Start'], ['span', 'Start'], ['span', 'Due'], ['same', 'Start and due'], ['crossing', 'Start'],
]);
assert.equal(calendarMonth([crossing], 2026, 2).days[2][0].kind, 'Due');
assert.deepEqual(otherMonthMatches([crossing, starting, span], 2026, 1), { count: 0, nearest: null });
assert.deepEqual(otherMonthMatches([crossing, starting, span], 2026, 0), { count: 3, nearest: '2026-02-01' });
const jump = [row('far', { due_date: '2027-04-03' }), parent, child, undated, row('inside', { due_date: '2026-02-05' })];
assert.deepEqual(otherMonthMatches(jump, 2026, 1), { count: 2, nearest: '2026-03-01' });
assert.deepEqual(otherMonthMatches(jump, 2026, 3), { count: 4, nearest: '2026-03-01' });

const layoutToolbar = renderToStaticMarkup(createElement(TabToolbar, {
  view: 'Board', extra: 'List by section', actions: 'Filter tasks',
  search: { value: '', placeholder: 'Search tasks', onChange: () => {} },
  primary: 'Add task',
}));
const controls = ['Search tasks', 'Board', 'List by section', 'Filter tasks', 'Add task'].map(text => layoutToolbar.indexOf(text));
assert.ok(controls.every((offset, index) => offset >= 0 && (!index || offset > controls[index - 1])));

import { deliveryChanges, deliveryRows, deliveryValues, placeInProject, projectPeople } from '../src/components/projects/project-delivery';
const work = [
  row('review-me', { project_id: 'p', status: 'in_review', reviewer_id: 'me', due_date: '2026-04-01', blocked_by_ids: ['waiting'] }),
  row('waiting', { project_id: 'p', due_date: '2026-04-02' }),
  row('closed', { project_id: 'p', status: 'done', due_date: '2026-01-01', blocked_by_ids: ['waiting'] }),
  row('other-project', { project_id: 'q', status: 'in_review', reviewer_id: 'me' }),
  row('child', { project_id: 'p', parent_task_id: 'waiting', status: 'in_review', reviewer_id: 'other' }),
  row('unblocked', { project_id: 'p', blocked_by_ids: ['closed'] }),
];
const delivery = deliveryRows(work, 'p', 'me', '2026-04-02');
assert.deepEqual(delivery.map(r => [r.task.id, r.overdue, r.blocked, r.mine]), [
  ['review-me', true, true, true], ['child', false, false, false],
]);
assert.equal(deliveryRows(work, 'p', 'other', '2026-04-02')[0].task.id, 'child');
assert.deepEqual(projectPeople([
  { id: 'me', name: 'Sam' }, { id: 'other', name: 'Pat', status: 'suspended' },
  { id: 'visitor', name: 'Guest', role: 'guest' }, { id: 'hidden', name: 'Tara' }, { id: 'bot', name: 'Bot', role: 'agent' },
], { member_ids: ['me', 'other', 'visitor', 'bot'] }).map(m => m.id), ['me']);
const original = deliveryValues({ project_brief: 'Launch', delivery_health: null, health_note: '', lead_id: null });
assert.deepEqual(deliveryChanges(original, { ...original, lead_id: 'me' }), { lead_id: 'me' });
assert.deepEqual(deliveryChanges(original, { ...original, project_brief: '  Launch  ' }), {});
assert.deepEqual(deliveryChanges(original, { ...original, health_note: '  Shipping Friday ' }), { health_note: 'Shipping Friday' });
// Steps by the same name in sections made from one template: each says its section, then the task it is under.
const named = new Map([['north', 'North clinic']]);
const parents = [{ id: 'p', title: 'Welcome page' }];
assert.equal(placeInProject({ initiative_id: 'north', parent_task_id: null }, named, parents), 'North clinic');
assert.equal(placeInProject({ initiative_id: 'north', parent_task_id: 'p' }, named, parents), 'North clinic · Welcome page');
assert.equal(placeInProject({ initiative_id: null, parent_task_id: 'p' }, named, parents), 'Welcome page');
assert.equal(placeInProject({ initiative_id: null, parent_task_id: null }, named, parents), '', 'A task in no section has no label');
assert.equal(placeInProject({ initiative_id: 'in-trash', parent_task_id: 'hidden' }, named, parents), '');

import { byDueDate, doneFolded, doneToggledKey, finishedAway, isFoldMemory, sectionFacts, sectionFolded } from '../src/lib/project-rows';

{
  const work = (id: string, over: Partial<Task> = {}): Task => ({
    id, title: id, project_id: 'p', status: 'todo', created_at: '2026-01-0' + ((id.length % 9) + 1), assignee_ids: [], tags: [], initiative_id: 'spring', ...over,
  } as unknown as Task);
  // Inside a section, what is due first comes first. A start date stands in for a missing deadline. Undated work comes last.
  const sorted = [work('none'), work('late', { due_date: '2026-03-09' }), work('soon', { due_date: '2026-03-01T00:00:00Z' }), work('starts', { start_date: '2026-03-04' })].sort(byDueDate);
  assert.deepEqual(sorted.map(t => t.id), ['soon', 'starts', 'late', 'none']);

  const spring = new Map([['spring', 'Spring'], ['autumn', 'Autumn'], ['empty', 'Empty']]);
  const facts = sectionFacts([
    work('a', { status: 'done', due_date: '2026-01-01' }), work('b', { due_date: '2026-03-02' }), work('c', { due_date: '2026-02-02' }),
    work('shelved', { status: 'backlog', due_date: '2026-01-02' }), work('child', { parent_task_id: 'b', due_date: '2026-01-03' }),
    work('d', { initiative_id: 'autumn', status: 'done', template_run_id: 'run' }), work('trashed', { initiative_id: 'gone' }),
  ], spring);
  const row = (id: string) => { const { next, ...rest } = facts.get(id)!; return { ...rest, next: next?.id ?? null }; };
  assert.deepEqual(row('spring'), { done: 1, total: 4, next: 'c', fromTemplate: false });
  assert.deepEqual(row('autumn'), { done: 1, total: 1, next: null, fromTemplate: true });
  assert.deepEqual(row('empty'), { done: 0, total: 0, next: null, fromTemplate: false });

  // Template work starts folded, a section made by hand open, a finished one folded. A person's own choice then holds.
  assert.equal(sectionFolded('spring', facts.get('spring'), false, {}), false);
  assert.equal(sectionFolded('autumn', facts.get('autumn'), false, {}), true);
  assert.equal(sectionFolded('autumn', facts.get('autumn'), false, { autumn: false }), false);
  assert.equal(sectionFolded('spring', facts.get('spring'), true, {}), true);
  assert.equal(sectionFolded('spring', facts.get('spring'), false, { spring: true }), true);
  assert.equal(isFoldMemory({ spring: true }), true);
  assert.equal(isFoldMemory(['spring']) || isFoldMemory({ spring: 'yes' }) || isFoldMemory(null), false);

  // A finished section steps aside only once nothing is left in it.
  assert.equal(finishedAway('done', facts.get('autumn')), true);
  assert.equal(finishedAway('done', facts.get('spring')), false);
  assert.equal(finishedAway('active', facts.get('autumn')), false);

  // One section's finished tasks open or fold on their own, whichever way the rest are.
  assert.equal(doneFolded('spring', new Set(['completed'])), true);
  assert.equal(doneFolded('spring', new Set(['completed', doneToggledKey('spring')])), false);
  assert.equal(doneFolded('autumn', new Set(['completed', doneToggledKey('spring')])), true);
  assert.equal(doneFolded('spring', new Set([doneToggledKey('spring')])), true);
  console.log('Section order, facts, folding and memory passed');
}
