/**
 * A reason is asked for when a date pushes other tasks later, and only then:
 * through the real routes, tools and database. Part of npm run test:task-delays.
 *
 * Refused before anything is saved, or left waiting when it is saved already
 * (a late finish, an email, a repeat); confirmed later in one call; the owner
 * told once; the section's log; and what someone who sees part of it learns.
 */
import { randomUUID } from 'node:crypto';
import { afterEdit, asOneQuestion, oneEachRun, type SettleAnswer } from '../../src/lib/date-questions';
import { logPage } from '../../src/lib/section-log';
import { LOGINS, reasonOf, type Answer, type Loose, type templateWorld } from './template-world';

type World = Awaited<ReturnType<typeof templateWorld>>;
type Check = (label: string, ok: boolean, detail?: unknown) => void;
const templates = '/api/workspace/task-templates';
const said = (answer: Answer) => ({ status: answer.status, error: answer.body?.error, data: answer.body?.data });

/** Several edits as one question, and a log's pages with delays among its entries: no database needed. */
function pure(check: Check) {
  const move = (task_id: string, to: string) => ({ step: task_id, task_id, title: task_id, from: '2031-03-10', to, start_from: null, start_to: null, by: 'rule' as const });
  const answer = (moves: ReturnType<typeof move>[], hidden = 0, to = '2031-03-20') => ({ change_id: null, moved: [], waiting: [...moves, move('earlier', '2031-03-01')], hidden, finish: { original: null, from: '2031-03-14', to, open: null }, late: null, needs_reason: true }) as unknown as SettleAnswer;
  const task = (task_id: string, run_id = 'one') => ({ task_id, title: task_id, run_id, due_date: null });
  let asked = afterEdit([], task('a'), answer([move('x', '2031-03-12'), move('y', '2031-03-13')], 1));
  asked = afterEdit(asked, task('b'), answer([move('x', '2031-03-14')], 2, '2031-03-24'));
  const one = asOneQuestion(asked);
  check('several edits are one question: each task once, on its latest date', one.moves.map((entry) => `${entry.task_id} ${entry.to}`).join() === 'y 2031-03-13,x 2031-03-14' && one.hidden === 2 && one.finishes.length === 1 && one.finishes[0].to === '2031-03-24', one);
  check('not now tells once for each piece of work, for the edit that holds up the most', oneEachRun(afterEdit(asked, task('c', 'two'), answer([move('z', '2031-03-12')]))).map((entry) => entry.task_id).join() === 'a,c');
  check('an edit put right is not asked about any more', afterEdit(asked, task('a'), null).map((entry) => entry.task_id).join() === 'b' && afterEdit(asked, task('b'), { ...answer([]), needs_reason: false }).length === 1);
  // Every way two lists can lie between each other, page by page.
  const at = (n: number) => new Date(Date.UTC(2031, 0, 1) + n * 60_000).toISOString();
  let wrong = 0;
  for (let mask = 0; mask < 256; mask++) {
    const row = (n: number, kind: string) => ({ id: `${kind}${n}`, kind, created_at: at(8 - n) });
    const all = Array.from({ length: 8 }, (_, n) => row(n, (mask >> n) & 1 ? 'delay' : 'note'));
    const [entries, delays] = [all.filter((entry) => entry.kind === 'note'), all.filter((entry) => entry.kind === 'delay')];
    for (const limit of [1, 3, 5]) for (let offset = 0; offset < 10; offset += limit) {
      const start = Math.max(0, offset - delays.length);
      const page = logPage(entries.slice(start, offset + limit) as never, start, entries.length, delays as never, { offset, limit });
      if (page.map((entry) => entry.id).join() !== all.slice(offset, offset + limit).map((entry) => entry.id).join()) wrong++;
    }
  }
  check('a log with delays in it pages the same however they lie', wrong === 0, { wrong });
}

export async function dateReasons(w: World, check: Check) {
  pure(check);
  const { q, session, v1, people: p, launches, count } = w;
  w.as(LOGINS.owner);
  const create = await import('../../src/app/api/workspace/task-templates/route');
  const use = await import('../../src/app/api/workspace/task-templates/[id]/run/route');
  const oneRun = await import('../../src/app/api/workspace/task-templates/runs/[runId]/route');
  const change = await import('../../src/app/api/workspace/task-templates/runs/[runId]/change/route');
  const undo = await import('../../src/app/api/workspace/task-templates/runs/[runId]/changes/[changeId]/undo/route');
  const settle = await import('../../src/app/api/workspace/task-templates/runs/[runId]/settle/route');
  const reflow = await import('../../src/app/api/workspace/task-templates/runs/[runId]/reflow/route');
  const reasons = await import('../../src/app/api/workspace/delay-reasons/route');
  const taskDelays = await import('../../src/app/api/workspace/tasks/[id]/delays/route');
  const schedule = await import('../../src/app/api/workspace/project-schedule/route');
  const repeat = await import('../../src/app/api/workspace/tasks/[id]/repeat/route');
  const entries = await import('../../src/app/api/workspace/projects/[id]/initiatives/[initiativeId]/entries/route');
  const v1Entries = await import('../../src/app/api/v1/projects/[id]/initiatives/[initiativeId]/entries/route');
  const v1Task = await import('../../src/app/api/v1/tasks/[id]/route');

  const send = (runId: string, body: Loose) => session(change.POST, 'POST', `${templates}/runs/${runId}/change`, { runId }, body);
  const back = (runId: string, changeId: string) => session(undo.POST, 'POST', `${templates}/runs/${runId}/changes/${changeId}/undo`, { runId, changeId });
  const tell = (runId: string, body: Loose) => session(settle.POST, 'POST', `${templates}/runs/${runId}/settle`, { runId }, body);
  const report = (id: string, body: Loose) => session(taskDelays.POST, 'POST', `/api/workspace/tasks/${id}/delays`, { id }, body);
  const read = async (runId: string) => (await session(oneRun.GET, 'GET', `${templates}/runs/${runId}`, { runId })).body?.data?.run as Loose;
  const settings = (body: Loose) => session(reasons.PATCH, 'PATCH', '/api/workspace/delay-reasons', {}, body);
  const list = (await session(reasons.GET, 'GET', '/api/workspace/delay-reasons')).body.data.reasons as Loose[];
  const supplier = list.find((entry) => entry.name === 'Waiting on a supplier or vendor').id as string;
  await settings({ reason_required: false, details_required: false });

  const plan = (await session(create.POST, 'POST', templates, {}, {
    name: 'Lantern walk', key_dates: [{ key: 'start', label: 'Start' }], day_off: 'next',
    items: [
      { key: 'route', title: 'Choose the route', assignee: p.nina, due_in_days: 4 },
      { key: 'permit', title: 'Get the permit', assignee: p.morgan, date_rule: { from: 'route', days: 2 } },
      { key: 'lamps', title: 'Order the lanterns', assignee: p.morgan, date_rule: { from: 'permit', days: 5 } },
      { key: 'band', title: 'Book the band', assignee: p.morgan, due_in_days: 7 },
    ],
  })).body?.data;
  const start = async (name: string, more: Loose = {}) => {
    const answer = await session(use.POST, 'POST', `${templates}/${plan.id}/run`, { id: plan.id }, { project_id: launches, start_date: '2031-03-03', create_initiative: true, initiative: { name, owner_member_id: p.owner }, ...more });
    if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
    return answer.body.data.run.id as string;
  };
  const dates = async (runId: string) => Object.values(await w.stepsOf(runId)).sort((a, b) => ['route', 'permit', 'lamps', 'band'].indexOf(a.item_key) - ['route', 'permit', 'lamps', 'band'].indexOf(b.item_key)).map((step) => String(step.due_date).slice(5)).join(' ');
  const stepsOf = w.stepsOf;
  const historyOf = (runId: string) => count('SELECT count(*)::int AS n FROM pm.task_template_run_changes WHERE run_id = $1', [runId]);
  const told = (memberId: string) => q<Loose>("SELECT title, message, link FROM pm.team_member_notifications WHERE user_id = $1 AND entity_id LIKE '%:waits:%' ORDER BY created_at", [memberId]);
  const PLAN = '03-07 03-11 03-18 03-10';

  // ══ Asked only when others move ════════════════════════════════════════
  const walk = await start('March walk');
  check('it starts on the plan', await dates(walk) === PLAN, await dates(walk));
  let at = await stepsOf(walk);
  const bare = await send(walk, { steps: [{ step: 'route', due_date: '2031-03-12' }] });
  const why = bare.body?.error?.details;
  check('a later date that pushes others is refused without a reason, and nothing is saved', bare.status === 422 && reasonOf(bare) === 'reason_required' && await dates(walk) === PLAN && await historyOf(walk) === 0, said(bare));
  check('the refusal says what would move and which reasons there are', why?.moves?.map((move: Loose) => `${move.title} ${move.from} ${move.to}`).join() === 'Get the permit 2031-03-11 2031-03-14,Order the lanterns 2031-03-18 2031-03-21'
    && why.hidden === 0 && why.late?.days === 3 && why.reasons?.length > 5 && why.reasons.some((entry: Loose) => entry.id === supplier && entry.name) && !why.reasons.some((entry: Loose) => entry.archived), why);
  const dry = await send(walk, { dry_run: true, steps: [{ step: 'route', due_date: '2031-03-12' }] });
  check('looking first says it needs one', dry.status === 200 && dry.body.data.needs_reason === true && (await send(walk, { dry_run: true, steps: [{ step: 'band', due_date: '2031-03-20' }] })).body?.data?.needs_reason === false, said(dry));
  const alone = await send(walk, { steps: [{ step: 'band', due_date: '2031-03-20' }] });
  const sooner = await send(walk, { steps: [{ step: 'route', due_date: '2031-03-05' }] });
  check('a later date that moves nobody, and an earlier one, need none', alone.status === 200 && sooner.status === 200 && await dates(walk) === '03-05 03-07 03-14 03-20', [said(alone), said(sooner), await dates(walk)]);
  for (const [what, delay] of Object.entries({ 'details alone': { details: 'The river rose' }, 'who it waits on alone': { waiting_on: { name: 'Town hall' } }, 'a reason from the list': { reason_id: supplier } })) {
    const runId = await start(`Walk with ${what}`);
    const answer = await send(runId, { steps: [{ step: 'route', due_date: '2031-03-12' }], delay });
    check(`${what} is reason enough`, answer.status === 200 && await dates(runId) === '03-12 03-14 03-21 03-10' && answer.body.data.needs_reason === false, said(answer));
  }
  const whole = await start('April walk');
  check('a later key date is asked about too', reasonOf(await send(whole, { key_dates: { start: '2031-03-10' } })) === 'reason_required' && (await send(whole, { key_dates: { start: '2031-02-24' } })).status === 200);
  const shifted = await start('Older walk');
  const shift = (body: Loose) => session(reflow.POST, 'POST', `${templates}/runs/${shifted}/reflow`, { runId: shifted }, body);
  const shiftBare = await shift({ key_dates: { start: '2031-03-10' } });
  check('the older way to move key dates asks as well', shiftBare.status === 422 && reasonOf(shiftBare) === 'reason_required' && shiftBare.body.error.details.moves.length === 4 && await dates(shifted) === PLAN, said(shiftBare));
  const shiftSaid = await shift({ key_dates: { start: '2031-03-10' }, delay: { details: 'The school asked for a week' } });
  check('and takes the same reason', shiftSaid.status === 200 && await dates(shifted) === '03-14 03-18 03-25 03-17' && await count("SELECT count(*)::int AS n FROM pm.task_delays WHERE run_id = $1 AND details = 'The school asked for a week' AND days = 5", [shifted]) === 1, said(shiftSaid));

  // ══ The switch: every time ═════════════════════════════════════════════
  await settings({ reason_required: true });
  at = await stepsOf(walk);
  check('switched on: a later date is asked about though nothing else moves', reasonOf(await send(walk, { steps: [{ step: 'band', due_date: '2031-03-25' }] })) === 'reason_required');
  check('switched on: only a reason from the list counts', reasonOf(await send(walk, { steps: [{ step: 'band', due_date: '2031-03-25' }], delay: { details: 'Rain' } })) === 'reason_required');
  await q("UPDATE pm.tasks SET due_date = '2031-03-25' WHERE id = $1", [at.band.id]);
  const listEdit = await tell(walk, { task_id: at.band.id, due_from: '2031-03-20' });
  check('switched on: a later date given in a list is asked about after it is saved', listEdit.body?.data?.needs_reason === true && listEdit.body.data.waiting.length === 0, said(listEdit));
  const answered = await report(at.band.id, { reason_id: supplier, due_date: '2031-03-25' });
  check('switched on: and answered for the date it has now', answered.status === 201 && answered.body.data.delay?.due_to === '2031-03-25', said(answered));
  check('switched on: never twice for one date', !(await tell(walk, { task_id: at.band.id, due_from: '2031-03-20' })).body?.data?.needs_reason);
  await q("UPDATE pm.tasks SET due_date = '2031-03-24' WHERE id = $1", [at.band.id]);
  check('switched on: nor for a date that moved earlier', !(await tell(walk, { task_id: at.band.id, due_from: '2031-03-25' })).body?.data?.needs_reason);
  await settings({ reason_required: false });

  // ══ Working days that changed are nobody's delay ═══════════════════════
  const holiday = await start('May walk', { start_date: '2031-04-28' });
  const before = await dates(holiday);
  await q('UPDATE pm.projects SET schedule_calendar = $2 WHERE id = $1', [launches, JSON.stringify({ weekdays: [1, 2, 3, 4, 5], holidays: ['2031-05-05'], policy: 'warn' })]);
  const cal = await read(holiday);
  const accepted = await send(holiday, { update_dates: true });
  check('dates that moved because of a new holiday are accepted without a reason', cal.calendar_changed === true && cal.dates_to_update.length > 0 && cal.update_needs_reason === false && accepted.status === 200 && await dates(holiday) !== before, { said: said(accepted), before, after: await dates(holiday), cal: cal.dates_to_update });
  at = await stepsOf(holiday);
  await q("UPDATE pm.tasks SET due_date = '2031-05-09' WHERE id = $1", [at.route.id]);
  await tell(holiday, { task_id: at.route.id });
  check('a late date after that still needs one', (await read(holiday)).update_needs_reason === true && reasonOf(await send(holiday, { update_dates: true })) === 'reason_required', said(await send(holiday, { update_dates: true, dry_run: true })));
  await q('UPDATE pm.projects SET schedule_calendar = NULL WHERE id = $1', [launches]);

  // ══ Finished late ══════════════════════════════════════════════════════
  const late = await start('Winter walk', { start_date: '2026-11-02' });
  const lateBefore = await dates(late);
  at = await stepsOf(late);
  await q('DELETE FROM pm.team_member_notifications');
  await q("UPDATE pm.tasks SET status = 'done', finished_on = '2026-11-12' WHERE id = $1", [at.route.id]);
  w.as(LOGINS.nina);
  await w.grant(p.nina, ['tasks.read', 'tasks.manage_assigned']);
  const waits = await tell(late, { task_id: at.route.id });
  const left = waits.body?.data;
  check('a late finish is saved, and the later dates wait for a reason', waits.status === 200 && left?.needs_reason === true && left.change_id === null && left.moved.length === 0 && left.waiting.map((move: Loose) => `${move.step} ${move.to}`).join() === 'permit 2026-11-16,lamps 2026-11-23'
    && left.late?.task_id === at.route.id && left.late.days === 4 && await dates(late) === lateBefore && await historyOf(late) === 0, { said: said(waits), dates: await dates(late), lateBefore });
  const showing = await read(late);
  check('they show as dates to update meanwhile', showing.dates_to_update.length === 2 && showing.update_needs_reason === true, showing?.dates_to_update);
  check('nobody is told while the person is being asked', (await told(p.owner)).length === 0);
  await tell(late, { task_id: at.route.id, tell_owner: true });
  await tell(late, { task_id: at.route.id, tell_owner: true });
  const heard = await told(p.owner);
  check('not now: whoever answers for the work is told once', heard.length === 1 && /Winter walk/.test(heard[0].title + heard[0].message) && heard[0].link.includes('/initiatives/'), heard);
  await q("UPDATE pm.team_member_notifications SET is_read = true, done_at = now()");
  await tell(late, { task_id: at.route.id, tell_owner: true });
  check('and not again after they read it', (await told(p.owner)).length === 1);
  const explained = await report(at.route.id, { reason_id: supplier, details: 'The lamps came late' });
  check('the reason moves what waited, in one change that carries it', explained.status === 201 && explained.body.data.template_change?.moved?.length === 2 && await dates(late) === '11-06 11-16 11-23 11-09' && await historyOf(late) === 1 && explained.body.data.delay?.days === 4 && explained.body.data.delay.change_id === explained.body.data.template_change.change_id, { said: said(explained), dates: await dates(late) });
  check('then nothing waits and nothing is asked again', (await read(late)).dates_to_update.length === 0 && !(await tell(late, { task_id: at.route.id })).body?.data?.needs_reason);
  w.as(LOGINS.owner);
  const undone = await back(late, explained.body.data.template_change.change_id);
  check('undo puts the dates back, and they wait again', undone.status === 200 && await dates(late) === lateBefore && (await read(late)).dates_to_update.length === 2, said(undone));
  check('accepting them from the plan needs a reason too', reasonOf(await send(late, { update_dates: true })) === 'reason_required');
  const owned = await send(late, { update_dates: true, delay: { reason_id: supplier } });
  check('and with one it says by how much', owned.status === 200 && await dates(late) === '11-06 11-16 11-23 11-09' && owned.body.data.late?.days === 4, said(owned));

  // A date given in a list, or before the plan was loaded.
  const quick = await start('Quick walk');
  at = await stepsOf(quick);
  await q("UPDATE pm.tasks SET due_date = '2031-03-12' WHERE id = $1", [at.route.id]);
  const quickWaits = await tell(quick, { task_id: at.route.id });
  check('a date changed in a list leaves the others where they are', quickWaits.body?.data?.needs_reason === true && await dates(quick) === '03-12 03-11 03-18 03-10', said(quickWaits));
  const quickSaid = await report(at.route.id, { reason_id: supplier, due_date: '2031-03-12' });
  check('saying why for the date it has moves them', quickSaid.status === 201 && await dates(quick) === '03-12 03-14 03-21 03-10' && quickSaid.body.data.delay?.due_to === '2031-03-12' && await count('SELECT count(*)::int AS n FROM pm.task_delays WHERE run_id = $1', [quick]) === 1, said(quickSaid));
  await q("UPDATE pm.tasks SET due_date = '2031-03-07' WHERE id = $1", [at.route.id]);
  check('put back earlier, the others come back too, unasked', !(await tell(quick, { task_id: at.route.id })).body?.data?.needs_reason && await dates(quick) === PLAN, await dates(quick));

  // ══ The API and its tools ══════════════════════════════════════════════
  const key = await w.key(p.owner, ['tasks.read', 'tasks.manage_all', 'projects.read', 'delays.view', 'initiatives.read', 'initiatives.log', 'templates.manage']);
  const patch = (id: string, body: Loose, by = key) => v1(v1Task.PATCH as never, 'PATCH', `/api/v1/tasks/${id}`, { id }, by, body);
  const api = await start('API walk', { initiative: { name: 'API walk', owner_member_id: p.morgan } });
  at = await stepsOf(api);
  const refused = await patch(at.route.id, { due_date: '2031-03-12', title: 'Pick the route', priority: 'high' });
  const untouched = (await q<Loose>('SELECT title, due_date, priority FROM pm.tasks WHERE id = $1', [at.route.id]))[0];
  check('api: a date that pushes others is refused before anything of the edit is saved', refused.status === 422 && reasonOf(refused) === 'reason_required' && refused.body.error.details.moves.length === 2 && refused.body.error.details.reasons.length > 5 && untouched.title === 'Choose the route' && untouched.due_date === '2031-03-07' && untouched.priority !== 'high' && await dates(api) === PLAN, { said: said(refused), untouched });
  const wrong = await patch(at.route.id, { due_date: '2031-03-12', title: 'Pick the route', delay: { reason_id: '00000000-0000-4000-8000-00000000abcd' } });
  check('api: nor is it saved with a reason that is not on the list', wrong.status === 422 && reasonOf(wrong) === 'unknown_reason' && await dates(api) === PLAN && (await stepsOf(api)).route.title === 'Choose the route', said(wrong));
  const plain = await patch(at.band.id, { due_date: '2031-03-20' });
  check('api: one that pushes nobody is saved as before', plain.status === 200 && plain.body.data.due_date === '2031-03-20', said(plain));
  const one = await patch(at.route.id, { due_date: '2031-03-12', title: 'Pick the route', delay: { waiting_on: { name: 'Town hall' }, details: 'The map is at the printer' } });
  check('api: with its reason it is saved in one call, and the others move', one.status === 200 && one.body.data.title === 'Pick the route' && one.body.data.template_change?.moved?.length === 2 && await dates(api) === '03-12 03-14 03-21 03-20' && await count("SELECT count(*)::int AS n FROM pm.task_delays WHERE run_id = $1 AND via = 'api' AND waiting_name = 'Town hall'", [api]) === 1, said(one));
  const early = await patch(at.route.id, { due_date: '2031-03-11', delay: { details: 'x' } });
  check('api: a reason for an earlier date is refused, unsaved', reasonOf(early) === 'nothing_later' && (await stepsOf(api)).route.due_date === '2031-03-12', said(early));
  await q('DELETE FROM pm.team_member_notifications');
  await q("UPDATE pm.tasks SET due_date = '2026-11-02' WHERE id = $1", [at.lamps.id]);
  const winter = await start('Second winter walk', { start_date: '2026-11-02', initiative: { name: 'Second winter walk', owner_member_id: p.morgan } });
  const w2 = await stepsOf(winter);
  const done = await patch(w2.route.id, { status: 'done', finished_on: '2026-11-12' });
  check('api: finishing late is never refused; the dates wait and its owner is told', done.status === 200 && done.body.data.status === 'done' && done.body.data.template_change?.needs_reason === true && done.body.data.template_change.waiting.length === 2 && (await stepsOf(winter)).permit.due_date === '2026-11-10' && (await told(p.morgan)).length === 1, { said: said(done), told: await told(p.morgan) });
  const w3 = await stepsOf(await start('Third winter walk', { start_date: '2026-11-02' }));
  const doneSaid = await patch(w3.route.id, { status: 'done', finished_on: '2026-11-12', delay: { reason_id: supplier } });
  check('api: finishing late with its reason moves them at once', doneSaid.status === 200 && doneSaid.body.data.template_change?.moved?.length === 2 && !doneSaid.body.data.template_change.needs_reason, said(doneSaid));
  const brushes = (await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, created_by, due_date) VALUES ($1, 'Buy string', $2, '2031-05-05') RETURNING id", [launches, p.owner]))[0].id;
  const loose = await patch(brushes, { due_date: '2031-05-09', delay: { details: 'Sold out' } });
  check('api: a task of its own keeps the reason given with its later date', loose.status === 200 && await count("SELECT count(*)::int AS n FROM pm.task_delays WHERE task_id = $1 AND days = 4 AND details = 'Sold out'", [brushes]) === 1, said(loose));
  const mcp = await start('Tool walk');
  const m = await stepsOf(mcp);
  const toolBare = await w.tool(key, p.owner, 'update_task', { task_id: m.route.id, due_date: '2031-03-12' });
  const toolSaid = await w.tool(key, p.owner, 'update_task', { task_id: m.route.id, due_date: '2031-03-12', delay: { reason_id: supplier } });
  check('tool: update_task is refused the same way, and takes the reason', toolBare.ok === false && JSON.stringify(toolBare).includes('reason_required') && JSON.stringify(toolBare).includes(supplier) && toolSaid.ok === true && await dates(mcp) === '03-12 03-14 03-21 03-10', [toolBare, toolSaid]);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  const audited = JSON.stringify(await q("SELECT request_body, before_snapshot, after_snapshot FROM pm.api_audit_log WHERE method <> 'GET'"));
  check('the audit log keeps that a reason was given, never what', audited.includes('"delay"') && !/at the printer|Town hall|Sold out/.test(audited), audited.match(/.{80}(at the printer|Town hall|Sold out).{40}/)?.[0]);

  // ══ The timeline, an email and a repeat ════════════════════════════════
  const onTimeline = await start('Timeline walk');
  at = await stepsOf(onTimeline);
  const reschedule = async (reason: string) => {
    const body = { project: launches, change: { id: at.route.id, start_date: at.route.start_date, due_date: '2031-03-14' }, original: { start_date: at.route.start_date, due_date: at.route.due_date }, reason };
    const shown = await session(schedule.POST, 'POST', '/api/workspace/project-schedule', {}, { ...body, action: 'preview' });
    return session(schedule.POST, 'POST', '/api/workspace/project-schedule', {}, { ...body, action: 'apply', version: shown.body?.data?.version });
  };
  const silent = await reschedule('');
  const looked = await session(schedule.POST, 'POST', '/api/workspace/project-schedule', {}, { project: launches, action: 'preview', change: { id: at.route.id, start_date: at.route.start_date, due_date: '2031-03-14' }, original: { start_date: at.route.start_date, due_date: at.route.due_date }, reason: '' });
  check('timeline: looking first shows what follows by the template, and that it needs why', looked.body?.data?.needs_reason === true && looked.body.data.follows.map((move: Loose) => `${move.title} ${move.to}`).join() === 'Get the permit 2031-03-18,Order the lanterns 2031-03-25', said(looked));
  check('timeline: moving others later needs a reason', silent.status === 422 && reasonOf(silent) === 'reason_required' && await dates(onTimeline) === PLAN, { ...said(silent), dates: await dates(onTimeline) });
  const spoken = await reschedule('The band is on tour');
  check('timeline: its reason reaches the steps that follow by the template', spoken.status === 200 && (await stepsOf(onTimeline)).lamps.due_date === '2031-03-25' && await count("SELECT count(*)::int AS n FROM pm.task_delays WHERE run_id = $1 AND details = 'The band is on tour'", [onTimeline]) === 1, { ...said(spoken), dates: await dates(onTimeline) });

  const { applyItem, undoItem } = await import('../../src/lib/communications/plans');
  const { resolveMemberAccess } = await import('../../src/lib/api/access');
  const { getServiceClient } = await import('../../src/lib/api/supabase-service');
  const [inboxId, conversationId, messageId, mailPlan] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await q("INSERT INTO pm.inboxes (id, name, address) VALUES ($1, 'Walks', 'walks@studio.example')", [inboxId]);
  await q('INSERT INTO pm.conversations (id, inbox_id, last_message_at) VALUES ($1, $2, now())', [conversationId, inboxId]);
  await q("INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, received_at, subject, kind, auth, delivery, text_body, new_text) VALUES ($1, $2, $3, 'new', 'test', 'w1', 'w1', now(), 'The route', 'person', '{}', 'direct', 'Later please', 'Later please')", [messageId, inboxId, conversationId]);
  await q("INSERT INTO pm.plans (id, message_id, conversation_id, member_id, mode, summary) VALUES ($1, $2, $3, $4, 'live', 'A later date')", [mailPlan, messageId, conversationId, p.owner]);
  const mailed = await start('Mail walk', { initiative: { name: 'Mail walk', owner_member_id: p.morgan } });
  at = await stepsOf(mailed);
  const actor = { db: getServiceClient(), memberId: p.owner, access: (await resolveMemberAccess(getServiceClient(), p.owner))!, channel: 'app' as const, asPerson: true };
  const item = { type: 'update_task' as const, intent: 'change' as const, task_id: at.route.id, changes: { due_date: '2031-03-12' } };
  await q('DELETE FROM pm.team_member_notifications');
  const did = await applyItem(actor, { id: messageId, thread_id: conversationId, inbox_id: inboxId, subject: 'The route' }, item as never);
  check('email: its date is saved, the others wait and the owner is told', await dates(mailed) === '03-12 03-11 03-18 03-10' && !did.followed && (await read(mailed)).dates_to_update.length === 2 && (await told(p.morgan)).length === 1, { did, dates: await dates(mailed), told: await told(p.morgan) });
  const itemId = (await q("INSERT INTO pm.plan_items (plan_id, conversation_id, mode, intent, position, type, payload, state, decision, result) VALUES ($1, $4, 'live', 'change', 0, 'update_task', $2, 'done', 'apply', $3) RETURNING id", [mailPlan, JSON.stringify(item), JSON.stringify(did), conversationId]))[0].id;
  check('email: undoing it leaves nothing waiting', (await undoItem(actor, itemId)).undone === true && await dates(mailed) === PLAN && (await read(mailed)).dates_to_update.length === 0, await dates(mailed));
  const repeated = await start('Monthly walk', { start_date: '2026-03-02' });
  at = await stepsOf(repeated);
  await q('UPDATE pm.tasks SET due_date = NULL, start_date = NULL WHERE id = $1', [at.route.id]);
  const steady = (await stepsOf(repeated)).permit.due_date;
  const repeats = await session(repeat.PUT, 'PUT', `/api/workspace/tasks/${at.route.id}/repeat`, { id: at.route.id }, { recurrence: { freq: 'monthly', interval: 1, month_day: 20 } });
  check('a repeat that dates a step moves nobody later by itself', repeats.status === 200 && (await stepsOf(repeated)).permit.due_date === steady && (await read(repeated)).dates_to_update.length > 0, said(repeats));

  // ══ The section's log ══════════════════════════════════════════════════
  const sectionOf = async (runId: string) => (await q<Loose>('SELECT initiative_id FROM pm.task_template_runs WHERE id = $1', [runId]))[0].initiative_id as string;
  const section = await sectionOf(late);
  const logOf = (query = 'include_delays=true', id = section) => session(entries.GET, 'GET', `/api/workspace/projects/${launches}/initiatives/${id}/entries?${query}`, { id: launches, initiativeId: id });
  await q("INSERT INTO pm.initiative_entries (initiative_id, kind, title, created_by, created_at) SELECT $1, 'note', 'Old note ' || n, $2, now() - interval '1 day' - n * interval '1 minute' FROM generate_series(1, 6) n", [section, p.owner]);
  await q("INSERT INTO pm.initiative_entries (initiative_id, kind, title, created_by, created_at) VALUES ($1, 'decision', 'Newest', $2, now() + interval '1 minute')", [section, p.owner]);
  const read1 = (await logOf()).body?.data;
  const log = read1 && { rows: read1.entries as Loose[], total: read1.meta?.total as number };
  const auto = log?.rows?.find((row: Loose) => row.kind === 'delay');
  check('log: a delay is in it by itself, by time, marked automatic', log?.total === 8 && log.rows[0].title === 'Newest' && log.rows[1].kind === 'delay' && auto.automatic === true && auto.created_by_name === 'Olivia' && auto.reason?.name === 'Waiting on a supplier or vendor' && auto.moved_later === 2 && auto.days === 4, log?.rows?.slice(0, 3));
  check('log: one that was undone is not', log?.rows.filter((row: Loose) => row.kind === 'delay').length === 1);
  const pages = [await logOf('include_delays=true&page=1&limit=3'), await logOf('include_delays=true&page=2&limit=3'), await logOf('include_delays=true&page=3&limit=3')].flatMap((page) => page.body.data.entries as Loose[]);
  check('log: its pages hold everything once, in order', pages.length === 8 && new Set(pages.map((row) => row.id)).size === 8 && pages.every((row, i) => !i || pages[i - 1].created_at >= row.created_at), pages.map((row) => row.title ?? row.kind));
  check('log: a caller that did not ask gets what it always did', (await logOf('')).body.data.meta.total === 7 && (await logOf('kind=note&include_delays=true')).body.data.meta.total === 6);
  const byStep = (await logOf('include_delays=true', await sectionOf(quick))).body.data.entries[0];
  check('log: it names the task that was late and what moved with it', byStep?.kind === 'delay' && byStep.task_title === 'Choose the route' && byStep.moved_later === 2 && byStep.days === 3 && byStep.finish_days === 3, byStep);
  const v1Log = await v1(v1Entries.GET as never, 'GET', `/api/v1/projects/${launches}/initiatives/${section}/entries?include_delays=true`, { id: launches, initiativeId: section }, key);
  const toolLog = await w.tool(key, p.owner, 'list_initiative_entries', { project_id: launches, initiative_id: section, include_delays: true });
  check('log: the API and the tool answer the same', (v1Log.body?.data?.rows ?? v1Log.body?.data)?.some?.((row: Loose) => row.kind === 'delay') && JSON.stringify(toolLog).includes('"automatic":true'), [said(v1Log).error, toolLog]);

  // ══ Someone who sees part of it ════════════════════════════════════════
  const part = await start('Quiet walk');
  at = await stepsOf(part);
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [at.route.id, p.gus]);
  await w.grant(p.gus, ['tasks.read_assigned', 'tasks.manage_assigned', 'initiatives.read', 'initiatives.log', 'delays.view']);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'tasks.read', 'app', 'deny') ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = 'deny'", [p.gus]);
  w.as(LOGINS.gus);
  const gusRefused = await send(part, { steps: [{ step: 'route', due_date: '2031-03-12' }] });
  check('partial: the refusal counts what they may not see and never names it', gusRefused.status === 422 && reasonOf(gusRefused) === 'reason_required' && gusRefused.body.error.details.hidden === 2 && gusRefused.body.error.details.moves.length === 0 && !/permit|lantern/i.test(JSON.stringify(gusRefused.body)), said(gusRefused));
  await q("UPDATE pm.tasks SET due_date = '2031-03-12' WHERE id = $1", [at.route.id]);
  const gusWaits = await tell(part, { task_id: at.route.id });
  check('partial: nor does what waits after an edit', gusWaits.body?.data?.needs_reason === true && gusWaits.body.data.hidden === 2 && gusWaits.body.data.waiting.length === 0 && !/permit|lantern/i.test(JSON.stringify(gusWaits.body)), said(gusWaits));
  const gusSaid = await report(at.route.id, { reason_id: supplier, details: 'Private words', due_date: '2031-03-12' });
  check('partial: they can still say why', gusSaid.status === 201 && !/permit|lantern/i.test(JSON.stringify(gusSaid.body)) && (await stepsOf(part)).permit.due_date === '2031-03-14', said(gusSaid));
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'tasks.read', 'app', 'deny'), ($1, 'tasks.read_assigned', 'app', 'allow') ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = excluded.effect", [p.morgan]);
  await w.grant(p.morgan, ['initiatives.read', 'delays.view']);
  w.as(LOGINS.morgan);
  const partLog = await logOf('include_delays=true', await sectionOf(part));
  check('partial: the log leaves out a delay on a task they cannot open', partLog.status === 200 && partLog.body.data.meta.total === 0 && !/Choose the route|Private words/.test(JSON.stringify(partLog.body)), said(partLog));
  await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key IN ('tasks.read', 'tasks.read_assigned')", [p.morgan]);
  await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1", [p.gus]);
  w.as(LOGINS.owner);
}
