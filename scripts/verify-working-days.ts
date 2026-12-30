/**
 * The workspace's working days (Settings > Workspace), over the real routes
 * and services on the full schema.
 * - Whose days a date follows: a project's own, the workspace's, or Monday to
 *   Friday; and the same order for where a date on a day off goes, with the
 *   template's own choice first.
 * - Only an Owner changes them; no change moves a task.
 * - What a template makes, a run whose dates change, a section saved as a
 *   template and a project's date plan all follow them.
 *
 *   npm run -s test:working-days
 */
import { calendarSchema } from '../src/lib/schemas/projects';
import { defaultCalendar, type ScheduleCalendar } from '../src/lib/project-scheduling';
import { daysSummary, NO_WORKSPACE_DAYS, projectDays, workspaceDaysSchema, type WorkspaceDays } from '../src/lib/working-days';
import { checker, LOGINS, reasonOf, templateWorld, type Loose } from './lib/template-world';

const { check, finish } = checker('working-days');

function pure() {
  const own: ScheduleCalendar = { weekdays: [1, 2], holidays: ['2031-03-04'], policy: 'consume' };
  const shared: WorkspaceDays = { weekdays: [1, 2, 3, 4], holidays: ['2031-07-04'], day_off: 'previous' };
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  check('order: nothing set anywhere is no calendar at all', projectDays(null, null) === null && projectDays(undefined, undefined) === null);
  check('order: a project without its own follows the workspace, and only warns', same(projectDays(null, shared), { ...shared, policy: 'warn' }));
  check('order: its own days win, and only the day-off setting is filled in', same(projectDays(own, shared), { ...own, day_off: 'previous' }) && projectDays({ ...own, day_off: 'keep' }, shared)?.day_off === 'keep');
  check('order: a calendar saved before the workspace had one reads as it did', same(projectDays(own, null), { ...own, day_off: null }));
  check('order: one that follows the workspace keeps only what it does when dates slip', same(projectDays({ ...own, use_workspace_days: true }, shared), { ...shared, policy: 'consume' })
    && same(projectDays({ ...own, use_workspace_days: true }, null), { ...NO_WORKSPACE_DAYS, policy: 'consume' }));
  check('words', daysSummary(defaultCalendar) === 'Monday to Friday, no holidays' && daysSummary({ weekdays: [0, 1, 2, 3, 4, 5, 6], holidays: ['2031-01-01'] }) === 'Every day, 1 holiday'
    && daysSummary({ weekdays: [2, 4], holidays: ['a', 'b'] }) === 'Tuesday and Thursday, 2 holidays' && daysSummary({ weekdays: [0, 1, 6], holidays: [] }) === 'Monday, Saturday and Sunday, no holidays'
    && daysSummary({ weekdays: [0, 5, 6], holidays: [] }) === 'Friday to Sunday, no holidays', [daysSummary({ weekdays: [0, 1, 6], holidays: [] }), daysSummary({ weekdays: [0, 5, 6], holidays: [] })]);
  const refused: Record<string, unknown> = {
    'no working day at all': { weekdays: [], holidays: [] }, 'a weekday that is not one': { weekdays: [7] }, 'a weekday twice': { weekdays: [1, 1] }, 'a date that is not real': { weekdays: [1], holidays: ['2031-02-30'] },
    'a setting nobody knows': { weekdays: [1], day_off: 'closest' }, 'more than a year of holidays': { weekdays: [1], holidays: Array.from({ length: 367 }, () => '2031-01-01') }, 'a word it does not have': { weekdays: [1], policy: 'warn' },
  };
  for (const [what, value] of Object.entries(refused)) check(`refused: ${what}`, !workspaceDaysSchema.safeParse(value).success);
  check('kept: holidays once each and in order', same(workspaceDaysSchema.parse({ weekdays: [1], holidays: ['2031-05-01', '2031-01-01', '2031-05-01'] }), { weekdays: [1], holidays: ['2031-01-01', '2031-05-01'], day_off: null }));
  check('projects: a calendar without the new fields is still accepted as it was', same(calendarSchema.parse(own), own) && calendarSchema.safeParse({ ...own, day_off: null, use_workspace_days: true }).success && !calendarSchema.safeParse({ ...own, weekdays: [] }).success);
}

async function routes() {
  const w = await templateWorld();
  const { people: p, launches, other, q, session } = w;
  const route = await import('../src/app/api/workspace/working-days/route');
  const v1 = await import('../src/app/api/v1/workspace/working-days/route');
  const run = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const reflow = await import('../src/app/api/workspace/task-templates/runs/[runId]/reflow/route');
  const plan = await import('../src/app/api/workspace/project-schedule/route');
  const sectionTemplate = await import('../src/app/api/workspace/projects/[id]/initiatives/[initiativeId]/template/route');
  const path = '/api/workspace/working-days';
  const get = () => session(route.GET, 'GET', path);
  const put = (calendar: unknown) => session(route.PUT, 'PUT', path, {}, { calendar });
  const stored = async () => (await q<Loose>('SELECT working_calendar FROM pm.business_settings'))[0].working_calendar;

  check('nobody has set them yet', (await get()).body?.data?.ready === true && (await get()).body.data.calendar === null, (await get()).body);

  // 2 June 2031 is a Monday; Thursday 5 June is the holiday, and the week is Monday to Thursday.
  const days = { weekdays: [1, 2, 3, 4], holidays: ['2031-06-05'], day_off: null };
  const chain = await w.template({ name: 'Open evening', items: [
    { key: 'ask', title: 'Ask', due_in_days: 0 }, { key: 'answer', title: 'Answer', date_rule: { from: 'ask', days: 3 } }, { key: 'week', title: 'A week on', date_rule: { from: 'ask', calendar_days: 3 } },
  ] });
  const plainOne = await w.template({ name: 'Plain', items: [{ key: 'a', title: 'A', due_in_days: 3 }] });
  const use = async (template: string, projectId: string, more: Loose = {}) => {
    const answer = await session(run.POST, 'POST', `/api/workspace/task-templates/${template}/run`, { id: template }, { project_id: projectId, start_date: '2031-06-02', ...more });
    const steps = answer.status === 201 ? await w.stepsOf(answer.body.data.run.id) : {};
    return { id: answer.body?.data?.run?.id as string, dates: Object.fromEntries(Object.entries(steps).map(([key, step]) => [key, step.due_date])), error: answer.body?.error };
  };
  const dates = async (runId: string) => Object.fromEntries(Object.entries(await w.stepsOf(runId)).map(([key, step]) => [key, step.due_date]));
  const was = await use(chain, launches, { create_initiative: true });
  check('before: Monday to Friday', was.dates.answer === '2031-06-05' && was.dates.week === '2031-06-05', was);

  const saved = await put(days);
  check('an Owner sets them', saved.status === 200 && saved.body.data.calendar.holidays[0] === '2031-06-05' && (await stored())?.weekdays?.length === 4, saved.body);
  check('no task moves when they change', JSON.stringify(await dates(was.id)) === JSON.stringify(was.dates));
  // Written once the answer is sent.
  let logged = 0;
  for (let i = 0; i < 40 && !logged; i++) {
    logged = (await q('SELECT 1 FROM pm.api_audit_log WHERE endpoint = $1', [path])).length;
    if (!logged) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  check('the change is in the audit log', logged === 1, logged);

  const now = await use(chain, launches, { create_initiative: true });
  check('using: working days skip the workspace’s days off', now.dates.answer === '2031-06-09' && now.dates.week === '2031-06-09', now);
  check('using: a template without date rules stays as it always was', (await use(plainOne, launches)).dates.a === '2031-06-05');
  await put({ ...days, day_off: 'previous' });
  check('using: the workspace’s choice for a day off counts, for those too', (await use(chain, launches)).dates.week === '2031-06-04' && (await use(plainOne, launches)).dates.a === '2031-06-04');
  await q('UPDATE pm.projects SET schedule_calendar = $2 WHERE id = $1', [other, JSON.stringify({ weekdays: [1, 2, 3, 4, 5], holidays: ['2031-06-03'], policy: 'warn' })]);
  const own = await use(chain, other);
  check('using: a project’s own days win over the workspace’s', own.dates.answer === '2031-06-06' && own.dates.week === '2031-06-05', own);
  await q("UPDATE pm.projects SET schedule_calendar = schedule_calendar || '{\"day_off\":\"next\",\"use_workspace_days\":true}' WHERE id = $1", [other]);
  const follows = await use(chain, other);
  check('using: a project that follows the workspace uses all of its settings', follows.dates.answer === '2031-06-09' && follows.dates.week === '2031-06-04', follows);
  await q("UPDATE pm.task_templates SET day_off = 'keep' WHERE id = $1", [chain]);
  check('using: the template’s own choice wins over both', (await use(chain, launches)).dates.week === '2031-06-05');

  const asked = await session(reflow.POST, 'POST', `/api/workspace/task-templates/runs/${now.id}/reflow`, { runId: now.id }, { key_dates: { start: '2031-06-11' }, delay: { details: 'The supplier needs more time' } });
  check('changing dates: the days count, and the run keeps the day-off choice it started with', asked.status === 200 && (await dates(now.id)).answer === '2031-06-17' && (await dates(now.id)).week === '2031-06-16', { error: asked.body?.error, dates: await dates(now.id) });

  const section = (await q<{ id: string }>('SELECT initiative_id AS id FROM pm.task_template_runs WHERE id = $1', [now.id]))[0].id;
  await q("INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id) SELECT a.task_id, b.task_id FROM pm.task_template_run_tasks a, pm.task_template_run_tasks b WHERE a.run_id = $1 AND b.run_id = $1 AND a.item_key = 'answer' AND b.item_key = 'ask'", [now.id]);
  const kept = await session(sectionTemplate.GET, 'GET', '/x', { id: launches, initiativeId: section });
  check('saving a section: its gaps are counted in the workspace’s working days', kept.body?.data?.template?.items?.find((i: Loose) => i.title === 'Answer')?.date_rule?.days === 3, kept.body?.data?.template?.items ?? kept.body);

  // A project's own date plan: the next task keeps clear of a workspace holiday.
  const add = async (title: string, start: string, due: string) => (await q<{ id: string }>("INSERT INTO pm.tasks (title, project_id, start_date, due_date) VALUES ($1, $2, $3, $4) RETURNING id", [title, other, start, due]))[0].id;
  await q("UPDATE pm.projects SET schedule_calendar = '{\"weekdays\":[1,2,3,4,5],\"holidays\":[],\"policy\":\"consume\",\"use_workspace_days\":true}' WHERE id = $1", [other]);
  const first = await add('First', '2031-06-02', '2031-06-02');
  const second = await add('Second', '2031-06-03', '2031-06-03');
  await q('INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id) VALUES ($1, $2)', [second, first]);
  const moveIt = { project: other, change: { id: first, start_date: '2031-06-04', due_date: '2031-06-04' }, original: { start_date: '2031-06-02', due_date: '2031-06-02' }, reason: '' };
  const seen = await session(plan.POST, 'POST', '/api/workspace/project-schedule', {}, { ...moveIt, action: 'preview' });
  check('project dates: the plan skips the workspace’s holiday and long weekend', seen.body?.data?.moves?.find((m: Loose) => m.id === second)?.due_date === '2031-06-09', seen.body);
  await put({ ...days, holidays: [] });
  const stale = await session(plan.POST, 'POST', '/api/workspace/project-schedule', {}, { ...moveIt, action: 'apply', version: seen.body?.data?.version });
  check('project dates: a plan seen under other working days is not applied', stale.status === 409, { status: stale.status, body: stale.body });

  // Who.
  w.as(LOGINS.morgan);
  await w.grant(p.morgan, ['settings.manage']);
  const mine = await put(days);
  check('who: not even someone who manages settings changes them', mine.status === 403 && reasonOf(mine) === 'owner_only', mine.body);
  check('who: but everyone reads them', (await get()).status === 200 && (await get()).body.data.calendar.weekdays.length === 4);
  w.as(LOGINS.owner);
  for (const [what, value] of Object.entries({ 'no working day': { weekdays: [] }, words: 'weekdays', nothing: undefined })) {
    const bad = await put(value);
    check(`refused over the route: ${what}`, bad.status >= 400 && bad.status < 500 && (await stored()).weekdays.length === 4, { status: bad.status });
  }

  await w.grant(p.rex, ['settings.manage', 'projects.read'], 'api');
  await w.grant(p.owner, ['settings.manage', 'projects.read'], 'api');
  const agent = await w.key(p.rex, ['settings.manage', 'projects.read']);
  const ownerKey = await w.key(p.owner, ['settings.manage', 'projects.read']);
  const viaApi = (key: string, method: 'GET' | 'PUT', body?: unknown) => w.v1(method === 'GET' ? v1.GET : v1.PUT, method, '/api/v1/workspace/working-days', {}, key, body);
  const agentReads = await viaApi(agent, 'GET');
  const agentSets = await viaApi(agent, 'PUT', { calendar: null });
  check('v1: an agent reads them and never changes them', agentReads.body?.data?.calendar?.weekdays?.length === 4 && agentSets.status === 403, { agentReads, agentSets });
  const set = await viaApi(ownerKey, 'PUT', { calendar: { weekdays: [1, 2, 3, 4, 5], holidays: ['2031-12-25'] } });
  check('v1: an Owner’s key does', set.status === 200 && set.body.data.calendar.day_off === null && (await stored()).holidays[0] === '2031-12-25', set.body);
  const mcp = await w.tool(ownerKey, p.owner, 'set_working_days', { calendar: null });
  const read = await w.tool(ownerKey, p.owner, 'get_working_days', {});
  check('mcp: cleared and read back', mcp?.ok === true && read?.ok === true && read.data?.calendar === null && (await stored()) === null, { mcp, read });

  await q("UPDATE pm.business_settings SET working_calendar = '{\"weekdays\":[]}'");
  check('something unreadable in the database counts as not set, and nothing breaks', (await get()).body?.data?.calendar === null && (await use(chain, launches)).dates.answer === '2031-06-05');
  await w.close();
}

pure();
routes().then(finish, (error) => { console.error(error); process.exit(1); });
