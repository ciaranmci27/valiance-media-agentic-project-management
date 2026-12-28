/**
 * Groups of templates, the list of started work and what delays cost it,
 * through the real routes and database: npm run test:template-lists.
 *
 * Above all: no list, count or total says anything about a project the
 * reader cannot open, the list never disagrees with the plan it lists, and
 * the days in the report add up to how much later the work finishes.
 */
import { isDeepStrictEqual } from 'node:util';
import { delayReport, saidAbout, type DelayReportChange, type DelayReportSaid } from '../src/lib/delay-report';
import { addDays, MONDAY_TO_FRIDAY } from '../src/lib/work-calendar';
import { inGroups } from '../src/lib/template-groups';
import { workingDaysBetween } from '../src/lib/template-run';
import { runRow } from '../src/lib/template-run-list';
import { takenEarlier } from '../src/components/templates/run/run-words';
import type { TemplateRunView } from '../src/lib/template-run-view';
import { checker, day, LOGINS, reasonOf, templateWorld, type Answer, type Loose } from './lib/template-world';

const { check, finish } = checker('template-lists');
const templates = '/api/workspace/task-templates';
const said = (answer: Answer) => ({ status: answer.status, error: answer.body?.error, data: answer.body?.data });

function groupsOfRows() {
  const [a, b] = [{ id: 'a', name: 'Pottery', in_use: 3 }, { id: 'b', name: 'Glass', in_use: 0 }];
  const row = (id: string, group: typeof a | null) => ({ id, group });
  const rows = [row('1', a), row('2', null), row('3', a), row('4', b), row('5', null)];
  const shape = ({ sections, other }: ReturnType<typeof inGroups<(typeof rows)[number]>>) => [...sections.map((section) => `${section.name}:${section.rows.map((entry) => entry.id).join('')}`), other.map((entry) => entry.id).join('')].join(' ');
  check('groups: by name, then the templates in none', shape(inGroups(rows, [a, b], { limit: 25, keepEmpty: true })) === 'Glass:4 Pottery:13 25');
  check('groups: the first rows across all of them', [1, 2, 3, 4].map((limit) => shape(inGroups(rows, [a, b], { limit, keepEmpty: true }))).join('|') === 'Glass:4 |Glass:4 Pottery:1 |Glass:4 Pottery:13 |Glass:4 Pottery:13 2');
  check('groups: an empty one shows only when asked', shape(inGroups(rows.slice(0, 2), [a, b], { limit: 25, keepEmpty: true })) === 'Glass: Pottery:1 2' && shape(inGroups(rows.slice(0, 2), [a, b], { limit: 25, keepEmpty: false })) === 'Pottery:1 2');
  check('groups: not read yet, templates still say theirs', shape(inGroups(rows, [], { limit: 25, keepEmpty: true })) === 'Glass:4 Pottery:13 25');
}

// ══ The step a line names ════════════════════════════════════════════════
function nextStep() {
  const step = (key: string, more: Loose = {}) => ({ key, title: key, task_id: key, parent: null, status: 'open', ready: true, delayed: false, due_date: '2031-03-10', assignee_ids: [], ...more });
  const next = (...steps: Loose[]) => {
    const run = { id: 'r', name: 'Mug', template: {}, project_id: 'p', section: null, owner: null, roles: [], steps, can: { dates: true, change: true }, finish: { original: null, date: null, days_late: null, open: false } } as unknown as TemplateRunView;
    const row = runRow(run, { run_by_name: null, via: 'app', finished: false, paused: false, open_due: steps.map((entry) => entry.due_date), delayed: steps.some((entry) => entry.delayed), done: 0, total: steps.length, today: '2031-03-05' });
    return [row.status, row.next?.title, row.next?.overdue, row.next?.delayed].join(' ');
  };
  check('next: what can be worked on first', next(step('glaze', { ready: false, due_date: '2031-03-06' }), step('fire')) === 'on_time fire false false');
  check('next: a step split into subtasks is worked on through them', next(step('fire', { due_date: '2031-03-07' }), step('load', { parent: 'fire' })) === 'on_time load false false');
  check('next: called late itself, a split step is the one named', next(step('fire', { delayed: true }), step('load', { parent: 'fire' })) === 'needs_date fire false true');
  check('next: overdue itself, a split step is the one named', next(step('fire', { due_date: '2031-03-03' }), step('load', { parent: 'fire' })) === 'needs_date fire true false');
  const move = (key: string, from: string | null, to: string | null) => ({ step: key, from, to }) as TemplateRunView['dates_to_update'][number];
  const waits = { dates_to_update: [move('fire', '2031-03-20', '2031-03-10'), move('load', '2031-03-10', '2031-03-12'), move('glaze', null, '2031-03-10')] };
  check('a change says which waiting earlier dates it takes', takenEarlier(waits, [move('fire', '2031-03-20', '2031-03-17'), move('load', '2031-03-10', '2031-03-05'), move('glaze', null, '2031-03-10'), move('other', '2031-03-20', '2031-03-10')]) === 1 && takenEarlier(waits, [move('fire', '2031-03-20', '2031-03-24')]) === 0);
  check('next: a subtask that is late comes before its step', next(step('fire', { due_date: '2031-03-03' }), step('load', { parent: 'fire', due_date: '2031-03-04' })) === 'needs_date load true false');
}

// ══ The arithmetic ═══════════════════════════════════════════════════════
function sums() {
  const why = (name: string, waiting?: string, correction = false): DelayReportSaid => ({ reason: { id: name, name, correction }, waiting_on: waiting ? { kind: 'other', member_id: null, role: null, name: waiting } : null });
  const change = (id: string, from: string | null, to: string | null, undoes: string | null = null): DelayReportChange => ({ id, undoes, late_task: null, finish_from: from, finish_to: to, created_at: `2031-01-${id.padStart(2, '0')}` });
  const run = (changes: DelayReportChange[], original: string | null, finish: string | null, id = 'a') => ({ id, name: `Run ${id}`, calendar: MONDAY_TO_FRIDAY, original, finish, changes });
  const adds = (r: ReturnType<typeof delayReport>) => r.later === r.lost - r.won_back + r.corrected && r.lost === r.by_waiting.reduce((sum, row) => sum + row.days, 0)
    && [...r.by_reason, ...r.by_waiting].every((row) => row.days === row.runs.reduce((sum, entry) => sum + entry.days, 0));

  const one = delayReport([run([change('1', '2031-03-07', '2031-03-12'), change('2', '2031-03-12', '2031-03-14')], '2031-03-07', '2031-03-14')], new Map([['1', why('Supplier', 'Kiln Co')], ['2', why('Rework')]]));
  check('report: each reason has the working days it cost', one.lost === 5 && one.later === 5 && one.late_runs === 1 && one.by_reason.map((row) => `${row.name} ${row.days}`).join() === 'Supplier 3,Rework 2' && one.by_waiting.map((row) => `${row.name ?? row.kind} ${row.days}`).join() === 'Kiln Co 3,none 2' && adds(one), one);
  const undone = delayReport([run([change('1', '2031-03-07', '2031-03-12'), change('2', '2031-03-12', '2031-03-07', '1')], '2031-03-07', '2031-03-07')], new Map([['1', why('Supplier')]]));
  check('report: a delay that was undone costs nothing', undone.lost === 0 && undone.won_back === 0 && !undone.by_reason.length && adds(undone), undone);
  const won = delayReport([run([change('1', '2031-03-07', '2031-03-14'), change('2', '2031-03-14', '2031-03-12')], '2031-03-07', '2031-03-12')], new Map([['1', why('Supplier')]]));
  check('report: what was caught up is won back, not taken from a reason', won.lost === 5 && won.won_back === 2 && won.later === 3 && adds(won), won);
  const wrong = delayReport([run([change('1', '2031-03-07', '2031-03-12')], '2031-03-07', '2031-03-12')], new Map([['1', why('Wrong date', undefined, true)]]));
  check('report: a first date that was wrong is no lost day', wrong.lost === 0 && wrong.corrected === 3 && wrong.later === 3 && adds(wrong), wrong);
  const drift = delayReport([run([change('1', '2031-03-10', '2031-03-12')], '2031-03-07', '2031-03-13')], new Map());
  check('report: days nobody recorded are said, not lost', drift.lost === 4 && drift.by_reason.map((row) => `${row.kind} ${row.days}`).sort().join() === 'none 2,unrecorded 2' && adds(drift), drift);
  const still = delayReport([run([change('1', '2031-03-07', '2031-03-07')], '2031-03-07', '2031-03-07')], new Map([['1', why('Supplier')]]));
  check('report: a delay that never moved the finish is listed with 0 days', still.lost === 0 && still.by_reason[0]?.days === 0 && still.by_reason[0].delays === 1 && still.by_reason[0].runs.length === 1, still);
  const none = delayReport([run([change('1', null, '2031-03-12')], null, null), run([], null, null, 'b')], new Map());
  check('report: work without dates counts as work and costs nothing', none.runs === 2 && none.lost === 0 && adds(none), none);
  const same = delayReport([run([change('1', '2031-03-07', '2031-03-10')], '2031-03-07', '2031-03-10'), run([change('2', '2031-03-07', '2031-03-11')], '2031-03-07', '2031-03-11', 'b')], new Map([['1', why('Supplier', 'Kiln Co')], ['2', why('Supplier', 'kiln co ')]]));
  check('report: one reason and one name over several runs is one row, the longest first', same.by_waiting.length === 1 && same.by_waiting[0].days === 3 && same.by_reason[0].runs.map((entry) => entry.id).join() === 'b,a', same);

  // Any order of delays, wins, undos and drift adds up.
  let seed = 7;
  const random = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const date = (n: number) => new Date(Date.UTC(2031, 2, 3 + n)).toISOString().slice(0, 10);
  let bad: unknown = null;
  for (let trial = 0; trial < 400 && !bad; trial++) {
    const changes: DelayReportChange[] = [];
    const about = new Map<string, DelayReportSaid>();
    let at = random(20);
    const original = date(at);
    for (let i = 1; i <= random(9); i++) {
      if (!random(4)) at += random(5) - 1;
      const from = at;
      const last = changes.at(-1);
      if (last && !last.undoes && last.finish_to === date(at) && !random(3)) { at = Math.round((Date.parse(last.finish_from!) - Date.UTC(2031, 2, 3)) / 86_400_000); changes.push(change(String(i), date(from), date(at), last.id)); continue; }
      at = Math.max(0, at + random(12) - 3);
      changes.push(change(String(i), date(from), date(at)));
      if (random(3)) about.set(String(i), why(`R${random(3)}`, random(2) ? `W${random(2)}` : undefined, !random(6)));
    }
    if (!random(4)) at += random(4);
    const answer = delayReport([run(changes, original, date(at))], about);
    if (!adds(answer) || answer.later !== workingDaysBetween(original, date(at), MONDAY_TO_FRIDAY) || [answer.lost, answer.won_back, answer.corrected].some((n) => n < 0)) bad = { changes, answer };
  }
  check('report: 400 made-up histories all add up', !bad, bad);
  const undated = delayReport([run([change('1', null, null), change('2', null, '2031-03-06', '1')], null, '2031-03-10')], new Map());
  check('report: work that got its first finish from a change adds up too', adds(undated) && undated.later === 2, undated);

  const about = saidAbout(
    [{ id: 'c1', late_task: 't', created_at: '2031-01-05' }, { id: 'c2', late_task: 't', created_at: '2031-01-09' }, { id: 'c3', late_task: 'u', created_at: '2031-01-06' }],
    [{ change_id: null, task_id: 't', due_to: null, created_at: '2031-01-04', first_said_at: null, ...why('Supplier') }],
  );
  check('report: what was said before a new date was known explains the date that followed, once', about.get('c1')?.reason?.name === 'Supplier' && !about.has('c2') && !about.has('c3'), [...about]);
}

async function main() {
  groupsOfRows();
  nextStep();
  sums();
  const w = await templateWorld();
  const { q, session, v1, people: p, launches, other, secret, count } = w;
  const library = await import('../src/app/api/workspace/task-templates/route');
  const use = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const list = await import('../src/app/api/workspace/task-templates/runs/route');
  const one = await import('../src/app/api/workspace/task-templates/runs/[runId]/route');
  const change = await import('../src/app/api/workspace/task-templates/runs/[runId]/change/route');
  const reflow = await import('../src/app/api/workspace/task-templates/runs/[runId]/reflow/route');
  const undo = await import('../src/app/api/workspace/task-templates/runs/[runId]/changes/[changeId]/undo/route');
  const groups = await import('../src/app/api/workspace/template-groups/route');
  const group = await import('../src/app/api/workspace/template-groups/[id]/route');
  const restore = await import('../src/app/api/workspace/template-groups/[id]/restore/route');
  const put = await import('../src/app/api/workspace/task-templates/[id]/group/route');
  const report = await import('../src/app/api/workspace/delays/report/route');
  const taskDelays = await import('../src/app/api/workspace/tasks/[id]/delays/route');
  const reasons = await import('../src/app/api/workspace/delay-reasons/route');
  const v1Runs = await import('../src/app/api/v1/task-templates/runs/route');
  const v1Groups = await import('../src/app/api/v1/template-groups/route');
  const v1Group = await import('../src/app/api/v1/template-groups/[id]/route');
  const v1Restore = await import('../src/app/api/v1/template-groups/[id]/restore/route');
  const v1Put = await import('../src/app/api/v1/task-templates/[id]/group/route');
  const v1Templates = await import('../src/app/api/v1/task-templates/route');
  const v1Template = await import('../src/app/api/v1/task-templates/[id]/route');
  const v1Delays = await import('../src/app/api/v1/delays/route');
  const v1Drafts = await import('../src/app/api/v1/task-templates/drafts/route');
  const v1Schedules = await import('../src/app/api/v1/schedules/route');
  const v1Versions = await import('../src/app/api/v1/task-templates/[id]/versions/route');
  const v1Task = await import('../src/app/api/v1/tasks/[id]/route');
  const v1Report = await import('../src/app/api/v1/delays/report/route');

  const listed = async (query = '') => session(list.GET, 'GET', `${templates}/runs?${query}`);
  const rowsOf = async (query = '') => (await listed(query)).body?.data?.runs as Loose[];
  const grouped = async () => (await session(groups.GET, 'GET', '/api/workspace/template-groups')).body?.data as Loose[];
  const add = (name: string) => session(groups.POST, 'POST', '/api/workspace/template-groups', {}, { name });
  const rename = (id: string, name: string) => session(group.PATCH, 'PATCH', `/api/workspace/template-groups/${id}`, { id }, { name });
  const remove = (id: string) => session(group.DELETE, 'DELETE', `/api/workspace/template-groups/${id}`, { id });
  const bringBack = (id: string) => session(restore.POST, 'POST', `/api/workspace/template-groups/${id}/restore`, { id });
  const place = (id: string, groupId: string | null) => session(put.PUT, 'PUT', `${templates}/${id}/group`, { id }, { group_id: groupId });
  const send = (runId: string, body: Loose) => session(change.POST, 'POST', `${templates}/runs/${runId}/change`, { runId }, body);
  const reported = async (query = '') => session(report.GET, 'GET', `/api/workspace/delays/report?${query}`);

  await w.grant(p.nina, ['tasks.read', 'tasks.manage_assigned', 'tasks.create']);
  await w.grant(p.gus, ['tasks.read', 'tasks.create', 'delays.view']);
  const template = async (name: string, projectId: string | null = null) => (await session(library.POST, 'POST', templates, {}, {
    name, project_id: projectId, day_off: 'next', roles: [{ key: 'make', label: 'Maker', default_member_id: p.nina }],
    items: [{ key: 'draw', title: 'Draw it', role: 'make', due_in_days: 4 }, { key: 'fire', title: 'Fire it', assignee: p.morgan, depends_on: ['draw'], date_rule: { from: 'draw', days: 3 } }],
  })).body?.data;
  const mug = await template('Mug');
  const plate = await template('Plate');
  const hidden = await template('Hidden bowl', secret);
  const start = async (id: string, projectId: string, name: string, more: Loose = {}) => {
    const answer = await session(use.POST, 'POST', `${templates}/${id}/run`, { id }, { project_id: projectId, start_date: '2031-03-03', create_initiative: true, initiative: { name }, ...more });
    if (answer.status !== 201) throw new Error(JSON.stringify(answer.body));
    return answer.body.data.run.id as string;
  };

  // ══ Groups ═════════════════════════════════════════════════════════════
  const pottery = await add('  Pottery ');
  const potteryId = pottery.body?.data?.id as string;
  check('groups: made, with its name trimmed and nothing in it', pottery.status === 201 && pottery.body.data.name === 'Pottery' && pottery.body.data.template_count === 0, said(pottery));
  check('groups: a name is there once, in any case', reasonOf(await add('POTTERY')) === 'name_taken');
  check('groups: an empty or long name is refused', (await add(' ')).status === 422 && (await add('\u200b')).status === 422 && (await add('x'.repeat(81))).status === 422);
  const before = (await q<Loose>('SELECT version FROM pm.task_templates WHERE id = $1', [mug.id]))[0].version;
  const placed = await place(mug.id, potteryId);
  await place(hidden.id, potteryId);
  check('groups: a template is put in one', placed.status === 200 && placed.body.data.group.name === 'Pottery' && (await grouped())[0].template_count === 2, said(placed));
  check('groups: that is no new version of it', (await q<Loose>('SELECT version FROM pm.task_templates WHERE id = $1', [mug.id]))[0].version === before && await count('SELECT count(*)::int AS n FROM pm.task_template_versions WHERE template_id = $1', [mug.id]) <= 1);
  check('groups: a group or a template that is not there is 404', (await place(mug.id, '00000000-0000-4000-8000-00000000abcd')).status === 404 && (await place('00000000-0000-4000-8000-00000000abcd', potteryId)).status === 404 && (await rename('nope', 'X')).status === 404);
  const mine = ((await session(library.GET, 'GET', `${templates}?group_id=${potteryId}`)).body.data.templates as Loose[]).map((entry) => entry.name);
  check('groups: the library is read by group, and each template says its own', mine.join() === 'Hidden bowl,Mug' && ((await session(library.GET, 'GET', templates)).body.data.templates as Loose[]).find((entry) => entry.id === plate.id)?.group === null, mine);

  w.as(LOGINS.nina);
  const ninas = await grouped();
  check('groups: someone else sees it, counting only templates they can open', ninas.length === 1 && ninas[0].template_count === 1, ninas);
  check('groups: and cannot change it', (await add('Mine')).status === 403 && (await rename(potteryId, 'Mine')).status === 403 && (await remove(potteryId)).status === 403 && (await bringBack(potteryId)).status === 403 && (await place(plate.id, potteryId)).status === 403);
  w.as(LOGINS.owner);
  await place(mug.id, null);
  w.as(LOGINS.nina);
  check('groups: one with nothing they can open is not there for them', (await grouped()).length === 0 && (await session(library.GET, 'GET', `${templates}?group_id=${potteryId}`)).body.data.templates.length === 0);
  w.as(LOGINS.owner);
  await place(mug.id, potteryId);

  // ══ The list ═══════════════════════════════════════════════════════════
  const onTime = await start(mug.id, launches, 'Blue mug');
  const late = await start(mug.id, launches, 'Red mug');
  const waits = await start(plate.id, other, 'Oval plate', { start_date: '2026-01-05' });
  const paused = await start(plate.id, other, 'Square plate');
  const done = await start(mug.id, launches, 'Old mug');
  const unseen = await start(hidden.id, secret, 'Secret bowl');
  const supplier = ((await session(reasons.GET, 'GET', '/api/workspace/delay-reasons')).body.data.reasons as Loose[])[0].id as string;
  const pushed = await send(late, { steps: [{ step: 'draw', due_date: '2031-03-12' }], delay: { reason_id: supplier, waiting_on: { name: 'Clay Co' }, details: 'The clay is late' } });
  check('a run is made late', pushed.status === 200, said(pushed));
  await q("UPDATE pm.initiatives SET status = 'paused' WHERE id = (SELECT initiative_id FROM pm.task_template_runs WHERE id = $1)", [paused]);
  await q("UPDATE pm.tasks SET status = 'done' WHERE template_run_id = $1", [done]);

  const all = await listed();
  const rows = all.body?.data?.runs as Loose[];
  const at = (id: string) => rows.find((row) => row.id === id);
  check('list: what needs someone is first, paused work last', all.status === 200 && rows.map((row) => row.name).join() === 'Oval plate,Red mug,Blue mug,Secret bowl,Square plate', rows?.map((row) => [row.name, row.status]));
  check('list: each says where it stands', at(onTime)?.status === 'on_time' && at(late)?.status === 'late' && at(waits)?.status === 'needs_date' && at(paused)?.status === 'paused', rows?.map((row) => [row.name, row.status]));
  check('list: how many there are of each', JSON.stringify(all.body.data.counts) === JSON.stringify({ in_progress: 5, on_time: 2, late: 1, needs_date: 1, paused: 1, finished: 1 }) && all.body.data.meta.total === 5 && all.body.data.complete === true, all.body.data);
  check('list: the next step, and that an overdue one is what to look at', at(waits)?.next.title === 'Draw it' && at(waits).next.overdue === true && at(waits).next.assignee_ids[0] === p.nina && at(onTime)?.next.overdue === false && at(onTime).next.ready === true, [at(waits)?.next, at(onTime)?.next]);
  check('list: its project, template, section and how far it is', at(late)?.project_name === 'Launches' && at(late).template.name === 'Mug' && at(late).section.name === 'Red mug' && at(late).steps.total === 2 && at(late).steps.done === 0 && at(late).run_by.name === 'Olivia' && at(late).via === 'app', at(late));
  for (const id of [onTime, late, waits, paused, unseen]) {
    const view = (await session(one.GET, 'GET', `${templates}/runs/${id}`, { runId: id })).body.data.run;
    check(`list: ${view.name} finishes when its own plan says`, JSON.stringify(at(id)?.finish) === JSON.stringify({ original: view.finish.original, date: view.finish.date, days_late: view.finish.days_late, open: view.finish.open }), [at(id)?.finish, view.finish]);
  }
  check('list: by status', (await rowsOf('status=late')).map((row) => row.id).join() === late && (await rowsOf('status=paused')).map((row) => row.id).join() === paused && (await rowsOf('status=finished')).map((row) => row.id).join() === done);
  check('list: by template, group and project', (await rowsOf(`template_id=${plate.id}`)).length === 2 && (await rowsOf(`group_id=${potteryId}`)).length === 3 && (await rowsOf(`project_id=${launches}`)).length === 2 && (await rowsOf(`project_id=${launches}&template_id=${plate.id}`)).length === 0);
  const paged = [await listed('limit=2'), await listed('limit=2&page=2'), await listed('limit=2&page=3'), await listed('limit=2&page=4')];
  check('list: page by page is the same list', paged.flatMap((answer) => answer.body.data.runs.map((row: Loose) => row.id)).join() === rows.map((row) => row.id).join() && paged.every((answer) => answer.body.data.meta.total === 5 && answer.body.data.counts.in_progress === 5));
  check('list: a filter that means nothing is refused', (await listed('status=stuck')).status === 422 && (await listed('project_id=x')).status === 422 && (await listed('group_id=x')).status === 422);

  w.as(LOGINS.nina);
  const hers = (await listed()).body.data;
  check('list: nothing about a project she cannot open, in rows, counts or totals', hers.runs.length === 4 && !JSON.stringify(hers).includes('Secret') && hers.counts.in_progress === 4 && hers.counts.on_time === 1 && hers.meta.total === 4 && (await grouped())[0].in_use === 2, [hers.runs.map((row: Loose) => row.name), hers.counts, hers.meta, await grouped()]);
  const asked = [await listed(`project_id=${secret}`), await listed(`template_id=${hidden.id}`)];
  check('list: asking for it by id says nothing either', asked.every((answer) => answer.status === 200 && answer.body.data.runs.length === 0 && Object.values(answer.body.data.counts).every((n) => n === 0)), asked.map(said));
  w.as(LOGINS.gus);
  const guests = (await listed()).body?.data;
  check('list: a guest is told of none, though the project is theirs', guests?.runs.length === 0 && guests.counts.in_progress === 0 && guests.counts.finished === 0 && (await grouped())[0].in_use === 0, guests);
  w.as(LOGINS.morgan);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) SELECT $1, key, channel, 'deny' FROM unnest(ARRAY['tasks.read', 'tasks.manage_all']) key, unnest(ARRAY['app', 'api']) channel ON CONFLICT DO NOTHING", [p.morgan]);
  await w.grant(p.morgan, ['tasks.read_assigned', 'tasks.create', 'delays.view']);
  await q('DELETE FROM pm.task_assignees WHERE member_id = $1 AND task_id IN (SELECT id FROM pm.tasks WHERE template_run_id = ANY ($2))', [p.morgan, [late, done]]);
  const parts = (await listed()).body.data;
  check('list: someone who sees only their own tasks gets only work with one of theirs, and counts to match', parts.runs.map((row: Loose) => row.name).sort().join() === 'Blue mug,Oval plate,Square plate' && parts.counts.in_progress === 3 && parts.counts.late === 0 && parts.counts.finished === 0, parts);
  check('list: a next step that is not theirs is never named', !JSON.stringify(parts).includes('Draw it') && parts.runs.every((row: Loose) => row.next === null || row.next.title === 'Fire it'), parts.runs.map((row: Loose) => row.next));
  check('report: needs to see every task', (await reported()).status === 403);
  w.as(LOGINS.owner);

  // ══ What a delay cost ══════════════════════════════════════════════════
  const cost = (await reported()).body?.data;
  check('report: days, by reason and by who, over what is in progress', cost?.runs === 4 && cost.paused === 1 && cost.late_runs === 1 && cost.lost === 3 && cost.later === 3 && cost.by_reason[0].name === 'Waiting on a supplier or vendor' && cost.by_reason[0].days === 3 && cost.by_waiting[0].name === 'Clay Co' && cost.by_reason[0].runs[0].name === 'Red mug', cost);
  check('report: it is what the list says is late', cost.later === rows.reduce((sum, row) => sum + (row.status === 'paused' ? 0 : row.finish.days_late), 0), [cost.later, at(late)?.finish]);
  // Late, with no new date yet: the reason stands for the date that follows.
  const fire = (await w.stepsOf(onTime)).fire.id as string;
  const noDate = await session(taskDelays.POST, 'POST', `/api/workspace/tasks/${fire}/delays`, { id: fire }, { reason_id: supplier, waiting_on: { name: 'Kiln Co' } });
  const waiting = (await rowsOf()).find((row) => row.id === onTime);
  check('list: called late without a new date, it needs one, though nothing is overdue', waiting?.status === 'needs_date' && waiting.next.title === 'Fire it' && waiting.next.delayed === true && waiting.next.overdue === false, waiting);
  const cost0 = (await reported()).body.data;
  const dated = await send(onTime, { steps: [{ step: 'fire', due_date: '2031-03-14' }] });
  const cost1 = (await reported()).body.data;
  check('report: a reason given before the new date is known goes with that date', noDate.status < 300 && cost0.lost === 3 && dated.status === 200 && cost1.by_waiting.find((row: Loose) => row.name === 'Kiln Co')?.days === cost1.lost - 3 && cost1.lost > 3 && !cost1.by_reason.some((row: Loose) => row.kind === 'none'), { noDate: said(noDate), cost1 });
  const back = await session(undo.POST, 'POST', `${templates}/runs/${onTime}/changes/${dated.body.data.change_id}/undo`, { runId: onTime, changeId: dated.body.data.change_id });
  check('report: undone, it costs nothing again', back.status === 200 && (await reported()).body.data.lost === 3, said(back));
  // Finished early: nothing is won until the earlier dates are taken, and a step moved on is late by what it moved.
  const pace = (await session(library.POST, 'POST', templates, {}, { name: 'Tile', day_off: 'keep', items: [
    { key: 'cut', title: 'Cut it', due_in_days: 42 }, { key: 'lay', title: 'Lay it', depends_on: ['cut'], date_rule: { from: 'cut', days: 10 } },
  ] })).body.data.id as string;
  const [taken, slipped, sooner] = [await start(pace, launches, 'Hall tiles'), await start(pace, launches, 'Bath tiles'), await start(pace, launches, 'Yard tiles')];
  const cut = (await w.stepsOf(taken)).cut;
  const floor = (await w.stepsOf(taken)).lay;
  const writes = await w.key(p.owner, ['tasks.read', 'tasks.manage_all', 'projects.read_all']);
  for (const id of [taken, slipped, sooner]) {
    const step = (await w.stepsOf(id)).cut.id as string;
    const answer = await v1(v1Task.PATCH, 'PATCH', `/api/v1/tasks/${step}`, { id: step }, writes, { status: 'done', finished_on: '2026-03-02' });
    if (answer.status !== 200) throw new Error(JSON.stringify(answer.body));
  }
  const tiles = async () => { const { lost, won_back, later, by_reason } = (await reported(`template_id=${pace}`)).body.data; return { lost, won_back, later, supplier: by_reason.find((row: Loose) => row.id === supplier)?.days ?? 0 }; };
  const finishes = async () => Object.fromEntries((await rowsOf(`template_id=${pace}`)).map((row) => [row.id, [row.finish.date, row.finish.days_late]]));
  const ahead = await finishes();
  check('finished early: the finish stays on the dates the tasks have', [taken, slipped, sooner].every((id) => isDeepStrictEqual(ahead[id], [day(floor.due_date), 0])) && isDeepStrictEqual(await tiles(), { lost: 0, won_back: 0, later: 0, supplier: 0 }), { cut, floor, ahead, tiles: await tiles() });
  const on = (days: number) => addDays(day(floor.due_date)!, days);
  const slip = await send(slipped, { steps: [{ step: 'lay', due_date: on(7) }], delay: { reason_id: supplier } });
  check('then a step moved a week on is a week late, no more', slip.body.data?.late?.days === 5 && isDeepStrictEqual(await tiles(), { lost: 5, won_back: 0, later: 5, supplier: 5 }), [said(slip), await tiles()]);
  const forward = await send(sooner, { steps: [{ step: 'lay', due_date: on(-7) }] });
  check('and one moved a week sooner than its task said is a week won, with no reason asked', forward.status === 200 && forward.body.data.late === null && isDeepStrictEqual(await tiles(), { lost: 5, won_back: 5, later: 0, supplier: 5 }), [said(forward), await tiles()]);
  const accepted = await send(taken, { update_dates: true });
  const won = await tiles();
  check('the earlier dates taken: won then', accepted.status === 200 && accepted.body.data.finish.from === day(floor.due_date) && won.lost === 5 && won.won_back > 100 && won.later === won.lost - won.won_back, [said(accepted), won]);
  await q('UPDATE pm.initiatives SET deleted_at = now() WHERE id IN (SELECT initiative_id FROM pm.task_template_runs WHERE id = ANY ($1))', [[taken, slipped, sooner]]);
  check('report: by template, group, project and finished work', (await reported(`template_id=${plate.id}`)).body.data.lost === 0 && (await reported(`group_id=${potteryId}`)).body.data.lost === 3 && (await reported(`project_id=${other}`)).body.data.runs === 1 && (await reported('status=finished')).body.data.runs === 1 && (await reported('status=all')).body.data.runs === 5 && (await reported('status=x')).status === 422);
  w.as(LOGINS.gus);
  check('report: never for a guest, View delays or not', (await reported()).status === 403);
  w.as(LOGINS.nina);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'delays.view', 'app', 'deny') ON CONFLICT DO NOTHING", [p.nina]);
  const refused = await reported();
  check('report: needs View delays', refused.status === 403, said(refused));
  await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key = 'delays.view'", [p.nina]);
  // On the team with no project to open yet: nothing to add up, and not told she is a guest.
  // Without the triggers, which give her home project back.
  await q("SET session_replication_role = 'replica'");
  const herProjects = await q<{ project_id: string }>('DELETE FROM pm.project_members WHERE member_id = $1 RETURNING project_id', [p.nina]);
  await q("SET session_replication_role = 'origin'");
  const nowhere = await reported();
  for (const { project_id } of herProjects) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [project_id, p.nina]);
  check('report: empty for someone in no project', herProjects.length > 0 && nowhere.status === 200 && nowhere.body.data.runs === 0 && nowhere.body.data.lost === 0, said(nowhere));
  const secretDraw = (await w.stepsOf(unseen)).draw.id;
  w.as(LOGINS.owner);
  await send(unseen, { steps: [{ step: 'draw', due_date: '2031-03-20' }], delay: { reason_id: supplier, details: 'Hush' } });
  const ownerCost = (await reported()).body.data;
  w.as(LOGINS.nina);
  const herCost = (await reported()).body.data;
  check('report: work in a project she cannot open is in no total', ownerCost.lost > 3 && herCost.lost === 3 && herCost.runs === 3 && !JSON.stringify(herCost).includes('Secret'), herCost);
  w.as(LOGINS.owner);

  // ══ The list of delays, and keys ═══════════════════════════════════════
  const all_ = await w.key(p.owner, ['tasks.read', 'tasks.create', 'templates.manage', 'delays.view', 'projects.read_all']);
  const plain = await w.key(p.owner, ['tasks.read', 'tasks.create']);
  const delays = await v1(v1Delays.GET, 'GET', '/api/v1/delays', {}, all_);
  check('delays: across tasks, newest first, with the task and project', delays.status === 200 && delays.body.meta.total === 3 && delays.body.data.map((row: Loose) => row.task_title).join() === 'Draw it,Fire it,Draw it' && delays.body.data[0].project_name === 'Private' && delays.body.data[2].details === 'The clay is late', delays.body);
  // An Owner's key opens every project, whether it says so or not: the same tasks, the same delays.
  const bare = await w.key(p.owner, ['tasks.read', 'tasks.create', 'delays.view']);
  const [bareList, bareReport] = [await v1(v1Delays.GET, 'GET', '/api/v1/delays', {}, bare), await v1(v1Report.GET, 'GET', '/api/v1/delays/report', {}, bare)];
  check('delays: a key reaches the projects its task list does', bareList.body.meta.total === delays.body.meta.total && delays.body.meta.total > 0 && bareReport.body.data.runs > 0, [said(bareList), said(bareReport)]);
  // The same for what else is listed across projects: one of each in a project nobody added them to.
  await q(`INSERT INTO pm.task_template_run_drafts (template_id, template_version, snapshot, project_id, proposal) VALUES ($1, 1, '{"name":"Hidden bowl"}', $2, '{}')`, [hidden.id, secret]);
  await q(`INSERT INTO pm.schedules (kind, task_id, project_id, recurrence, start_date, next_run_at, next_on) VALUES ('task', $1, $2, '{"freq":"daily"}', '2031-01-01', '2031-01-01T12:00:00Z', '2031-01-01')`, [secretDraw, secret]);
  await q(`UPDATE pm.task_template_versions SET content = jsonb_set(content, '{project_id}', to_jsonb($2::text)) WHERE template_id = $1`, [mug.id, secret]);
  const across = async (key: Awaited<ReturnType<typeof w.key>>) => Promise.all([
    v1(v1Drafts.GET, 'GET', '/api/v1/task-templates/drafts', {}, key), v1(v1Schedules.GET, 'GET', '/api/v1/schedules', {}, key), v1(v1Versions.GET, 'GET', `/api/v1/task-templates/${mug.id}/versions`, { id: mug.id }, key),
  ]);
  const [bareAcross, allAcross] = [await across(bare), await across(all_)];
  const totals = (answers: Answer[]) => answers.map((answer) => answer.body?.meta?.total);
  check('drafts, schedules and versions: a key reaches the projects its task list does', totals(allAcross).every((total) => total > 0) && isDeepStrictEqual(totals(bareAcross), totals(allAcross)), [totals(bareAcross), totals(allAcross)]);
  const ninaKey = await w.key(p.nina, ['tasks.read', 'tasks.create']);
  const ninaAcross = await across(ninaKey);
  check('drafts, schedules and versions: none from a project out of reach', isDeepStrictEqual(totals(ninaAcross), [0, 0, 0]), ninaAcross.map(said));
  const filtered = async (query: string) => (await v1(v1Delays.GET, 'GET', `/api/v1/delays?${query}`, {}, all_)).body;
  check('delays: by project, template, group, work, task and reason', (await filtered(`project_id=${launches}`)).meta.total === 2 && (await filtered(`template_id=${mug.id}`)).meta.total === 2 && (await filtered(`group_id=${potteryId}`)).meta.total === 3
    && (await filtered(`run_id=${late}`)).meta.total === 1 && (await filtered(`task_id=${secretDraw}`)).meta.total === 1 && (await filtered(`reason_id=${supplier}`)).meta.total === 3 && (await filtered(`member_id=${p.nina}`)).meta.total === 0);
  check('delays: by day, page by page', (await filtered('to=2020-01-01')).meta.total === 0 && (await filtered('from=2020-01-01')).meta.total === 3 && (await filtered('limit=2&page=2')).data.length === 1 && (await filtered('limit=2&page=9')).data.length === 0 && (await v1(v1Delays.GET, 'GET', '/api/v1/delays?from=soon', {}, all_)).status === 422);
  check('delays: a key without View delays gets neither', (await v1(v1Delays.GET, 'GET', '/api/v1/delays', {}, plain)).status === 403 && (await v1(v1Report.GET, 'GET', '/api/v1/delays/report', {}, plain)).status === 403);
  await w.grant(p.gus, ['tasks.read', 'delays.view'], 'api');
  await q("UPDATE pm.team_members SET api_access_enabled = true WHERE id = $1", [p.gus]).catch(() => undefined);
  const gusKey = await w.key(p.gus, ['tasks.read', 'delays.view']);
  const guest = await v1(v1Delays.GET, 'GET', '/api/v1/delays', {}, gusKey);
  check('delays: a guest never gets the details, nor another project', guest.status === 403 || (guest.body.data.every((row: Loose) => row.details === null) && !JSON.stringify(guest.body).includes('Private')), said(guest));
  const later = (await v1(v1Runs.GET, 'GET', '/api/v1/task-templates/runs?limit=2', {}, all_)).body;
  check('v1: the list of started work, with its counts', later.data.length === 2 && later.meta.total === 5 && later.meta.total_pages === 3 && later.meta.counts.in_progress === 5 && later.meta.complete === true, later.meta);
  check('v1: a scoped key reads the report', (await v1(v1Report.GET, 'GET', '/api/v1/delays/report?status=all', {}, all_)).body.data?.runs === 5);

  const made = await v1(v1Groups.POST, 'POST', '/api/v1/template-groups', {}, all_, { name: 'Glass' });
  const glass = made.body.data?.id as string;
  check('v1: a group is made, renamed and read', made.status === 201 && (await v1(v1Group.PATCH, 'PATCH', `/api/v1/template-groups/${glass}`, { id: glass }, all_, { name: 'Glassware' })).body.data?.name === 'Glassware' && (await v1(v1Group.GET, 'GET', `/api/v1/template-groups/${glass}`, { id: glass }, all_)).body.data?.name === 'Glassware', said(made));
  check('v1: a key without Manage templates only reads', (await v1(v1Groups.GET, 'GET', '/api/v1/template-groups', {}, plain)).body.meta.total === 1 && (await v1(v1Groups.POST, 'POST', '/api/v1/template-groups', {}, plain, { name: 'No' })).status === 403 && (await v1(v1Put.PUT, 'PUT', `/api/v1/task-templates/${plate.id}/group`, { id: plate.id }, plain, { group_id: glass })).status === 403);
  const put1 = await v1(v1Put.PUT, 'PUT', `/api/v1/task-templates/${plate.id}/group`, { id: plate.id }, all_, { group_id: glass });
  check('v1: a template is put in it and says so', put1.body.data?.group?.name === 'Glassware' && (await v1(v1Template.GET, 'GET', `/api/v1/task-templates/${plate.id}`, { id: plate.id }, all_)).body.data.group.id === glass && (await v1(v1Templates.GET, 'GET', `/api/v1/task-templates?group_id=${glass}`, {}, all_)).body.meta.total === 1, said(put1));

  // ══ Deleting ═══════════════════════════════════════════════════════════
  const gone = await v1(v1Group.DELETE, 'DELETE', `/api/v1/template-groups/${glass}`, { id: glass }, all_);
  const after = (await v1(v1Template.GET, 'GET', `/api/v1/task-templates/${plate.id}`, { id: plate.id }, all_)).body.data;
  check('delete: its templates stay, in no group', gone.status === 200 && after.name === 'Plate' && after.group === null && (await rowsOf(`template_id=${plate.id}`)).length === 2, after);
  check('delete: by its id it lists nothing', (await rowsOf(`group_id=${glass}`)).length === 0 && (await filtered(`group_id=${glass}`)).meta.total === 0 && (await reported(`group_id=${glass}`)).body.data.runs === 0 && (await remove(glass)).status === 404);
  const twin = await add('glassware');
  const clash = await bringBack(glass);
  check('restore: refused while its name is taken, and it stays deleted', twin.status === 201 && reasonOf(clash) === 'name_taken' && !(await grouped()).some((entry) => entry.id === glass), said(clash));
  await remove(twin.body.data.id);
  const restored = await v1(v1Restore.POST, 'POST', `/api/v1/template-groups/${glass}/restore`, { id: glass }, all_);
  check('restore: back, with its template', restored.body.data?.template_count === 1 && (await bringBack(glass)).status === 200, said(restored));
  check('a group is never removed for good', await q('DELETE FROM pm.template_groups WHERE id = $1', [glass]).then(() => false, () => true));

  await v1(v1Template.DELETE, 'DELETE', `/api/v1/task-templates/${plate.id}`, { id: plate.id }, all_);
  check('a template in Trash: its work is still listed and counted', (await rowsOf(`project_id=${other}`)).length === 2 && (await reported(`project_id=${other}`)).body.data.runs === 1 && (await grouped()).find((entry) => entry.id === glass)?.template_count === 0);
  await q("UPDATE pm.initiatives SET deleted_at = now() WHERE id = (SELECT initiative_id FROM pm.task_template_runs WHERE id = $1)", [late]);
  check('a section in Trash: its work and its delays are not', !(await rowsOf()).some((row) => row.id === late) && (await filtered(`run_id=${late}`)).meta.total === 0 && (await reported(`project_id=${launches}`)).body.data.lost === 0);
  await q("UPDATE pm.initiatives SET status = 'done' WHERE id = (SELECT initiative_id FROM pm.task_template_runs WHERE id = $1)", [onTime]);
  check('a section marked done: its work is finished, whatever is left', (await rowsOf('status=finished')).find((row) => row.id === onTime)?.status === 'finished' && !(await rowsOf()).some((row) => row.id === onTime));
  const shift = () => session(reflow.POST, 'POST', `${templates}/runs/${waits}/reflow`, { runId: waits }, { key_dates: { start: '2031-05-05' }, dry_run: true });
  const live = await shift();
  await q(`INSERT INTO pm.task_delays (task_id, project_id, run_id, details, actor_id) SELECT task_id, $1, $2, 'Kiln down', $3 FROM pm.task_template_run_tasks WHERE run_id = $2 LIMIT 1`, [other, waits, p.nina]);
  await q(`WITH made AS (INSERT INTO pm.task_template_run_changes (run_id, kind, summary, applied, undo) VALUES ($2, 'change', 'Moved the start', '{}', '{}') RETURNING id)
    INSERT INTO pm.task_delays (project_id, run_id, change_id, details, actor_id) SELECT $1, $2, id, 'Clay late', $3 FROM made`, [other, waits, p.nina]);
  const figures = async () => [(await filtered(`run_id=${waits}`)).meta.total, (await grouped()).find((entry) => entry.id === glass)?.in_use, (await listed('status=finished')).body.data.counts.in_progress];
  const had = await figures();
  await q('UPDATE pm.projects SET deleted_at = now() WHERE id = $1', [other]);
  const rest = await listed();
  const has = await figures();
  check('a project in Trash: not counted anywhere either', had[0] === 2 && had[1] === 2 && has[0] === 0 && has[1] === 0, { had, has });
  check('a project in Trash: nothing of it', rest.status === 200 && !rest.body.data.runs.some((row: Loose) => row.project_id === other), rest.body?.data?.runs?.map((row: Loose) => row.name));

  const [moved, changed] = [await shift(), await send(waits, { key_dates: { start: '2031-05-05' } })];
  check('a project in Trash: its work cannot be moved either way', live.status === 200 && moved.status === 404 && changed.status === 404, [said(live), said(moved), said(changed)]);

  await w.close();
  finish();
}

main().catch((error) => { console.error(error); process.exit(1); });
