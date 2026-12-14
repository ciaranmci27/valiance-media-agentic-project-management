import { projectSetupSteps } from '../src/lib/agents-ui';
import assert from 'node:assert/strict';
import { projectProgress, taskDueWindow, taskIsOverdue } from '../src/lib/project-metrics';
import { daysBetween } from '../src/lib/schedules';

const tasks = [
  { status: 'done', due_date: '2026-03-07' },
  { status: 'backlog', due_date: '2026-03-08' },
  { status: 'todo', due_date: null },
  { status: 'done', parent_task_id: 'a', due_date: '2026-03-09' },
  { status: 'backlog', parent_task_id: 'a', due_date: '2026-03-09' },
  { status: 'todo', parent_task_id: 'a', due_date: '2026-03-15' },
  { status: 'in_review', parent_task_id: 'a', due_date: '2026-03-16' },
];
assert.deepEqual(projectProgress(tasks), { total: 3, done: 1, pct: 33 });
assert.deepEqual(projectProgress([]), { total: 0, done: 0, pct: 0 });
assert.deepEqual(taskDueWindow(tasks, '2026-03-09'), { overdue: [tasks[1]], upcoming: [tasks[4], tasks[5]] });
assert.equal(taskIsOverdue(tasks[1], '2026-03-08'), false);
assert.equal(taskIsOverdue(tasks[1], '2026-03-09'), true);
assert.equal(daysBetween('2026-03-08', '2026-03-09'), 1);
assert.equal(daysBetween('2026-11-01', '2026-11-02'), 1);

const setupKeys = (brief: boolean, agents: boolean, people: boolean) =>
  projectSetupSteps({ brief, agents, people }).map(step => step.key);
assert.deepEqual(setupKeys(false, false, true), ['basics', 'people', 'done']);
assert.deepEqual(setupKeys(true, false, false), ['basics', 'brief', 'done']);
assert.deepEqual(setupKeys(false, true, true), ['basics', 'agents', 'people', 'done']);
assert.deepEqual(setupKeys(false, false, false), ['basics', 'done']);
assert.deepEqual(setupKeys(true, true, true), ['basics', 'brief', 'agents', 'people', 'done']);
console.log('Project progress, calendar due dates and setup steps passed');
