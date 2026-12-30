/**
 * Work already started from a template, through the real routes, tools and
 * database: npm run test:template-runs.
 *
 * Reading it, a dry run, a change with everything that follows it, finishing
 * a step where tasks are edited (late, early, corrected, reopened), skipping,
 * roles, a task added by hand, two people at once, undo, history, one notice
 * for each person, and who may do any of it.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { checker, day, LOGINS, reasonOf, templateWorld, type Answer, type Loose } from './lib/template-world';
import { taskUnreadFor } from '@/lib/task-unread';

const { check, finish } = checker('template-runs');
const base = '/api/workspace/task-templates';

async function main() {
  const w = await templateWorld();
  const { q, session, people: p, launches, other, count, stepsOf } = w;
  const create = await import('../src/app/api/workspace/task-templates/route');
  const use = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const oneTemplate = await import('../src/app/api/workspace/task-templates/[id]/route');
  const oneRun = await import('../src/app/api/workspace/task-templates/runs/[runId]/route');
  const change = await import('../src/app/api/workspace/task-templates/runs/[runId]/change/route');
  const changes = await import('../src/app/api/workspace/task-templates/runs/[runId]/changes/route');
  const undo = await import('../src/app/api/workspace/task-templates/runs/[runId]/changes/[changeId]/undo/route');
  const taskDelays = await import('../src/app/api/workspace/tasks/[id]/delays/route');
  const settle = await import('../src/app/api/workspace/task-templates/runs/[runId]/settle/route');
  const v1Run = await import('../src/app/api/v1/task-templates/runs/[runId]/route');
  const v1Change = await import('../src/app/api/v1/task-templates/runs/[runId]/change/route');
  const v1Task = await import('../src/app/api/v1/tasks/[id]/route');

  const read = (runId: string) => session(oneRun.GET, 'GET', `${base}/runs/${runId}`, { runId });
  // Moving others later needs a reason, refused without one (scripts/lib/date-reasons.ts proves that). Here someone always has one.
  const WHY = { details: 'Held up' };
  const say = async (call: (body: Loose) => Promise<Answer>, body: Loose) => {
    const answer = await call(body);
    return reasonOf(answer) === 'reason_required' ? call({ ...body, delay: WHY }) : answer;
  };
  const send = (runId: string, body: Loose) => say((sent) => session(change.POST, 'POST', `${base}/runs/${runId}/change`, { runId }, sent), body);
  const back = (runId: string, changeId: string) => session(undo.POST, 'POST', `${base}/runs/${runId}/changes/${changeId}/undo`, { runId, changeId });
  const history = async (runId: string) => (await session(changes.GET, 'GET', `${base}/runs/${runId}/changes?limit=100`, { runId }));
  const tell = (runId: string, taskId: string) => session(settle.POST, 'POST', `${base}/runs/${runId}/settle`, { runId }, { task_id: taskId });
  /** Why the date a task already has is late: what waited for that moves. */
  const explain = (taskId: string, due_date: string) => session(taskDelays.POST, 'POST', `/api/workspace/tasks/${taskId}/delays`, { id: taskId }, { ...WHY, due_date });
  const dates = async (runId: string) => Object.fromEntries(Object.entries(await stepsOf(runId)).map(([key, step]) => [key, step.due_date as string | null]));
  const said = (answer: Answer) => ({ status: answer.status, error: answer.body?.error, data: answer.body?.data });
  const told = (memberId: string) => q<Loose>("SELECT title, message, category FROM pm.team_member_notifications WHERE user_id = $1 AND entity_type = 'template_run' ORDER BY created_at", [memberId]);
  const quiet = () => q('DELETE FROM pm.team_member_notifications');

  await w.grant(p.nina, ['tasks.read', 'tasks.manage_assigned', 'tasks.create']);
  await w.grant(p.gus, ['tasks.read_assigned', 'tasks.manage_assigned']);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'tasks.read', 'app', 'deny')", [p.gus]);
  await q("INSERT INTO pm.webhook_endpoints (name, url, secret, events) VALUES ('Harness', 'https://hooks.example/pm', 'whsec_test', ARRAY['template.run_changed'])");

  // ══ A street party ═════════════════════════════════════════════════════
  const party = (await session(create.POST, 'POST', base, {}, {
    name: 'Street party', key_dates: [{ key: 'start', label: 'Start' }], day_off: 'next',
    inputs: [{ key: 'print', label: 'Printing time', unit: 'weeks', default: 1 }],
    roles: [{ key: 'design', label: 'Design', default_member_id: p.nina }, { key: 'host', label: 'Host', default_member_id: p.morgan }],
    items: [
      { key: 'book', title: 'Book the street', role: 'host', due_in_days: 4 },
      { key: 'poster', title: 'Draw the poster', role: 'design', date_rule: { from: 'book', days: 3 }, subtasks: [{ key: 'proof', title: 'Read the proof', role: 'design' }] },
      { key: 'print', title: 'Print the posters', role: 'design', date_rule: { from: 'poster', input: { key: 'print', sign: 1 } }, depends_on: ['poster'] },
      { key: 'hang', title: 'Hang the posters', role: 'host', date_rule: { from: 'print', days: 1 }, depends_on: ['print'] },
      { key: 'thank', title: 'Thank the neighbours', assignee: p.gus, due_in_days: 30 },
    ],
  })).body?.data;
  check('the template saves', !!party?.id, party);
  const start = async (more: Loose = {}) => {
    const answer = await session(use.POST, 'POST', `${base}/${party.id}/run`, { id: party.id }, { project_id: launches, start_date: '2031-03-03', create_initiative: true, initiative: { name: 'June party', owner_member_id: p.owner }, ...more });
    if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
    return answer.body.data.run.id as string;
  };
  const PLAN = { book: '2031-03-07', poster: '2031-03-12', proof: null, print: '2031-03-19', hang: '2031-03-20', thank: '2031-04-02' };
  const run = await start();
  check('it starts on the plan', same(await dates(run), PLAN), await dates(run));

  // ══ Reading ════════════════════════════════════════════════════════════
  const first = (await read(run)).body?.data;
  const seen = first?.run;
  check('reading: every step with its date, what dates it and what it waits on', seen?.steps?.length === 6 && seen.steps[3].key === 'print' && seen.steps[3].rule_date === '2031-03-19' && seen.steps[3].dated_by === 'template'
    && seen.steps[3].waits_on.length === 1 && seen.steps[3].ready === false && seen.steps[0].ready === true && seen.steps[2].parent === 'poster', seen?.steps ?? first);
  check('reading: the finish, the lead time, who fills each role and who owns it', seen?.finish?.date === '2031-04-02' && seen.finish.original === '2031-04-02' && seen.finish.days_late === 0 && seen.inputs[0].value === 1
    && seen.roles[0].member_name === 'Nina' && seen.owner?.name === 'Olivia' && seen.name === 'June party' && seen.can.change === true && !seen.calendar_changed, seen);
  check('reading: the same state the screens preview with', first?.state?.steps?.length === 6 && /^[0-9a-f]{32}$/.test(seen?.revision ?? ''), first?.state?.steps?.length);

  // ══ A dry run, then the change ════════════════════════════════════════
  await quiet();
  const before = await count('SELECT count(*)::int AS n FROM pm.task_template_run_changes');
  const dry = await send(run, { dry_run: true, steps: [{ step: 'poster', due_date: '2031-03-14' }] });
  const preview = dry.body?.data;
  check('a dry run says what would move', dry.status === 200 && same(preview.moved.map((m: Loose) => [m.step, m.from, m.to, m.by]), [['poster', '2031-03-12', '2031-03-14', 'set'], ['print', '2031-03-19', '2031-03-21', 'rule'], ['hang', '2031-03-20', '2031-03-24', 'rule']])
    && preview.change_id === null && preview.revision === seen.revision, said(dry));
  check('and writes nothing', same(await dates(run), PLAN) && await count('SELECT count(*)::int AS n FROM pm.task_template_run_changes') === before && (await told(p.morgan)).length === 0);
  const made = await send(run, { expected_revision: preview.revision, steps: [{ step: 'poster', due_date: '2031-03-14' }], note: 'The artist is away' });
  const MOVED = { ...PLAN, poster: '2031-03-14', print: '2031-03-21', hang: '2031-03-24' };
  check('sending it does exactly that', made.status === 200 && !!made.body.data.change_id && same(made.body.data.moved, preview.moved) && same(await dates(run), MOVED), { ...said(made), dates: await dates(run) });
  const read2 = (await read(run)).body.data.run;
  check('the step it was given to is dated by hand now, the rest still follow', same(read2.steps.map((s: Loose) => s.dated_by), ['template', 'hand', 'none', 'template', 'template', 'template']) && read2.revision === made.body.data.revision && read2.revision !== seen.revision, read2.steps);
  const [nina, morgan] = [await told(p.nina), await told(p.morgan)];
  check('each person hears once, in one message', nina.length === 1 && morgan.length === 1 && /2 steps moved\. First: Draw the poster, now due/.test(nina[0].message) && nina[0].title === 'Dates changed in June party' && /^Hang the posters, now due/.test(morgan[0].message), { nina, morgan });
  check('the person who did it, and people it does not touch, hear nothing', (await told(p.owner)).length === 0 && (await told(p.gus)).length === 0);
  check('no notice repeats the reason', ![...nina, ...morgan].some((n) => /artist/.test(n.message + n.title)));
  const old = await send(run, { expected_revision: preview.revision, steps: [{ step: 'hang', due_date: '2031-03-28' }] });
  check('a change made from an older look is refused', old.status === 409 && reasonOf(old) === 'run_changed' && same(await dates(run), MOVED), said(old));
  const again = await send(run, { steps: [{ step: 'poster', due_date: '2031-03-14' }] });
  check('the same change again changes nothing and keeps no history', again.status === 200 && again.body.data.change_id === null && await count('SELECT count(*)::int AS n FROM pm.task_template_run_changes') === before + 1, said(again));
  const off = await send(run, { steps: [{ step: 'poster', due_date: '2031-03-15' }] });
  check('a day off is refused with the day to use', off.status === 422 && reasonOf(off) === 'day_off' && off.body.error.details.suggestion === '2031-03-17', said(off));

  const events = await q<Loose>("SELECT payload FROM pm.webhook_events WHERE event_type = 'template.run_changed'");
  check('one webhook for the change, with what moved and without the reason', events.length === 1 && events[0].payload.data.moved?.length === 3 && events[0].payload.data.change_id === made.body.data.change_id && events[0].payload.data.actor_id === p.owner && !JSON.stringify(events[0].payload).includes('artist'), events);
  const activity = await q<Loose>("SELECT description FROM pm.activities WHERE type = 'template.run_changed'");
  check('and one line of team activity', activity.length === 1, activity);

  // ══ History and undo ═══════════════════════════════════════════════════
  const log = (await history(run)).body?.data;
  check('the history says who, what, why and what it did to the finish', log?.total === 1 && log.rows[0].summary === 'Moved "Draw the poster" to 14 March 2031, and moved 2 other steps' || (/^Moved "Draw the poster" to .*, and moved 2 other steps$/.test(log?.rows?.[0]?.summary) && log.rows[0].note === 'The artist is away' && log.rows[0].actor_name === 'Olivia' && log.rows[0].can_undo === true && log.rows[0].undone === null), log);
  await quiet();
  const undone = await back(run, made.body.data.change_id);
  check('undo puts every date back', undone.status === 200 && same(await dates(run), PLAN) && (await read(run)).body.data.run.steps[1].dated_by === 'template', { ...said(undone), dates: await dates(run) });
  check('and each person hears once', (await told(p.nina)).length === 1 && (await told(p.morgan)).length === 1, await told(p.nina));
  const twice = await back(run, made.body.data.change_id);
  check('once: a second undo is refused', twice.status === 409 && reasonOf(twice) === 'already_undone', said(twice));
  const undoUndo = await back(run, undone.body.data?.change_id);
  check('an undo cannot be undone', undoUndo.status === 409 && reasonOf(undoUndo) === 'is_undo', said(undoUndo));
  const log2 = (await history(run)).body.data;
  check('the history keeps both, and says it was undone', log2.total === 2 && log2.rows[0].kind === 'undo' && log2.rows[1].undone?.by_name === 'Olivia' && log2.rows[1].can_undo === false && log2.rows[0].can_undo === false, log2.rows);

  const two = (await send(run, { steps: [{ step: 'poster', due_date: '2031-03-14' }] })).body.data.change_id;
  const steps = await stepsOf(run);
  await q("UPDATE pm.tasks SET due_date = '2031-03-26' WHERE id = $1", [steps.hang.id]);
  const late = await back(run, two);
  check('a change something moved after cannot be undone, and it says what', late.status === 409 && reasonOf(late) === 'changed_since' && same(late.body.error.details.changed, ['"Hang the posters"']), said(late));
  check('and the history does not offer to', (await history(run)).body.data.rows[0].can_undo === false);
  await q("UPDATE pm.tasks SET due_date = '2031-03-24' WHERE id = $1", [steps.hang.id]);
  check('put back as it left it, the history offers it again', (await history(run)).body.data.rows[0].can_undo === true);
  check('and it can be undone', (await back(run, two)).status === 200 && same(await dates(run), PLAN), await dates(run));

  // ══ Finishing where tasks are edited ══════════════════════════════════
  const key = await w.key(p.owner, ['tasks.read', 'tasks.manage_all', 'tasks.create']);
  const patch = (taskId: string, body: Loose, apiKey = key) => say((sent) => w.v1(v1Task.PATCH, 'PATCH', `/api/v1/tasks/${taskId}`, { id: taskId }, apiKey, sent), body);
  await quiet();
  const at = await stepsOf(run);
  // Far from now, so the finish is written as the database has it: the date cannot be in the future.
  const past = await start({ start_date: '2026-03-02', initiative: { name: 'March party', owner_member_id: p.owner } });
  const P = { book: '2026-03-06', poster: '2026-03-11', proof: null, print: '2026-03-18', hang: '2026-03-19', thank: '2026-04-01' };
  check('a run in the past starts on its plan', same(await dates(past), P), await dates(past));
  const t = await stepsOf(past);
  const tail = async () => { const d = await dates(past); return [d.poster, d.print, d.hang]; };
  const lateFinish = await patch(t.book.id, { status: 'done', finished_on: '2026-03-10', delay: WHY });
  check('finished late through the API: what follows moves, and the answer says so', lateFinish.status === 200 && same(await tail(), ['2026-03-13', '2026-03-20', '2026-03-23']) && lateFinish.body.data.template_change?.moved?.length === 3, { ...said(lateFinish), tail: await tail() });
  await patch(t.book.id, { finished_on: '2026-03-06' });
  check('corrected to the day it was due: everything goes back', same(await tail(), ['2026-03-11', '2026-03-18', '2026-03-19']), await tail());
  await patch(t.book.id, { finished_on: '2026-03-10', delay: WHY });
  await patch(t.book.id, { status: 'in_progress' });
  check('reopened: everything goes back', same(await tail(), ['2026-03-11', '2026-03-18', '2026-03-19']), await tail());
  await patch(t.book.id, { status: 'done', finished_on: '2026-03-10', delay: WHY });
  // Reopened and finished again with nothing telling the run in between.
  await q("UPDATE pm.tasks SET status = 'todo' WHERE id = $1", [t.book.id]);
  await patch(t.book.id, { status: 'done', finished_on: '2026-03-06' });
  check('reopened and finished again on time: everything goes back', same(await tail(), ['2026-03-11', '2026-03-18', '2026-03-19']), await tail());
  const early = await patch(t.book.id, { finished_on: '2026-03-04' });
  const waits = (await read(past)).body.data.run.dates_to_update;
  check('finished early: nobody is pulled forward, the earlier dates wait', same(await tail(), ['2026-03-11', '2026-03-18', '2026-03-19']) && same(waits.map((m: Loose) => m.to), ['2026-03-09', '2026-03-16', '2026-03-17']) && early.body.data.template_change?.waiting?.length === 3, { tail: await tail(), waits, ...said(early) });
  const accepted = await send(past, { update_dates: true });
  check('the owner accepts them in one go', accepted.status === 200 && same(await tail(), ['2026-03-09', '2026-03-16', '2026-03-17']) && accepted.body.data.dates_to_update.length === 0, { ...said(accepted), tail: await tail() });
  const future = await patch(t.poster.id, { status: 'done', finished_on: '2999-01-01' });
  check('a finish that is still to come is refused', future.status >= 400 && future.status < 500, said(future));
  const open = await patch(t.poster.id, { finished_on: '2026-03-09' });
  check('and one for a task that is not finished', open.status === 400, said(open));
  // The app writes the task itself, then tells the run.
  w.as(LOGINS.owner);
  await q("UPDATE pm.tasks SET due_date = '2026-03-12' WHERE id = $1", [t.poster.id]);
  const board = await tell(past, t.poster.id);
  check('a later date given on the board leaves what follows waiting for a reason', board.status === 200 && same(await tail(), ['2026-03-12', '2026-03-16', '2026-03-17']) && board.body.data?.needs_reason === true && board.body.data.waiting?.length === 2, { ...said(board), tail: await tail() });
  const why = await explain(t.poster.id, '2026-03-12');
  check('said, it moves what follows', why.status === 201 && same(await tail(), ['2026-03-12', '2026-03-19', '2026-03-20']) && why.body.data?.template_change?.moved?.length === 2, { ...said(why), tail: await tail() });
  const nothing = await tell(past, t.poster.id);
  check('telling it again does nothing', nothing.status === 200 && nothing.body.data === null, said(nothing));
  await q("UPDATE pm.tasks SET due_date = '2026-04-10' WHERE id = $1", [t.poster.id]);
  await tell(past, t.poster.id);
  await explain(t.poster.id, '2026-04-10');
  const pushed = (await history(past)).body.data.rows[0];
  check('one that pushes the end says from when to when', pushed.kind === 'finished' && day(pushed.finish_from) === '2026-04-01' && day(pushed.finish_to) === '2026-04-20' && /^Moved "Draw the poster" to .*, and moved 2 other steps$/.test(pushed.summary), { pushed, tail: await tail() });
  await q("UPDATE pm.tasks SET due_date = '2026-03-14' WHERE id = $1", [t.poster.id]);
  await tell(past, t.poster.id);
  check('a day off given on the board still moves what follows', same(await tail(), ['2026-03-14', '2026-03-23', '2026-03-24']) , await tail());
  await patch(at.thank.id, { title: 'Thank everyone' });
  check('an edit that is not about dates asks nothing of the run', await count("SELECT count(*)::int AS n FROM pm.task_template_run_changes WHERE run_id = $1", [run]) === 4);

  // ══ Lead times, key dates, the section ════════════════════════════════
  const lead = await send(run, { inputs: { print: 3 } });
  check('a longer lead time moves what counts on it', lead.status === 200 && same(await dates(run), { ...PLAN, print: '2031-04-02', hang: '2031-04-03' }), { ...said(lead), dates: await dates(run) });
  check('the finish says how late it is, in working days', (await read(run)).body.data.run.finish.days_late === 1, (await read(run)).body.data.run.finish);
  const week = await send(run, { key_dates: { start: '2031-03-10' }, inputs: { print: 1 } });
  check('the start moves the whole run', week.status === 200 && same(await dates(run), { book: '2031-03-14', poster: '2031-03-19', proof: null, print: '2031-03-26', hang: '2031-03-27', thank: '2031-04-09' }), { ...said(week), dates: await dates(run) });
  const section = (await q<Loose>('SELECT i.start_date, i.target_date FROM pm.initiatives i JOIN pm.task_template_runs r ON r.initiative_id = i.id WHERE r.id = $1', [run]))[0];
  check('and its section with it', day(section.start_date) === '2031-03-10' && day(section.target_date) === '2031-04-09', section);
  check('undone, the run, its section and the lead time are as they were', (await back(run, week.body.data.change_id)).status === 200 && same(await dates(run), { ...PLAN, print: '2031-04-02', hang: '2031-04-03' })
    && (await read(run)).body.data.run.inputs[0].value === 3 && (await read(run)).body.data.run.key_dates[0].date === '2031-03-03', await dates(run));
  await back(run, lead.body.data.change_id);
  check('back on the plan', same(await dates(run), PLAN), await dates(run));

  // ══ Skipping and putting back ═════════════════════════════════════════
  await quiet();
  const skip = await send(run, { steps: [{ step: 'poster', skipped: true }] });
  const trashed = await q<Loose>('SELECT id FROM pm.tasks WHERE id = ANY($1) AND deleted_at IS NOT NULL', [[at.poster.id, at.proof.id]]);
  check('skipped: the step and its subtask go to Trash, and what followed counts from what it counted from', skip.status === 200 && trashed.length >= 1 && same(skip.body.data.skipped.map((s: Loose) => [s.step, s.with_parent]), [['poster', false], ['proof', true]])
    && (await dates(run)).print === '2031-03-14', { ...said(skip), dates: await dates(run) });
  check('the person it was for hears one thing', (await told(p.nina)).length === 1 && /Not needed any more: Draw the poster/.test((await told(p.nina))[0].message), await told(p.nina));
  const gone = await send(run, { steps: [{ step: 'proof', skipped: false }] });
  check('a subtask cannot come back without its step', gone.status === 422 && reasonOf(gone) === 'parent_skipped', said(gone));
  const again2 = await send(run, { steps: [{ step: 'poster', skipped: false }] });
  check('put back, everything is as it was', again2.status === 200 && same(await dates(run), PLAN) && await count('SELECT count(*)::int AS n FROM pm.tasks WHERE id = ANY($1) AND deleted_at IS NULL', [[at.poster.id, at.proof.id]]) === 2, { ...said(again2), dates: await dates(run) });
  const skipUndo = await send(run, { steps: [{ step: 'poster', skipped: true }] });
  check('undoing a skip does the same', (await back(run, skipUndo.body.data.change_id)).status === 200 && same(await dates(run), PLAN), await dates(run));

  // ══ Roles ══════════════════════════════════════════════════════════════
  await quiet();
  const role = await send(run, { roles: { design: p.morgan } });
  const who = async (taskId: string) => (await q<Loose>('SELECT member_id FROM pm.task_assignees WHERE task_id = $1', [taskId])).map((row) => row.member_id);
  check('a role goes to someone else with its open steps', role.status === 200 && role.body.data.assigned.length === 3 && same(await who(at.print.id), [p.morgan]) && same(await who(at.poster.id), [p.morgan]), said(role));
  check('who hears once that they are theirs', (await told(p.morgan)).length === 1 && (await told(p.morgan))[0].category === 'task_assignments' && (await told(p.morgan))[0].title === '3 steps for you in June party', await told(p.morgan));
  await back(run, role.body.data.change_id);
  check('undone, they are back with who had them', same(await who(at.print.id), [p.nina]) && (await read(run)).body.data.run.roles[0].member_name === 'Nina');
  const stranger = await w.people.rex;
  await q('DELETE FROM pm.project_members WHERE member_id = $1 AND project_id = $2', [stranger, launches]);
  const cannot = await send(run, { roles: { design: stranger } });
  check('nobody who cannot open the project gets a role', cannot.status === 422 && reasonOf(cannot) === 'member_not_available' && same(await who(at.print.id), [p.nina]), said(cannot));

  // ══ A task added by hand ══════════════════════════════════════════════
  const byHand = async (title: string, projectId = launches) => (await q<Loose>("INSERT INTO pm.tasks (project_id, title, status, priority, due_date) VALUES ($1, $2, 'todo', 'medium', '2031-05-01') RETURNING id", [projectId, title]))[0].id as string;
  const banner = await byHand('Borrow a ladder');
  const join = await send(run, { date_rules: [{ step: banner, date_rule: { from: 'print', days: -1 } }] });
  const joined = (await q<Loose>('SELECT due_date, template_run_id FROM pm.tasks WHERE id = $1', [banner]))[0];
  check('a task added by hand is dated from a step', join.status === 200 && joined.due_date === '2031-03-18' && joined.template_run_id === run, { ...said(join), joined });
  await send(run, { steps: [{ step: 'print', due_date: '2031-03-24' }] });
  check('and follows it from then on', day((await q<Loose>('SELECT due_date FROM pm.tasks WHERE id = $1', [banner]))[0].due_date) === '2031-03-21');
  const elsewhere = await send(run, { date_rules: [{ step: await byHand('Not here', other), date_rule: { from: 'print', days: 1 } }] });
  check('a task of another project cannot join', elsewhere.status === 404, said(elsewhere));
  const taken = await send(past, { date_rules: [{ step: banner, date_rule: { from: 'print', days: 1 } }] });
  check('nor one that is a step of another run', taken.status === 409 && reasonOf(taken) === 'step_of_another_run', said(taken));
  const noRule = await send(run, { date_rules: [{ step: 'print', date_rule: null }] });
  const lost = await send(run, { follow_again: ['print'] });
  check('a step with no rule cannot follow one, and keeps its date', noRule.status === 200 && lost.status === 422 && reasonOf(lost) === 'no_rule' && (await dates(run)).print === '2031-03-24', said(lost));
  check('a rule past any calendar is refused by every door', (await send(run, { date_rules: [{ step: 'hang', date_rule: { from: 'print', days: 999999 } }] })).status === 422
    && (await w.v1(v1Change.POST, 'POST', `/api/v1/task-templates/runs/${run}/change`, { runId: run }, key, { date_rules: [{ step: 'hang', date_rule: { from: 'print', days: 999999 } }] })).status === 422);

  // ══ Two people at once ════════════════════════════════════════════════
  const shared = await start({ initiative: { name: 'Shared party', owner_member_id: p.owner } });
  const both = await Promise.all([send(shared, { steps: [{ step: 'book', due_date: '2031-03-10' }] }), send(shared, { steps: [{ step: 'print', due_date: '2031-03-28' }] })]);
  check('two changes at once both land, one after the other', both.every((answer) => answer.status === 200 && answer.body.data.change_id) && same(await dates(shared), { ...PLAN, book: '2031-03-10', poster: '2031-03-13', print: '2031-03-28', hang: '2031-03-31' }), { both: both.map(said), dates: await dates(shared) });
  let raced = false;
  w.intercept(async (request, url) => {
    if (!raced && url.pathname.endsWith('/rpc/change_task_template_run')) {
      raced = true;
      await q("UPDATE pm.tasks SET due_date = '2031-04-30' WHERE id = $1", [(await stepsOf(shared)).thank.id]);
    }
    return false;
  });
  const look = (await read(shared)).body.data.run.revision;
  const lostRace = await send(shared, { expected_revision: look, steps: [{ step: 'book', due_date: '2031-03-12' }] });
  check('someone changing it between looking and writing: refused, nothing half done', raced && lostRace.status === 409 && reasonOf(lostRace) === 'run_changed' && (await dates(shared)).book === '2031-03-10', said(lostRace));
  raced = false;
  const retried = await send(shared, { steps: [{ step: 'book', due_date: '2031-03-12' }] });
  check('without a look to hold to, it is worked out again and lands', raced && retried.status === 200 && (await dates(shared)).book === '2031-03-12' && (await dates(shared)).poster === '2031-03-17', { ...said(retried), dates: await dates(shared) });
  w.intercept(null);

  // ══ Who may ════════════════════════════════════════════════════════════
  const mine = await start({ initiative: { name: 'Nina party', owner_member_id: p.owner } });
  const m = await stepsOf(mine);
  w.as(LOGINS.nina);
  const herView = (await read(mine)).body?.data?.run;
  check('someone who reads tasks sees all of it, and may change their own steps', herView?.steps.length === 6 && !herView.can.change && !herView.can.accept && same([...herView.can.steps].sort(), ['poster', 'print', 'proof']), herView?.can);
  const hers = await send(mine, { steps: [{ step: 'poster', due_date: '2031-03-17' }] });
  check('their own step moves what follows, whoever has it', hers.status === 200 && (await dates(mine)).hang === '2031-03-25', { ...said(hers), dates: await dates(mine) });
  const refusals: [string, Loose][] = [
    ["someone else's step", { steps: [{ step: 'book', due_date: '2031-03-10' }] }], ['a key date', { key_dates: { start: '2031-03-10' } }], ['a lead time', { inputs: { print: 2 } }], ['a role', { roles: { design: p.morgan } }],
    ['skipping', { steps: [{ step: 'poster', skipped: true }] }], ['what a step counts from', { date_rules: [{ step: 'print', date_rule: { from: 'book', days: 1 } }] }], ['telling nobody', { steps: [{ step: 'poster', due_date: '2031-03-18' }], notify: false }],
    ['the dates that wait', { update_dates: true }],
  ];
  const stood = await dates(mine);
  for (const [what, body] of refusals) for (const dryRun of [true, false]) {
    const answer = await send(mine, { ...body, dry_run: dryRun });
    check(`not theirs to change: ${what}${dryRun ? ' (nor to try)' : ''}`, answer.status === 403, said(answer));
  }
  check('and nothing moved', same(await dates(mine), stood));
  check('they may undo what they did', (await back(mine, hers.body.data.change_id)).status === 200 && same(await dates(mine), PLAN), await dates(mine));
  w.as(LOGINS.owner);
  const bosses = (await send(mine, { steps: [{ step: 'poster', due_date: '2031-03-17' }] })).body.data.change_id;
  w.as(LOGINS.nina);
  check("but not what someone else did", (await back(mine, bosses)).status === 403);
  const sooner = await send(mine, { steps: [{ step: 'poster', due_date: '2031-03-10' }] });
  check('their earlier date waits for the owner where it goes under the plan', sooner.status === 200 && same([(await dates(mine)).poster, (await dates(mine)).print], ['2031-03-10', '2031-03-24']) && sooner.body.data.waiting.length === 2, { ...said(sooner), dates: await dates(mine) });
  w.as(LOGINS.owner);
  await q('UPDATE pm.initiatives SET owner_member_id = $1 WHERE id = (SELECT initiative_id FROM pm.task_template_runs WHERE id = $2)', [p.nina, mine]);
  w.as(LOGINS.nina);
  const accept = await send(mine, { update_dates: true });
  check("the run's owner accepts them without being a manager", accept.status === 200 && (await dates(mine)).print === '2031-03-17', { ...said(accept), dates: await dates(mine) });

  // A guest with one step in it.
  w.as(LOGINS.gus);
  const guest = (await read(mine)).body?.data;
  check('a guest sees their own step and how many others there are, and nothing about being late', guest?.state === null && same(guest.run.steps.map((s: Loose) => s.key), ['thank']) && guest.run.hidden_steps === 5 && guest.run.finish.original === null && guest.run.finish.days_late === null
    && !/poster|proof|street/i.test(JSON.stringify([guest.run.steps, guest.run.dates_to_update, guest.run.finish])), guest);
  check('and only the roles of what they see, so nobody they have nothing to do with', same(guest?.run.roles, []) && !/Morgan/.test(JSON.stringify(guest.run)), guest?.run.roles);
  check('no history for a guest', (await history(mine)).status === 403);
  const peek = await send(mine, { dry_run: true, steps: [{ step: 'poster', due_date: '2031-03-20' }] });
  check('a guest who names a hidden step learns nothing about it', peek.status === 403 && !/Draw the poster/.test(JSON.stringify(peek.body)), said(peek));
  const own = await send(mine, { steps: [{ step: 'thank', due_date: '2031-04-04' }] });
  check('a guest may date their own', own.status === 200 && (await dates(mine)).thank === '2031-04-04' && !/poster/i.test(JSON.stringify(own.body)), said(own));
  w.as(LOGINS.owner);
  const noStep = await start({ initiative: { name: 'Quiet party', owner_member_id: p.owner } });
  await q('DELETE FROM pm.task_assignees WHERE task_id = $1', [(await stepsOf(noStep)).thank.id]);
  w.as(LOGINS.gus);
  check('a run with nothing of theirs is not there', (await read(noStep)).status === 404 && (await send(noStep, { dry_run: true, steps: [{ step: 'book', due_date: '2031-03-10' }] })).status === 404);
  w.as(LOGINS.owner);
  await q('DELETE FROM pm.project_members WHERE member_id = $1 AND project_id = $2', [p.nina, launches]);
  w.as(LOGINS.nina);
  check('nor one in a project they cannot open', (await read(mine)).status === 404 && (await send(mine, { steps: [{ step: 'poster', due_date: '2031-03-20' }] })).status === 404 && (await history(mine)).status === 404 && (await back(mine, bosses)).status === 404 && (await tell(mine, m.poster.id)).body?.data === null);
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [launches, p.nina]);
  w.as(LOGINS.owner);

  // ══ What the first review found ═══════════════════════════════════════
  const loose = await byHand('Sweep the pavement');
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [loose, p.gus]);
  w.as(LOGINS.gus);
  for (const [what, date_rule] of [['its main date', { from: 'book', days: 1 }], ['a limit', { from: 'start', days: 1, not_before: [{ from: 'poster', days: 1 }] }]] as const) {
    const probe = await send(mine, { dry_run: true, date_rules: [{ step: loose, date_rule }] });
    const nothing = await send(mine, { dry_run: true, date_rules: [{ step: loose, date_rule: JSON.parse(JSON.stringify(date_rule).replace(/book|poster/, 'nosuch')) }] });
    check(`a guest cannot tell a hidden step from one that does not exist (${what})`, probe.status === 422 && !/street|poster"? (?!")|2031/i.test(JSON.stringify(probe.body).replaceAll('"poster\\"', ''))
      && probe.body.error.message.replace(/"(book|poster)"/, '') === nothing.body.error.message.replace('"nosuch"', ''), [said(probe), said(nothing)]);
  }
  check('a guest may still date their own task from a key date', (await send(mine, { dry_run: true, date_rules: [{ step: loose, date_rule: { from: 'start', days: 1 } }] })).status === 200);
  const lines = (login: (typeof LOGINS)[keyof typeof LOGINS]) => w.asBrowser(login, "SELECT description FROM pm.activities WHERE type = 'template.run_changed' AND user_id IS DISTINCT FROM pm.current_team_member_id()") as Promise<Loose[]>;
  check('the activity that names steps is for people who read every task', (await lines(LOGINS.gus)).length === 0 && (await lines(LOGINS.nina)).length > 0, await lines(LOGINS.gus));
  w.as(LOGINS.owner);
  const trashLines = () => count("SELECT count(*)::int AS n FROM pm.activities WHERE type IN ('record.trashed', 'record.restored', 'template.run_changed')");
  const quietBefore = await trashLines();
  const skipOnce = await send(mine, { steps: [{ step: 'book', skipped: true }] });
  check('a skipped step is one line of activity', skipOnce.status === 200 && await trashLines() === quietBefore + 1, said(skipOnce));
  await back(mine, skipOnce.body.data.change_id);

  // A step finished before the day was kept: undoing the day takes it off again.
  const aged = await start({ start_date: '2026-03-02', initiative: { name: 'Past party', owner_member_id: p.owner } });
  const oldBook = (await stepsOf(aged)).book.id as string;
  await q("UPDATE pm.tasks SET status = 'done' WHERE id = $1", [oldBook]);
  await q('ALTER TABLE pm.tasks DISABLE TRIGGER tasks_finished_on');
  await q('UPDATE pm.tasks SET finished_on = NULL WHERE id = $1', [oldBook]);
  await q('ALTER TABLE pm.tasks ENABLE TRIGGER tasks_finished_on');
  const wasDates = await dates(aged);
  const dated = await send(aged, { steps: [{ step: 'book', finished_on: '2026-03-10' }] });
  const undated = await back(aged, dated.body?.data?.change_id);
  check('undoing a finish day nobody had said takes the day off again', undated.status === 200 && (await stepsOf(aged)).book.finished_on === null && (await stepsOf(aged)).book.status === 'done' && same(await dates(aged), wasDates)
    && (await read(aged)).body.data.run.dates_to_update.length === 0, { ...said(undated), book: (await stepsOf(aged)).book.finished_on });

  // Undoing a join lets the task go.
  const rope = await byHand('Buy rope');
  const ropeRow = async () => (await q<Loose>('SELECT due_date, template_run_id FROM pm.tasks WHERE id = $1', [rope]))[0];
  const joins = await send(run, { date_rules: [{ step: rope, date_rule: { from: 'book', days: 1 } }] });
  const leaves = await back(run, joins.body?.data?.change_id);
  check('undoing a join lets the task go, with the date it had', leaves.status === 200 && same(await ropeRow(), { due_date: '2031-05-01', template_run_id: null }), { ...said(leaves), row: await ropeRow() });
  const joinsOther = await send(mine, { date_rules: [{ step: rope, date_rule: { from: 'book', days: 1 } }] });
  await back(mine, joinsOther.body?.data?.change_id);
  const joinsAgain = await send(run, { date_rules: [{ step: rope, date_rule: { from: 'book', days: 2 } }] });
  check('so it can join another one, or this one again', joinsOther.status === 200 && joinsAgain.status === 200 && (await ropeRow()).template_run_id === run && (await read(run)).body.data.run.steps.some((s: Loose) => s.task_id === rope), [said(joinsOther), said(joinsAgain)]);

  // Someone whose open steps are all theirs, but who does not own the work: the screen and the server agree.
  const solitary = await start({ initiative: { name: 'Solo party', owner_member_id: p.owner }, roles: { host: p.nina, design: p.nina } });
  await q('UPDATE pm.task_assignees SET member_id = $1 WHERE task_id = $2', [p.nina, (await stepsOf(solitary)).thank.id]);
  w.as(LOGINS.nina);
  const { previewChange } = await import('../src/lib/template-run-view');
  const soloRead = (await read(solitary)).body.data;
  const sooner2 = { key_dates: { start: '2031-02-24' } };
  const here = previewChange(soloRead.run, soloRead.state, sooner2, '2031-01-01').result;
  const there = (await send(solitary, { ...sooner2, dry_run: true })).body?.data;
  check('what the screen shows is what the server does', soloRead.run.can.dates && !soloRead.run.can.accept && here.moved.length > 0 && same(here.moved, there.moved) && same(here.waiting, there.waiting), { can: soloRead.run.can, here: here.moved.length, there: there?.moved?.length });
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'tasks.manage_assigned', 'app', 'deny') ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = 'deny'", [p.nina]);
  await q("UPDATE pm.tasks SET status = 'done' WHERE template_run_id = $1", [solitary]);
  check('someone who may only create tasks never moves the key dates, even of finished work', (await read(solitary)).body.data.run.can.dates === false && (await send(solitary, { ...sooner2, dry_run: true })).status === 403);
  await q("UPDATE pm.team_member_permissions SET effect = 'allow' WHERE member_id = $1 AND permission_key = 'tasks.manage_assigned'", [p.nina]);
  w.as(LOGINS.owner);

  // ══ Trash, moved steps, keys and tools ════════════════════════════════
  await q('UPDATE pm.initiatives SET deleted_at = now() WHERE id = (SELECT initiative_id FROM pm.task_template_runs WHERE id = $1)', [noStep]);
  const trash = await send(noStep, { dry_run: true, steps: [{ step: 'book', due_date: '2031-03-10' }] });
  check('nothing changes while its section is in Trash', trash.status === 409 && reasonOf(trash) === 'initiative_in_trash', said(trash));
  const readKey = await w.key(p.owner, ['tasks.read']);
  check('a key that only reads cannot change it', (await w.v1(v1Run.GET, 'GET', `/api/v1/task-templates/runs/${mine}`, { runId: mine }, readKey)).status === 200
    && (await w.v1(v1Change.POST, 'POST', `/api/v1/task-templates/runs/${mine}/change`, { runId: mine }, readKey, { update_dates: true })).status === 403);
  const tool = await w.tool(key, p.owner, 'change_template_run', { run_id: mine, steps: [{ step: 'book', due_date: '2031-03-11' }], note: 'Rain' });
  const list = await w.tool(key, p.owner, 'list_template_run_changes', { run_id: mine });
  const via = (await q<Loose>('SELECT via FROM pm.task_template_run_changes WHERE id = $1', [tool?.data?.change_id]))[0]?.via;
  check('an agent changes it, reads the history and takes it back the same way', !!tool?.data?.change_id && via === 'mcp' && list?.data?.[0]?.note === 'Rain'
    && !!(await w.tool(key, p.owner, 'undo_template_run_change', { run_id: mine, change_id: tool.data.change_id }))?.data?.change_id && (await w.tool(key, p.owner, 'get_template_run', { run_id: mine }))?.data?.id === mine, { tool, via, list });
  check('no permission lets a browser write the history or the link itself', await (async () => {
    for (const sql of ["INSERT INTO pm.task_template_run_changes (run_id, via, kind, summary, applied) SELECT id, 'app', 'change', 'x', '{}' FROM pm.task_template_runs LIMIT 1", 'SELECT * FROM pm.task_template_run_changes', "UPDATE pm.task_template_run_changes SET summary = 'x'", 'SELECT pm.template_run_state(gen_random_uuid())']) {
      try { await w.asBrowser(LOGINS.owner, sql); return false; } catch { /* refused */ }
    }
    return true;
  })());
  // ══ Starting partway ═══════════════════════════════════════════════════
  const previewUse = await import('../src/app/api/workspace/task-templates/[id]/preview/route');
  const look2 = async (body: Loose) => (await session(previewUse.POST, 'POST', `${base}/${party.id}/preview`, { id: party.id }, { project_id: launches, ...body })).body?.data;
  const begins = [{ step: 'book', finished_on: '2026-03-10' }, { step: 'hang', skipped: true }, { step: 'thank', due_date: '2026-04-10' }];
  const shown = await look2({ start_date: '2026-03-02', steps: begins });
  const line = (preview: Loose, key: string) => preview?.tasks?.find((task: Loose) => task.key === key);
  check('the preview says how each step starts, and ends where the run will', same([line(shown, 'book')?.starts, line(shown, 'hang')?.starts, line(shown, 'poster')?.starts], [{ finished_on: '2026-03-10' }, { skipped: true }, null])
    && line(shown, 'poster').due_date === '2026-03-13' && shown.finish === '2026-04-10', shown);
  check('a step that is finished or left out is not called late', shown.past_due.every((entry: Loose) => !['book', 'hang'].includes(entry.key)) && shown.past_due.some((entry: Loose) => entry.key === 'poster'), shown.past_due);
  const by = await look2({ start_date: '2031-03-03', finish_by: '2031-03-28' });
  const inTime = await look2({ start_date: by?.latest_start?.start ?? '2031-03-03' });
  const tooLate = await look2({ start_date: by?.latest_start?.start ? new Date(Date.parse(by.latest_start.start) + 86_400_000).toISOString().slice(0, 10) : '2031-03-03' });
  check('to finish by a day, it says the last day to start: that day makes it, the next does not', by?.latest_start?.start === '2031-02-26' && by.latest_start.key_date === 'start' && !by.latest_start.passed && inTime.finish <= '2031-03-28' && tooLate.finish > '2031-03-28', { latest: by?.latest_start, inTime: inTime?.finish, tooLate: tooLate?.finish });
  check('not asked, it says nothing about it', inTime.latest_start === null, inTime?.latest_start);
  await quiet();
  const partway = await start({ start_date: '2026-03-02', initiative: { name: 'Late start', owner_member_id: p.morgan }, notify: false, steps: begins });
  const w1 = await stepsOf(partway);
  check('a step already finished starts done, on its day, and what follows counts from it', w1.book.status === 'done' && day(w1.book.finished_on) === '2026-03-10' && w1.book.due_date === '2026-03-06' && day(w1.book.completed_at) === '2026-03-10' && w1.poster.due_date === '2026-03-13' && w1.print.due_date === '2026-03-20', w1);
  check('one left out starts in Trash, one with its own date keeps it', !!w1.hang.deleted_at && w1.thank.due_date === '2026-04-10' && w1.thank.planned_due_date === '2026-04-01', { hang: w1.hang.deleted_at, thank: w1.thank });
  const pv = (await read(partway)).body.data.run;
  check('nothing is out of date, and the finish it promised is the one it has', pv.dates_to_update.length === 0 && pv.finish.original === '2026-04-10' && pv.finish.days_late === 0 && pv.steps.find((s: Loose) => s.key === 'hang').status === 'skipped', pv.finish);
  check('told to tell nobody, it tells nobody', (await told(p.nina)).length === 0);
  // Unread, as each person's screen works it out (lib/task-unread).
  const unread = async (login: (typeof LOGINS)[keyof typeof LOGINS], memberId: string, runId: string) => {
    const seen = new Set((await w.asBrowser<Loose>(login, 'SELECT task_id FROM pm.task_views')).map((row) => row.task_id));
    const updates = new Map((await w.asBrowser<Loose>(login, 'SELECT * FROM pm.my_task_updates()')).map((row) => [row.task_id, row]));
    const rows = await q<Loose>(`SELECT t.*, coalesce((SELECT array_agg(a.member_id) FROM pm.task_assignees a WHERE a.task_id = t.id), '{}') AS assignee_ids
      FROM pm.tasks t WHERE t.template_run_id = $1 AND t.deleted_at IS NULL`, [runId]);
    return rows.map((task) => [task.title, taskUnreadFor(task, { memberId, joinedAt: null }, { seen: seen.has(task.id), update: updates.get(task.id), parent: rows.find((one) => one.id === task.parent_task_id) })] as const)
      .filter(([, state]) => state);
  };
  const loud = await start({ start_date: '2026-03-02', initiative: { name: 'Said aloud', owner_member_id: p.morgan } });
  check('started as usual, its steps are new to whoever has them', (await unread(LOGINS.nina, p.nina, loud)).some(([, state]) => state === 'new'), await unread(LOGINS.nina, p.nina, loud));
  const quietNina = await unread(LOGINS.nina, p.nina, partway);
  check('started quietly, nothing in it is new to anyone, done steps included', quietNina.length === 0 && (await unread(LOGINS.owner, p.owner, partway)).length === 0 && (await unread(LOGINS.morgan, p.morgan, partway)).length === 0, quietNina);
  const ninas = (await q<Loose>('SELECT t.id FROM pm.tasks t JOIN pm.task_assignees a ON a.task_id = t.id WHERE t.template_run_id = $1 AND a.member_id = $2 AND t.deleted_at IS NULL', [partway, p.nina]))[0]?.id;
  await q("INSERT INTO pm.task_comments (task_id, user_id, text) VALUES ($1, $2, 'The van is booked')", [ninas, p.morgan]);
  const later = await unread(LOGINS.nina, p.nina, partway);
  check('what changes on such a step later still shows', later.length === 1 && later[0][1] === 'updated', later);
  const putBack = await send(partway, { steps: [{ step: 'hang', skipped: false }] });
  const w2 = await stepsOf(partway);
  check('put back, it gets its date and waits on what it should', putBack.status === 200 && w2.hang.due_date === '2026-03-23' && !w2.hang.deleted_at && await count('SELECT count(*)::int AS n FROM pm.task_dependencies WHERE task_id = $1 AND blocked_by_task_id = $2', [w2.hang.id, w2.print.id]) === 1, { ...said(putBack), hang: w2.hang });
  check('the section of work dated step by step ends with its last step', day((await q<Loose>('SELECT i.target_date FROM pm.initiatives i JOIN pm.task_template_runs r ON r.initiative_id = i.id WHERE r.id = $1', [partway]))[0].target_date) === '2026-04-10');
  const nobody = await start({ start_date: '2026-03-02', roles: { design: null }, initiative: { name: 'Nobody', owner_member_id: p.morgan } });
  check('a step for a role nobody fills goes to whoever owns the work', same(await who((await stepsOf(nobody)).poster.id), [p.morgan]));
  for (const [what, steps_] of Object.entries<Loose>({ 'a step it does not have': [{ step: 'zz', skipped: true }], 'a finish still to come': [{ step: 'book', finished_on: '2999-01-01' }], 'two starts for one step': [{ step: 'book', skipped: true }, { step: 'book', due_date: '2026-03-06' }],
    'finished and left out': [{ step: 'book', skipped: true, finished_on: '2026-03-06' }], 'a day off': [{ step: 'book', due_date: '2026-03-07' }], 'every step left out': ['book', 'poster', 'print', 'hang', 'thank'].map((step) => ({ step, skipped: true })) })) {
    const n = await count('SELECT count(*)::int AS n FROM pm.tasks');
    const answer = await session(use.POST, 'POST', `${base}/${party.id}/run`, { id: party.id }, { project_id: launches, start_date: '2026-03-02', steps: steps_ });
    check(`starting with ${what} is refused and makes nothing`, answer.status === 422 && await count('SELECT count(*)::int AS n FROM pm.tasks') === n, said(answer));
  }
  w.as(LOGINS.nina);
  check('starting partway is for someone who manages all tasks', (await session(use.POST, 'POST', `${base}/${party.id}/run`, { id: party.id }, { project_id: launches, steps: [{ step: 'book', skipped: true }] })).status === 403);
  w.as(LOGINS.owner);
  // Working days changed since.
  await q('UPDATE pm.projects SET schedule_calendar = $2 WHERE id = $1', [launches, JSON.stringify({ weekdays: [1, 2, 3, 4, 5], holidays: ['2026-03-20'], policy: 'warn' })]);
  const cal = (await read(partway)).body.data.run;
  check('a holiday added later shows as dates to update, and says why', cal.calendar_changed === true && cal.dates_to_update.length > 0 && cal.dates_to_update[0].step === 'print' && cal.dates_to_update[0].to === '2026-03-23', cal.dates_to_update);

  const alone = (await session(create.POST, 'POST', base, {}, { name: 'Newsletter', items: [{ key: 'ask', title: 'Ask for news', assignee: 'runner', due_in_days: 1 }, { key: 'send', title: 'Send it', assignee: 'runner', date_rule: { from: 'ask', days: 2 } }] })).body?.data?.id;

  // ══ Dates written by the project's schedule, an email or a repeat ═════
  await (async () => {
    const scheduleRoute = await import('../src/app/api/workspace/project-schedule/route');
    const schedule = (body: Loose) => session(scheduleRoute.POST, 'POST', '/api/workspace/project-schedule', {}, { project: launches, ...body });
    const moveIn = async (task: Loose, to: string) => {
      const plan = { change: { id: task.id, start_date: task.start_date, due_date: to }, original: { start_date: task.start_date, due_date: task.due_date }, reason: 'The printer is closed' };
      const shown = await schedule({ action: 'preview', ...plan });
      return schedule({ action: 'apply', ...plan, version: shown.body?.data?.version });
    };
    const planned = await start({ initiative: { name: 'July party', owner_member_id: p.owner } });
    let j = await stepsOf(planned);
    const byPlan = await moveIn(j.poster, '2031-03-17');
    check("a date moved in the project's schedule moves what follows", byPlan.status === 200 && same(await dates(planned), { ...PLAN, poster: '2031-03-17', print: '2031-03-24', hang: '2031-03-25' }), { ...said(byPlan), dates: await dates(planned) });
    check('nothing is left waiting, and the history has it once', (await read(planned)).body.data.run.dates_to_update.length === 0 && (await history(planned)).body.data.total === 1, (await history(planned)).body.data);
    const planUndo = await schedule({ action: 'undo', batch: byPlan.body?.data?.batch });
    check('its Undo takes all of it back', planUndo.status === 200 && same(await dates(planned), PLAN) && (await read(planned)).body.data.run.dates_to_update.length === 0, { ...said(planUndo), dates: await dates(planned) });
    check('and only once', (await schedule({ action: 'undo', batch: byPlan.body?.data?.batch })).status === 409);
    j = await stepsOf(planned);
    const again = await moveIn(j.poster, '2031-03-17');
    await q("UPDATE pm.tasks SET due_date = '2031-04-08' WHERE id = $1", [j.thank.id]);
    const afterEdit = await schedule({ action: 'undo', batch: again.body?.data?.batch });
    check('something changed since: the Undo is refused and touches nothing', afterEdit.status === 409 && same(await dates(planned), { ...PLAN, poster: '2031-03-17', print: '2031-03-24', hang: '2031-03-25', thank: '2031-04-08' }), { ...said(afterEdit), dates: await dates(planned) });
    const { canTakeBack } = await import('../src/lib/api/template-runs');
    const { resolveMemberAccess: accessOf } = await import('../src/lib/api/access');
    const serviceDb = (await import('../src/lib/api/supabase-service')).getServiceClient();
    const asOwner = { memberId: p.owner, access: (await accessOf(serviceDb, p.owner))!, scopes: null };
    const [mineToo, latest] = [(await history(planned)).body.data.rows, {} as Loose];
    latest.id = mineToo.find((row: Loose) => row.kind === 'finished')?.id ?? mineToo[0].id;
    check('several at once go back only when every one of them can', await canTakeBack(serviceDb, asOwner, [{ run_id: planned, change_id: latest.id }])
      && !await canTakeBack(serviceDb, asOwner, [{ run_id: planned, change_id: latest.id }, { run_id: planned, change_id: mineToo.at(-1).id }, { run_id: planned, change_id: '00000000-0000-4000-8000-00000000beef' }]), mineToo);
    // Changed between the schedule's write and the run's: its Undo must not take that person's edit for its own.
    j = await stepsOf(planned);
    let cut = false;
    w.intercept(async (_request, url) => {
      if (!cut && url.pathname.endsWith('/rpc/change_task_template_run')) { cut = true; await q("UPDATE pm.tasks SET title = 'Thank everyone' WHERE id = $1", [j.thank.id]); }
      return false;
    });
    const raced = await moveIn(j.poster, '2031-03-18');
    w.intercept(null);
    check('someone who edits a task in between keeps their edit: that Undo is refused', cut && raced.status === 200 && (await stepsOf(planned)).hang.due_date === '2031-03-26' && (await schedule({ action: 'undo', batch: raced.body?.data?.batch })).status === 409, said(raced));

    const { applyItem, undoItem } = await import('../src/lib/communications/plans');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const [inboxId, conversationId, messageId, mailPlan] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await q("INSERT INTO pm.inboxes (id, name, address) VALUES ($1, 'Studio', 'studio@studio.example')", [inboxId]);
    await q('INSERT INTO pm.conversations (id, inbox_id, last_message_at) VALUES ($1, $2, now())', [conversationId, inboxId]);
    await q("INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, received_at, subject, kind, auth, delivery, text_body, new_text) VALUES ($1, $2, $3, 'new', 'test', 'm1', 'm1', now(), 'The poster', 'person', '{}', 'direct', 'Later please', 'Later please')", [messageId, inboxId, conversationId]);
    await q("INSERT INTO pm.plans (id, message_id, conversation_id, member_id, mode, summary) VALUES ($1, $2, $3, $4, 'live', 'A later date')", [mailPlan, messageId, conversationId, p.owner]);
    const mailed = await start({ initiative: { name: 'August party', owner_member_id: p.owner } });
    const m = await stepsOf(mailed);
    const actor = { db: getServiceClient(), memberId: p.owner, access: (await resolveMemberAccess(getServiceClient(), p.owner))!, channel: 'app' as const, asPerson: true };
    const item = { type: 'update_task' as const, intent: 'change' as const, task_id: m.poster.id, changes: { due_date: '2031-03-17' } };
    const did = await applyItem(actor, { id: messageId, thread_id: conversationId, inbox_id: inboxId, subject: 'The poster' }, item as never);
    check('a later date taken from an email is saved, and what follows waits for a reason', same(await dates(mailed), { ...PLAN, poster: '2031-03-17' }) && !did.followed && (await read(mailed)).body.data.run.dates_to_update.length === 2, { did, dates: await dates(mailed) });
    const itemId = (await q("INSERT INTO pm.plan_items (plan_id, conversation_id, mode, intent, position, type, payload, state, decision, result) VALUES ($1, $4, 'live', 'change', 0, 'update_task', $2, 'done', 'apply', $3) RETURNING id", [mailPlan, JSON.stringify(item), JSON.stringify(did), conversationId]))[0].id;
    check('and undoing that brings all of it back', (await undoItem(actor, itemId)).undone === true && same(await dates(mailed), PLAN) && (await read(mailed)).body.data.run.dates_to_update.length === 0, await dates(mailed));

    const repeat = await import('../src/app/api/workspace/tasks/[id]/repeat/route');
    const undated = await start({ start_date: '2026-03-02', initiative: { name: 'Repeat party', owner_member_id: p.owner } });
    const r = await stepsOf(undated);
    await q('UPDATE pm.tasks SET due_date = NULL, start_date = NULL WHERE id = $1', [r.poster.id]);
    await q('UPDATE pm.task_template_run_tasks SET planned_due_date = NULL WHERE task_id = $1', [r.poster.id]);
    const repeats = await session(repeat.PUT, 'PUT', `/api/workspace/tasks/${r.poster.id}/repeat`, { id: r.poster.id }, { recurrence: { freq: 'monthly', interval: 1, month_day: 20 } });
    const given = repeats.body?.data?.due_date;
    check('a due date a repeat gives a step leaves what follows waiting for a reason', repeats.status === 200 && repeats.body.data.due_date_set === true && (await dates(undated)).poster === given && (await dates(undated)).print === r.print.due_date && (await read(undated)).body.data.run.dates_to_update.length > 0, { ...said(repeats), dates: await dates(undated) });
    const repeated = await explain(r.poster.id, given);
    check('said, what follows moves too', repeated.status === 201 && (await dates(undated)).print! > given && (await dates(undated)).hang! > (await dates(undated)).print!, { ...said(repeated), dates: await dates(undated) });

    // Twelve people date steps of one run at the same moment: every one of them is followed.
    const crowd = (await session(create.POST, 'POST', base, {}, {
      name: 'Market day', key_dates: [{ key: 'start', label: 'Start' }],
      items: Array.from({ length: 12 }, (_, i) => [{ key: `ask${i}`, title: `Ask stall ${i}`, due_in_days: 1 }, { key: `map${i}`, title: `Place stall ${i}`, date_rule: { from: `ask${i}`, days: 1 } }]).flat(),
    })).body.data;
    const market = (await session(use.POST, 'POST', `${base}/${crowd.id}/run`, { id: crowd.id }, { project_id: launches, start_date: '2031-03-03', create_initiative: true })).body.data.run.id as string;
    const stalls = await stepsOf(market);
    await Promise.all(Array.from({ length: 12 }, (_, i) => patch(stalls[`ask${i}`].id, { due_date: '2031-03-11', delay: WHY })));
    const placed = await dates(market);
    check('twelve at once: each is followed, none is left waiting', Array.from({ length: 12 }, (_, i) => placed[`map${i}`]).every((date) => date === '2031-03-12') && (await read(market)).body.data.run.dates_to_update.length === 0, { placed, left: (await read(market)).body.data.run.dates_to_update });
  })();

  // ══ The older way to move the key dates ═══════════════════════════════
  const reflow = await import('../src/app/api/workspace/task-templates/runs/[runId]/reflow/route');
  const shift = (runId: string, body: Loose) => say((sent) => session(reflow.POST, 'POST', `${base}/runs/${runId}/reflow`, { runId }, { key_dates: { start: '2026-05-11' }, ...sent }), body);
  const movedBy = (answer: Answer) => Object.fromEntries((answer.body?.data?.moved ?? []).map((m: Loose) => [m.item_key, m.to]));
  const finishedLate = await start({ start_date: '2026-05-04' });
  await q("UPDATE pm.tasks SET status = 'done', finished_on = '2026-05-12' WHERE id = $1", [(await stepsOf(finishedLate)).book.id]);
  const byFinish = await shift(finishedLate, {});
  check('moving the start leaves what counts from a finished step where it is', byFinish.status === 200 && same(movedBy(byFinish), { thank: '2026-06-10' }) && (await dates(finishedLate)).poster === '2026-05-13', { ...said(byFinish), dates: await dates(finishedLate) });
  const handSet = await start({ start_date: '2026-05-04' });
  const posterId = (await stepsOf(handSet)).poster.id;
  await q("UPDATE pm.tasks SET due_date = '2026-05-19' WHERE id = $1", [posterId]);
  const held = await shift(handSet, { dry_run: true });
  check('and what counts from a date set by hand', held.status === 200 && same(movedBy(held), { book: '2026-05-15', thank: '2026-06-10' }) && same(held.body.data.kept.map((k: Loose) => [k.item_key, k.from, k.to, k.can_include]), [['poster', '2026-05-19', '2026-05-20', true]]), said(held));
  const included = await shift(handSet, { include_task_ids: [posterId] });
  check('moved along too, what follows it moves with it, and the section ends with the last step', included.status === 200 && same(await dates(handSet), { book: '2026-05-15', poster: '2026-05-20', proof: null, print: '2026-05-27', hang: '2026-05-28', thank: '2026-06-10' })
    && included.body.data.initiative.target_date === '2026-06-10', { ...said(included), dates: await dates(handSet) });

  // ══ Moving dates without Manage all tasks ═════════════════════════════
  w.as(LOGINS.nina);
  const solo = (await session(use.POST, 'POST', `${base}/${alone}/run`, { id: alone }, { project_id: launches, start_date: '2031-03-03', create_initiative: true })).body?.data?.run?.id;
  const soloMove = await send(solo, { key_dates: { start: '2031-03-10' } });
  check('someone who may create tasks moves the key dates of work that is all theirs', soloMove.status === 200 && same(await dates(solo), { ask: '2031-03-11', send: '2031-03-13' }) && (await read(solo)).body.data.run.can.dates === true && (await read(solo)).body.data.run.can.change === false, said(soloMove));
  const mixed = await send(run, { key_dates: { start: '2031-03-10' }, dry_run: true });
  check('and not of work with steps of other people', mixed.status === 403 && (await read(run)).body.data.run.can.dates === false, said(mixed));
  w.as(LOGINS.owner);

  // ══ Who owns it, by the template ══════════════════════════════════════
  const patchParty = (body: Loose) => session(oneTemplate.PATCH, 'PATCH', `${base}/${party.id}`, { id: party.id }, body);
  const ownerRoles = [{ key: 'design', label: 'Design', default_member_id: p.nina }, { key: 'host', label: 'Host', default_member_id: p.morgan, owner: true }];
  const twoOwners = await patchParty({ roles: ownerRoles.map((role) => ({ ...role, owner: true })) });
  check('two roles cannot both own the work', twoOwners.status === 422 && twoOwners.body.error.details.errors?.[0]?.path === 'roles[1].owner', said(twoOwners));
  check('one can', (await patchParty({ roles: ownerRoles })).status === 200);
  const ownerOf = async (body: Loose) => (await session(use.POST, 'POST', `${base}/${party.id}/run`, { id: party.id }, { project_id: launches, start_date: '2031-03-03', create_initiative: true, ...body })).body?.data?.initiative?.owner_member_id;
  check('whoever fills it owns the work, unless this use names someone', await ownerOf({}) === p.morgan && await ownerOf({ roles: { host: p.nina } }) === p.nina && await ownerOf({ initiative: { owner_member_id: p.owner } }) === p.owner && await ownerOf({ roles: { host: null } }) === p.owner);
  await w.close();
  finish();
}

void main().catch((error) => { console.error(error); process.exit(1); });
