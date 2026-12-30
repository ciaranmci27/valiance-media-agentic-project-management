/**
 * Task templates never lose work or leave wrong dates, over the real routes
 * and services on the full schema (scripts/lib/template-world.ts):
 * - Changing dates: a conflict the run already had never blocks a change; one
 *   the change creates still does. A start date moves with its due date. It
 *   is refused, saying who can, when the person may not edit every open step
 *   it moves; an API caller can ask for a partial move.
 * - Editing: the opened version is sent, so a stale save is refused with both
 *   versions at hand; every version is kept and can be restored; opening and
 *   saving a template keeps everything it holds.
 * - Using: one request makes one run however often it is sent; the whole run
 *   is written at once or not at all; each person hears once which steps are
 *   theirs.
 * - Moving a template to one project says which schedules it stops and stops
 *   them at once. Templates of a project in Trash leave the library.
 * - Someone who can open a step hears when it can start, guests included.
 *
 *   npm run -s test:template-safety
 */
import { checker, day, LOGINS, reasonOf, templateWorld, type Loose } from './lib/template-world';

const { check, finish } = checker('template-safety');

async function main() {
  const w = await templateWorld();
  const { people: p, launches, other, session, q, count } = w;
  const run = await import('../src/app/api/workspace/task-templates/[id]/run/route');
  const one = await import('../src/app/api/workspace/task-templates/[id]/route');
  const all = await import('../src/app/api/workspace/task-templates/route');
  const validate = await import('../src/app/api/workspace/task-templates/validate/route');
  const reflow = await import('../src/app/api/workspace/task-templates/runs/[runId]/reflow/route');
  const v1Reflow = await import('../src/app/api/v1/task-templates/runs/[runId]/reflow/route');
  const v1Run = await import('../src/app/api/v1/task-templates/[id]/run/route');
  const runPlan = async (template: string, body: Loose, headers: Record<string, string> = {}) => {
    const answer = await session(run.POST, 'POST', `/api/workspace/task-templates/${template}/run`, { id: template }, { project_id: launches, ...body }, headers);
    if (answer.status !== 201) console.log(`  run answered ${answer.status}`, JSON.stringify(answer.body).slice(0, 400));
    return answer;
  };
  // Moving tasks later needs a reason (verify-task-delays): said here whenever it is asked for.
  const saying = async <A,>(send: (body: Loose) => Promise<A>, body: Loose): Promise<A> => {
    const answer = await send(body);
    return reasonOf(answer as never) === 'reason_required' ? send({ ...body, delay: { details: 'The supplier needs more time' } }) : answer;
  };
  const change = (runId: string, body: Loose) => saying((sent) => session(reflow.POST, 'POST', `/api/workspace/task-templates/runs/${runId}/reflow`, { runId }, sent), body);
  const patch = (template: string, body: Loose) => session(one.PATCH, 'PATCH', `/api/workspace/task-templates/${template}`, { id: template }, body);

  // ══ Changing a run's dates ═════════════════════════════════════════════
  const LAUNCH = [{ key: 'launch', label: 'Launch date' }];
  const early = await w.template({ name: 'Early sign-off', key_dates: LAUNCH, items: [
    { key: 'photos', title: 'Photos', anchor: 'launch', due_in_days: -10 },
    { key: 'signoff', title: 'Sign-off', anchor: 'launch', due_in_days: -20, depends_on: ['photos'] },
  ] });
  const earlyRun = (await runPlan(early, { key_dates: { launch: '2031-06-02' } })).body?.data?.run?.id;
  const moved = await change(earlyRun, { key_dates: { launch: '2031-06-09' } });
  let steps = await w.stepsOf(earlyRun);
  check('dates: a conflict the template already had does not block a change', moved.status === 200
    && steps.photos.due_date === '2031-05-30' && steps.signoff.due_date === '2031-05-20', { status: moved.status, reason: reasonOf(moved), steps: [steps.photos.due_date, steps.signoff.due_date] });
  check('dates: the conflict it had is still shown as a warning, marked as not new', moved.body?.data?.date_warnings?.length === 1
    && moved.body.data.date_warnings[0].existing === true, moved.body?.data?.date_warnings);

  const chain = await w.template({ name: 'Held launch', key_dates: LAUNCH, items: [
    { key: 'photos', title: 'Photos', anchor: 'launch', due_in_days: -10 },
    { key: 'ship', title: 'Ship', anchor: 'launch', due_in_days: 0, depends_on: ['photos'] },
  ] });
  const chainRun = (await runPlan(chain, { key_dates: { launch: '2031-06-02' } })).body?.data?.run?.id;
  steps = await w.stepsOf(chainRun);
  await q('UPDATE pm.tasks SET fixed_date = true WHERE id = $1', [steps.ship.id]);
  const broke = await change(chainRun, { key_dates: { launch: '2031-07-02' } });
  steps = await w.stepsOf(chainRun);
  check('dates: a conflict the change creates is refused and nothing moves', broke.status === 409 && reasonOf(broke) === 'date_conflict'
    && steps.photos.due_date === '2031-05-23', { status: broke.status, photos: steps.photos.due_date });
  await q("UPDATE pm.tasks SET due_date = '2031-05-20' WHERE id = $1", [steps.ship.id]);
  const worse = await change(chainRun, { key_dates: { launch: '2031-06-12' } });
  check('dates: making an existing conflict worse is refused too', worse.status === 409 && reasonOf(worse) === 'date_conflict', { status: worse.status, body: worse.body });
  const better = await change(chainRun, { key_dates: { launch: '2031-05-31' } });
  check('dates: a change that eases an existing conflict goes through', better.status === 200, { status: better.status, reason: reasonOf(better) });

  const long = await w.template({ name: 'Long task', key_dates: LAUNCH, items: [
    { key: 'make', title: 'Make it', anchor: 'launch', start_in_days: -40, due_in_days: -10, subtasks: [{ key: 'make.first', title: 'First part', anchor: 'launch', start_in_days: -40, due_in_days: -30 }] },
    { key: 'open', title: 'Open the door', anchor: 'launch', start_in_days: -5 },
  ] });
  const longRun = (await runPlan(long, { key_dates: { launch: '2031-06-02' } })).body?.data?.run?.id;
  const later = await change(longRun, { key_dates: { launch: '2031-07-02' } });
  steps = await w.stepsOf(longRun);
  check('dates: moved later, a start date moves with its due date and keeps the length', later.status === 200
    && steps.make.start_date === '2031-05-23' && steps.make.due_date === '2031-06-22'
    && steps['make.first'].start_date === '2031-05-23' && steps['make.first'].due_date === '2031-06-02', [later.status, steps.make.start_date, steps.make.due_date]);
  check('dates: a step with only a start date moves too', steps.open.start_date === '2031-06-27' && steps.open.due_date === null, [steps.open.start_date, steps.open.due_date]);
  const listed = (later.body?.data?.moved ?? []).find((m: Loose) => m.item_key === 'make');
  check('dates: the answer shows both dates of a step', listed?.start_from === '2031-04-23' && listed?.start_to === '2031-05-23', listed);
  const sooner = await change(longRun, { key_dates: { launch: '2031-05-02' } });
  steps = await w.stepsOf(longRun);
  check('dates: moved earlier, a long step is not refused and keeps its length', sooner.status === 200
    && steps.make.start_date === '2031-03-23' && steps.make.due_date === '2031-04-22', { status: sooner.status, reason: reasonOf(sooner), dates: [steps.make.start_date, steps.make.due_date] });
  await q("UPDATE pm.tasks SET start_date = '2031-04-01' WHERE id = $1", [steps.make.id]);
  await change(longRun, { key_dates: { launch: '2031-05-12' } });
  steps = await w.stepsOf(longRun);
  check('dates: a start someone changed keeps the length they gave it', steps.make.start_date === '2031-04-11' && steps.make.due_date === '2031-05-02', [steps.make.start_date, steps.make.due_date]);

  // Nina may edit only her own tasks.
  const shared = await w.template({ name: 'Shared work', key_dates: LAUNCH, roles: [{ key: 'copy', label: 'Copy', default_member_id: p.nina }, { key: 'art', label: 'Art', default_member_id: p.morgan }], items: [
    { key: 'words', title: 'Words', role: 'copy', anchor: 'launch', due_in_days: -5 },
    { key: 'pictures', title: 'Pictures', role: 'art', anchor: 'launch', due_in_days: -5 },
    { key: 'print', title: 'Print', role: 'art', anchor: 'launch', due_in_days: -2 },
  ] });
  const sharedRun = (await runPlan(shared, { key_dates: { launch: '2031-06-02' }, create_initiative: true })).body?.data?.run?.id;
  w.as(LOGINS.nina);
  const ninaDry = await change(sharedRun, { key_dates: { launch: '2031-06-12' }, dry_run: true });
  check('dates: a preview says the person cannot apply it and who can', ninaDry.status === 200 && ninaDry.body.data.can_apply === false
    && ninaDry.body.data.can_edit_all?.some((m: Loose) => m.name === 'Olivia') && !ninaDry.body.data.can_edit_all.some((m: Loose) => m.name === 'Gus'), ninaDry.body?.data);
  const nina = await change(sharedRun, { key_dates: { launch: '2031-06-12' } });
  steps = await w.stepsOf(sharedRun);
  const stored = (await q<Loose>('SELECT key_dates FROM pm.task_template_runs WHERE id = $1', [sharedRun]))[0].key_dates.launch;
  check('dates: someone who cannot edit every step it moves is refused, nothing changes', nina.status === 403 && reasonOf(nina) === 'cannot_edit_steps'
    && steps.words.due_date === '2031-05-28' && steps.pictures.due_date === '2031-05-28' && stored === '2031-06-02', { status: nina.status, words: steps.words.due_date, stored });
  check('dates: the refusal names the steps and who can', nina.body?.error?.details?.steps?.length === 2 && nina.body.error.details.can_edit_all?.some((m: Loose) => m.name === 'Olivia'), nina.body?.error);
  await w.grant(p.nina, ['tasks.create', 'tasks.read', 'tasks.manage_assigned', 'projects.read'], 'api');
  const ninaKey = await w.key(p.nina, ['tasks.create', 'tasks.read', 'tasks.manage_assigned', 'projects.read']);
  const v1Change = (body: Loose) => saying((sent) => w.v1(v1Reflow.POST, 'POST', `/api/v1/task-templates/runs/${sharedRun}/reflow`, { runId: sharedRun }, ninaKey, sent), body);
  check('dates (v1): refused the same way', (await v1Change({ key_dates: { launch: '2031-06-12' } })).status === 403);
  const partial = await v1Change({ key_dates: { launch: '2031-06-12' }, allow_partial: true });
  steps = await w.stepsOf(sharedRun);
  check('dates (v1): a caller who asks for a partial move gets one', partial.status === 200 && steps.words.due_date === '2031-06-07' && steps.pictures.due_date === '2031-05-28',
    { status: partial.status, body: partial.body?.error, words: steps.words.due_date });
  w.as(LOGINS.owner);

  // A run with its own section: both its dates move in one write.
  const sectionOf = async (runId: string) => {
    const row = (await q<Loose>('SELECT i.id, i.start_date, i.target_date FROM pm.initiatives i JOIN pm.task_template_runs r ON r.initiative_id = i.id WHERE r.id = $1', [runId]))[0];
    return { id: row.id as string, start: day(row.start_date), target: day(row.target_date) };
  };
  const fairPlan = await w.template({ name: 'Open day', key_dates: LAUNCH, items: [{ key: 'signs', title: 'Signs', anchor: 'launch', due_in_days: -2 }] });
  const withSection = async () => (await runPlan(fairPlan, { key_dates: { launch: '2031-06-14' }, create_initiative: true })).body?.data?.run?.id as string;
  const openDay = await withSection();
  const backTwo = await change(openDay, { key_dates: { launch: '2031-06-01' } });
  let section = await sectionOf(openDay);
  check('section: a run moved earlier takes its section with it', backTwo.status === 200 && section.start === '2031-06-01' && section.target === '2031-06-01', { status: backTwo.status, section });
  const onward = await change(openDay, { key_dates: { launch: '2031-08-01' } });
  section = await sectionOf(openDay);
  check('section: and moved later', onward.status === 200 && section.start === '2031-08-01' && section.target === '2031-08-01', { status: onward.status, section });
  // Someone set its start by hand, after the new end.
  await q("UPDATE pm.initiatives SET start_date = '2031-07-20' WHERE id = $1", [section.id]);
  const heldDry = await change(openDay, { key_dates: { launch: '2031-07-01' }, dry_run: true });
  const held = await change(openDay, { key_dates: { launch: '2031-07-01' } });
  section = await sectionOf(openDay);
  check('section: an end that would land before a start set by hand stays, and the preview says so', held.status === 200 && section.start === '2031-07-20' && section.target === '2031-08-01'
    && heldDry.body?.data?.initiative?.follows === false && heldDry.body.data.initiative.held === 'target' && held.body.data.initiative.held === 'target'
    && (await w.stepsOf(openDay)).signs.due_date === '2031-06-29', { status: held.status, section, dry: heldDry.body?.data?.initiative });
  const early2 = await withSection();
  const early2Section = await sectionOf(early2);
  await q("UPDATE pm.initiatives SET target_date = '2031-06-20' WHERE id = $1", [early2Section.id]);
  const past = await change(early2, { key_dates: { launch: '2031-07-01' } });
  section = await sectionOf(early2);
  check('section: a start that would land after an end set by hand stays', past.status === 200 && section.start === '2031-06-14' && section.target === '2031-06-20'
    && past.body.data.initiative.held === 'start', { status: past.status, section, initiative: past.body?.data?.initiative });

  // A step with only a start date, left behind by a partial move, catches up.
  const starts = await w.template({ name: 'Doors', key_dates: LAUNCH, roles: [{ key: 'copy', label: 'Copy', default_member_id: p.nina }, { key: 'art', label: 'Art', default_member_id: p.morgan }], items: [
    { key: 'words', title: 'Words', role: 'copy', anchor: 'launch', due_in_days: -5 },
    { key: 'doors', title: 'Open the doors', role: 'art', anchor: 'launch', start_in_days: -1 },
    { key: 'sweep', title: 'Sweep', role: 'art', anchor: 'launch', due_in_days: 0 },
  ] });
  const doorsRun = (await runPlan(starts, { key_dates: { launch: '2031-06-02' } })).body?.data?.run?.id;
  await w.v1(v1Reflow.POST, 'POST', `/api/v1/task-templates/runs/${doorsRun}/reflow`, { runId: doorsRun }, ninaKey, { key_dates: { launch: '2031-06-12' }, allow_partial: true, delay: { details: 'The supplier needs more time' } });
  steps = await w.stepsOf(doorsRun);
  check('dates: a partial move leaves what the caller may not edit', steps.words.due_date === '2031-06-07' && steps.doors.start_date === '2031-06-01' && steps.sweep.due_date === '2031-06-02', [steps.words.due_date, steps.doors.start_date, steps.sweep.due_date]);
  const catchUp = await change(doorsRun, { key_dates: { launch: '2031-06-12' } });
  steps = await w.stepsOf(doorsRun);
  check('dates: the same dates sent again by someone who may moves the rest, start-only steps too', catchUp.status === 200 && steps.doors.start_date === '2031-06-11' && steps.sweep.due_date === '2031-06-12',
    { status: catchUp.status, doors: steps.doors.start_date, sweep: steps.sweep.due_date, moved: catchUp.body?.data?.moved?.map((m: Loose) => m.item_key), kept: catchUp.body?.data?.kept });
  await q("UPDATE pm.tasks SET start_date = '2031-06-05' WHERE id = $1", [steps.doors.id]);
  const byHand = await change(doorsRun, { key_dates: { launch: '2031-06-22' }, dry_run: true });
  const doors = byHand.body?.data?.kept?.find((k: Loose) => k.item_key === 'doors');
  check('dates: a start moved by hand is kept, with the start the run planned', doors?.reason === 'hand_changed' && doors.start_from === '2031-06-05' && doors.planned_start === '2031-06-11' && doors.start_to === '2031-06-21', doors);

  // Dates can always go back to what the run was made with.
  const two = await w.template({ name: 'Two dates', key_dates: [{ key: 'x', label: 'Print' }, { key: 'y', label: 'Party' }], items: [
    { key: 'p', title: 'Print it', anchor: 'x', due_in_days: 0 }, { key: 'q', title: 'Hand it out', anchor: 'y', due_in_days: 0, depends_on: ['p'] },
  ] });
  const twoRun = (await runPlan(two, { key_dates: { x: '2031-06-10', y: '2031-06-05' } })).body?.data?.run?.id;
  const away = await change(twoRun, { key_dates: { y: '2031-06-20' } });
  const home = await change(twoRun, { key_dates: { y: '2031-06-05' } });
  check('dates: a change can be taken back, though the run began with a conflict', away.status === 200 && home.status === 200 && (await w.stepsOf(twoRun)).q.due_date === '2031-06-05', { away: away.status, home: home.status, reason: reasonOf(home) });
  await change(twoRun, { key_dates: { y: '2031-06-20' } });
  const beyond = await change(twoRun, { key_dates: { y: '2031-06-04' } });
  check('dates: a conflict worse than the one it began with is refused', beyond.status === 409 && reasonOf(beyond) === 'date_conflict', { status: beyond.status });

  // ══ Editing a template ═════════════════════════════════════════════════
  const doc = await w.template({ name: 'Editing', items: [{ key: 'a', title: 'First', due_in_days: 5 }] });
  const opened = (await session(one.GET, 'GET', `/api/workspace/task-templates/${doc}`, { id: doc })).body.data;
  const first = await patch(doc, { items: [{ key: 'a', title: 'First', due_in_days: 20 }], expected_version: opened.version });
  w.as(LOGINS.morgan);
  await w.grant(p.morgan, ['templates.manage']);
  const second = await patch(doc, { description: 'Mine', items: [{ key: 'a', title: 'First', due_in_days: 5 }], expected_version: opened.version });
  const now = (await session(one.GET, 'GET', `/api/workspace/task-templates/${doc}`, { id: doc })).body.data;
  check('editing: a save from an older version is refused and changes nothing', first.status === 200 && second.status === 409 && reasonOf(second) === 'template_changed'
    && now.items[0].due_in_days === 20, { first: first.status, second: second.status, due: now.items[0].due_in_days });
  check('editing: the refusal carries the version there is now and who saved it', second.body?.error?.details?.current?.version === first.body?.data?.version
    && second.body?.error?.details?.current?.updated_by_name === 'Olivia', second.body?.error?.details);
  check('editing: without expected_version a change still saves (older callers)', (await patch(doc, { description: 'Any' })).status === 200);
  const raced = await Promise.all([1, 2].map((n) => patch(doc, { description: `Race ${n}`, expected_version: now.version + 1 })));
  check('editing: two saves of one version at once, one wins', raced.map((r) => r.status).sort().join() === '200,409', raced.map((r) => r.status));
  w.as(LOGINS.owner);
  const versionsRoute = await import('../src/app/api/workspace/task-templates/[id]/versions/route').catch(() => null);
  const versionRoute = await import('../src/app/api/workspace/task-templates/[id]/versions/[version]/route').catch(() => null);
  const restoreRoute = await import('../src/app/api/workspace/task-templates/[id]/versions/[version]/restore/route').catch(() => null);
  const groupRoute = await import('../src/app/api/workspace/task-templates/[id]/group/route');
  check('editing: versions have routes', !!versionsRoute && !!versionRoute && !!restoreRoute);
  if (versionsRoute && versionRoute && restoreRoute) {
    const history = (await session(versionsRoute.GET, 'GET', `/api/workspace/task-templates/${doc}/versions`, { id: doc })).body?.data;
    check('editing: every version is kept, newest first, with who saved it', history?.rows?.map((r: Loose) => r.version).join() === '4,3,2,1'
      && history.rows[0].current === true && history.rows[2].saved_by_name === 'Olivia' && history.rows[0].saved_by_name === 'Morgan', history);
    const old = await session(versionRoute.GET, 'GET', `/api/workspace/task-templates/${doc}/versions/1`, { id: doc, version: '1' });
    check('editing: an old version reads as it was', old.body?.data?.items?.[0]?.due_in_days === 5, old.body);
    const back = await session(restoreRoute.POST, 'POST', `/api/workspace/task-templates/${doc}/versions/1/restore`, { id: doc, version: '1' }, { expected_version: 4 });
    check('editing: restoring makes a new version with the old content', back.status === 200 && back.body.data.version === 5 && back.body.data.items[0].due_in_days === 5 && back.body.data.description === '', back.body);
    const stale = await session(restoreRoute.POST, 'POST', `/api/workspace/task-templates/${doc}/versions/2/restore`, { id: doc, version: '2' }, { expected_version: 4 });
    check('editing: restoring over a newer version is refused', stale.status === 409 && reasonOf(stale) === 'template_changed', stale.status);
    const none = await session(versionRoute.GET, 'GET', `/api/workspace/task-templates/${doc}/versions/99`, { id: doc, version: '99' });
    check('editing: a version that never was is not found', none.status === 404, none.status);
    // Someone in an old version has left since.
    const leaver = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Lee', 'lee@studio.example', 'member') RETURNING id"))[0].id;
    const step = (assignee: string | null) => ({ items: [{ key: 'a', title: 'First', due_in_days: 1, assignee }], roles: [{ key: 'lead', label: 'Lead', default_member_id: assignee }] });
    const withLee = (await patch(doc, step(leaver))).body.data.version;
    await patch(doc, step(null));
    await q("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [leaver]);
    await w.grant(p.rex, ['templates.manage', 'tasks.create'], 'api');
    const agentKey = await w.key(p.rex, ['templates.manage', 'tasks.create']);
    const listed2 = await w.tool(agentKey, p.rex, 'list_task_template_versions', { template_id: doc });
    const one2 = await w.tool(agentKey, p.rex, 'get_task_template_version', { template_id: doc, version: withLee });
    const back2 = await w.tool(agentKey, p.rex, 'restore_task_template_version', { template_id: doc, version: withLee });
    check('editing (mcp): versions list, read and restore; someone who left is taken off and named', listed2.data?.[0]?.version === withLee + 1 && one2.data?.items?.[0]?.assignee === leaver
      && back2.data?.items?.[0]?.assignee === null && !back2.data.roles[0].default_member_id && back2.data.notes?.length === 1 && /Lee/.test(back2.data.notes[0]), { listed: listed2.data?.map((r: Loose) => r.version), withLee, was: one2.data?.items, back2 });
    const stopped = await w.tool(agentKey, p.rex, 'update_task_template', { template_id: doc, name: 'Late', expected_version: 1 });
    check('editing (mcp): a stale change is refused', stopped.ok === false && JSON.stringify(stopped).includes('template_changed'), stopped);
    // Its page saves as someone types: one sitting is one version, and nothing saved on purpose is taken into it.
    const typing = await w.template({ name: 'Typed', items: [{ key: 'a', title: 'First', due_in_days: 1 }] });
    const read = async () => { const r = (await session(versionsRoute.GET, 'GET', `/api/workspace/task-templates/${typing}/versions`, { id: typing })).body.data; return r.rows.map((row: Loose) => `${row.version}:${row.name}`).join(' '); };
    const type = async (name: string, version: number, more: Loose = {}) => (await patch(typing, { name, expected_version: version, autosave: true, ...more })).body?.data?.version;
    const numbers = [await type('T', 1), await type('Ty', 2), await type('Typ', 3)];
    check('autosave: each save has its own number, one sitting is one version, and what was there before stays', numbers.join() === '2,3,4' && await read() === '4:Typ 1:Typed', { numbers, kept: await read() });
    const between = await session(versionRoute.GET, 'GET', `/api/workspace/task-templates/${typing}/versions/3`, { id: typing, version: '3' });
    check('autosave: a number in between was never a version', between.status === 404, between.status);
    const lost = [await type('Typing', 4), await type('Typing', 4)];
    check('autosave: a save sent again after a lost answer finds its own work', lost.join() === '5,5' && await read() === '5:Typing 1:Typed', { lost, kept: await read() });
    await patch(typing, { name: 'On purpose', expected_version: 5 });
    await type('On purpose', 6);
    await type('After it', 6);
    check('autosave: a change made another way stands alone, also when the page saves it again unchanged', await read() === '7:After it 6:On purpose 5:Typing 1:Typed', await read());
    await session(restoreRoute.POST, 'POST', `/api/workspace/task-templates/${typing}/versions/1/restore`, { id: typing, version: '1' }, { expected_version: 7 });
    await type('Typed on', 8);
    check('autosave: a version brought back is kept, and so is what it replaced', await read() === '9:Typed on 8:Typed 7:After it 6:On purpose 5:Typing 1:Typed', await read());
    w.as(LOGINS.morgan);
    await type('By Morgan', 9);
    w.as(LOGINS.owner);
    check('autosave: someone else is another version', (await read()).startsWith('10:By Morgan 9:Typed on 8:'), await read());
    // Touching it without changing it makes no version, and does not make the last one theirs.
    const savers = async (id: string) => (await q<Loose>("SELECT version, content->>'name' AS name, saved_by FROM pm.task_template_versions WHERE template_id = $1 ORDER BY version DESC", [id])).map((row) => `${row.version}:${row.name}:${row.saved_by === p.morgan ? 'Morgan' : 'Owner'}`).join(' ');
    const [shelf] = await q<Loose>("INSERT INTO pm.template_groups (name) VALUES ('Shelf') RETURNING id");
    for (const [how, touch] of [
      ['saves it unchanged', (id: string) => patch(id, { name: 'Owner work', expected_version: 2 })],
      ['puts it in a group', (id: string) => session(groupRoute.PUT, 'PUT', `/api/workspace/task-templates/${id}/group`, { id }, { group_id: shelf.id })],
    ] as const) {
      const shared = await w.template({ name: 'Base', items: [{ key: 'a', title: 'First', due_in_days: 1 }] });
      await patch(shared, { name: 'Owner work', expected_version: 1, autosave: true });
      w.as(LOGINS.morgan);
      await touch(shared);
      await patch(shared, { name: 'Morgan work', expected_version: 2, autosave: true });
      w.as(LOGINS.owner);
      check(`autosave: someone who ${how} first does not take over the last version`, await savers(shared) === '3:Morgan work:Morgan 2:Owner work:Owner 1:Base:Owner', await savers(shared));
    }
    await type('Mine again', 10);
    await q("UPDATE pm.task_template_versions SET started_at = started_at - interval '31 minutes' WHERE template_id = $1", [typing]);
    await type('Later', 11);
    check('autosave: after half an hour a new version starts', (await read()).startsWith('12:Later 11:Mine again 10:By Morgan'), await read());
    const [{ content }] = await q<Loose>('SELECT content FROM pm.task_template_versions WHERE template_id = $1 AND version = 12', [typing]);
    check('autosave: a version holds the template, not how it was saved', !('autosaved' in content) && content.name === 'Later', Object.keys(content));
    // Written in a private project, then shared with everyone: what it held there stays there.
    const moved = await w.template({ name: 'Moved out', items: [{ key: 'a', title: 'Private step', due_in_days: 1 }] }, w.secret);
    await patch(moved, { project_id: null, items: [{ key: 'a', title: 'Public step', due_in_days: 1 }] });
    const readAs = async (login: (typeof LOGINS)[keyof typeof LOGINS]) => {
      w.as(login);
      const list = await session(versionsRoute.GET, 'GET', `/api/workspace/task-templates/${moved}/versions`, { id: moved });
      const first1 = await session(versionRoute.GET, 'GET', `/api/workspace/task-templates/${moved}/versions/1`, { id: moved, version: '1' });
      return { listed: list.body?.data?.rows?.map((r: Loose) => r.version).join(), total: list.body?.data?.total ?? list.body?.meta?.total, one: first1.status };
    };
    const theirs = await readAs(LOGINS.morgan);
    const restored = await session(restoreRoute.POST, 'POST', `/api/workspace/task-templates/${moved}/versions/1/restore`, { id: moved, version: '1' }, {});
    check('editing: a version saved in a project someone cannot open is not theirs to read or restore', theirs.listed === '2' && theirs.one === 404 && restored.status === 404, { theirs, restored: restored.status });
    const agents = await w.tool(agentKey, p.rex, 'list_task_template_versions', { template_id: moved });
    const agentOne = await w.tool(agentKey, p.rex, 'get_task_template_version', { template_id: moved, version: 1 });
    check('editing (mcp): the same for an agent', agents.data?.map((r: Loose) => r.version).join() === '2' && agentOne.ok === false, { agents: agents.data, one: agentOne.ok });
    const owners = await readAs(LOGINS.owner);
    check('editing: whoever can open that project still reads it', owners.listed === '2,1' && owners.one === 200, owners);
    // A save whose answer was lost, sent again.
    const change = { description: 'Sent twice', items: [{ key: 'a', title: 'Public step', due_in_days: 2 }], expected_version: 2 };
    const sent = [await patch(moved, change), await patch(moved, change)];
    check('editing: the same save sent again is not a conflict with itself', sent.every((r) => r.status === 200) && sent[1].body.data.version === 3, sent.map((r) => [r.status, r.body?.data?.version]));
    w.as(LOGINS.morgan);
    const others = await patch(moved, change);
    check('editing: the same change by someone else still is', others.status === 409, others.status);
    w.as(LOGINS.gus);
    const guest = await session(versionsRoute.GET, 'GET', `/api/workspace/task-templates/${doc}/versions`, { id: doc });
    check('editing: a guest reads no versions', guest.status === 403 || guest.status === 404, guest.status);
    w.as(LOGINS.owner);
  }

  const { documentOf, draftOf } = await import('../src/lib/template-editor');
  const rich = await w.template({ name: 'Everything', description: 'Said', key_dates: [{ key: 'go', label: 'Go', main: true }], roles: [{ key: 'lead', label: 'Lead', required: true, default_member_id: p.nina }],
    fields: [{ key: 'budget', label: 'Budget', required: false }, { key: 'size', label: 'Size', type: 'choice', options: ['S', 'L'] }],
    items: [{ key: 'a', title: 'Do {size}', description: 'Text', priority: 'high', tags: ['one'], role: 'lead', assignee: p.morgan, anchor: 'go', start_in_days: -3, due_in_days: 0, milestone: true, buffer_days: 2,
      subtasks: [{ key: 'a.1', title: 'Part', description: 'Deep', priority: 'urgent', tags: ['two'], role: 'lead', assignee: 'runner', anchor: 'go', due_in_days: -1 }] }] });
  const richView = (await session(one.GET, 'GET', `/api/workspace/task-templates/${rich}`, { id: rich })).body.data;
  const kept = documentOf(draftOf(richView, null)) as Loose;
  check('editing: opening and saving keeps questions no title uses', kept.fields.map((f: Loose) => f.key).sort().join() === 'budget,size', kept.fields);
  check('editing: opening and saving keeps the person behind a role', kept.items[0].assignee === p.morgan && kept.items[0].subtasks[0].assignee === 'runner', kept.items[0]);
  await patch(rich, { ...kept, expected_version: richView.version });
  const after = (await session(one.GET, 'GET', `/api/workspace/task-templates/${rich}`, { id: rich })).body.data;
  const same = (v: Loose) => JSON.stringify([v.fields, v.key_dates, v.roles, v.items.map((t: Loose) => [t.assignee, t.role, t.tags, t.priority, t.description, t.start_in_days, t.due_in_days, t.milestone, t.buffer_days, t.subtasks.map((s: Loose) => [s.assignee, s.role, s.tags, s.priority, s.description, s.due_in_days])])]);
  check('editing: a template opened and saved unchanged is the same template', same(after) === same(richView), { before: same(richView), after: same(after) });

  // ══ Using a template ═══════════════════════════════════════════════════
  const parts = await w.template({ name: 'Autumn range', fields: [{ key: 'line', label: 'Line' }],
    roles: [{ key: 'art', label: 'Art', default_member_id: p.nina }, { key: 'client', label: 'Client', default_member_id: p.gus }, { key: 'bot', label: 'Helper', default_member_id: p.rex }],
    items: [
      { key: 'brief', title: 'Brief for {line}', assignee: 'runner', due_in_days: 1 },
      { key: 'draw', title: 'Draw {line}', role: 'art', due_in_days: 3, depends_on: ['brief'], subtasks: [{ key: 'draw.1', title: 'Front', role: 'art', due_in_days: 2 }, { key: 'draw.2', title: 'Back', role: 'art', due_in_days: 3 }] },
      { key: 'approve', title: 'Approve {line}', role: 'client', due_in_days: 5, depends_on: ['draw'] },
      { key: 'file', title: 'File {line}', role: 'bot', due_in_days: 6, depends_on: ['draw', 'approve'] },
    ] });
  const body = { start_date: '2031-03-03', values: { line: 'Harbor' }, create_initiative: true };
  const tasksIn = (name: string) => count('SELECT count(*)::int AS n FROM pm.tasks WHERE title LIKE $1', [`%${name}%`]);
  const headers = { 'Idempotency-Key': 'use-harbor-1' };
  w.calls.length = 0;
  const once = await runPlan(parts, body, headers);
  const writes = w.calls.filter((c) => /\/(save_task|create_task_template_run|record_task_template_run)$|^POST \/(initiatives|task_dependencies)/.test(c));
  const again = await runPlan(parts, body, headers);
  check('using: the same request sent twice makes one run and answers the same', once.status === 201 && again.status === 201 && once.body.data.run.id === again.body.data.run.id
    && await tasksIn('Harbor') === 4 && await count("SELECT count(*)::int AS n FROM pm.initiatives WHERE name LIKE '%Harbor%'") === 1, { statuses: [once.status, again.status], tasks: await tasksIn('Harbor') });
  check('using: a whole run is one database write', writes.length === 1, writes);
  steps = await w.stepsOf(once.body.data.run.id);
  const blockers = async (taskId: string) => (await q<Loose>('SELECT blocked_by_task_id FROM pm.task_dependencies WHERE task_id = $1', [taskId])).map((r) => r.blocked_by_task_id).sort();
  check('using: the run holds what the template says (order, subtasks, dates, blockers, section)', steps['draw.2'].parent_task_id === steps.draw.id && steps['draw.2'].sort_order === 1
    && steps.draw.due_date === '2031-03-06' && steps.draw.planned_due_date === '2031-03-06'
    && JSON.stringify(await blockers(steps.file.id)) === JSON.stringify([steps.draw.id, steps.approve.id].sort())
    && Object.values(steps).every((s: Loose) => s.initiative_id === once.body.data.initiative.id), steps.file);
  check('using: the answer lists each parent then its subtasks, with who and blockers', once.body.data.tasks.map((t: Loose) => t.title).join() === 'Brief for Harbor,Draw Harbor,Front,Back,Approve Harbor,File Harbor'
    && once.body.data.tasks[1].assignee_ids.join() === p.nina && once.body.data.tasks[5].blocked_by_ids?.length === 2, once.body.data.tasks.map((t: Loose) => [t.title, t.assignee_ids, t.blocked_by_ids]));
  // The answer was written but never arrived, and the saved answer is gone too: the run itself remembers the request.
  await q('DELETE FROM pm.member_idempotency_keys');
  const lost = await runPlan(parts, body, headers);
  check('using: a retry after the saved answer is gone still makes nothing twice', lost.status === 201 && lost.body.data.run.id === once.body.data.run.id && lost.body.data.tasks.length === 6 && await tasksIn('Harbor') === 4,
    { status: lost.status, tasks: await tasksIn('Harbor'), body: lost.body?.error });
  const twice = await Promise.all([1, 2].map(() => runPlan(parts, { ...body, values: { line: 'Quay' } }, { 'Idempotency-Key': 'use-quay' })));
  check('using: the same request twice at the same moment makes one run', await tasksIn('Quay') === 4, twice.map((r) => r.status));
  await runPlan(parts, { ...body, values: { line: 'Dune' } });
  await runPlan(parts, { ...body, values: { line: 'Dune' } });
  check('using: two uses without a key are two runs', await tasksIn('Dune') === 8);

  const notices = async (memberId: string, like: string) => q<Loose>("SELECT title, message, link, category, actor_id FROM pm.team_member_notifications WHERE user_id = $1 AND (title LIKE $2 OR message LIKE $2)", [memberId, `%${like}%`]);
  const ninaHeard = await notices(p.nina, 'Harbor');
  check('using: a person hears once, how many steps are theirs and which comes first', ninaHeard.length === 1 && /3 steps/.test(ninaHeard[0].title) && /Front/.test(ninaHeard[0].message)
    && ninaHeard[0].category === 'task_assignments' && ninaHeard[0].actor_id === p.owner && String(ninaHeard[0].link).startsWith(`/projects/${launches}`), ninaHeard);
  check('using: a guest with a step hears too', (await notices(p.gus, 'Harbor')).length === 1);
  check('using: whoever used it, people without steps and agents hear nothing', (await notices(p.owner, 'Harbor')).length === 0 && (await notices(p.morgan, 'Harbor')).length === 0 && (await notices(p.rex, 'Harbor')).length === 0);
  await q(`UPDATE pm.team_members SET notification_prefs = '{"task_assignments": false}' WHERE id = $1`, [p.nina]);
  await runPlan(parts, { ...body, values: { line: 'Moss' } });
  check('using: someone who turned assignment notices off hears nothing', (await notices(p.nina, 'Moss')).length === 0);
  await q("UPDATE pm.team_members SET notification_prefs = '{}' WHERE id = $1", [p.nina]);
  await w.grant(p.rex, ['tasks.create', 'tasks.read', 'projects.read', 'initiatives.manage'], 'api');
  const rexKey = await w.key(p.rex, ['tasks.create', 'tasks.read', 'projects.read', 'initiatives.manage']);
  const byAgent = await w.v1(v1Run.POST, 'POST', `/api/v1/task-templates/${parts}/run`, { id: parts }, rexKey, { project_id: launches, start_date: '2031-03-03', values: { line: 'Fern' } });
  check('using: people hear about a run an agent made', byAgent.status === 201 && (await notices(p.nina, 'Fern')).length === 1, { status: byAgent.status, body: byAgent.body?.error });

  // A failure halfway: the fourth task cannot be written.
  await w.db.exec(`CREATE FUNCTION pm.test_break() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title = 'Back' AND EXISTS (SELECT 1 FROM pm.tasks WHERE title = 'Draw Gale') THEN RAISE EXCEPTION 'disk full'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER test_break BEFORE INSERT ON pm.tasks FOR EACH ROW EXECUTE FUNCTION pm.test_break();`);
  const totals = async () => [await count('SELECT count(*)::int AS n FROM pm.tasks'), await count('SELECT count(*)::int AS n FROM pm.initiatives'), await count('SELECT count(*)::int AS n FROM pm.task_template_runs'), await count('SELECT count(*)::int AS n FROM pm.team_member_notifications')].join();
  const before = await totals();
  const failed = await runPlan(parts, { ...body, values: { line: 'Gale' } }, { 'Idempotency-Key': 'use-gale' });
  check('using: a failure halfway leaves nothing at all, not even in Trash', failed.status >= 500 && await totals() === before, { status: failed.status, before, after: await totals() });
  await w.db.exec('DROP TRIGGER test_break ON pm.tasks; DROP FUNCTION pm.test_break();');
  const retried = await runPlan(parts, { ...body, values: { line: 'Gale' } }, { 'Idempotency-Key': 'use-gale' });
  check('using: the same request works once the cause is gone', retried.status === 201 && await tasksIn('Gale') === 4, retried.status);

  const most = await w.template({ name: 'Largest', items: Array.from({ length: 50 }, (_, i) => ({ key: `s${i}`, title: `Big ${i}`, due_in_days: i, ...(i ? { depends_on: [`s${i - 1}`] } : {}),
    subtasks: Array.from({ length: 3 }, (_, j) => ({ key: `s${i}.${j}`, title: `Big ${i}.${j}`, due_in_days: i })) })) });
  const started = Date.now();
  const large = await runPlan(most, { start_date: '2031-03-03' });
  check('using: the largest template (200 tasks) is made whole', large.status === 201 && large.body.data.tasks.length === 200, { status: large.status, body: large.body?.error });
  console.log(`  200 tasks made in ${Date.now() - started} ms`);

  // ══ Moving a template, and Trash ═══════════════════════════════════════
  const wide = await w.template({ name: 'Weekly check', items: [{ key: 'a', title: 'Check', due_in_days: 0 }] });
  const schedule = async (projectId: string) => (await q<{ id: string }>(`INSERT INTO pm.schedules (kind, template_id, project_id, recurrence, start_date, run_as, created_by, next_on, next_run_at)
    VALUES ('template', $1, $2, '{"freq":"weekly","interval":1,"weekdays":[1]}', '2031-01-06', $3, $3, '2031-01-06', '2031-01-06T08:00:00Z') RETURNING id`, [wide, projectId, p.owner]))[0].id;
  const stays = await schedule(launches);
  const stops = await schedule(other);
  const hidden = await schedule(w.secret);
  const asked = await session(validate.POST, 'POST', '/api/workspace/task-templates/validate', {}, { template: { project_id: launches }, template_id: wide });
  check('moving: checking a move lists the schedules it would stop', asked.body?.data?.stops_schedules?.total === 2
    && asked.body.data.stops_schedules.schedules.some((s: Loose) => s.id === stops && s.project_name === 'Seasonal'), asked.body?.data);
  w.as(LOGINS.morgan);
  await w.grant(p.morgan, ['projects.manage']);
  const partly = await session(validate.POST, 'POST', '/api/workspace/task-templates/validate', {}, { template: { project_id: launches }, template_id: wide });
  check('moving: schedules in projects the person cannot open are only counted', partly.body?.data?.stops_schedules?.total === 2 && partly.body.data.stops_schedules.schedules.length === 1
    && !JSON.stringify(partly.body.data.stops_schedules).includes('Private'), partly.body?.data?.stops_schedules);
  w.as(LOGINS.owner);
  await patch(wide, { project_id: launches });
  const states = Object.fromEntries((await q<Loose>('SELECT id, status, paused_reason FROM pm.schedules WHERE template_id = $1', [wide])).map((r) => [r.id, `${r.status}:${r.paused_reason}`]));
  check('moving: those schedules pause at once and say why; the one in its project runs on', states[stays] === 'active:null' && states[stops] === 'paused:template_moved' && states[hidden] === 'paused:template_moved', states);
  const oldPlan = await w.template({ name: 'Old project plan', items: [{ key: 'a', title: 'A' }] }, other);
  const names = async () => (await session(all.GET, 'GET', '/api/workspace/task-templates?limit=100')).body.data.templates?.map((r: Loose) => r.name) ?? [];
  check('trash: a project template is in the library while its project is live', (await names()).includes('Old project plan'), await names());
  await q('UPDATE pm.projects SET deleted_at = now() WHERE id = $1', [other]);
  const gone = await session(all.GET, 'GET', '/api/workspace/task-templates?limit=100');
  check('trash: it leaves the library with its project, and the count agrees', !(await names()).includes('Old project plan') && gone.body.data.meta?.total === gone.body.data.templates?.length, gone.body?.data?.meta);
  const opened2 = await session(one.GET, 'GET', `/api/workspace/task-templates/${oldPlan}`, { id: oldPlan });
  const saved2 = await patch(oldPlan, { name: 'Saved in Trash' });
  const used2 = await session(run.POST, 'POST', `/api/workspace/task-templates/${oldPlan}/run`, { id: oldPlan }, {});
  check('trash: it does not open, save or run by its id either, and says why', [opened2, saved2, used2].every((r) => r.status === 404 && reasonOf(r) === 'project_in_trash'), [opened2, saved2, used2].map((r) => [r.status, reasonOf(r)]));
  await q('UPDATE pm.projects SET deleted_at = NULL WHERE id = $1', [other]);
  check('trash: it comes back when the project is restored', (await names()).includes('Old project plan'));

  // ══ Guests ═════════════════════════════════════════════════════════════
  const ready = await runPlan(parts, { ...body, values: { line: 'Reef' } });
  const reef = await w.stepsOf(ready.body.data.run.id);
  await q("UPDATE pm.team_member_notifications SET is_read = true, cleared_at = now()");
  await q("UPDATE pm.tasks SET status = 'done' WHERE id = $1", [reef.draw.id]);
  check('guests: a guest hears when their step can start', (await q('SELECT 1 FROM pm.team_member_notifications WHERE user_id = $1 AND entity_id = $2 AND is_read = false', [p.gus, reef.approve.id])).length === 1);
  await q("UPDATE pm.tasks SET status = 'todo' WHERE id = $1", [reef.draw.id]);
  await q('DELETE FROM pm.project_members WHERE member_id = $1', [p.gus]);
  await q("UPDATE pm.team_member_notifications SET is_read = true, cleared_at = now()");
  await q("UPDATE pm.tasks SET status = 'done' WHERE id = $1", [reef.draw.id]);
  check('guests: not once they can no longer open it', (await q('SELECT 1 FROM pm.team_member_notifications WHERE user_id = $1 AND entity_id = $2 AND is_read = false', [p.gus, reef.approve.id])).length === 0);
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [launches, p.gus]);

  // ══ How often it was used ══════════════════════════════════════════════
  const runsRoute = await import('../src/app/api/workspace/task-templates/[id]/runs/route');
  const counted = await w.template({ name: 'Counted plan', items: [{ key: 'a', title: 'A' }] });
  for (const [project, times] of [[launches, 2], [w.secret, 3]] as const) {
    for (let n = 0; n < times; n++) await q("INSERT INTO pm.task_template_runs (template_id, template_version, snapshot, start_date, project_id, run_by, created_at) VALUES ($1, 1, jsonb_build_object('name', 'Counted plan', 'items', '[]'::jsonb), '2031-01-01', $2, $3, $4)", [counted, project, p.owner, `2031-0${project === launches ? 1 : 5}-0${n + 1}T10:00:00Z`]);
  }
  const used = async (login: Loose) => {
    w.as(login);
    const listed = (await session(all.GET, 'GET', '/api/workspace/task-templates?limit=100')).body?.data?.templates?.find((r: Loose) => r.id === counted);
    const opened = (await session(one.GET, 'GET', `/api/workspace/task-templates/${counted}`, { id: counted })).body?.data;
    const runs = (await session(runsRoute.GET, 'GET', `/api/workspace/task-templates/${counted}/runs`, { id: counted })).body?.data;
    return [listed?.run_count, opened?.run_count, runs?.meta?.total, runs?.runs?.length, day(listed?.last_run_at)];
  };
  await w.grant(p.gus, ['tasks.create']);
  await w.grant(p.nina, ['tasks.create']);
  const seen = { owner: await used(LOGINS.owner), nina: await used(LOGINS.nina), gus: await used(LOGINS.gus) };
  check('uses: someone who opens every project sees them all', seen.owner.join() === '5,5,5,5,2031-05-03', seen);
  check('uses: anyone else counts only the projects they can open, in the list, on the page and in its runs', seen.nina.join() === '2,2,2,2,2031-01-02', seen);
  check('uses: a guest is told nothing', seen.gus.join() === '0,0,0,0,', seen);
  const inBrowser = async (login: Loose) => (await w.asBrowser(login, 'SELECT id FROM pm.task_template_runs WHERE template_id = $1', [counted])).length;
  check('uses: the database answers a browser the same way', await inBrowser(LOGINS.nina) === 2 && await inBrowser(LOGINS.gus) === 0);
  check('uses: the counts per project are not for browsers', (await q("SELECT 1 FROM information_schema.role_table_grants WHERE table_name = 'task_template_project_run_stats' AND grantee IN ('anon', 'authenticated', 'PUBLIC')")).length === 0);
  await w.close();
}

main().then(finish, (error) => { console.error(error); process.exit(1); });
