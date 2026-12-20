import assert from 'node:assert/strict';
import { dashboardCompletions, dashboardWeek } from '@/app/(protected)/dashboard/completions';

const today = '2026-12-20';
const week = dashboardWeek(today, 'UTC');
assert.equal(dashboardCompletions(null, week), null, 'Failed loads must not show a zero or chart');
const done = { status: 'done', completed_at: '2026-12-13T23:59:59Z', updated_at: '2026-12-20T12:00:00Z' } as const;
const older = Array.from({ length: 12 }, () => done);
const quiet = dashboardCompletions(older, week);
assert.ok(quiet);
assert.equal(quiet.total, 12);
assert.equal(quiet.context, '0 in the last 7 days');
assert.deepEqual(quiet.daily, [0, 0, 0, 0, 0, 0, 0]);
const active = dashboardCompletions([
  ...older, { ...done, status: 'in_progress' },
  { ...done, completed_at: '2026-12-14T00:00:00Z' },
  { ...done, completed_at: null },
], week);
assert.ok(active);
assert.equal(active.total, 14);
assert.equal(active.context, '2 in the last 7 days');
assert.deepEqual(active.daily, [1, 0, 0, 0, 0, 0, 1]);
assert.equal(dashboardCompletions([done], dashboardWeek(today, 'Europe/Paris'))?.recent, 1);
console.log('Dashboard completion counts passed');
