import assert from 'node:assert/strict';
import { scheduleExplanation, relatedTasks, scheduleNote, scheduleSummary } from '../src/components/tasks/task-schedule-details';

const task = { id: 'work', project_id: 'catalog', blocked_by_ids: ['brief', 'hidden'] };
const brief = { ...task, id: 'brief', blocked_by_ids: [] };
const print = { ...task, id: 'print', blocked_by_ids: ['work'] };
const other = { ...print, id: 'moved', project_id: 'external' };
const hidden = { ...brief, id: 'hidden', project_id: 'external' };
assert.deepEqual(relatedTasks(task, [brief, task, print, other, hidden]), {
  before: [brief], after: [print], unavailable: true,
});
assert.equal(scheduleNote('  Waiting on print.  '), 'Waiting on print.');
assert.equal(scheduleNote('  '), null);
assert.equal(scheduleNote('n'.repeat(1001)), null);
assert.equal(scheduleNote('n'.repeat(1000))?.length, 1000);
assert.match(scheduleSummary({ start_date: null, due_date: '2026-12-21' }), /^Due /);
assert.match(scheduleSummary({ start_date: '2026-12-21', due_date: null }), /^Starts /);
assert.equal(scheduleSummary({ start_date: null, due_date: null }), 'No dates');
const readable = scheduleExplanation('Start on 2026-12-21. Finish 2026-12-23.');
assert.doesNotMatch(readable, /2026-12-/);
assert.match(readable, /21/);
assert.match(readable, /23/);
assert.equal(scheduleExplanation('No dates'), 'No dates');
console.log('Task schedule links, single dates and delay notes passed');
