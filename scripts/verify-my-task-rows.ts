import assert from 'node:assert/strict';
import type { AccessContext } from '@/lib/access-control';
import { myTaskRows, subtaskRights } from '@/lib/my-task-rows';

const parent = { id: 'parent', assignee_ids: ['else'], status: 'done', due_date: '2027-01-05' };
const child = { id: 'child', assignee_ids: ['me'], parent_task_id: parent.id, status: 'todo', due_date: '2026-12-18' };
const sibling = { ...child, id: 'sibling', due_date: '2026-12-15' };
const active = { ...parent, assignee_ids: ['me'], status: 'in_progress' };
const entry = (task: typeof parent) => ({ task, flag: task.status });
const rows = myTaskRows([], [], [], [entry(sibling), entry(child)]);
assert.deepEqual(rows.assigned.map(({ task }) => [task.id, task.due_date]), [
  ['sibling', '2026-12-15'], ['child', '2026-12-18'],
]);
const bands = myTaskRows(['hub'], [entry(child), entry(child)], [entry(active)], [
  entry(child), entry(sibling), entry({ ...child, id: 'hub' }),
]);
assert.deepEqual(bands.needs.map(row => row.task.id), ['child']);
assert.deepEqual(bands.inProgress.map(row => row.task.id), ['parent']);
assert.deepEqual(bands.assigned.map(row => row.task.id), ['sibling']);

const access: AccessContext = {
  member_id: 'me', role: 'member', status: 'active', project_ids: [], api_permissions: [],
  app_permissions: ['tasks.manage_assigned'],
};
assert.deepEqual(subtaskRights(access, 'me', child, parent), { edit: true, assign: false, trash: false });
assert.deepEqual(subtaskRights(access, 'me', parent, active), { edit: true, assign: false, trash: true });
assert.deepEqual(subtaskRights({ ...access, app_permissions: ['tasks.manage_all'] }, 'me', child, parent),
  { edit: true, assign: true, trash: true });
assert.deepEqual(subtaskRights({ ...access, status: 'suspended' }, 'me', child, active),
  { edit: false, assign: false, trash: false });
console.log('My Tasks rows, band priority and subtask permissions passed');
