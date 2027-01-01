/**
 * Why work is late, through the real routes, tools and database:
 * npm run test:task-delays.
 *
 * The workspace's reasons and settings, a reason given with a new date or
 * after the fact, corrections, undo, a finish that was late, delays on plain
 * tasks, what a guest or a key may read, the note tasks have always had, who
 * is asked for a new date and when. New code on a database without the update
 * is in verify-template-upgrade.
 */
import { dateReasons } from './lib/date-reasons';
import { checker, day, LOGINS, reasonOf, templateWorld, type Answer, type Loose } from './lib/template-world';
import { settle as workDone } from './lib/after-work';

const { check, finish } = checker('task-delays');
const templates = '/api/workspace/task-templates';
const said = (answer: Answer) => ({ status: answer.status, error: answer.body?.error, data: answer.body?.data });

async function main() {
  const w = await templateWorld();
  const { q, session, v1, people: p, launches, secret, count } = w;
  const create = await import('../src/app/api/workspace/task-templates/route');
  const use = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const change = await import('../src/app/api/workspace/task-templates/runs/[runId]/change/route');
  const changes = await import('../src/app/api/workspace/task-templates/runs/[runId]/changes/route');
  const undo = await import('../src/app/api/workspace/task-templates/runs/[runId]/changes/[changeId]/undo/route');
  const explain = await import('../src/app/api/workspace/task-templates/runs/[runId]/changes/[changeId]/delay/route');
  const settle = await import('../src/app/api/workspace/task-templates/runs/[runId]/settle/route');
  const reasons = await import('../src/app/api/workspace/delay-reasons/route');
  const reason = await import('../src/app/api/workspace/delay-reasons/[id]/route');
  const taskDelays = await import('../src/app/api/workspace/tasks/[id]/delays/route');
  const taskHistory = await import('../src/app/api/workspace/tasks/[id]/schedule-history/route');
  const correct = await import('../src/app/api/workspace/delays/[id]/correct/route');
  const v1Reasons = await import('../src/app/api/v1/delay-reasons/route');
  const v1Settings = await import('../src/app/api/v1/delay-reasons/settings/route');
  const v1Task = await import('../src/app/api/v1/tasks/[id]/route');
  const v1Tasks = await import('../src/app/api/v1/tasks/route');
  const v1TaskDelays = await import('../src/app/api/v1/tasks/[id]/delays/route');
  const v1Delay = await import('../src/app/api/v1/delays/[id]/route');
  const v1Schedule = await import('../src/app/api/v1/projects/[id]/schedule/route');
  const v1Change = await import('../src/app/api/v1/task-templates/runs/[runId]/change/route');

  const list = () => session(reasons.GET, 'GET', '/api/workspace/delay-reasons');
  const add = (body: Loose) => session(reasons.POST, 'POST', '/api/workspace/delay-reasons', {}, body);
  const edit = (id: string, body: Loose) => session(reason.PATCH, 'PATCH', `/api/workspace/delay-reasons/${id}`, { id }, body);
  const settings = (body: Loose) => session(reasons.PATCH, 'PATCH', '/api/workspace/delay-reasons', {}, body);
  const send = (runId: string, body: Loose) => session(change.POST, 'POST', `${templates}/runs/${runId}/change`, { runId }, body);
  const history = async (runId: string) => (await session(changes.GET, 'GET', `${templates}/runs/${runId}/changes?limit=100`, { runId })).body?.data?.rows as Loose[];
  const back = (runId: string, changeId: string) => session(undo.POST, 'POST', `${templates}/runs/${runId}/changes/${changeId}/undo`, { runId, changeId });
  const say = (runId: string, changeId: string, body: Loose) => session(explain.PUT, 'PUT', `${templates}/runs/${runId}/changes/${changeId}/delay`, { runId, changeId }, body);
  const tell = (runId: string, taskId: string) => session(settle.POST, 'POST', `${templates}/runs/${runId}/settle`, { runId }, { task_id: taskId });
  const report = (id: string, body: Loose) => session(taskDelays.POST, 'POST', `/api/workspace/tasks/${id}/delays`, { id }, body);
  const delaysOf = (id: string) => session(taskDelays.GET, 'GET', `/api/workspace/tasks/${id}/delays`, { id });
  const datesOf = (id: string) => session(taskHistory.GET, 'GET', `/api/workspace/tasks/${id}/schedule-history`, { id });
  const fix = (id: string, body: Loose) => session(correct.POST, 'POST', `/api/workspace/delays/${id}/correct`, { id }, body);
  const byName = async (name: string) => ((await list()).body.data.reasons as Loose[]).find((entry) => entry.name === name)?.id as string;
  const task = async (title: string, more: Loose = {}) => {
    const id = (await q<{ id: string }>('INSERT INTO pm.tasks (project_id, title, created_by, due_date, start_date, status, finished_on) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [more.project ?? launches, title, p.owner, more.due ?? null, more.start ?? null, more.status ?? 'todo', more.finished ?? null]))[0].id;
    for (const member of more.who ?? []) await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [id, member]);
    return id;
  };

  await w.grant(p.nina, ['tasks.read', 'tasks.manage_assigned', 'tasks.create']);
  await q("INSERT INTO pm.webhook_endpoints (name, url, secret, events) VALUES ('Harness', 'https://hooks.example/pm', 'whsec_test', ARRAY['task.delay_recorded', 'template.run_changed'])");

  // ══ The reasons ════════════════════════════════════════════════════════
  const first = (await list()).body?.data;
  check('reasons: a workspace starts with a general list', first?.ready === true && first.reasons.length === 17 && first.reasons[0].name === 'Waiting on a supplier or vendor' && first.reasons.at(-1).name === 'Other' && first.reasons.at(-1).needs_details === true, first);
  check('reasons: only a wrong first date is a correction', first?.reasons.filter((entry: Loose) => entry.correction).map((entry: Loose) => entry.name).join() === 'Original date was wrong');
  check('reasons: nothing is required until someone asks for it', first?.settings.reason_required === false && first.settings.details_required === false && first.settings.tell_owner_after === 2, first?.settings);
  const kiln = await add({ name: 'Kiln broke down' });
  check('reasons: a new one goes above Other', kiln.status === 201 && ((await list()).body.data.reasons as Loose[]).slice(-2).map((entry) => entry.name).join() === 'Kiln broke down,Other', said(kiln));
  const twin = await add({ name: 'kiln BROKE down' });
  check('reasons: a name is there once, in any case', twin.status === 409 && reasonOf(twin) === 'name_taken', said(twin));
  check('reasons: an empty or long name is refused', (await add({ name: '   ' })).status === 422 && (await add({ name: 'x'.repeat(81) })).status === 422);
  const moved = await edit(kiln.body.data.id, { position: 1, name: 'The kiln broke' });
  check('reasons: renamed and moved to the top', moved.status === 200 && (await list()).body.data.reasons[0].name === 'The kiln broke', said(moved));
  const away = await edit(kiln.body.data.id, { archived: true });
  check('reasons: archived, it is listed last', away.status === 200 && (await list()).body.data.reasons.at(-1).archived === true, said(away));
  const twinNow = await add({ name: 'The kiln broke' });
  const clash = await edit(kiln.body.data.id, { archived: false });
  check('reasons: its name is free meanwhile, and bringing it back then says so', twinNow.status === 201 && clash.status === 409 && reasonOf(clash) === 'name_taken', said(clash));
  check('reasons: none of them is ever removed', await q('DELETE FROM pm.delay_reasons WHERE id = $1', [kiln.body.data.id]).then(() => false, () => true));
  check('reasons: one that is not there is 404', (await edit('00000000-0000-4000-8000-00000000abcd', { name: 'X' })).status === 404);
  w.as(LOGINS.nina);
  check('reasons: someone who changes tasks reads the list and cannot change it', (await list()).status === 200 && (await add({ name: 'Mine' })).status === 403 && (await edit(kiln.body.data.id, { name: 'Mine' })).status === 403 && (await settings({ reason_required: true })).status === 403);
  w.as(LOGINS.gus);
  check('reasons: a guest who can do neither gets nothing', (await list()).status === 403);
  w.as(LOGINS.owner);
  const [supplier, other, wrongDate, quality] = [await byName('Waiting on a supplier or vendor'), await byName('Other'), await byName('Original date was wrong'), await byName('Rework or quality problem')];

  // ══ A mural ════════════════════════════════════════════════════════════
  const mural = (await session(create.POST, 'POST', templates, {}, {
    name: 'Mural', key_dates: [{ key: 'start', label: 'Start' }], day_off: 'next',
    roles: [{ key: 'paint', label: 'Painter', default_member_id: p.nina }, { key: 'wall', label: 'Wall owner' }],
    items: [
      { key: 'sketch', title: 'Sketch it', role: 'paint', due_in_days: 4 },
      { key: 'prime', title: 'Prime the wall', assignee: p.morgan, date_rule: { from: 'sketch', days: 2 } },
      { key: 'paint', title: 'Paint it', role: 'paint', date_rule: { from: 'prime', days: 5 } },
      { key: 'photo', title: 'Photograph it', assignee: p.morgan, due_in_days: 7 },
    ],
  })).body?.data;
  const start = async (more: Loose = {}) => {
    const answer = await session(use.POST, 'POST', `${templates}/${mural.id}/run`, { id: mural.id }, { project_id: launches, start_date: '2031-03-03', create_initiative: true, initiative: { name: 'Harbour mural', owner_member_id: p.owner }, ...more });
    if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
    return answer.body.data.run.id as string;
  };
  const run = await start();
  let at = await w.stepsOf(run);
  const plan = { sketch: at.sketch.due_date, prime: at.prime.due_date, paint: at.paint.due_date };
  check('it starts on the plan', plan.sketch === '2031-03-07' && plan.prime === '2031-03-11' && plan.paint === '2031-03-18', plan);

  // ══ A reason with the new date ═════════════════════════════════════════
  const later = { steps: [{ step: 'sketch', due_date: '2031-03-12' }] };
  const dry = await send(run, { ...later, dry_run: true });
  check('a dry run says what gets later and by how many working days', dry.body?.data?.late?.task_id === at.sketch.id && dry.body.data.late.days === 3 && dry.body.data.late.from === '2031-03-07' && dry.body.data.late.to === '2031-03-12', said(dry));
  const early = await send(run, { steps: [{ step: 'sketch', due_date: '2031-03-05' }], delay: { reason_id: supplier } });
  check('a reason for a date that moves earlier is refused, and nothing moves', early.status === 422 && reasonOf(early) === 'nothing_later' && (await w.stepsOf(run)).sketch.due_date === plan.sketch, said(early));
  const vague = await send(run, { ...later, delay: { reason_id: other } });
  check('Other asks what happened', vague.status === 422 && reasonOf(vague) === 'details_required', said(vague));
  const archived = await send(run, { ...later, delay: { reason_id: kiln.body.data.id } });
  check('an archived reason cannot be picked', archived.status === 422 && reasonOf(archived) === 'unknown_reason', said(archived));
  const nobody = await send(run, { ...later, delay: { waiting_on: { role: 'plumber' } } });
  check('waiting on a role it does not have is refused, naming the ones it has', nobody.status === 422 && reasonOf(nobody) === 'unknown_role' && /paint, wall/.test(nobody.body.error.message), said(nobody));
  check('and so is someone who is not on the team', reasonOf(await send(run, { ...later, delay: { waiting_on: { member_id: '00000000-0000-4000-8000-00000000abcd' } } })) === 'unknown_member');
  check('waiting on two at once, or saying nothing, is refused', (await send(run, { ...later, delay: { waiting_on: { role: 'wall', name: 'X' } } })).status === 422 && (await send(run, { ...later, delay: {} })).status === 422 && (await send(run, { ...later, delay: { details: '  ' } })).status === 422);
  check('none of those moved or kept anything', (await w.stepsOf(run)).sketch.due_date === plan.sketch && await count('SELECT count(*)::int AS n FROM pm.task_delays') === 0);

  const made = await send(run, { ...later, delay: { reason_id: supplier, waiting_on: { role: 'wall' }, details: 'The deposit bounced twice' } });
  const changeId = made.body?.data?.change_id as string;
  const row = (await q<Loose>('SELECT * FROM pm.task_delays'))[0];
  at = await w.stepsOf(run);
  check('the date and the reason are saved in one go', made.status === 200 && at.sketch.due_date === '2031-03-12' && at.prime.due_date === '2031-03-14' && row.change_id === changeId && row.task_id === at.sketch.id && row.run_id === run
    && row.days === 3 && day(row.due_from) === '2031-03-07' && day(row.due_to) === '2031-03-12' && row.waiting_role === 'wall' && row.waiting_name === 'Wall owner' && row.waiting_member_id === null && row.actor_id === p.owner && row.via === 'app', { made: said(made), row });
  check('only what it started from is a delay: the steps that moved along are not', await count('SELECT count(*)::int AS n FROM pm.task_delays') === 1 && (await delaysOf(at.prime.id)).body.data.length === 0 && (await delaysOf(at.sketch.id)).body.data.length === 1);
  const entry = (await history(run))[0];
  check('the history says what got later and why', entry.late?.title === 'Sketch it' && entry.late.days === 3 && entry.delay?.reason?.name === 'Waiting on a supplier or vendor' && entry.delay.waiting_on?.name === 'Wall owner' && entry.delay.waiting_on.kind === 'role' && entry.delay.details === 'The deposit bounced twice' && entry.can_explain === true, entry);
  const notices = await q<Loose>('SELECT title, message FROM pm.team_member_notifications');
  const hooks = await q<Loose>("SELECT event_type, payload FROM pm.webhook_events WHERE event_type IN ('task.delay_recorded', 'template.run_changed')");
  const log = await q<Loose>('SELECT description, metadata FROM pm.activities');
  check('no notice, webhook or team activity line says why', !/deposit|supplier/i.test(JSON.stringify([notices, hooks, log])));
  const hook = hooks.find((event) => event.event_type === 'task.delay_recorded')?.payload.data;
  check('the webhook names the delay, the task and the days', hook?.delay_id === row.id && hook.task_id === at.sketch.id && hook.days === 3 && hook.change_id === changeId && hook.due_to === '2031-03-12' && hook.corrects === null, hook);
  const dated = (await datesOf(at.prime.id)).body?.data?.entries?.[0];
  check("a step that moved along says why in its own date history", dated?.kind === 'dates' && dated.delay?.reason?.name === 'Waiting on a supplier or vendor' && dated.delay.task_id === at.sketch.id, dated);

  // ══ Putting it right ═══════════════════════════════════════════════════
  const fixed = await fix(row.id, { reason_id: quality, waiting_on: { name: 'Northside Paints' } });
  const newest = fixed.body?.data?.delay_id as string;
  const stored = await q<Loose>('SELECT id, details, corrects, days, waiting_name, change_id, task_id FROM pm.task_delays ORDER BY created_at, corrects NULLS FIRST');
  check('correcting replaces what it says and keeps what it said', fixed.status === 200 && stored.length === 2 && stored[0].details === 'The deposit bounced twice' && stored[1].corrects === row.id && stored[1].details === null && stored[1].days === 3 && stored[1].change_id === changeId && stored[1].waiting_name === 'Northside Paints', { fixed: said(fixed), stored });
  const now = (await delaysOf(at.sketch.id)).body.data;
  check('it still counts once, and says when it was first said', now.length === 1 && now[0].id === newest && now[0].reason.name === 'Rework or quality problem' && !!now[0].first_said_at && now[0].details === null, now);
  const stale = await fix(row.id, { reason_id: supplier });
  check('correcting an old version names the newest', stale.status === 409 && reasonOf(stale) === 'already_corrected' && stale.body.error.details.delay_id === newest, said(stale));
  const again = await say(run, changeId, { reason_id: supplier, details: 'Really the supplier' });
  check('explaining a change that has a reason puts it right too', again.status === 200 && (await delaysOf(at.sketch.id)).body.data[0].details === 'Really the supplier' && await count('SELECT count(*)::int AS n FROM pm.task_delays WHERE corrects IS NULL') === 1, said(again));
  check('what was said cannot be changed or removed in the database', await q("UPDATE pm.task_delays SET details = 'x'").then(() => true, () => true) && await q('DELETE FROM pm.task_delays').then(() => false, () => true));

  // ══ After the fact, and undo ═══════════════════════════════════════════
  await q("UPDATE pm.task_delays SET details = 'Really the supplier' WHERE details = 'x'");
  const quietly = (await send(run, { steps: [{ step: 'photo', due_date: '2031-03-12' }] })).body?.data?.change_id as string;
  const unexplained = (await history(run)).find((e) => e.id === quietly);
  check('a later date without a reason is kept, and can be explained', unexplained?.late?.days === 2 && unexplained.delay === null && unexplained.can_explain === true, unexplained);
  const explained = await say(run, quietly, { waiting_on: { member_id: p.nina } });
  check('said afterwards, it carries the same dates and days', explained.status === 200 && explained.body.data.delay.days === 2 && explained.body.data.delay.waiting_on.name === 'Nina' && explained.body.data.delay.due_to === '2031-03-12' && explained.body.data.delay.change_id === quietly, said(explained));
  const undone = await back(run, quietly);
  const afterUndo = await say(run, quietly, { reason_id: supplier });
  check('an undone change needs no reason', undone.status === 200 && afterUndo.status === 409 && reasonOf(afterUndo) === 'already_undone' && (await history(run)).find((e) => e.id === quietly)?.can_explain === false, said(afterUndo));
  const undoId = (await history(run))[0].id;
  check('nor does a change that made nothing later', reasonOf(await say(run, undoId, { reason_id: supplier })) === 'nothing_later');
  const fresh = await start({ initiative: { name: 'Market mural', owner_member_id: p.owner } });
  const whole = await send(fresh, { key_dates: { start: '2031-03-10' }, delay: { reason_id: wrongDate } });
  const wholeEntry = (await history(fresh))[0];
  check('a later start is the whole plan getting later, not one step', whole.status === 200 && wholeEntry.late?.task_id === null && wholeEntry.late.days === 5 && wholeEntry.delay?.reason?.correction === true && wholeEntry.delay.task_id === null, { whole: said(whole), wholeEntry });

  // ══ Required ═══════════════════════════════════════════════════════════
  check('settings: only what is sent changes', (await settings({ reason_required: true })).body?.data?.tell_owner_after === 2 && (await settings({})).status === 422 && (await settings({ tell_owner_after: 0 })).status === 422);
  at = await w.stepsOf(run);
  const silent = await send(run, { steps: [{ step: 'paint', due_date: '2031-04-30' }] });
  check('required: a later date without a reason is refused, saying what to send', silent.status === 422 && reasonOf(silent) === 'reason_required' && silent.body.error.details.late?.task_id === at.paint.id && (await w.stepsOf(run)).paint.due_date === at.paint.due_date, said(silent));
  check('required: looking first is not refused', (await send(run, { dry_run: true, steps: [{ step: 'paint', due_date: '2031-04-30' }] })).status === 200);
  check('required: who it waits on is not a reason', reasonOf(await send(run, { steps: [{ step: 'paint', due_date: '2031-04-30' }], delay: { waiting_on: { name: 'Rain' } } })) === 'reason_required');
  const sooner = await send(run, { steps: [{ step: 'photo', due_date: '2031-03-06' }] });
  check('required: an earlier date needs none', sooner.status === 200, said(sooner));
  await settings({ details_required: true });
  check('required: details too', reasonOf(await send(run, { steps: [{ step: 'paint', due_date: '2031-04-30' }], delay: { reason_id: supplier } })) === 'details_required');
  // Finished on the task itself, days late: saved already, so asked about and never refused.
  await q("UPDATE pm.tasks SET due_date = '2026-12-01' WHERE id = $1", [at.photo.id]);
  await settings({ reason_required: false, details_required: false });

  // ══ A finish that was late ═════════════════════════════════════════════
  const past = await start({ start_date: '2026-11-02', initiative: { name: 'Bridge mural', owner_member_id: p.owner } });
  let old = await w.stepsOf(past);
  await settings({ reason_required: true });
  for (const [key, on] of [['sketch', '2026-11-06'], ['photo', '2026-11-09'], ['prime', '2026-11-10'], ['paint', '2026-11-24']] as const) {
    await q("UPDATE pm.tasks SET status = 'done', finished_on = $2 WHERE id = $1", [old[key].id, on]);
    const settled = await tell(past, old[key].id);
    check(`finished: ${key} settles without asking first`, settled.status === 200, said(settled));
  }
  await settings({ reason_required: false });
  old = await w.stepsOf(past);
  const ended = (await history(past)).filter((e) => e.late?.task_id === old.paint.id);
  check('finished: the last step is in the history when it moves the end, though nothing follows it', ended.length === 1 && ended[0].kind === 'finished' && ended[0].late.from === '2026-11-17' && ended[0].late.to === '2026-11-24' && ended[0].late.days === 5 && ended[0].can_undo === false && ended[0].can_explain === true, await history(past));
  const nothing = await back(past, ended[0].id);
  check('finished: there is nothing to undo there, and it says what to change', nothing.status === 409 && reasonOf(nothing) === 'nothing_to_undo' && /finished/.test(nothing.body.error.message), said(nothing));
  const whyLate = await report(old.paint.id, { reason_id: supplier, details: 'Paint arrived late' });
  check('finished: saying why on the task explains that change', whyLate.status === 201 && whyLate.body.data.delay.change_id === ended[0].id && whyLate.body.data.delay.days === 5 && (await history(past)).find((e) => e.id === ended[0].id)?.delay?.details === 'Paint arrived late', said(whyLate));
  const punctual = await report(old.photo.id, { reason_id: supplier });
  check('finished on time: there is nothing to explain', punctual.status === 422 && reasonOf(punctual) === 'nothing_later', said(punctual));
  check('finished: no new date for it either', reasonOf(await report(old.paint.id, { reason_id: supplier, due_date: '2026-12-01' })) === 'task_done');

  // ══ On a task ══════════════════════════════════════════════════════════
  const live = await start({ start_date: '2031-06-02', initiative: { name: 'School mural', owner_member_id: p.owner } });
  let steps = await w.stepsOf(live);
  const stepLate = await report(steps.sketch.id, { reason_id: supplier, due_date: '2031-06-11' });
  steps = await w.stepsOf(live);
  check('a step reported late moves what follows it, in one change with one reason', stepLate.status === 201 && stepLate.body.data.delay.days === 3 && stepLate.body.data.template_change.moved.map((m: Loose) => m.step).join() === 'prime,paint' && steps.sketch.due_date === '2031-06-11' && steps.prime.due_date === '2031-06-13' && (await history(live))[0].delay?.id === stepLate.body.data.delay_id, said(stepLate));
  const waiting = await report(steps.prime.id, { waiting_on: { role: 'paint' } });
  check('without a date it shows as delayed and nothing moves', waiting.status === 201 && waiting.body.data.due_date === '2031-06-13' && !!(await w.stepsOf(live)).prime.delayed_since && waiting.body.data.delay.due_to === null && waiting.body.data.delay.waiting_on.member_id === p.nina, said(waiting));
  const answered = await report(steps.prime.id, { reason_id: quality, due_date: '2031-06-16' });
  check('its new date answers that', answered.status === 201 && (await w.stepsOf(live)).prime.delayed_since === null && (await delaysOf(steps.prime.id)).body.data.length === 2, said(answered));
  const plain = await task('Order brushes', { due: '2031-05-05', start: '2031-05-01', who: [p.nina] });
  const pushed = await report(plain, { reason_id: supplier, details: 'Out of stock', due_date: '2031-05-09' });
  check('a task of its own takes a new date and a reason', pushed.status === 201 && pushed.body.data.template_change === null && pushed.body.data.delay.days === 4 && (await q('SELECT due_date FROM pm.tasks WHERE id = $1', [plain]))[0].due_date === '2031-05-09', said(pushed));
  const line = (await datesOf(plain)).body.data.entries[0];
  check('its date history has the line, with why', line?.kind === 'dates' && line.previous_due === '2031-05-05' && line.delay?.details === 'Out of stock', line);
  check('an earlier date is not a delay', reasonOf(await report(plain, { reason_id: supplier, due_date: '2031-05-02' })) === 'nothing_later' && reasonOf(await report(plain, { reason_id: supplier, due_date: '2031-05-09' })) === 'nothing_later');
  const undated = await task('Some day');
  const dateless = await report(undated, { details: 'Nobody has asked for it' });
  check('a task with no date can be delayed too', dateless.status === 201 && dateless.body.data.delay.days === null && !!(await q('SELECT delayed_since FROM pm.tasks WHERE id = $1', [undated]))[0].delayed_since, said(dateless));

  // ══ Who may ════════════════════════════════════════════════════════════
  w.as(LOGINS.nina);
  check('a member says why for their own task', (await report(plain, { details: 'Still out of stock' })).status === 201);
  const notMine = await report(undated, { reason_id: supplier });
  check('not for someone else\'s', notMine.status === 403 && reasonOf(notMine) === 'not_your_task', said(notMine));
  const mineNow = await say(live, (await history(live)).find((e) => e.late?.task_id === steps.sketch.id)!.id, { reason_id: quality });
  check('and explains a change to their own step, made by someone else', mineNow.status === 200, said(mineNow));
  const theirs = (await history(live)).find((e) => e.late?.task_id === steps.prime.id)!;
  check('not one to a step that is not theirs', theirs.can_explain === false && (await say(live, theirs.id, { reason_id: quality })).status === 403);
  const ownersWords = (await q<Loose>('SELECT id FROM pm.task_delays WHERE task_id = $1 AND actor_id = $2', [undated, p.owner]))[0].id as string;
  check('nor what somebody else said about a task that is not theirs', (await fix(ownersWords, { details: 'I know better' })).status === 403);
  w.as(LOGINS.owner);
  const hidden = await task('Quiet work', { project: secret, due: '2031-05-05' });
  const hiddenDelay = (await report(hidden, { details: 'Hush' })).body.data.delay_id as string;
  w.as(LOGINS.morgan);
  check('a project someone cannot open: its delays are not there', (await delaysOf(hidden)).status === 404 && (await fix(hiddenDelay, { details: 'x' })).status === 404 && (await report(hidden, { details: 'x' })).status === 404 && (await datesOf(hidden)).status === 404);

  // ══ Guests ═════════════════════════════════════════════════════════════
  w.as(LOGINS.gus);
  check('guest: no delays at all', (await delaysOf(plain)).status === 403);
  const guestDates = await datesOf(plain);
  check('guest: the dates without why', guestDates.status === 200 && guestDates.body.data.entries.length > 0 && guestDates.body.data.entries.every((e: Loose) => e.delay === null && e.note === null) && !JSON.stringify(guestDates.body).includes('stock'), guestDates.body);
  const browserSees = async (login: (typeof LOGINS)[keyof typeof LOGINS], id: string) => JSON.stringify([
    await w.asBrowser(login, 'SELECT * FROM pm.tasks WHERE id = $1', [id]), await w.asBrowser(login, 'SELECT * FROM pm.task_schedule_events WHERE task_id = $1', [id]),
  ]);
  const lateTask = await task('Late one', { due: '2031-03-03' });
  await q("UPDATE pm.tasks SET delay_note = 'Supplier argued about the price' WHERE id = $1", [lateTask]);
  const guestSees = await browserSees(LOGINS.gus, lateTask);
  check('guest: opens a task that is late, and never reads why in the browser', guestSees.includes('Late one') && !guestSees.includes('argued'), guestSees.slice(0, 300));
  check('member: reads the note in its history', (await browserSees(LOGINS.morgan, lateTask)).includes('argued'));
  for (const table of ['task_delays', 'delay_reasons', 'overdue_prompts']) check(`browser: ${table} is closed to everyone`, await w.asBrowser(LOGINS.owner, `SELECT * FROM pm.${table}`).then(() => false, () => true));
  await w.grant(p.gus, ['delays.view']);
  const allowed = (await delaysOf(plain)).body?.data as Loose[];
  check('guest given View delays: reason, who and days, never the details', allowed?.length === 2 && allowed.some((d) => d.reason?.name === 'Waiting on a supplier or vendor' && d.days === 4) && allowed.every((d) => d.details === null) && allowed.some((d) => d.has_details) && !JSON.stringify(allowed).includes('stock'), allowed);
  w.as(LOGINS.owner);
  const gusTask = await task('Fold the chairs', { due: '2031-03-03', who: [p.gus] });
  const needsDetails = (await list()).body.data.reasons.find((r: Loose) => r.needs_details).id as string;
  const said1 = (await report(gusTask, { reason_id: needsDetails, details: 'The van broke down' })).body.data.delay_id as string;
  w.as(LOGINS.gus);
  await w.grant(p.gus, ['tasks.manage_assigned']);
  const kept1 = await fix(said1, { reason_id: supplier });
  const kept2 = await fix(kept1.body?.data?.delay_id, { reason_id: needsDetails });
  check('guest given View delays: puts a reason right without being told the details', kept1.status === 200 && kept2.status === 200 && kept1.body.data.delay.details === null && !/van/.test(JSON.stringify([kept1.body, kept2.body])), [said(kept1), said(kept2)]);
  w.as(LOGINS.owner);
  check('and the details they could not read are still there', (await delaysOf(gusTask)).body.data[0].details === 'The van broke down' && (await delaysOf(gusTask)).body.data[0].reason.id === needsDetails, (await delaysOf(gusTask)).body.data);
  const cleared = await fix(kept2.body?.data?.delay_id, { reason_id: supplier });
  check('someone who reads them and leaves them out takes them away', cleared.status === 200 && (await delaysOf(gusTask)).body.data[0].details === null, said(cleared));
  // ══ What a partial reader learns, and who may put it right ═════════════
  const party = await start({ start_date: '2031-07-07', initiative: { name: 'Pier mural', owner_member_id: p.morgan } });
  const pier = await w.stepsOf(party);
  await q('DELETE FROM pm.task_assignees WHERE task_id = $1', [pier.photo.id]);
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [pier.photo.id, p.gus]);
  w.as(LOGINS.gus);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'tasks.read', 'app', 'deny'), ($1, 'tasks.read_assigned', 'app', 'allow')", [p.gus]);
  const probe = await report(pier.photo.id, { waiting_on: { role: 'nope' } });
  const known = await report(pier.photo.id, { waiting_on: { role: 'paint' } });
  check('guest: a role of steps they do not see is not named, nor said to exist', probe.status === 422 && reasonOf(probe) === 'unknown_role' && !/paint|wall/i.test(JSON.stringify(probe.body)) && known.status === 422 && reasonOf(known) === 'unknown_role' && !/Painter|Nina/.test(JSON.stringify(known.body)), [said(probe), said(known)]);
  await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key IN ('tasks.read', 'tasks.read_assigned')", [p.gus]);
  w.as(LOGINS.nina);
  const readsAll = await report(pier.sketch.id, { waiting_on: { role: 'nope' } });
  check('someone who reads every task is told which there are', readsAll.status === 422 && /paint, wall/.test(readsAll.body.error.message), said(readsAll));
  const byNina = await report(pier.sketch.id, { reason_id: supplier, due_date: '2031-07-16' });
  w.as(LOGINS.morgan);
  await w.grant(p.morgan, ['tasks.read', 'tasks.manage_assigned', 'delays.view']);
  const pierChange = (await history(party))[0];
  const ownerFix = await say(party, pierChange.id, { reason_id: quality });
  const ownerFix2 = await fix(ownerFix.body?.data?.delay_id, { reason_id: supplier });
  check("the work's owner puts right what someone else said, both ways", byNina.status === 201 && pierChange.can_explain === true && ownerFix.status === 200 && ownerFix2.status === 200, [said(byNina), said(ownerFix), said(ownerFix2)]);
  w.as(LOGINS.gus);
  check('guest given View delays: nor in the browser or the date history', !(await browserSees(LOGINS.gus, lateTask)).includes('argued') && !JSON.stringify((await datesOf(plain)).body).includes('stock'));
  w.as(LOGINS.owner);

  // ══ Keys and tools ═════════════════════════════════════════════════════
  await w.grant(p.gus, ['tasks.read', 'projects.read', 'delays.view'], 'api');
  await w.grant(p.nina, ['tasks.read', 'tasks.manage_assigned', 'projects.read'], 'api');
  const gusKey = await w.key(p.gus, ['tasks.read', 'projects.read', 'delays.view']);
  const seeing = await w.key(p.owner, ['tasks.read', 'tasks.manage_all', 'projects.read', 'delays.view', 'templates.manage', 'tasks.create']);
  const blind = await w.key(p.owner, ['tasks.read', 'tasks.manage_all', 'projects.read']);
  const getTask = (key: string, id: string) => v1(v1Task.GET as never, 'GET', `/api/v1/tasks/${id}`, { id }, key);
  const [full, none, guest] = [await getTask(seeing, lateTask), await getTask(blind, lateTask), await getTask(gusKey, lateTask)];
  check('key: delay_note reads back as it always has, with View delays', full.body?.data?.delay_note === 'Supplier argued about the price' && !!full.body.data.delayed_since, full.body?.data?.delay_note);
  check('key: without it, or for a guest, only that it is late', none.status === 200 && none.body.data.delay_note === null && !!none.body.data.delayed_since && guest.status === 200 && guest.body.data.delay_note === null && !JSON.stringify([none.body, guest.body]).includes('argued'));
  const listed = async (key: string) => ((await v1(v1Tasks.GET as never, 'GET', `/api/v1/tasks?project_id=${launches}&limit=100`, {}, key)).body?.data as Loose[]).find((t) => t.id === lateTask)?.delay_note;
  check('key: the same in the list', await listed(seeing) === 'Supplier argued about the price' && await listed(blind) === null && await listed(gusKey) === null);
  const patched = await v1(v1Task.PATCH as never, 'PATCH', `/api/v1/tasks/${lateTask}`, { id: lateTask }, seeing, { delay_note: 'Now they want a deposit' });
  check('key: writing delay_note works as before', patched.status === 200 && patched.body.data.delay_note === 'Now they want a deposit' && (await delaysOf(lateTask)).body.data.length === 2, said(patched));
  check('and it is never left on the task, where everyone reads it', await count('SELECT count(*)::int AS n FROM pm.tasks WHERE delay_note IS NOT NULL') === 0);
  const resolved = await v1(v1Task.PATCH as never, 'PATCH', `/api/v1/tasks/${lateTask}`, { id: lateTask }, seeing, { delay_note: null });
  check('key: null resolves it', resolved.status === 200 && resolved.body.data.delay_note === null && resolved.body.data.delayed_since === null && (await delaysOf(lateTask)).body.data.length === 2, said(resolved));
  const touched = await v1(v1Task.PATCH as never, 'PATCH', `/api/v1/tasks/${undated}`, { id: undated }, seeing, { title: 'Some fine day' });
  check('an edit that says nothing about it leaves it late', touched.status === 200 && !!touched.body.data.delayed_since && touched.body.data.delay_note === 'Nobody has asked for it', said(touched));
  const scheduleOf = (key: string) => v1(v1Schedule.GET as never, 'GET', `/api/v1/projects/${launches}/schedule?task_id=${plain}`, { id: launches }, key);
  check('key: the date history says why only with View delays, and no details to a guest', JSON.stringify((await scheduleOf(seeing)).body).includes('Out of stock') && !/stock|supplier/i.test(JSON.stringify((await scheduleOf(blind)).body)) && !/stock/i.test(JSON.stringify((await scheduleOf(gusKey)).body)), (await scheduleOf(blind)).body);
  check('key: a task\'s delays need the scope', (await v1(v1TaskDelays.GET as never, 'GET', `/api/v1/tasks/${plain}/delays`, { id: plain }, blind)).status === 403);
  const byBlind = await v1(v1TaskDelays.POST as never, 'POST', `/api/v1/tasks/${plain}/delays`, { id: plain }, blind, { details: 'Told by phone' });
  check('key: it may say why without reading why', byBlind.status === 201 && byBlind.body.data.delay === null && !!byBlind.body.data.delay_id, said(byBlind));
  const one = await v1(v1Delay.GET as never, 'GET', `/api/v1/delays/${row.id}`, { id: row.id }, seeing);
  check('key: a delay by its first id answers what it says now', one.status === 200 && one.body.data.details === 'Really the supplier' && one.body.data.id !== row.id, said(one));
  check('key: a guest gets it without details, and one of a hidden project not at all', (await v1(v1Delay.GET as never, 'GET', `/api/v1/delays/${row.id}`, { id: row.id }, gusKey)).body?.data?.details === null && (await v1(v1Delay.GET as never, 'GET', `/api/v1/delays/${hiddenDelay}`, { id: hiddenDelay }, gusKey)).status === 404);
  check('key: the settings and the list', (await v1(v1Settings.PATCH as never, 'PATCH', '/api/v1/delay-reasons/settings', {}, seeing, { tell_owner_after: 3 })).body?.data?.tell_owner_after === 3 && (await v1(v1Settings.PATCH as never, 'PATCH', '/api/v1/delay-reasons/settings', {}, blind, { tell_owner_after: 3 })).status === 403 && (await v1(v1Reasons.GET as never, 'GET', '/api/v1/delay-reasons', {}, blind)).body?.data?.reasons?.length === 19);
  await settings({ tell_owner_after: 2 });
  const v1Later = await v1(v1Change.POST as never, 'POST', `/api/v1/task-templates/runs/${live}/change`, { runId: live }, seeing, { steps: [{ step: 'paint', due_date: '2031-07-01' }], delay: { reason_id: supplier } });
  check('key: a change with its reason', v1Later.status === 200 && (await history(live))[0].delay?.reason?.id === supplier, said(v1Later));
  const tool = (name: string, args: Loose, key = seeing) => w.tool(key, p.owner, name, args);
  const toolReasons = await tool('list_delay_reasons', {});
  check('tool: list_delay_reasons', JSON.stringify(toolReasons).includes('Waiting on a supplier or vendor'), toolReasons);
  const toolMade = await tool('create_delay_reason', { name: 'Permit office' });
  const toolReason = ((await list()).body.data.reasons as Loose[]).find((e) => e.name === 'Permit office');
  check('tool: create, update and settings', !!toolReason && (await tool('update_delay_reason', { reason_id: toolReason.id, archived: true })).ok === true && (await tool('update_delay_settings', { details_required: false })).ok === true && ((await list()).body.data.reasons as Loose[]).find((e) => e.id === toolReason.id)?.archived === true, toolMade);
  const toolTask = await task('Hire a lift', { due: '2031-05-05' });
  const toolSaid = await tool('report_task_delay', { task_id: toolTask, reason_id: supplier, due_date: '2031-05-08' });
  const toolList = await tool('list_task_delays', { task_id: toolTask });
  const toolId = (await q<Loose>('SELECT id, via FROM pm.task_delays WHERE task_id = $1', [toolTask]))[0];
  check('tool: report, list, get and correct', toolSaid.ok === true && JSON.stringify(toolList).includes(toolId.id) && toolId.via === 'mcp' && (await tool('correct_delay', { delay_id: toolId.id, details: 'The lift was double booked' })).ok === true && JSON.stringify(await tool('get_delay', { delay_id: toolId.id })).includes('double booked'), toolSaid);
  // The audit log is read with another permission: it keeps that a delay was said, never what.
  const viaKey = await v1(v1TaskDelays.POST as never, 'POST', `/api/v1/tasks/${toolTask}/delays`, { id: toolTask }, seeing, { reason_id: supplier, waiting_on: { name: 'Crane and Sons' }, details: 'Their crane is stuck' });
  const viaChange = await v1(v1Change.POST as never, 'POST', `/api/v1/task-templates/runs/${party}/change`, { runId: party }, seeing, { steps: [{ step: 'photo', due_date: '2031-08-11' }], delay: { details: 'Fog on the pier' } });
  await workDone();
  const audited = await q<Loose>("SELECT endpoint, request_body, before_snapshot, after_snapshot FROM pm.api_audit_log WHERE method <> 'GET'");
  const words = JSON.stringify(audited);
  check('audit log: that it was said, never why', viaKey.status === 201 && viaChange.status === 200 && audited.some((row) => String(row.endpoint).includes(`/tasks/${toolTask}/delays`) && row.request_body?.details === '[redacted]' && row.request_body?.waiting_on === '[redacted]')
    && audited.some((row) => String(row.endpoint).endsWith(`/runs/${party}/change`) && row.request_body?.delay?.details === '[redacted]' && row.request_body.steps[0].due_date === '2031-08-11')
    && audited.some((row) => row.request_body?.delay_note === '[redacted]') && !/argued|want a deposit|double booked|Crane and Sons|crane is stuck|Fog on/.test(words), [said(viaKey), said(viaChange), words.match(/.{80}(argued|want a deposit|double booked|Crane and Sons|crane is stuck|Fog on).{40}/)?.[0]]);
  const lastChange = (await history(live))[0].id as string;
  check('tool: explain_template_run_change', (await tool('explain_template_run_change', { run_id: live, change_id: lastChange, reason_id: quality })).ok === true && (await history(live))[0].delay?.reason?.id === quality);

  // ══ Undone, and what someone who may not read it leaves alone ══════════
  const dock = await start({ start_date: '2031-08-04', initiative: { name: 'Dock mural', owner_member_id: p.owner } });
  const dockSteps = await w.stepsOf(dock);
  const lateSince = async () => (await q<Loose>('SELECT delayed_since FROM pm.tasks WHERE id = $1', [dockSteps.sketch.id]))[0].delayed_since;
  await report(dockSteps.sketch.id, { details: 'Nobody can find the key' });
  const markedAt = await lateSince();
  const redated = await send(dock, { steps: [{ step: 'sketch', due_date: '2031-08-13' }], delay: { reason_id: supplier, waiting_on: { name: 'Harbour office' }, details: 'They lost the key' } });
  const clearedAt = await lateSince();
  const dockDelay = (await delaysOf(dockSteps.sketch.id)).body.data[0].id as string;
  await w.grant(p.nina, ['initiatives.read']);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'delays.view', 'app', 'deny') ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = 'deny'", [p.nina]);
  w.as(LOGINS.nina);
  const seen = (await history(dock))[0];
  const ninaSays = await say(dock, redated.body.data.change_id, { reason_id: quality });
  check('someone without View delays is told a reason is there, not which', seen.explained === true && seen.delay === null && seen.can_explain === true && ninaSays.status === 200 && ninaSays.body.data.delay === null, [seen, said(ninaSays)]);
  await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key = 'delays.view'", [p.nina]);
  w.as(LOGINS.owner);
  const afterNina = (await delaysOf(dockSteps.sketch.id)).body.data[0];
  check('and what they did not send stays as it was', afterNina.reason.id === quality && afterNina.waiting_on?.name === 'Harbour office' && afterNina.details === 'They lost the key', afterNina);
  const dockBack = await back(dock, redated.body.data.change_id);
  const left = (await delaysOf(dockSteps.sketch.id)).body.data as Loose[];
  check('undoing a change: its delay no longer counts, and the task is late since when it was', dockBack.status === 200 && left.length === 1 && left[0].details === 'Nobody can find the key' && !!markedAt && !clearedAt && String(await lateSince()) === String(markedAt), { left, markedAt, clearedAt, now: await lateSince() });
  const undoneFix = await fix(afterNina.id, { reason_id: supplier });
  check('nor can it be put right any more', undoneFix.status === 409 && reasonOf(undoneFix) === 'already_undone' && !!dockDelay && (await history(dock)).find((e) => e.id === redated.body.data.change_id)?.delay?.undone === true, said(undoneFix));
  const nul = await report(toolTask, { details: 'The lift\u0000 is stuck' });
  check('a pasted NUL character is left out, not an error', nul.status === 201 && nul.body.data.delay.details === 'The lift is stuck', said(nul));

  // ══ Asked for a new date ═══════════════════════════════════════════════
  await q("UPDATE pm.tasks SET status = 'done' WHERE template_run_id IS NOT NULL");
  await q('DELETE FROM pm.overdue_prompts');
  await q('DELETE FROM pm.team_member_notifications');
  const ask = (when: string) => q<{ n: number }>('SELECT pm.ask_about_late_steps($1::timestamptz) AS n', [when]).then((rows) => rows[0].n);
  const heard = (member: string) => q<Loose>("SELECT title, message, link, entity_type FROM pm.team_member_notifications WHERE user_id = $1 AND entity_type IN ('late_steps', 'unanswered_steps') ORDER BY created_at", [member]);
  const zone = (await q<{ z: string }>('SELECT pm.workspace_timezone() AS z'))[0].z;
  const noon = async (date: string) => (await q<{ t: string }>("SELECT (($1::date + time '12:00') AT TIME ZONE $2)::text AS t", [date, zone]))[0].t;
  const asked = await start({ start_date: '2031-09-01', initiative: { name: 'Station mural', owner_member_id: p.owner } });
  // Friday the 5th: Sketch it. Monday the 8th: Photograph it.
  check('asked: not before it is late', await ask(await noon('2031-09-05')) === 0);
  check('asked: not on a weekend', await ask(await noon('2031-09-06')) === 0 && await ask(await noon('2031-09-07')) === 0);
  check('asked: not at night', await ask((await q<{ t: string }>("SELECT (('2031-09-08'::date + time '06:30') AT TIME ZONE $1)::text AS t", [zone]))[0].t) === 0);
  check('asked: the first working day after, once', await ask(await noon('2031-09-08')) === 1 && await ask(await noon('2031-09-08')) === 0 && await ask(await noon('2031-09-09')) === 1);
  const [ninaHeard, morganHeard] = [await heard(p.nina), await heard(p.morgan)];
  check('asked: whoever has the step, in one message that opens it', ninaHeard.length === 1 && ninaHeard[0].title === 'When will this be done?' && ninaHeard[0].message === 'Station mural: Sketch it was due September 5.' && ninaHeard[0].link.startsWith('/tasks/') && morganHeard.length === 1 && /Photograph it/.test(morganHeard[0].message), { ninaHeard, morganHeard });
  check('asked: its owner is told after two working days without an answer', (await heard(p.owner)).length === 0 && await ask(await noon('2031-09-10')) > 0 && (await heard(p.owner)).length === 1 && (await heard(p.owner))[0].message === 'Station mural: Sketch it was due September 5.' && (await heard(p.owner))[0].title === 'A late step has no new date', await heard(p.owner));
  const askedSteps = await w.stepsOf(asked);
  await report(askedSteps.photo.id, { details: 'Rained off' });
  check('asked: a step someone explained is not told about', await ask(await noon('2031-09-11')) >= 0 && await ask(await noon('2031-09-12')) >= 0 && !(await heard(p.owner)).some((n) => /Photograph/.test(n.message)), await heard(p.owner));
  await q('DELETE FROM pm.team_member_notifications');
  await send(asked, { steps: [{ step: 'sketch', due_date: '2031-09-12' }], delay: { details: 'The wall was wet' } });
  check('asked: a new date that is missed too is a new question', await ask(await noon('2031-09-15')) > 0 && (await heard(p.nina))[0]?.message.includes('September 12'), await heard(p.nina));
  await settings({ tell_owner_after: null });
  check('asked: never told when the workspace says so', await ask(await noon('2031-09-16')) + await ask(await noon('2031-09-22')) + await ask(await noon('2031-09-30')) >= 0 && (await heard(p.owner)).length === 0, await heard(p.owner));
  await settings({ tell_owner_after: 2 });
  await q("UPDATE pm.tasks SET status = 'done' WHERE template_run_id = $1", [asked]);
  await q('DELETE FROM pm.team_member_notifications');
  const loose = await start({ start_date: '2031-10-06', initiative: { name: 'Library mural', owner_member_id: p.owner } });
  const looseSteps = await w.stepsOf(loose);
  await q('DELETE FROM pm.task_assignees WHERE task_id IN ($1, $2)', [looseSteps.sketch.id, looseSteps.photo.id]);
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [looseSteps.photo.id, p.rex]);
  check('asked: a step nobody has, or only an agent, goes to its owner, two of them in one message', await ask(await noon('2031-10-14')) === 1 && (await heard(p.owner))[0].title === '2 steps need a new date' && (await heard(p.owner))[0].link === '/my-tasks', await heard(p.owner));
  check('asked: with several late, it says which piece of work the first is in', /^Library mural: .+ was due .+, and 1 more\.$/.test((await heard(p.owner))[0].message), await heard(p.owner));
  check('asked: an owner who was asked is not told the same again', await ask(await noon('2031-10-16')) >= 0 && await ask(await noon('2031-10-17')) >= 0 && (await heard(p.owner)).length === 1, await heard(p.owner));
  await q("UPDATE pm.tasks SET status = 'done' WHERE template_run_id = $1 AND id NOT IN ($2, $3)", [loose, looseSteps.sketch.id, looseSteps.photo.id]);
  // The same day, another step turns late: one message a day, so it waits for the next.
  await q("UPDATE pm.tasks SET due_date = '2031-10-14' WHERE id = $1", [looseSteps.photo.id]);
  const morning = await ask(await noon('2031-10-20'));
  await q("UPDATE pm.tasks SET due_date = '2031-10-17' WHERE id = $1", [looseSteps.sketch.id]);
  check('asked: once a day, and what turns late after it is asked the next', morning === 1 && await ask(await noon('2031-10-20')) === 0 && await ask(await noon('2031-10-21')) === 1, await heard(p.owner));
  await q('DELETE FROM pm.overdue_prompts');
  await q('DELETE FROM pm.team_member_notifications');
  const quiet = await start({ start_date: '2026-03-02', notify: false, initiative: { name: 'Old mural', owner_member_id: p.owner } });
  const quietAsked = await q<Loose>('SELECT quiet FROM pm.overdue_prompts');
  await q("UPDATE pm.initiatives SET status = 'paused' WHERE name <> 'Old mural'");
  check('asked: work started quietly asks nobody about steps already late, today or later', quietAsked.length === 4 && quietAsked.every((row) => row.quiet) && await ask(await noon('2031-10-22')) === 0 && await ask(await noon('2031-10-29')) === 0 && (await heard(p.nina)).length === 0, quietAsked);
  await send(quiet, { steps: [{ step: 'photo', due_date: '2031-10-29' }], notify: false });
  check('asked: a date someone gives such a step later is asked about when it is missed', await ask(await noon('2031-10-30')) === 1 && /Photograph/.test((await heard(p.morgan))[0]?.message), await heard(p.morgan));
  await q("UPDATE pm.initiatives SET status = 'active' WHERE name = 'Library mural'");
  await q("UPDATE pm.initiatives SET status = 'on_hold' WHERE name = 'Library mural'").catch(() => q("UPDATE pm.initiatives SET status = 'paused' WHERE name = 'Library mural'"));
  check('asked: nothing while the work is paused', await ask(await noon('2031-10-28')) === 0);
  w.as(LOGINS.owner);
  await dateReasons(w, check);
  await w.close();

  finish();
}

void main().catch((error) => { console.error(error); process.exit(1); });
