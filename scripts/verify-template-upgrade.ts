/**
 * New code on a database that has not had the live templates update yet: an
 * install updates the app first, and nothing people already use may stop.
 * Templates, runs, schedules and task repeats read and save as before; only
 * what the update adds says it needs it. Then the update is applied to that
 * same database, twice, and the new parts work on the rows that were there.
 *
 *   npm run -s test:template-upgrade
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCHEMA_PATH } from './full-schema-db';
import { checker, reasonOf, templateWorld, type Loose } from './lib/template-world';

const { check, finish } = checker('template-upgrade');

async function main() {
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  const at = schema.search(/\n-- =+\n-- LIVE TEMPLATES \(/);
  if (at < 0) throw new Error('schema.sql has no LIVE TEMPLATES section');
  const w = await templateWorld({ schemaSql: schema.slice(0, at) });
  const { people: p, launches, q, session } = w;
  const base = '/api/workspace/task-templates';
  const all = await import('../src/app/api/workspace/task-templates/route');
  const one = await import('../src/app/api/workspace/task-templates/[id]/route');
  const run = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const preview = await import('../src/app/api/workspace/task-templates/[id]/preview/route');
  const timers = await import('../src/app/api/workspace/task-templates/[id]/schedules/route');
  const schedules = await import('../src/app/api/workspace/schedules/route');
  const schedule = await import('../src/app/api/workspace/schedules/[id]/route');
  const repeat = await import('../src/app/api/workspace/tasks/[id]/repeat/route');
  const drafts = await import('../src/app/api/workspace/task-templates/[id]/drafts/route');
  const days = await import('../src/app/api/workspace/working-days/route');
  const { runDueSchedules } = await import('../src/lib/api/schedules');
  const { createClient } = await import('@supabase/supabase-js');
  const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, 'fake-service-key', { db: { schema: 'pm' }, auth: { persistSession: false } }) as never;
  const ok = (answer: { status: number }) => answer.status === 200 || answer.status === 201;
  const say = (answer: Loose) => ({ status: answer.status, error: answer.body?.error });
  const items = [{ key: 'a', title: 'Wash', due_in_days: 0 }, { key: 'b', title: 'Dry', due_in_days: 1, depends_on: ['a'] }];

  // ══ Before the update ══════════════════════════════════════════════════
  const made = await session(all.POST, 'POST', base, {}, { name: 'Laundry', items });
  const id = made.body?.data?.id as string;
  const listed = await session(all.GET, 'GET', `${base}?limit=100`);
  const opened = await session(one.GET, 'GET', `${base}/${id}`, { id });
  const saved = await session(one.PATCH, 'PATCH', `${base}/${id}`, { id }, { name: 'Wash day' });
  check('before: a template is made, listed, opened and changed', [made, listed, opened, saved].every(ok) && listed.body.data.templates?.length === 1 && saved.body.data.name === 'Wash day', [made, listed, opened, saved].map(say));
  const seen = await session(preview.POST, 'POST', `${base}/${id}/preview`, { id }, { project_id: launches, start_date: '2031-03-03' });
  check('before: and previewed', ok(seen) && seen.body.data.ok === true, say(seen));
  const used = await session(run.POST, 'POST', `${base}/${id}/run`, { id }, { project_id: launches, start_date: '2031-03-03' });
  check('before: using one works, or says it needs the update, and never half of it', used.status === 201
    || (used.status === 503 && reasonOf(used) === 'migration_pending' && (await q('SELECT 1 FROM pm.tasks')).length === 0), say(used));
  const runs = used.status === 201;
  const weekly = { recurrence: { freq: 'weekly', interval: 1, weekdays: [1] }, start_date: '2031-03-03', timezone: 'UTC' };
  const timer = await session(timers.POST, 'POST', `${base}/${id}/schedules`, { id }, { ...weekly, project_id: launches });
  const timerId = timer.body?.data?.id as string;
  const timerList = await session(schedules.GET, 'GET', '/api/workspace/schedules');
  const timerEdit = await session(schedule.PATCH, 'PATCH', `/api/workspace/schedules/${timerId}`, { id: timerId }, { end_date: '2031-12-31' });
  check('before: a schedule is made, listed and changed', [timer, timerList, timerEdit].every(ok), [timer, timerList, timerEdit].map(say));
  const taskId = (await q<{ id: string }>("INSERT INTO pm.tasks (title, project_id, due_date) VALUES ('Water plants', $1, '2031-03-03') RETURNING id", [launches]))[0].id;
  const repeats = await session(repeat.PUT, 'PUT', `/api/workspace/tasks/${taskId}/repeat`, { id: taskId }, { recurrence: { freq: 'daily', interval: 1 }, mode: 'schedule', timezone: 'UTC' });
  check('before: a task repeats', ok(repeats), say(repeats));
  await runDueSchedules(service, new Date('2031-03-03T12:00:00Z'));
  const outcomes = await q<Loose>('SELECT s.kind, o.status, o.error FROM pm.schedule_occurrences o JOIN pm.schedules s ON s.id = o.schedule_id ORDER BY s.kind');
  check('before: the scheduler runs, and a repeat makes its copy', outcomes.some((o) => o.kind !== 'template' && o.status === 'created'), outcomes);
  const waiting = (await q<Loose>('SELECT status, next_run_at FROM pm.schedules WHERE id = $1', [timerId]))[0];
  check('before: a template schedule runs, or stays due until the update is there: never failed, never paused', waiting.status === 'active' && (runs || !outcomes.some((o) => o.kind === 'template')), { outcomes, waiting });
  await w.grant(p.morgan, ['templates.manage', 'tasks.create', 'tasks.read', 'tasks.manage_all', 'projects.read']);
  const draft = await session(drafts.POST, 'POST', `${base}/${id}/drafts`, { id }, { project_id: launches, start_date: '2031-03-10', asked_to: p.morgan });
  check('before: a draft is offered, or says it needs the update', ok(draft) || reasonOf(draft) === 'migration_pending', say(draft));

  const lead = { inputs: [{ key: 'dry', label: 'Drying time', unit: 'days', default: 2 }] };
  const early = await session(one.PATCH, 'PATCH', `${base}/${id}`, { id }, lead);
  check('before: a lead time says it needs the update, and is not quietly dropped', early.status === 503 && reasonOf(early) === 'migration_pending' && /database update/.test(early.body.error.message), say(early));
  const unset = await session(days.GET, 'GET', '/api/workspace/working-days');
  const set = await session(days.PUT, 'PUT', '/api/workspace/working-days', {}, { calendar: { weekdays: [1, 2, 3] } });
  check('before: the working days read as not ready, and refuse a change', unset.body?.data?.ready === false && set.status === 409 && reasonOf(set) === 'migration_required', [unset.body, say(set)]);

  // Why work is late: the note tasks have always had is kept, and only the new parts wait.
  const reasons = await import('../src/app/api/workspace/delay-reasons/route');
  const delays = await import('../src/app/api/workspace/tasks/[id]/delays/route');
  const dateHistory = await import('../src/app/api/workspace/tasks/[id]/schedule-history/route');
  const v1Task = await import('../src/app/api/v1/tasks/[id]/route');
  const key = await w.key(p.owner, ['tasks.read', 'tasks.manage_all', 'projects.read']);
  const note = (body?: Loose) => w.v1((body ? v1Task.PATCH : v1Task.GET) as never, body ? 'PATCH' : 'GET', `/api/v1/tasks/${taskId}`, { id: taskId }, key, body);
  const noReasons = await session(reasons.GET, 'GET', '/api/workspace/delay-reasons');
  const noDelay = await session(delays.POST, 'POST', `/api/workspace/tasks/${taskId}/delays`, { id: taskId }, { details: 'Frost' });
  check('before: the delay reasons read as not ready, and saying why says it needs the update', noReasons.body?.data?.ready === false && noDelay.status === 503 && reasonOf(noDelay) === 'migration_pending', [say(noReasons), say(noDelay)]);
  const noted = await note({ delay_note: 'The hose froze' });
  const dated = await session(dateHistory.GET, 'GET', `/api/workspace/tasks/${taskId}/schedule-history`, { id: taskId });
  check('before: a delay note is written, and its line is in the date history', ok(noted) && (await q('SELECT delay_note FROM pm.tasks WHERE id = $1', [taskId]))[0].delay_note === 'The hose froze' && dated.body?.data?.entries?.[0]?.note === 'The hose froze', [say(noted), dated.body]);
  const stamp = (await q<Loose>('SELECT updated_at::text, delayed_since::text FROM pm.tasks WHERE id = $1', [taskId]))[0];

  // ══ The update, on that database, twice ════════════════════════════════
  const folder = join(__dirname, '..', 'supabase', 'migrations');
  const file = readdirSync(folder).find((name) => name.endsWith('_live_templates.sql'))!;
  const sql = readFileSync(join(folder, file), 'utf8');
  await w.db.exec('RESET ROLE');
  const rows = async () => JSON.stringify(await q('SELECT id, name, version, items FROM pm.task_templates ORDER BY id')) + JSON.stringify(await q('SELECT id, status, next_on FROM pm.schedules ORDER BY id')) + (await q('SELECT 1 FROM pm.tasks')).length;
  const before = await rows();
  for (const time of ['once', 'twice']) {
    await w.db.exec(`BEGIN; ${sql}; COMMIT;`);
    check(`the update applies ${time} and changes nothing that was there`, await rows() === before);
  }

  const kept = (await q<Loose>('SELECT delay_note, updated_at::text, delayed_since::text FROM pm.tasks WHERE id = $1', [taskId]))[0];
  const words = await q<Loose>('SELECT details, created_at::text FROM pm.task_delays');
  check('the update moves the note off the task, once, with its day, and leaves the task as it was', kept.delay_note === null && kept.updated_at === stamp.updated_at && kept.delayed_since === stamp.delayed_since && words.length === 1 && words[0].details === 'The hose froze' && words[0].created_at === stamp.delayed_since, { kept, stamp, words });
  check('the reasons are there once', (await q('SELECT 1 FROM pm.delay_reasons')).length === 17);
  check('nobody is asked about work that was late before', (await q('SELECT 1 FROM pm.overdue_prompts')).length === (await q('SELECT 1 FROM pm.late_template_steps(current_date)')).length);

  // A server remembers that the update was missing for half a minute.
  const clock = Date.now;
  Date.now = () => clock() + 31_000;
  const after = await session(one.PATCH, 'PATCH', `${base}/${id}`, { id }, { ...lead, items: [items[0], { key: 'b', title: 'Dry', depends_on: ['a'], date_rule: { from: 'a', input: { key: 'dry', sign: 1 } } }] });
  const again = await session(run.POST, 'POST', `${base}/${id}/run`, { id }, { project_id: launches, start_date: '2031-03-03' });
  const steps = again.status === 201 ? await w.stepsOf(again.body.data.run.id) : {};
  check('after: the same template takes a lead time and runs by it', ok(after) && steps.b?.due_date === '2031-03-05', [say(after), say(again), steps.b?.due_date]);
  check('after: the working days can be set', ok(await session(days.PUT, 'PUT', '/api/workspace/working-days', {}, { calendar: { weekdays: [1, 2, 3] } })));
  await runDueSchedules(service, new Date('2031-03-10T12:00:00Z'));
  const next = (await q<Loose>('SELECT status, error FROM pm.schedule_occurrences WHERE schedule_id = $1 ORDER BY scheduled_for DESC LIMIT 1', [timerId]))[0];
  check('after: the schedule from before runs', next?.status === 'created', next);
  const nowSaid = await session(delays.POST, 'POST', `/api/workspace/tasks/${taskId}/delays`, { id: taskId }, { details: 'Frost again' });
  check('after: saying why works, and both are listed', nowSaid.status === 201 && (await session(delays.GET, 'GET', `/api/workspace/tasks/${taskId}/delays`, { id: taskId })).body.data.length === 2, say(nowSaid));
  Date.now = clock;

  // Run again later, before anyone was asked: a step that got late since still gets its question.
  await q('DELETE FROM pm.overdue_prompts');
  await q("UPDATE pm.tasks SET due_date = current_date - 3 WHERE id = $1", [steps.b?.id]);
  await w.db.exec('RESET ROLE');
  await w.db.exec(`BEGIN; ${sql}; COMMIT;`);
  const late = await q('SELECT 1 FROM pm.late_template_steps(current_date)');
  check('the update run again leaves steps that got late since to be asked about', late.length > 0 && !(await q('SELECT 1 FROM pm.overdue_prompts')).length, late.length);
  await w.close();
}

main().then(finish, (error) => { console.error(error); process.exit(1); });
