/**
 * Templates whose steps are dated from each other, over the real routes and
 * services on the full schema (scripts/lib/template-world.ts). The date rules
 * themselves are proven in test:template-dates; every date here was counted by
 * hand on a calendar.
 * - Saved, read, versioned and restored whole, in the app, the API and MCP; a
 *   caller that does not know lead times or day_off leaves them alone.
 * - Mistakes are refused by name before anything is saved or made.
 * - A preview answers the dates the run then writes; the run keeps the lead
 *   times and the day-off setting it started with, and the project's calendar
 *   counts.
 * - Drafts, schedules and a change of dates use the same rules.
 *
 *   npm run -s test:template-date-runs
 */
import { CRAFT_FAIR_EXAMPLE } from '../src/lib/task-template-schema';
import { keyFromLabel } from '../src/lib/task-templates';
import { checker, LOGINS, templateWorld, type Answer, type Loose } from './lib/template-world';
import { schedulesAtRiskLines } from '../src/lib/template-ui';

const { check, finish } = checker('template-date-runs');
const codes = (answer: Answer) => (answer.body?.error?.details?.errors ?? answer.body?.data?.errors ?? []).map((e: Loose) => e.code).sort().join();

async function main() {
  const w = await templateWorld();
  const { people: p, launches, other, session, q, count } = w;
  const all = await import('../src/app/api/workspace/task-templates/route');
  const one = await import('../src/app/api/workspace/task-templates/[id]/route');
  const run = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const preview = await import('../src/app/api/workspace/task-templates/[id]/preview/route');
  const validate = await import('../src/app/api/workspace/task-templates/validate/route');
  const versions = await import('../src/app/api/workspace/task-templates/[id]/versions/[version]/route');
  const restore = await import('../src/app/api/workspace/task-templates/[id]/versions/[version]/restore/route');
  const reflow = await import('../src/app/api/workspace/task-templates/runs/[runId]/reflow/route');
  const drafts = await import('../src/app/api/workspace/task-templates/[id]/drafts/route');
  const approve = await import('../src/app/api/workspace/task-templates/drafts/[draftId]/approve/route');
  const schedules = await import('../src/app/api/workspace/task-templates/[id]/schedules/route');
  const oneSchedule = await import('../src/app/api/workspace/schedules/[id]/route');
  const v1One = await import('../src/app/api/v1/task-templates/[id]/route');
  const v1All = await import('../src/app/api/v1/task-templates/route');
  const v1Run = await import('../src/app/api/v1/task-templates/[id]/run/route');
  const base = '/api/workspace/task-templates';
  const create = (body: Loose) => session(all.POST, 'POST', base, {}, body);
  const read = async (id: string) => (await session(one.GET, 'GET', `${base}/${id}`, { id })).body.data;
  const patch = (id: string, body: Loose) => session(one.PATCH, 'PATCH', `${base}/${id}`, { id }, body);
  const runPlan = (id: string, body: Loose) => session(run.POST, 'POST', `${base}/${id}/run`, { id }, { project_id: launches, ...body });
  const see = (id: string, body: Loose) => session(preview.POST, 'POST', `${base}/${id}/preview`, { id }, { project_id: launches, ...body });
  // A later start moves other tasks later, so it says why.
  const change = (runId: string, body: Loose) => session(reflow.POST, 'POST', `${base}/runs/${runId}/reflow`, { runId }, { delay: { details: 'The hall was double booked' }, ...body });
  const dates = async (runId: string) => Object.fromEntries(Object.entries(await w.stepsOf(runId)).map(([key, step]) => [key, step.start_date ? `${step.start_date}>${step.due_date}` : step.due_date]));
  const same = (a: unknown, b: Record<string, unknown>) => JSON.stringify(Object.entries(a as object).sort()) === JSON.stringify(Object.entries(b).sort());

  // ══ Saving ═════════════════════════════════════════════════════════════
  const made = await create(CRAFT_FAIR_EXAMPLE);
  const fair = made.body?.data?.id as string;
  const saved = await read(fair);
  const delivery = saved.items.find((i: Loose) => i.key === 'delivery');
  check('saving: rules, lead times and the day-off setting are kept as sent', made.status === 201 && saved.day_off === 'next'
    && saved.inputs?.[0]?.key === 'print_lead' && saved.inputs[0].default === 3 && saved.inputs[0].unit === 'weeks'
    && delivery.date_rule.from === 'proof' && delivery.date_rule.days === 1 && delivery.date_rule.input.key === 'print_lead' && delivery.date_rule.not_before[0].from === 'venue'
    && delivery.due_in_days == null && delivery.anchor == null, { status: made.status, error: made.body?.error, inputs: saved?.inputs, delivery });
  const again = await patch(fair, { items: saved.items, inputs: saved.inputs, day_off: saved.day_off, fields: saved.fields, roles: saved.roles, key_dates: saved.key_dates });
  check('saving: sending back what was read changes nothing', again.status === 200 && again.body.data.version === saved.version, { status: again.status, version: again.body?.data?.version, error: again.body?.error });
  const renamed = await patch(fair, { name: 'Spring craft fair' });
  check('saving: a caller that does not send lead times leaves them', renamed.status === 200 && renamed.body.data.inputs.length === 1 && renamed.body.data.day_off === 'next', renamed.body);
  const six = await patch(fair, { inputs: [{ key: 'print_lead', label: 'Print lead time', default: 6 }], day_off: 'previous' });
  check('saving: changing only a default or the day-off setting is a new version', six.status === 200 && six.body.data.version === saved.version + 2 && six.body.data.day_off === 'previous', { version: six.body?.data?.version, was: saved.version });
  const was = (await session(versions.GET, 'GET', `${base}/${fair}/versions/${saved.version}`, { id: fair, version: String(saved.version) })).body?.data;
  check('saving: the version before still reads as it was', was?.inputs?.[0]?.default === 3 && was.day_off === 'next' && was.items[2].date_rule?.from === 'proof', was);
  const back = await session(restore.POST, 'POST', `${base}/${fair}/versions/${saved.version}/restore`, { id: fair, version: String(saved.version) }, {});
  check('saving: restoring it brings the lead time and the setting back', back.status === 200 && back.body.data.inputs[0].default === 3 && back.body.data.day_off === 'next', back.body?.error ?? back.body?.data?.inputs);

  const items = (...rules: Loose[]) => ({ name: 'Bad', items: [{ key: 'a', title: 'A', due_in_days: 1 }, { key: 'b', title: 'B', ...rules[0] }, ...(rules[1] ? [{ key: 'c', title: 'C', ...rules[1] }] : [])] });
  const refused: [string, Loose, string][] = [
    ['a loop', items({ date_rule: { from: 'c', days: 1 } }, { date_rule: { from: 'b', days: 1 } }), 'date_rule_cycle'],
    ['a loop through a limit', items({ date_rule: { from: 'a', not_before: [{ from: 'c' }] } }, { date_rule: { from: 'b' } }), 'date_rule_cycle'],
    ['a step that is not there', items({ date_rule: { from: 'zz' } }), 'unknown_date_source'],
    ['a rule and days from a key date', items({ due_in_days: 3, date_rule: { from: 'a' } }), 'date_rule_conflict'],
    ['calendar days with weeks', items({ date_rule: { from: 'a', weeks: 1, calendar_days: 2 } }), 'lag_units_conflict'],
    ['a lead time nobody declared', items({ date_rule: { from: 'a', input: { key: 'lead', sign: 1 } } }), 'unknown_input'],
  ];
  const before = await count('SELECT count(*)::int AS n FROM pm.task_templates');
  for (const [what, body, code] of refused) {
    const saving = await create(body);
    const asked = await session(validate.POST, 'POST', `${base}/validate`, {}, { template: body });
    check(`saving: ${what} is refused by name, and checking says the same`, saving.status === 422 && codes(saving).split(',').includes(code)
      && asked.status === 200 && asked.body.data.valid === false && codes(asked).split(',').includes(code), { status: saving.status, codes: codes(saving), asked: codes(asked), body: saving.body?.error?.message });
  }
  for (const [what, rule] of Object.entries({
    'part of a working day': { from: 'a', days: 1.5 }, 'three decimals of a week': { from: 'a', weeks: 1.125 }, 'a week count past any calendar': { from: 'a', weeks: 1e9 },
    'words for a number': { from: 'a', days: '3' }, 'no working days': { from: 'a', work_days: 0 }, 'minus working days': { from: 'a', work_days: -2 }, 'a setting nobody knows': { from: 'a', weekend: true },
  })) {
    const saving = await create(items({ date_rule: rule }));
    check(`saving: ${what} is refused`, saving.status === 422, { status: saving.status, body: saving.body?.data?.items });
  }
  check('saving: nothing refused was saved', await count('SELECT count(*)::int AS n FROM pm.task_templates') === before);

  // ══ Using: Monday 3 March 2031 ═════════════════════════════════════════
  const usual = { proof: '2031-03-13', venue: '2031-03-10', delivery: '2031-04-04', courier: '2031-03-28', stand: '2031-04-09>2031-04-11' };
  const seen = (await see(fair, { start_date: '2031-03-03' })).body?.data;
  check('using: the preview works out every date', seen?.ok === true && same(Object.fromEntries((seen.tasks as Loose[]).map((t) => [t.key, t.start_date ? `${t.start_date}>${t.due_date}` : t.due_date])), usual), seen?.tasks?.map((t: Loose) => [t.key, t.start_date, t.due_date]) ?? seen);
  check('using: the preview says a day off moved a date, and which lead time it used', seen?.tasks?.find((t: Loose) => t.key === 'venue')?.dated?.moved_from === '2031-03-08'
    && seen.inputs?.print_lead === 3 && seen.day_off === 'next', { inputs: seen?.inputs, venue: seen?.tasks?.[1]?.dated });
  const first = await runPlan(fair, { start_date: '2031-03-03', create_initiative: true });
  const firstRun = first.body?.data?.run?.id;
  check('using: the run writes exactly those dates', first.status === 201 && same(await dates(firstRun), usual), { status: first.status, error: first.body?.error, dates: firstRun && await dates(firstRun) });
  const longer = await runPlan(fair, { start_date: '2031-03-03', inputs: { print_lead: 5 }, create_initiative: true });
  const longerRun = longer.body?.data?.run?.id;
  const five = { ...usual, delivery: '2031-04-18', courier: '2031-04-11', stand: '2031-04-23>2031-04-25' };
  check('using: a longer lead time carries through to everything after it', longer.status === 201 && same(await dates(longerRun), five), { status: longer.status, error: longer.body?.error, dates: longerRun && await dates(longerRun) });
  const kept = (await q<Loose>('SELECT inputs, snapshot FROM pm.task_template_runs WHERE id = $1', [longerRun]))[0];
  check('using: the run keeps the lead time and the setting it used', kept?.inputs?.print_lead === 5 && kept.snapshot?.day_off === 'next', kept?.inputs);
  const short = await runPlan(fair, { start_date: '2031-03-03', inputs: { print_lead: 0 } });
  check('using: a limit holds a step back when its own rule comes sooner', short.status === 201 && (await dates(short.body.data.run.id)).delivery === '2031-03-17', { status: short.status, dates: short.body?.data && await dates(short.body.data.run.id) });
  for (const [what, inputs] of Object.entries({ 'a lead time it does not have': { paint: 2 }, 'words for a lead time': { print_lead: 'three' }, 'a lead time past any calendar': { print_lead: 5000 } })) {
    const tasksBefore = await count('SELECT count(*)::int AS n FROM pm.tasks');
    const answer = await runPlan(fair, { start_date: '2031-03-03', inputs });
    check(`using: ${what} is refused and makes nothing`, answer.status === 422 && await count('SELECT count(*)::int AS n FROM pm.tasks') === tasksBefore, { status: answer.status, error: answer.body?.error });
  }
  const needs = await w.template({ name: 'Needs a number', items: [{ key: 'a', title: 'Order', due_in_days: 0 }, { key: 'b', title: 'Arrives', date_rule: { from: 'a', input: { key: 'lead', sign: 1 } } }] });
  await patch(needs, { inputs: [{ key: 'lead', label: 'Lead time' }] });
  const blank = await runPlan(needs, { start_date: '2031-03-03' });
  check('using: a required lead time left blank is refused by name', blank.status === 422 && codes(blank) === 'missing_inputs', { status: blank.status, error: blank.body?.error });
  await patch(needs, { inputs: [{ key: 'lead', label: 'Lead time', required: false }] });
  const optional = (await see(needs, { start_date: '2031-03-03' })).body?.data;
  check('using: an optional one left blank counts as 0, and the preview says so', optional?.ok === true && optional.tasks[1].due_date === '2031-03-03' && optional.date_notes.some((n: Loose) => n.code === 'blank_lead_time' && /Lead time/.test(n.message)), optional?.date_notes);

  // The project's own working days: a holiday on Friday 4 April.
  await q('UPDATE pm.projects SET schedule_calendar = $2 WHERE id = $1', [other, JSON.stringify({ weekdays: [1, 2, 3, 4, 5], holidays: ['2031-04-04'], policy: 'warn' })]);
  const holiday = await runPlan(fair, { project_id: other, start_date: '2031-03-03' });
  check("using: the project's holidays count", holiday.status === 201 && same(await dates(holiday.body.data.run.id), { ...usual, delivery: '2031-04-07', courier: '2031-03-31', stand: '2031-04-10>2031-04-14' }), holiday.body?.data && await dates(holiday.body.data.run.id));

  // The one word every plain object already answers to.
  const word = (key: string) => ({ name: 'Building work', key_dates: [{ key, label: 'Constructor starts' }], items: [{ key: 'dig', title: 'Dig', anchor: key, due_in_days: 0 }] });
  const words = await create(word('constructor'));
  check('saving: a key by the word constructor is refused, and a label by it gets a usable key', words.status === 422 && keyFromLabel('Constructor') === 'constructor_1'
    && (await create(word(keyFromLabel('Constructor')))).status === 201, { status: words.status, body: words.body?.error });

  // ══ Changing dates ═════════════════════════════════════════════════════
  const unsaid = await session(reflow.POST, 'POST', `${base}/runs/${longerRun}/reflow`, { runId: longerRun }, { key_dates: { start: '2031-03-10' } });
  check('changing: moving everything later without a reason is refused, and nothing moves', unsaid.status === 422 && unsaid.body.error.details.reason === 'reason_required' && unsaid.body.error.details.moves.length === 5 && same(await dates(longerRun), five), { status: unsaid.status, error: unsaid.body?.error });
  const week = await change(longerRun, { key_dates: { start: '2031-03-10' } });
  check('changing: everything follows, with the lead time the run started with', week.status === 200
    && same(await dates(longerRun), { proof: '2031-03-20', venue: '2031-03-17', delivery: '2031-04-25', courier: '2031-04-18', stand: '2031-04-30>2031-05-02' }), { status: week.status, error: week.body?.error, dates: await dates(longerRun) });
  await patch(fair, { inputs: [{ key: 'print_lead', label: 'Print lead time', default: 9 }], day_off: 'keep' });
  const unmoved = await change(firstRun, { key_dates: { start: '2031-03-04' } });
  check('changing: a template edited since does not change a run already started', unmoved.status === 200
    && same(await dates(firstRun), { proof: '2031-03-14', venue: '2031-03-10', delivery: '2031-04-07', courier: '2031-03-31', stand: '2031-04-10>2031-04-14' }), { status: unmoved.status, error: unmoved.body?.error, dates: await dates(firstRun) });
  await patch(fair, { inputs: CRAFT_FAIR_EXAMPLE.inputs, day_off: 'next' });

  // A person made one step longer: it keeps that length, not the rule's.
  const stand = (await w.stepsOf(firstRun)).stand;
  await q("UPDATE pm.tasks SET start_date = '2031-04-01' WHERE id = $1", [stand.id]);
  await change(firstRun, { key_dates: { start: '2031-03-03' }, delay: undefined });
  check('changing: a start someone moved keeps the length they gave it', (await dates(firstRun)).stand === '2031-03-29>2031-04-11', await dates(firstRun));

  // ══ Drafts and schedules ═══════════════════════════════════════════════
  await w.grant(p.morgan, ['templates.manage', 'tasks.create', 'tasks.read', 'tasks.manage_all', 'projects.read']);
  const draft = await session(drafts.POST, 'POST', `${base}/${fair}/drafts`, { id: fair }, { project_id: launches, start_date: '2031-03-03', inputs: { print_lead: 5 }, removed_steps: ['delivery'], extra_steps: [{ title: 'Order snacks', due_in_days: 2 }], asked_to: p.morgan });
  w.as(LOGINS.morgan);
  const draftId = draft.body?.data?.draft?.id ?? draft.body?.data?.id;
  const agreed = draftId && await session(approve.POST, 'POST', `${base}/drafts/${draftId}/approve`, { draftId }, {});
  w.as(LOGINS.owner);
  const draftRun = agreed && (agreed.body?.data?.run?.id ?? agreed.body?.data?.draft?.run_id ?? agreed.body?.data?.run_id);
  const drafted = draftRun ? await dates(draftRun) : null;
  check('drafts: a removed step hands on what it counted from', !!drafted && drafted.courier === '2031-03-06' && drafted.stand === '2031-03-18>2031-03-20' && !('delivery' in drafted) && drafted.proof === '2031-03-13', { draft: draft.status, error: draft.body?.error, approve: agreed?.status, approveError: agreed?.body?.error, drafted });
  const draftRow = draftRun && (await q<Loose>('SELECT inputs FROM pm.task_template_runs WHERE id = $1', [draftRun]))[0];
  check('drafts: the run keeps the lead time that was approved', draftRow?.inputs?.print_lead === 5, draftRow);

  const weekly = { recurrence: { freq: 'weekly', interval: 1, weekdays: [1] }, start_date: '2031-03-03', timezone: 'UTC', project_id: launches };
  const badTimer = await session(schedules.POST, 'POST', `${base}/${fair}/schedules`, { id: fair }, { ...weekly, inputs: { paint: 1 } });
  check('schedules: a lead time the template does not have is refused', badTimer.status === 422 && codes(badTimer).includes('unknown_input'), { status: badTimer.status, error: badTimer.body?.error });
  const timer = await session(schedules.POST, 'POST', `${base}/${fair}/schedules`, { id: fair }, { ...weekly, inputs: { print_lead: 5 } });
  check('schedules: a schedule keeps its lead times', timer.status === 201 && timer.body.data.inputs?.print_lead === 5, { status: timer.status, error: timer.body?.error, inputs: timer.body?.data?.inputs });
  const { runDueSchedules } = await import('../src/lib/api/schedules');
  const { createClient } = await import('@supabase/supabase-js');
  await runDueSchedules(createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, 'fake-service-key', { db: { schema: 'pm' }, auth: { persistSession: false } }) as never, new Date('2031-03-03T12:00:00Z'));
  const fired = (await q<Loose>("SELECT id FROM pm.task_template_runs WHERE schedule_id = $1", [timer.body?.data?.id]).catch(() => []))[0]
    ?? (await q<Loose>('SELECT run_id AS id FROM pm.schedule_occurrences WHERE schedule_id = $1 AND run_id IS NOT NULL', [timer.body?.data?.id]))[0];
  check('schedules: what it makes is dated by them', !!fired && same(await dates(fired.id), five), { fired, occurrences: await q('SELECT status, reason, error FROM pm.schedule_occurrences'), dates: fired && await dates(fired.id) });

  // ══ Schedules after their template changes ═════════════════════════════
  const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, 'fake-service-key', { db: { schema: 'pm' }, auth: { persistSession: false } }) as never;
  const stall = (await create({ name: 'Market stall', roles: [{ key: 'seller', label: 'Seller' }, { key: 'driver', label: 'Driver' }], fields: [{ key: 'town', label: 'Town', type: 'text' }],
    inputs: [{ key: 'pack', label: 'Packing time', unit: 'days', default: 2 }, { key: 'rest', label: 'Rest', unit: 'days', default: 1 }],
    items: [{ key: 'pack', title: 'Pack for {town}', role: 'driver', due_in_days: 0 }, { key: 'sell', title: 'Sell', role: 'seller', date_rule: { from: 'pack', input: { key: 'pack', sign: 1 } } }] })).body.data;
  const market = await session(schedules.POST, 'POST', `${base}/${stall.id}/schedules`, { id: stall.id }, { ...weekly, start_date: '2031-05-05', roles: { seller: p.nina, driver: p.morgan }, values: { town: 'Ambridge' }, inputs: { pack: 4, rest: 3 }, skip_if_open: false });
  const marketId = market.body?.data?.id;
  const ask = (template: Loose) => session(validate.POST, 'POST', `${base}/validate`, {}, { template, template_id: stall.id });
  const risky = await ask({ roles: [...stall.roles, { key: 'cook', label: 'Cook', required: true }], fields: [...stall.fields, { key: 'pitch', label: 'Pitch number', type: 'text' }], inputs: [...stall.inputs, { key: 'permit', label: 'Permit time', unit: 'days' }] });
  const atRisk = risky.body?.data?.schedules_at_risk;
  check('schedules: checking a change names the schedules it would leave unable to run, and what each needs', market.status === 201 && atRisk?.total === 1 && atRisk.schedules[0].id === marketId
    && ['Cook', 'Pitch number', 'Permit time'].every((word) => atRisk.schedules[0].problems.some((line: string) => line.includes(word))) && atRisk.schedules[0].problems.length === 3, { market: market.body?.error, atRisk, risky: risky.body?.data?.errors });
  check('schedules: one with a default, or one that is optional, is no problem', (await ask({ roles: [...stall.roles, { key: 'cook', label: 'Cook', required: true, default_member_id: p.nina }],
    fields: [...stall.fields, { key: 'pitch', label: 'Pitch number', type: 'text', required: false }], inputs: [...stall.inputs, { key: 'permit', label: 'Permit time', unit: 'days', default: 1 }] })).body?.data?.schedules_at_risk === null);
  check('schedules: nor is taking something out', (await ask({ roles: [stall.roles[0]], inputs: [stall.inputs[0]], items: [{ key: 'pack', title: 'Pack for {town}', due_in_days: 0 }, { key: 'sell', title: 'Sell', role: 'seller', date_rule: { from: 'pack', input: { key: 'pack', sign: 1 } } }] })).body?.data?.schedules_at_risk === null);

  // Twenty-one more in the same project, and one in a project the asker cannot open.
  await q(`INSERT INTO pm.schedules SELECT (jsonb_populate_record(NULL::pm.schedules, to_jsonb(s) || jsonb_build_object('id', gen_random_uuid()))).* FROM pm.schedules s, generate_series(1, 21) WHERE s.id = $1`, [marketId]);
  await q(`INSERT INTO pm.schedules SELECT (jsonb_populate_record(NULL::pm.schedules, to_jsonb(s) || jsonb_build_object('id', gen_random_uuid(), 'project_id', $2::text))).* FROM pm.schedules s WHERE s.id = $1`, [marketId, w.secret]);
  w.as(LOGINS.morgan);
  const many = (await ask({ roles: [...stall.roles, { key: 'cook', label: 'Cook', required: true }] })).body?.data?.schedules_at_risk;
  w.as(LOGINS.owner);
  check('schedules: with many, twenty are named and the rest counted apart from the ones out of sight', many?.total === 23 && many.schedules.length === 20 && many.hidden === 1
    && schedulesAtRiskLines(many).slice(-2).join(' ') === '2 more like these. 1 in a project you cannot open.', many && { total: many.total, hidden: many.hidden, named: many.schedules.length });
  await q('UPDATE pm.schedules SET deleted_at = now() WHERE template_id = $1 AND id <> $2', [stall.id, marketId]);

  // The template loses a role and a lead time the schedule still stores; the rest it stores keeps counting.
  const smaller = await patch(stall.id, { roles: [stall.roles[0]], inputs: [stall.inputs[0]], items: [{ key: 'pack', title: 'Pack for {town}', due_in_days: 0 }, { key: 'sell', title: 'Sell', role: 'seller', date_rule: { from: 'pack', input: { key: 'pack', sign: 1 } } }] });
  await runDueSchedules(service, new Date('2031-05-05T12:00:00Z'));
  const madeBy = async (id: string) => (await q<Loose>('SELECT run_id, status, reason, error FROM pm.schedule_occurrences WHERE schedule_id = $1 ORDER BY scheduled_for DESC LIMIT 1', [id]))[0];
  const kept5 = await madeBy(marketId);
  const kept5Steps = kept5?.run_id ? await w.stepsOf(kept5.run_id) : {};
  const seller = kept5Steps.sell && (await q<Loose>('SELECT member_id FROM pm.task_assignees WHERE task_id = $1', [kept5Steps.sell.id])).map((r) => r.member_id).join();
  check('schedules: a role and a lead time taken out of the template do not stop it, and what it chose for the rest still counts', smaller.status === 200 && kept5?.status === 'created'
    && kept5Steps.sell?.due_date === '2031-05-09' && seller === p.nina && kept5Steps.pack?.title === 'Pack for Ambridge', { smaller: smaller.body?.error, kept5, sell: kept5Steps.sell?.due_date, seller });
  const listed = await session(oneSchedule.PATCH, 'PATCH', `/api/workspace/schedules/${marketId}`, { id: marketId }, { create_initiative: true });
  check('schedules: and it can still be edited without sending them again', listed.status === 200, { status: listed.status, error: listed.body?.error });

  await patch(stall.id, { roles: [stall.roles[0], { key: 'cook', label: 'Cook', required: true }], fields: [...stall.fields, { key: 'pitch', label: 'Pitch number', type: 'text' }] });
  await runDueSchedules(service, new Date('2031-05-12T12:00:00Z'));
  const broken = await madeBy(marketId);
  check('schedules: one that cannot run says each thing it needs once, in plain words', broken?.status === 'failed' && ['Cook', 'Pitch number'].every((word) => broken.error?.split(word).length === 2) && !/roles\.|values\.|\{/.test(broken.error), broken);

  // ══ The API and MCP ════════════════════════════════════════════════════
  const scopes = ['templates.manage', 'tasks.create', 'tasks.read', 'projects.read'];
  await w.grant(p.rex, scopes, 'api');
  const key = await w.key(p.rex, scopes);
  const apiMade = await w.v1(v1All.POST, 'POST', '/api/v1/task-templates', {}, key, { ...CRAFT_FAIR_EXAMPLE, name: 'By API' });
  const apiId = apiMade.body?.data?.id;
  const apiRead = (await w.v1(v1One.GET, 'GET', `/api/v1/task-templates/${apiId}`, { id: apiId }, key)).body?.data;
  const apiRun = await w.v1(v1Run.POST, 'POST', `/api/v1/task-templates/${apiId}/run`, { id: apiId }, key, { project_id: launches, start_date: '2031-03-03', inputs: { print_lead: 5 } });
  check('api: created, read and used with the same dates', apiMade.status === 201 && apiRead?.inputs?.length === 1 && apiRun.status === 201 && same(await dates(apiRun.body.data.run.id), five), { made: apiMade.status, error: apiMade.body?.error ?? apiRun.body?.error, run: apiRun.status });
  const mcpMade = await w.tool(key, p.rex, 'create_task_template', { ...CRAFT_FAIR_EXAMPLE, name: 'By MCP' });
  const mcpId = mcpMade.data?.id;
  const mcpSeen = await w.tool(key, p.rex, 'preview_task_template_run', { template_id: mcpId, project_id: launches, start_date: '2031-03-03', inputs: { print_lead: 5 } });
  check('mcp: created and previewed with the same dates', mcpSeen.data?.tasks?.find((t: Loose) => t.key === 'delivery')?.due_date === '2031-04-18', { mcpMade: mcpMade.error ?? mcpId, seen: mcpSeen.error ?? mcpSeen.data?.errors });
  const mcpKeep = await w.tool(key, p.rex, 'update_task_template', { template_id: mcpId, day_off: 'previous' });
  check('mcp: the day-off setting alone can change', mcpKeep.data?.day_off === 'previous' && mcpKeep.data.inputs?.length === 1, mcpKeep);
  const mcpBad = await w.tool(key, p.rex, 'update_task_template', { template_id: mcpId, inputs: [] });
  check('mcp: removing a lead time a step uses is refused by name', mcpBad.ok === false && JSON.stringify(mcpBad).includes('unknown_input'), mcpBad);

  await w.close();
  finish();
}

main().catch((error) => { console.error(error); process.exit(1); });
