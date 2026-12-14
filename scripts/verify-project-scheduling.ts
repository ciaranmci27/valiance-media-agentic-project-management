import assert from 'node:assert/strict';
import { shiftTaskDates, defaultCalendar, previewSchedule, taskReadiness, type ScheduleTask, type ScheduleCalendar } from '../src/lib/project-scheduling';

const date = (day: number) => '2026-12-' + String(day).padStart(2, '0');
const task = (id: string, due: number | null, blockers: string[] = [], start?: number): ScheduleTask => ({
  id, title: id, due_date: due ? date(due) : null, start_date: start ? date(start) : null, status: 'todo', blocked_by_ids: blockers,
});
const design = task('design', 14);
const review = task('review', 18, ['design'], 17);
const launch = { ...task('launch', 18, ['review']), fixed_date: true, milestone: true };
const plan = [review, design];
const preview = (policy: ScheduleCalendar['policy'], day = 16, tasks = plan, calendar: Partial<ScheduleCalendar> = {}) =>
  previewSchedule(tasks, { id: 'design', start_date: null, due_date: date(day) }, { ...defaultCalendar, policy, ...calendar });
const dates = (result: ReturnType<typeof preview>) => result.moves.map(move => [move.id, move.start_date, move.due_date]);

assert.equal(defaultCalendar.policy, 'warn');
assert.deepEqual(dates(preview('warn')), [['design', null, date(16)]]);
assert.deepEqual(dates(preview('consume')), [['design', null, date(16)]]);
assert.deepEqual(dates(preview('preserve')), [['design', null, date(16)], ['review', date(21), date(22)]]);
assert.deepEqual(dates(preview('consume', 17))[1], ['review', date(18), date(21)]);
assert.deepEqual(dates(preview('consume', 16, [design, { ...review, buffer_days: 1 }]))[1], ['review', date(18), date(21)]);
assert.deepEqual(dates(preview('consume', 17, plan, { holidays: [date(21)] }))[1], ['review', date(18), date(22)]);
assert.deepEqual(dates(preview('preserve', 11)), [['design', null, date(11)]]);
assert.equal(preview('warn', 17).moves.length, 1);
assert.equal(preview('warn', 17).conflicts[0].id, 'review');
assert.equal(preview('preserve', 16, [...plan, launch]).conflicts[0].id, 'launch');
for (const hold of [{ fixed_date: true }, { status: 'done' }, { status: 'in_progress' }, { status: 'in_review' }] as const) {
  const result = preview('consume', 17, [design, { ...review, ...hold }]);
  assert.equal(result.moves.length, 1);
  assert.equal(result.conflicts[0].id, 'review');
  assert.match(result.conflicts[0].reason, /2026-12-21/);
}
assert.deepEqual(preview('consume', 17, [design, { ...review, blocked_by_ids: ['design', 'private'] }]).conflicts.map(c => c.id), ['review']);
assert.equal(preview('consume', 17, [design, task('missing', null, ['design'])]).conflicts.length, 1);
assert.deepEqual(dates(preview('consume', 17, [design, task('start', null, ['design'], 17)]))[1], ['start', date(18), null]);
assert.deepEqual(dates(preview('consume', 17, [design, task('deadline', 17, ['design'])]))[1], ['deadline', null, date(18)]);

const diamond = [task('end', 18, ['left', 'right']), task('left', 17, ['design']), design, task('right', 18, ['design'], 17)];
const snapshot = JSON.stringify(diamond);
const result = preview('consume', 17, diamond);
assert.deepEqual(dates(result).at(-1), ['end', null, date(22)]);
assert.equal(result.moves.filter(m => m.id === 'end').length, 1);
assert.equal(JSON.stringify(diamond), snapshot);
assert.equal(preview('consume', 17, [design, { ...review, blocked_by_ids: ['design', 'review'] }]).conflicts.length, 1);
assert.ok(preview('consume', 17, [...diamond.slice(0, 2), { ...design, blocked_by_ids: ['end'] }, diamond[3]]).conflicts.length);
assert.equal(preview('consume', 17, plan, { weekdays: [] }).moves.length, 0);
assert.equal(preview('consume', 17, plan, { holidays: ['2026-02-29'] }).moves.length, 0);
assert.equal(preview('consume', 17, [{ ...design, fixed_date: true }]).moves.length, 0);
assert.equal(preview('consume', 17, [{ ...design, status: 'done' }]).moves.length, 0);
assert.equal(previewSchedule(plan, { id: 'design', start_date: date(20), due_date: date(19) }, defaultCalendar).moves.length, 0);
const leap = previewSchedule([{ ...design, due_date: '2024-02-27' }, { ...review, start_date: '2024-02-28', due_date: '2024-02-29' }],
  { id: 'design', start_date: null, due_date: '2024-02-28' }, { ...defaultCalendar, policy: 'consume' });
assert.deepEqual(dates(leap)[1], ['review', '2024-02-29', '2024-03-01']);

const done = { ...design, status: 'done' } as const;
assert.equal(taskReadiness(review, [done], date(16)), 'waiting');
assert.equal(taskReadiness(review, [done], date(17)), 'ready');
assert.equal(taskReadiness(review, [design], date(17)), 'blocked');
assert.equal(taskReadiness(review, [], date(17)), 'unknown');
assert.equal(taskReadiness(done, [], date(17)), 'done');
assert.equal(taskReadiness(design, [], date(17)), 'ready');
console.log('Project scheduling policies, handoffs, calendar dates, holds, dependency chains and readiness passed');

assert.deepEqual(shiftTaskDates(review, date(18), defaultCalendar), { start_date: date(18), due_date: date(21) });
assert.deepEqual(shiftTaskDates(design, date(18), defaultCalendar), { start_date: null, due_date: date(18) });
assert.deepEqual(shiftTaskDates(task('start', null, [], 17), date(18), defaultCalendar), { start_date: date(18), due_date: null });
assert.equal(shiftTaskDates(review, '2200-12-31', defaultCalendar), null);
assert.equal(previewSchedule(plan, { id: 'design', start_date: null, due_date: '2201-01-01' }, defaultCalendar).moves.length, 0);

import { timelineSpan, timelineLanes } from '../src/components/projects/timeline-layout';

assert.deepEqual(timelineSpan(date(12), date(16), date(14), 7), { left: 0, width: 3, from: -2, to: 2 });
assert.equal(timelineSpan(date(21), null, date(14), 7), null);
assert.deepEqual(timelineSpan(null, date(14), date(14), 7), { left: 0, width: 1, from: 0, to: 0 });
assert.equal(timelineSpan(null, null, date(14), 7), null);
const lanes = timelineLanes([{ ...design, initiative_id: 'removed' }, { ...review, initiative_id: 'print' }, task('later', null)], [{ id: 'print', name: 'Print' }]);
assert.deepEqual(lanes.map(lane => [lane.name, lane.tasks.map(task => task.id)]), [
  ['Print', ['review']], ['No section', ['design']], ['Unscheduled', ['later']],
]);

import { timelineFocus } from '../src/components/projects/timeline-layout';
assert.equal(timelineFocus([task('future', 31), task('earlier', 1)], '2026-12-10'), '2026-12-01');
assert.equal(timelineFocus([{ ...task('span', 31), start_date: '2026-12-01' }], '2026-12-10'), '2026-12-10');
assert.equal(timelineFocus([task('undated', null)], '2026-12-10'), '2026-12-10');

import { readinessWarning, wouldBlockItself } from '../src/lib/project-scheduling';
assert.equal(wouldBlockItself('design', ['launch'], [...plan, launch]), true);
assert.equal(wouldBlockItself('review', ['design'], plan), false);
assert.equal(readinessWarning([review], 'done', [review], date(15)), 1);
assert.equal(readinessWarning([review], 'in_progress', plan, date(15)), 1);
assert.equal(readinessWarning([review], 'todo', plan, date(15)), 0);
assert.equal(readinessWarning([review], 'in_progress', [review, { ...design, status:'done' }], date(17)), 0);
