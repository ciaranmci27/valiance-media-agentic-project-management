/**
 * Saving a project's section as a template.
 * - Any section run again from the same start date makes the same dates, over
 *   many made-up sections, working weeks and holidays, days off included.
 * - What a template cannot keep is said, never dropped silently, and what it
 *   makes always passes the template rules.
 * - Over the real routes: who may do it, whose sections, and that the answer
 *   can be saved and used as it is.
 *
 *   npm run -s test:template-from-section
 */
import { checker, LOGINS, reasonOf, templateWorld, type Loose } from './lib/template-world';
import { cpuMs } from './lib/steady';
import { planRun, runDatesOf, templateIssues, type TemplateTask } from '../src/lib/task-templates';
import { templateFromSection, type SectionTask } from '../src/lib/template-from-section';
import { addDays, workCalendar, type WorkingDays } from '../src/lib/work-calendar';

const { check, finish } = checker('template-from-section');

/** A repeatable stream of numbers in [0, 1). */
function dice(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const task = (id: string, more: Partial<SectionTask> = {}): SectionTask => ({ id, title: id, sort_order: 0, ...more });
const make = (tasks: SectionTask[], more: Partial<Parameters<typeof templateFromSection>[0]> = {}) =>
  templateFromSection({ section: { name: 'Autumn fair', project_id: 'p1' }, tasks, ...more });
const byTitle = (items: readonly TemplateTask[]) => Object.fromEntries(items.map((item) => [item.title, item]));

function dense() {
  // Every task waits on every one before it: a walk along every path never comes back.
  const tasks = Array.from({ length: 50 }, (_, i) => task(`d${i}`, { sort_order: i, due_date: addDays('2031-03-03', i), blocked_by_ids: Array.from({ length: i }, (_unused, j) => `d${j}`) }));
  const began = cpuMs();
  const { template, notes } = make(tasks);
  const issues = templateIssues(template);
  const run = runDatesOf({ inputs: [], day_off: template.day_off, items: template.items as TemplateTask[] }, {}, { weekdays: [1, 2, 3, 4, 5], holidays: [], day_off: 'next' });
  const took = cpuMs() - began;
  check('fifty tasks that each wait on all before them are read at once, with every wait kept', took < 1000 && !issues.length && !!run
    && template.items.reduce((sum, item) => sum + (item.depends_on?.length ?? 0), 0) === (50 * 49) / 2, { took, issues: issues[0], notes });
}

function pure() {
  const wrong: unknown[] = [];
  let compared = 0;
  for (let seed = 1; seed <= 3000 && wrong.length < 3; seed++) {
    const roll = dice(seed);
    const pick = (n: number) => Math.floor(roll() * n);
    const weekdays = [[1, 2, 3, 4, 5], [1, 2, 3, 4], [0, 1, 2, 3, 4], [2, 4], [1, 2, 3, 4, 5, 6]][pick(5)];
    const base = addDays('2031-03-03', pick(300));
    const calendar: WorkingDays = { weekdays, holidays: Array.from({ length: pick(6) }, () => addDays(base, pick(90))) };
    const work = workCalendar(calendar);
    const only = roll() < 0.5;
    const some = () => { let date = addDays(base, pick(90)); while (only && !work.isWorkday(date)) date = addDays(date, 1); return date; };
    const tasks: SectionTask[] = [];
    for (let i = 0, n = 1 + pick(9); i < n; i++) {
      const due = roll() < 0.9 ? some() : null;
      const start = due && roll() < 0.4 ? addDays(due, -pick(15)) : null;
      tasks.push(task(`a${i}`, { due_date: due, start_date: start, sort_order: pick(5), blocked_by_ids: tasks.filter((t) => !t.parent_task_id && roll() < 0.3).map((t) => t.id) }));
      if (roll() < 0.3) tasks.push(task(`a${i}.k`, { parent_task_id: `a${i}`, due_date: roll() < 0.8 ? some() : null }));
    }
    // A wait the other way round now and then: some of those go in circles.
    if (tasks.length > 2 && roll() < 0.3) tasks[0].blocked_by_ids = [tasks.filter((t) => !t.parent_task_id).at(-1)!.id];
    const { template } = make(tasks, { calendar });
    const issues = templateIssues(template);
    if (issues.length) { wrong.push({ seed, issues }); continue; }
    const starts = tasks.flatMap((t) => [t.start_date, t.due_date]).filter((d): d is string => !!d).sort()[0] ?? base;
    const run = runDatesOf({ inputs: [], day_off: template.day_off, items: template.items as TemplateTask[] }, {}, { ...calendar, day_off: 'previous' });
    const plan = planRun(template.items as TemplateTask[], { keyDates: { start: starts }, defaultAnchor: 'start', values: {}, runnerId: null, ...run.dates });
    for (const made of plan.flatMap((t) => [t, ...t.subtasks])) {
      const was = tasks.find((t) => t.title === made.title)!;
      compared++;
      // A start on a day off comes back as the first working day after it.
      const started = !was.start_date || made.start_date === was.start_date
        || (!work.isWorkday(was.start_date) && work.count(was.start_date, made.start_date ?? was.due_date!) === 0) || !work.count(was.start_date, addDays(was.due_date!, 1));
      if ((made.due_date ?? null) !== (was.due_date ?? null) || !started) wrong.push({ seed, title: made.title, was: [was.start_date, was.due_date], made: [made.start_date, made.due_date], item: byTitle(template.items as TemplateTask[])[made.title], calendar });
    }
  }
  check('dates: a section run again from the same start makes the same dates', wrong.length === 0 && compared > 10_000, wrong.slice(0, 3));

  const plain = make([
    task('Draw', { due_date: '2031-03-03' }), task('Print', { due_date: '2031-03-17', blocked_by_ids: ['Draw'] }),
    task('Pack', { due_date: '2031-03-20', start_date: '2031-03-18', blocked_by_ids: ['Print', 'Draw'] }), task('Post', { due_date: '2031-03-10', blocked_by_ids: ['Pack'] }),
  ]);
  const steps = byTitle(plain.template.items as TemplateTask[]);
  const rule = (title: string) => steps[title].date_rule;
  check('waits: whole weeks stay weeks, other gaps are working days, from the last to finish', rule('Print')?.weeks === 2 && rule('Print')?.from === steps.Draw.key
    && rule('Pack')?.days === 3 && rule('Pack')?.from === steps.Print.key && rule('Pack')?.work_days === 3, steps);
  check('waits: a task due before the one it waits on keeps the wait and counts from the start', !rule('Post') && steps.Post.due_in_days === 7 && steps.Post.depends_on?.[0] === steps.Pack.key, steps.Post);
  check('nothing to say about a plain section', plain.notes.length === 0 && plain.template.day_off === undefined, plain);

  const said = (tasks: SectionTask[], words: RegExp, more?: Partial<Parameters<typeof templateFromSection>[0]>) => {
    const made = make(tasks, more);
    return made.notes.some((note) => words.test(note)) && templateIssues(made.template).length === 0 ? true : { notes: made.notes, issues: templateIssues(made.template) };
  };
  const cases: Record<string, unknown> = {
    'a circle of waits': said([task('a', { blocked_by_ids: ['b'] }), task('b', { blocked_by_ids: ['a'] })], /wait on each other/),
    'a wait on work elsewhere': said([task('a', { blocked_by_ids: ['elsewhere'] })], /1 wait was left out/),
    'more steps than a template holds': said(Array.from({ length: 60 }, (_, i) => task(`s${i}`)), /The last 10 tasks were left out/),
    'more subtasks than a step holds': said([task('a'), ...Array.from({ length: 60 }, (_, i) => task(`k${i}`, { parent_task_id: 'a' }))], /subtasks were left out/),
    'two people on one task': said([task('a', { assignee_ids: ['m1', 'm2'] })], /more than one person/),
    'someone who left': said([task('a', { assignee_ids: ['gone'] })], /no longer active/, { active: new Set(['m1']) }),
    'a long description': said([task('a', { description: 'x'.repeat(60_000) })], /shortened/),
    'no dates at all': said([task('a')], /no due dates/),
    'a date on a day off': said([task('a', { due_date: '2031-03-08' })], /days off/),
  };
  for (const [what, ok] of Object.entries(cases)) check(`notes: ${what} is said, and the template is valid`, ok === true, ok);
  const odd = make([task('{', { title: '  ' }), task('b', { title: 'Ship {thing}', tags: [' ', 'ok'], priority: 'soon' })]);
  check('text: an empty title, a stray brace, a blank tag and an unknown priority still make a valid template', templateIssues(odd.template).length === 0
    && odd.template.fields?.[0]?.key === 'thing', { issues: templateIssues(odd.template), template: odd.template });
  check('an empty section makes an empty template', make([]).template.items.length === 0);
}

async function routes() {
  const w = await templateWorld();
  const { people: p, launches, other, secret, q, session } = w;
  const route = await import('../src/app/api/workspace/projects/[id]/initiatives/[initiativeId]/template/route');
  const v1 = await import('../src/app/api/v1/projects/[id]/initiatives/[initiativeId]/template/route');
  const all = await import('../src/app/api/workspace/task-templates/route');
  const run = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const section = async (name: string, projectId: string) => (await q<{ id: string }>("INSERT INTO pm.initiatives (project_id, name, description, start_date) VALUES ($1, $2, 'How we did it', '2031-03-03') RETURNING id", [projectId, name]))[0].id;
  const add = async (title: string, sectionId: string, due: string | null, more: { parent?: string; who?: string[]; deleted?: boolean; waits?: string[] } = {}) => {
    const id = (await q<{ id: string }>(`INSERT INTO pm.tasks (title, project_id, initiative_id, due_date, parent_task_id, deleted_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [title, launches, more.parent ? null : sectionId, due, more.parent ?? null, more.deleted ? '2031-03-01' : null]))[0].id;
    for (const who of more.who ?? []) await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [id, who]);
    for (const on of more.waits ?? []) await q('INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id) VALUES ($1, $2)', [id, on]);
    return id;
  };
  const fair = await section('Spring fair', launches);
  const book = await add('Book the hall', fair, '2031-03-05', { who: [p.nina] });
  await add('Call them', fair, '2031-03-04', { parent: book });
  await add('Send invitations', fair, '2031-03-19', { waits: [book], who: [p.morgan] });
  await add('Thrown away', fair, '2031-03-06', { deleted: true });
  const from = (projectId: string, sectionId: string) => session(route.GET, 'GET', `/api/workspace/projects/${projectId}/initiatives/${sectionId}/template`, { id: projectId, initiativeId: sectionId });

  const answer = await from(launches, fair);
  const made = answer.body?.data?.template as Loose;
  check('route: the section comes back as a template, without what is in Trash', answer.status === 200 && made.name === 'Spring fair' && made.items.length === 2 && made.items[0].subtasks.length === 1
    && made.items[0].assignee === p.nina && made.items[1].date_rule?.weeks === 2 && made.project_id === launches, answer.body);
  check('route: nothing is saved by asking', (await q('SELECT 1 FROM pm.task_templates')).length === 0);
  const saved = await session(all.POST, 'POST', '/api/workspace/task-templates', {}, made);
  const used = await session(run.POST, 'POST', `/api/workspace/task-templates/${saved.body?.data?.id}/run`, { id: saved.body?.data?.id }, { project_id: launches, start_date: '2031-04-07' });
  const steps = used.status === 201 ? await w.stepsOf(used.body.data.run.id) : {};
  check('route: what it answers can be saved and used as it is', saved.status === 201 && Object.values(steps).map((s: Loose) => s.due_date).sort().join() === '2031-04-08,2031-04-09,2031-04-23', { saved: saved.body, used: used.body?.error, steps });

  check('who: a section of another project is not found there', (await from(other, fair)).status === 404);
  w.as(LOGINS.nina);
  const plain = await from(launches, fair);
  check('who: someone who cannot write templates is refused and told why', plain.status === 403 && reasonOf(plain) === 'missing_permission', plain.body);
  await w.grant(p.nina, ['templates.manage']);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'tasks.read', 'app', 'deny'), ($1, 'tasks.manage_all', 'app', 'deny')", [p.nina]);
  const some = await from(launches, fair);
  check('who: nor someone who sees only their own tasks', some.status === 403 && some.body.error.details.needs === 'tasks.read', some.body);
  await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND effect = 'deny'", [p.nina]);
  check('who: with both they may', (await from(launches, fair)).status === 200);
  const hidden = await section('Hidden', secret);
  const closed = await from(secret, hidden);
  check('who: never in a project they cannot open', [403, 404].includes(closed.status) && !JSON.stringify(closed.body).includes('Hidden'), closed.body);
  w.as(LOGINS.gus);
  check('who: a guest never', (await from(launches, fair)).status === 403);
  await w.grant(p.morgan, ['templates.manage', 'tasks.read', 'projects.read'], 'api');
  const key = await w.key(p.morgan, ['templates.manage', 'tasks.read', 'projects.read']);
  const over = await w.v1(v1.GET, 'GET', `/api/v1/projects/${launches}/initiatives/${fair}/template`, { id: launches, initiativeId: fair }, key);
  check('v1: the same answer over the API', over.status === 200 && JSON.stringify(over.body.data.template) === JSON.stringify(made), over.body);
  const mcp = await w.tool(key, p.morgan, 'get_initiative_template', { project_id: launches, initiative_id: fair });
  check('mcp: and to an AI tool', mcp?.ok === true && mcp.data?.template?.items?.length === 2, mcp);
  await w.close();
}

dense();
dense();
pure();
routes().then(finish, (error) => { console.error(error); process.exit(1); });
