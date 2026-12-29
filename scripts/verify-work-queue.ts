import assert from 'node:assert/strict';
import type { AccessContext } from '@/lib/access-control';
import { taskPlace } from '@/lib/project-sections';
import { workRows, matchingWork, type WorkTask } from '@/lib/work-queue';

const viewer: AccessContext = {
  member_id: 'me', role: 'member', status: 'active', project_ids: ['a', 'b'],
  app_permissions: ['projects.read', 'tasks.read'], api_permissions: [],
};
const projects = ['a', 'b', 'private'].map(id => ({ id, name: id, status: 'active' as const }));
const item = (id: string, patch: Partial<WorkTask> = {}): WorkTask => ({
  id, title: id, project_id: 'a', status: 'todo', priority: 'medium', assignee_ids: ['me'],
  due_date: null, blocked_by_ids: [], ...patch,
});
const tasks = [
  item('child', { parent_task_id: 'parent', due_date: '2026-12-13', blocked_by_ids: ['parent'], assignee_ids: [] }),
  item('parent', { due_date: '2026-12-15', blocked_by_ids: ['done'], start_date: '2026-12-14' }),
  item('done', { status: 'done', due_date: '2026-12-10' }),
  item('sibling', { project_id: 'b', due_date: '2026-12-14', delayed_since: '2026-12-13', blocked_by_ids: ['hidden'] }),
  item('hidden', { project_id: 'private' }),
  item('other', { project_id: 'b', start_date: '2026-12-21', parent_task_id: 'hidden' }),
];
const rows = workRows(viewer, projects, tasks, '2026-12-14');
assert.deepEqual(rows.map(row => row.task.id), ['child', 'sibling', 'parent', 'other']);
assert.deepEqual(rows[0].flags, ['overdue', 'blocked', 'unassigned']);
assert.equal(rows[0].parent, 'parent');
assert.deepEqual(rows[1].flags, ['delayed', 'due']);
assert.deepEqual(rows[2].flags, ['starting', 'due']);
assert.equal(rows[3].parent, undefined);
assert.deepEqual(rows[3].flags, []);
assert.deepEqual(matchingWork(rows, ['blocked', 'delayed'], '', '').map(row => row.task.id), ['child', 'sibling']);
assert.deepEqual(matchingWork(rows, [], 'a', 'parent').map(row => row.task.id), ['child', 'parent']);
assert.deepEqual(workRows({ ...viewer, app_permissions: ['projects.read', 'tasks.read_assigned'] }, projects, tasks, '2026-12-14'), []);
assert.deepEqual(workRows({ ...viewer, status: 'suspended' }, projects, tasks, '2026-12-14'), []);
assert.deepEqual(workRows({ ...viewer, role: 'guest' }, projects, tasks, '2026-12-14'), []);
// Two pieces of work made from one template: the section tells their steps apart, and finds them.
const steps = [item('one', { title: 'Pack boxes', initiative_id: 'harbor' }), item('two', { title: 'Pack boxes', initiative_id: 'mill' }), item('three', { title: 'Pack boxes', initiative_id: 'in-trash' })];
const placed = workRows(viewer, projects, steps, '2026-12-14', new Map([['harbor', 'Harbor launch'], ['mill', 'Mill launch']]));
assert.deepEqual(placed.map(row => [row.task.id, row.section]), [['one', 'Harbor launch'], ['three', undefined], ['two', 'Mill launch']]);
assert.deepEqual(matchingWork(placed, [], '', 'mill').map(row => row.task.id), ['two']);
assert.equal(taskPlace('Harbor launch', 'Acme'), 'Harbor launch · Acme');
assert.equal(taskPlace(undefined, 'Acme'), 'Acme');
console.log('Work queue checks passed');
