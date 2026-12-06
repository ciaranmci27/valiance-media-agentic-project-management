/**
 * Import from Asana (20261205000000_asana_import.sql), on the full schema in
 * PGlite behind the real v1 routes and MCP server, against a stub Asana
 * (scripts/asana-stub.ts, through ASANA_API_URL):
 *
 * - The migration runs twice, and schema.sql carries it under its banner.
 * - Permissions: data.import gates every route and tool; a key without it is
 *   refused, and the tools are listed only with it. The token routes refuse
 *   agents (people only) and have no tool; the token is checked with Asana,
 *   saved sealed and never answered.
 * - A first import creates the projects (members: the starter and matched
 *   assignees, time tracking off), tasks with status, priority, tags and
 *   dates, subtasks (one level deep), comments (matched author, or "From
 *   Asana: <name>" as the starter), a copied file and a link, a dependency,
 *   and an entry for each; an unmatched assignee is left unassigned and
 *   reported. No activity lines, webhooks or update marks; one summary notice.
 * - A second run creates nothing. A new Asana task and comment arrive on the
 *   third run only; an edit made here is never overwritten, and a task
 *   deleted here is not made again.
 * - A short 429 is waited out; a long one stops the run until Retry-After,
 *   and it carries on after. A run broken off mid-step resumes and adds
 *   nothing twice. Pause, resume and cancel; removing the token pauses it.
 *
 *   npm run -s test:asana-import
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCHEMA_PATH } from './full-schema-db';
import { createHarness, type Handler, type Harness } from './parity/harness';
import { sampleData, startAsanaStub, type Stub } from './asana-stub';

const MIGRATION = '20261205000000_asana_import.sql';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8');
const UPDATES = '20261207100000_asana_import_updates.sql';
const UPDATES_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', UPDATES), 'utf8');

let passed = 0;
const failures: string[] = [];
const check: Harness['check'] = (label, ok, detail) => {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
};
const routes = <M extends object>(module: M) => module as unknown as Record<keyof M, Handler>;
const noSleep = async () => undefined;

async function main() {
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  const banner = schema.indexOf(`-- ASANA IMPORT (${MIGRATION})`);
  check('schema.sql ends with the migration under its banner, word for word', banner > 0 && schema.slice(banner).includes(MIGRATION_SQL.trim()));
  const updatesBanner = schema.indexOf(`-- ASANA IMPORT UPDATES (${UPDATES})`);
  check('schema.sql carries the updates migration under its banner, word for word', updatesBanner > banner && schema.slice(updatesBanner).includes(UPDATES_SQL.trim()));

  const h = await createHarness(check);
  const stub: Stub = await startAsanaStub(sampleData());
  process.env.ASANA_API_URL = stub.url;
  try {
    // Both migrations again, in order (the later one replaces pm.import_apply).
    await h.db.exec(MIGRATION_SQL);
    await h.db.exec(UPDATES_SQL);
    await h.db.exec(UPDATES_SQL);
    check('the migrations run twice', true);
    await scenario(h, stub);
  } catch (error) {
    check('ran without throwing', false, (error as Error).stack);
  } finally {
    await stub.close();
    await h.close();
  }
  if (failures.length) {
    console.error(`asana-import: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`asana-import: all ${passed} checks passed`);
}

async function scenario(h: Harness, stub: Stub) {
  const { q, key, call, tool, toolNames, members } = h;
  const service = await import('../src/lib/import/asana/service');
  const { getServiceClient } = await import('../src/lib/api/supabase-service');
  const db = getServiceClient();
  const status = routes(await import('../src/app/api/v1/imports/asana/route'));
  const token = routes(await import('../src/app/api/v1/imports/asana/token/route'));
  const sources = routes(await import('../src/app/api/v1/imports/asana/sources/route'));
  const jobs = routes(await import('../src/app/api/v1/imports/asana/jobs/route'));
  const job = routes(await import('../src/app/api/v1/imports/asana/jobs/[id]/route'));
  const pause = routes(await import('../src/app/api/v1/imports/asana/jobs/[id]/pause/route'));
  const resume = routes(await import('../src/app/api/v1/imports/asana/jobs/[id]/resume/route'));
  const cancel = routes(await import('../src/app/api/v1/imports/asana/jobs/[id]/cancel/route'));
  const results = routes(await import('../src/app/api/v1/imports/asana/jobs/[id]/results/route'));
  const answers: string[] = [];
  const keep = <T extends { json: unknown }>(answer: T) => { answers.push(JSON.stringify(answer.json)); return answer; };

  // ── Who may ───────────────────────────────────────────────────────────
  const owner = await key(members.owner, ['data.import', 'tasks.read']);
  const ownerNoScope = await key(members.owner, ['tasks.read']);
  const memberKey = await key(members.member, ['data.import']);
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'data.import', 'api', 'allow') ON CONFLICT DO NOTHING`, [members.agent]);
  const agentKey = await key(members.agent, ['data.import']);
  const ownerHolds = (await q<{ ok: boolean }>("SELECT pm.member_has_permission($1, 'data.import', 'api') AS ok", [members.owner]))[0]?.ok;
  const memberHolds = (await q<{ ok: boolean }>("SELECT pm.member_has_permission($1, 'data.import', 'app') AS ok", [members.member]))[0]?.ok;
  check('permission: an Owner holds data.import by role; a member does not by default', ownerHolds === true && memberHolds === false, { ownerHolds, memberHolds });
  const noScope = await call(status.GET, ownerNoScope, 'GET', '/api/v1/imports/asana');
  const notHeld = await call(status.GET, memberKey, 'GET', '/api/v1/imports/asana');
  check('permission: a key without data.import, or a member without it, is refused (403)', noScope.status === 403 && notHeld.status === 403, { noScope: noScope.json, notHeld: notHeld.json });
  const before = keep(await call(status.GET, owner, 'GET', '/api/v1/imports/asana'));
  check('status: no token saved yet, app key set', before.status === 200 && before.json.data?.token?.saved === false && before.json.data?.app_key === 'set', before.json);
  const ownerTools = await toolNames(owner);
  const plainTools = await toolNames(ownerNoScope);
  check('mcp: the import tools are listed only with data.import, and no tool takes the token', ['get_asana_import', 'preview_asana_import', 'start_asana_import', 'get_asana_import_job', 'pause_asana_import', 'resume_asana_import', 'cancel_asana_import', 'get_asana_import_results'].every((t) => ownerTools.includes(t))
    && !plainTools.includes('start_asana_import') && !ownerTools.some((t) => /token/.test(t) && /asana/.test(t)), ownerTools.filter((t) => t.includes('asana')));

  // ── The token ─────────────────────────────────────────────────────────
  const agentPut = await call(token.PUT, agentKey, 'PUT', '/api/v1/imports/asana/token', {}, { token: 'stub-token' });
  check('token: an agent may not save it (403 people_only), even holding data.import', agentPut.status === 403 && agentPut.json.error?.details?.reason === 'people_only', agentPut.json);
  const missing = await call(sources.GET, owner, 'GET', '/api/v1/imports/asana/sources');
  check('preview: without a token, 409 token_missing', missing.status === 409 && missing.json.error?.details?.reason === 'token_missing', missing.json);
  const wrong = keep(await call(token.PUT, owner, 'PUT', '/api/v1/imports/asana/token', {}, { token: 'not-the-token' }));
  check('token: one Asana rejects is not saved (422 token_rejected)', wrong.status === 422 && wrong.json.error?.details?.reason === 'token_rejected'
    && (await q("SELECT 1 FROM pm.app_secrets WHERE name = 'asana_token'")).length === 0, wrong.json);
  const saved = keep(await call(token.PUT, owner, 'PUT', '/api/v1/imports/asana/token', {}, { token: 'stub-token' }));
  const stored = (await q<{ value: string }>("SELECT value FROM pm.app_secrets WHERE name = 'asana_token'"))[0]?.value ?? '';
  check('token: Asana accepts it, it is saved sealed with the app key, and the answer says saved', saved.status === 200 && saved.json.data?.token?.saved === true
    && stored.startsWith('pm1:') && !stored.includes('stub-token'), { saved: saved.json, sealed: stored.slice(0, 4) });

  // ── Preview ───────────────────────────────────────────────────────────
  const preview = keep(await call(sources.GET, owner, 'GET', '/api/v1/imports/asana/sources'));
  const people = (preview.json.data?.people ?? []) as { id: string; member: { id: string } | null }[];
  check('preview: the workspace, its projects with task counts, none imported yet', preview.status === 200 && preview.json.data?.workspace?.id === '1001'
    && preview.json.data?.projects?.length === 2 && preview.json.data.projects[0].task_count === 3 && preview.json.data.projects.every((p: { imported: string }) => p.imported === 'no'), preview.json);
  check('preview: people matched by email whatever its case; an outsider is unmatched', people.find((p) => p.id === '9000')?.member?.id === members.owner
    && people.find((p) => p.id === '9001')?.member?.id === members.member && people.find((p) => p.id === '9002')?.member === null, people);
  const mcpPreview = await tool(owner, 'preview_asana_import', { workspace_id: '1001' });
  check('mcp: preview_asana_import answers as the route', mcpPreview.listed && mcpPreview.result.ok === true && mcpPreview.result.data?.projects?.length === 2, mcpPreview.result);

  // ── The first import (moved on by the route's own kick) ───────────────
  const noneChosen = await call(jobs.POST, owner, 'POST', '/api/v1/imports/asana/jobs', {}, { workspace_id: '1001', project_ids: [] });
  check('start: nothing chosen is refused (422)', noneChosen.status === 422, noneChosen.json);
  const notMine = await call(jobs.POST, ownerNoScope, 'POST', '/api/v1/imports/asana/jobs', {}, { workspace_id: '1001', project_ids: ['2001'] });
  check('start: a key without data.import is refused and starts nothing', notMine.status === 403 && (await q('SELECT 1 FROM pm.import_jobs')).length === 0, notMine.json);
  const started = keep(await call(jobs.POST, owner, 'POST', '/api/v1/imports/asana/jobs', {}, { workspace_id: '1001', project_ids: ['2001', '2002'] }));
  const first = started.json.data?.id as string;
  check('start: 201 with the run, running', started.status === 201 && started.json.data?.status === 'running' && started.json.data?.projects?.length === 2, started.json);
  const twice = await call(jobs.POST, owner, 'POST', '/api/v1/imports/asana/jobs', {}, { workspace_id: '1001', project_ids: ['2001'] });
  check('start: one import at a time (409 import_open)', twice.status === 409, twice.json);
  const done = await waitFor(h, first);
  check('first run: finished by itself in the background', done === 'finished', done);

  const projects = await q<{ id: string; name: string; status: string; color: string; time_tracking_enabled: boolean; start_date: string | null; due_date: string | null; is_home: boolean }>(
    "SELECT id, name, status, color, time_tracking_enabled, start_date, due_date, is_home FROM pm.projects WHERE name IN ('Website relaunch', 'Old campaign') ORDER BY name");
  const site = projects.find((p) => p.name === 'Website relaunch');
  const old = projects.find((p) => p.name === 'Old campaign');
  check('projects: both made, archived kept, dates and color kept, time tracking off, not the home project', projects.length === 2 && site?.status === 'active' && old?.status === 'archived'
    && site?.start_date === '2026-03-01' && site?.due_date === '2026-06-30' && site?.color === '#4186E0' && projects.every((p) => !p.time_tracking_enabled && !p.is_home), projects);
  const siteMembers = (await q<{ member_id: string }>('SELECT member_id FROM pm.project_members WHERE project_id = $1', [site?.id])).map((r) => r.member_id);
  check('projects: members are the starter and the matched assignee', siteMembers.includes(members.owner) && siteMembers.includes(members.member) && siteMembers.length === 2, siteMembers);

  type TaskRow = { id: string; title: string; status: string; priority: string; due_date: string | null; tags: string[]; completed_at: string | null; parent_task_id: string | null; description: string; created_via: string; created_note: string | null };
  const tasks = async () => q<TaskRow>("SELECT t.id, t.title, t.status, t.priority, t.due_date, t.tags, t.completed_at, t.parent_task_id, t.description, t.created_via, t.created_note FROM pm.tasks t JOIN pm.import_sources s ON s.entity_id = t.id AND s.entity_type = 'task'");
  const byTitle = (rows: TaskRow[], title: string) => rows.find((t) => t.title === title);
  let rows = await tasks();
  const design = byTitle(rows, 'Design the homepage');
  const copy = byTitle(rows, 'Write the copy');
  const checklist = byTitle(rows, 'Launch checklist');
  const forms = byTitle(rows, 'Check the forms');
  const contact = byTitle(rows, 'Test the contact form');
  check('tasks: all six made, each once', rows.length === 6, rows.map((r) => r.title));
  check('tasks: a section naming where work stands sets the status and is a tag; Priority sets the priority; due date kept', design?.status === 'in_progress' && design.priority === 'high'
    && design.due_date === '2026-04-15' && design.tags.includes('Design') && design.tags.includes('In progress'), design);
  check('tasks: the start date, other custom fields and the Asana link are lines under the notes', !!design?.description.startsWith('Design the homepage notes')
    && design.description.includes('Start date: 2026-04-01') && design.description.includes('Effort: 3') && design.description.includes('Imported from Asana: https://app.asana.com/0/0/3001'), design?.description);
  check('tasks: completed in Asana is done, with when', copy?.status === 'done' && !!copy.completed_at && new Date(copy.completed_at).toISOString().startsWith('2026-03-20'), copy);
  check('tasks: an untitled section is no tag; the source says imported', checklist?.tags.length === 0 && checklist.created_via === 'system' && checklist.created_note === 'Imported from Asana', checklist);
  check('subtasks: one level deep, a subtask of a subtask joins the top task and names its parent', forms?.parent_task_id === checklist?.id && contact?.parent_task_id === checklist?.id
    && contact?.description.includes('Subtask of: Check the forms') === true, { forms, contact });
  const assignees = async (taskId?: string) => (await q<{ member_id: string }>('SELECT member_id FROM pm.task_assignees WHERE task_id = $1', [taskId])).map((r) => r.member_id);
  check('assignees: matched by email; an unmatched assignee leaves the task unassigned', JSON.stringify(await assignees(design?.id)) === JSON.stringify([members.member])
    && (await assignees(copy?.id)).length === 0);
  const comments = await q<{ user_id: string; text: string; created_at: string }>('SELECT user_id, text, created_at FROM pm.task_comments WHERE task_id = $1 ORDER BY created_at', [design?.id]);
  check('comments: real comments only, their time kept; a matched author writes theirs; an unmatched one is the starter\'s, saying who', comments.length === 2
    && comments[0].user_id === members.member && comments[0].text === 'Looks good to me' && new Date(comments[0].created_at).toISOString() === '2026-03-02T11:00:00.000Z'
    && comments[1].user_id === members.owner && comments[1].text.startsWith('From Asana: Zed Outsider'), comments);
  const files = await q<{ kind: string; name: string; storage_path: string | null; url: string | null }>('SELECT kind, name, storage_path, url FROM pm.task_files WHERE task_id = $1 ORDER BY kind', [design?.id]);
  const upload = files.find((f) => f.kind === 'upload');
  check('files: one Asana holds is copied into the task\'s files; one elsewhere is a link', files.length === 2 && !!upload?.storage_path
    && h.storage.objects.has(`pm-task-files/${upload.storage_path}`) && files.some((f) => f.kind === 'link' && f.url?.startsWith('https://drive.google.com/')), { files, objects: [...h.storage.objects.keys()] });
  const deps = await q('SELECT 1 FROM pm.task_dependencies WHERE task_id = $1 AND blocked_by_task_id = $2', [design?.id, copy?.id]);
  check('dependencies: blocked by is kept', deps.length === 1);
  const firstJob = await call(results.GET, owner, 'GET', `/api/v1/imports/asana/jobs/${first}/results`, { id: first });
  const added = firstJob.json.data?.counts?.added ?? {};
  check('results: added per type', added.project === 2 && added.task === 4 && added.subtask === 2 && added.comment === 2 && added.file === 1 && added.link === 1 && added.dependency === 1, firstJob.json.data?.counts);
  check('results: the unmatched person is reported with their work', (firstJob.json.data?.unmatched ?? []).some((p: { id: string; items: number }) => p.id === '9002' && p.items === 2), firstJob.json.data?.unmatched);
  const csvText = await (await results.GET(new (await import('next/server')).NextRequest(`http://localhost/api/v1/imports/asana/jobs/${first}/results?format=csv`, { headers: { 'x-api-key': owner } }), { params: Promise.resolve({ id: first }) as Promise<never> })).text();
  check('results: the CSV has the counts and the unmatched person', csvText.startsWith('section,type,count') && csvText.includes('added,task,4') && csvText.includes('Zed Outsider'), csvText.slice(0, 400));
  const imported = rows.map((r) => r.id);
  const activity = await q("SELECT 1 FROM pm.activities WHERE entity_type IN ('task', 'comment', 'project') AND entity_id = ANY($1::text[])", [[...imported, site?.id]]);
  const marks = await q('SELECT 1 FROM pm.task_events WHERE task_id = ANY($1::uuid[])', [imported]);
  check('quiet: no activity lines and no update marks for imported rows', activity.length === 0 && marks.length === 0, { activity: activity.length, marks: marks.length });
  const notices = await q<{ title: string; message: string; category: string }>("SELECT title, message, category FROM pm.team_member_notifications WHERE user_id = $1 AND category = 'data_import'", [members.owner]);
  const otherNotices = await q("SELECT 1 FROM pm.team_member_notifications WHERE user_id = $1", [members.member]);
  check('notices: one summary to the starter, none to the assignee', notices.length === 1 && notices[0].title === 'Asana import finished' && notices[0].message.includes('4 tasks') && otherNotices.length === 0, { notices, otherNotices: otherNotices.length });

  // ── A second run creates nothing ───────────────────────────────────────
  const entriesBefore = (await q<{ n: number }>('SELECT count(*)::int AS n FROM pm.import_sources'))[0].n;
  const second = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001', '2002'] });
  await drain(db, service, second.id);
  const secondView = await service.importResults(db, second.id);
  check('second run: nothing added, everything already here', Object.values(secondView.counts.added).every((n) => !n) && (secondView.counts.present.task ?? 0) === 4
    && (secondView.counts.present.project ?? 0) === 2 && (await tasks()).length === 6
    && (await q<{ n: number }>('SELECT count(*)::int AS n FROM pm.import_sources'))[0].n === entriesBefore, secondView.counts);
  const attachmentFetches = stub.log.filter((line) => line.startsWith('GET /files/')).length;
  check('second run: a file already imported is not downloaded again', attachmentFetches === 1, attachmentFetches);
  const nothingNotice = await q("SELECT title FROM pm.team_member_notifications WHERE user_id = $1 AND category = 'data_import' AND title LIKE '%already here%'", [members.owner]);
  check('second run: its notice says everything was already here', nothingNotice.length === 1, nothingNotice);

  // ── A re-run brings what is already here up to date ────────────────────
  // Zed joins the team (matched by email); Asana edits three tasks; one is
  // edited here first and one is deleted here. Task 3002 and Zed's comment
  // were imported before this release (no snapshot).
  const zed = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Zed Outsider', 'zed@elsewhere.test', 'member') RETURNING id"))[0].id;
  const zedComment = (await q<{ id: string }>("SELECT c.id FROM pm.task_comments c JOIN pm.import_sources s ON s.entity_id = c.id WHERE s.external_id = '4002'"))[0]?.id;
  const legacy = await q("UPDATE pm.import_sources SET snapshot = NULL WHERE external_id IN ('3002', '4002') RETURNING 1").catch(() => []);
  const untouched = byTitle(rows, 'Launch checklist')!;
  const editedHere = byTitle(rows, 'Check the forms')!;
  const trashed = byTitle(rows, 'Test the contact form')!;
  await q("UPDATE pm.tasks SET title = 'Forms (ours)' WHERE id = $1", [editedHere.id]);
  await q('UPDATE pm.tasks SET deleted_at = now() WHERE id = $1', [trashed.id]);
  Object.assign(stub.data.tasks['2001'][2], { name: 'Launch checklist (final)', completed: true, completed_at: '2026-04-02T09:00:00.000Z', due_on: '2026-04-30' });
  Object.assign(stub.data.subtasks['3003'][0], { name: 'Check every form', due_on: '2026-04-20' });
  Object.assign(stub.data.subtasks['3201'][0], { name: 'Test the contact form again' });
  const updating = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, updating.id);
  const updatingView = await service.importResults(db, updating.id);
  const one = async (id: string) => (await q<TaskRow & { deleted_at: string | null }>('SELECT title, status, due_date, completed_at, deleted_at FROM pm.tasks WHERE id = $1', [id]))[0];
  check('update: tasks imported before this release can be marked as such (snapshot column)', legacy.length === 2, legacy);
  check('update (1): a task whose Asana assignee now matches a member by email is assigned to them', JSON.stringify(await assignees(copy?.id)) === JSON.stringify([zed]),
    await assignees(copy?.id));
  const reauthored = (await q<{ user_id: string; text: string }>('SELECT user_id, text FROM pm.task_comments WHERE id = $1', [zedComment]))[0];
  check('update (2): a "From Asana: <name>" comment moves to the member who now matches, without the prefix', reauthored?.user_id === zed && reauthored.text === 'Can we try blue?', reauthored);
  const final = await one(untouched.id);
  check('update (3): a task nobody edited here takes Asana\'s title, status (with when) and due date', final?.title === 'Launch checklist (final)' && final.status === 'done'
    && final.due_date === '2026-04-30' && !!final.completed_at && new Date(final.completed_at).toISOString() === '2026-04-02T09:00:00.000Z', final);
  const forms2 = await one(editedHere.id);
  check('update (4): a field edited here keeps the edit; its other fields still follow Asana', forms2?.title === 'Forms (ours)' && forms2.due_date === '2026-04-20', forms2);
  const trashed2 = await one(trashed.id);
  check('update (5): a task deleted here stays deleted and unchanged, counted as deleted here', !!trashed2?.deleted_at && trashed2.title === 'Test the contact form'
    && (updatingView.counts.deleted.subtask ?? 0) === 1 && (await q("SELECT 1 FROM pm.tasks WHERE title = 'Test the contact form again'")).length === 0, { trashed2, counts: updatingView.counts });
  check('update: counted as updated per type, nothing added', updatingView.counts.updated?.task === 2 && updatingView.counts.updated?.subtask === 1 && updatingView.counts.updated?.comment === 1
    && Object.values(updatingView.counts.added).every((n) => !n), updatingView.counts);
  const tracked = (await q<{ snapshot: Record<string, unknown> | null }>("SELECT snapshot FROM pm.import_sources WHERE external_id = '3002'"))[0]?.snapshot;
  check('update: a task from before this release starts tracking the fields that agree with Asana', tracked?.title === 'Write the copy' && tracked?.assignee_id === zed, tracked);
  const updateNotice = await q<{ message: string }>("SELECT message FROM pm.team_member_notifications WHERE user_id = $1 AND category = 'data_import' AND message LIKE 'Updated %'", [members.owner]);
  check('update: the notice says what was updated', updateNotice.length === 1 && updateNotice[0].message.includes('2 tasks'), updateNotice);
  const again3 = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, again3.id);
  check('update: a run with nothing new in Asana updates nothing', Object.values((await service.importResults(db, again3.id)).counts.updated ?? {}).every((n) => !n),
    (await service.importResults(db, again3.id)).counts);
  // Unassigned here: stays unassigned, however many runs follow.
  await q('DELETE FROM pm.task_assignees WHERE task_id = $1', [copy?.id]);
  for (let i = 0; i < 2; i++) {
    const run = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
    await drain(db, service, run.id);
  }
  check('update: an assignee removed here stays removed on every later run', (await assignees(copy?.id)).length === 0, await assignees(copy?.id));
  // Taken over here entirely (every tracked field changed, assignee removed): still left alone.
  const takenOver = byTitle(rows, 'Launch checklist')!;
  await q("UPDATE pm.tasks SET title = 'Ours now', status = 'in_progress', due_date = '2027-01-01' WHERE id = $1", [takenOver.id]);
  const takenBefore = await assignees(takenOver.id);
  await q('DELETE FROM pm.task_assignees WHERE task_id = $1', [takenOver.id]);
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [takenOver.id, members.owner]);
  Object.assign(stub.data.tasks['2001'][2], { assignee: { gid: '9001', name: 'Max Member', email: 'member@example.com' } });
  const takeRun = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, takeRun.id); // every field differs from what the import wrote: nothing is tracked any more
  await q('DELETE FROM pm.task_assignees WHERE task_id = $1', [takenOver.id]);
  for (let i = 0; i < 2; i++) {
    const run = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
    await drain(db, service, run.id);
  }
  const takenAfter = await one(takenOver.id);
  check('update: a task taken over here (every field changed, unassigned) stays as it is on every later run', (await assignees(takenOver.id)).length === 0
    && takenAfter?.title === 'Ours now' && takenAfter.status === 'in_progress', { takenAfter, assignees: await assignees(takenOver.id) });
  Object.assign(stub.data.tasks['2001'][2], { assignee: null });
  await q("UPDATE pm.tasks SET title = 'Launch checklist (final)', status = 'done', due_date = '2026-04-30' WHERE id = $1", [takenOver.id]);
  for (const id of takenBefore) await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [takenOver.id, id]);
  // An author who matched once and is no longer on the team keeps their comment as it is.
  await q("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [zed]);
  const leftRun = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, leftRun.id);
  const kept = (await q<{ user_id: string; text: string }>('SELECT user_id, text FROM pm.task_comments WHERE id = $1', [zedComment]))[0];
  check('update: a matched author who leaves the team keeps their comment, with no "From Asana" line added', kept?.user_id === zed && kept.text === 'Can we try blue?', kept);
  await q("UPDATE pm.team_members SET status = 'active' WHERE id = $1", [zed]);
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [copy?.id, zed]);
  // Back as the later checks expect it.
  await q('UPDATE pm.tasks SET deleted_at = NULL WHERE id = $1', [trashed.id]);
  Object.assign(stub.data.tasks['2001'][2], { name: 'Launch checklist', completed: false, completed_at: null, due_on: null });

  // ── Edits here win; deletions here stay; new Asana work arrives ────────
  await q("UPDATE pm.tasks SET title = 'Homepage (ours)', status = 'todo' WHERE id = $1", [design?.id]);
  await q('UPDATE pm.tasks SET deleted_at = now() WHERE id = $1', [copy?.id]);
  stub.data.projects[0].name = 'Website relaunch (renamed in Asana)';
  stub.data.tasks['2001'][0].name = 'Design the homepage v2';
  stub.data.tasks['2001'].push({ ...stub.data.tasks['2001'][2], gid: '3004', name: 'Set up analytics', num_subtasks: 0, memberships: [], permalink_url: null });
  stub.data.stories['3001'].push({ gid: '4004', type: 'comment', resource_subtype: 'comment_added', text: 'Shipped!', created_at: '2026-03-05T11:00:00.000Z', created_by: { gid: '9001', name: 'Max Member' } });
  const third = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, third.id);
  const thirdView = await service.importResults(db, third.id);
  rows = await tasks();
  const edited = rows.find((r) => r.id === design?.id);
  check('third run: the new Asana task and comment arrive, nothing else', thirdView.counts.added.task === 1 && thirdView.counts.added.comment === 1
    && !!byTitle(rows, 'Set up analytics') && Object.entries(thirdView.counts.added).every(([type, n]) => ['task', 'comment'].includes(type) || !n), thirdView.counts);
  check('third run: an edit made here is never overwritten (title, status, project name)', edited?.title === 'Homepage (ours)' && edited.status === 'todo'
    && (await q('SELECT 1 FROM pm.projects WHERE id = $1 AND name = $2', [site?.id, 'Website relaunch'])).length === 1, edited);
  const copies = await q("SELECT deleted_at FROM pm.tasks WHERE title = 'Write the copy'");
  check('third run: a task deleted here is not made again, and is counted as deleted here', copies.length === 1 && copies[0].deleted_at !== null && (thirdView.counts.deleted.task ?? 0) === 1, { copies, deleted: thirdView.counts.deleted });

  // ── Asana's rate limit ─────────────────────────────────────────────────
  stub.data.tasks['2001'].push({ ...stub.data.tasks['2001'][3], gid: '3005', name: 'Write the press release' });
  const fourth = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  const waits: number[] = [];
  stub.throttle(2, 1);
  const served = stub.served429;
  const short = await service.runImport(db, fourth.id, { sleep: async (ms) => { waits.push(ms); }, budgetMs: 60_000 });
  check('429: a short Retry-After is waited out in place and the run goes on', short === 'done' && stub.served429 - served === 2 && waits.filter((ms) => ms === 1000).length === 2, { short, waits });
  stub.data.tasks['2001'].push({ ...stub.data.tasks['2001'][3], gid: '3006', name: 'Plan the launch party' });
  const fifth = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  stub.throttle(1, 120);
  const long = await service.runImport(db, fifth.id, { sleep: noSleep });
  const waiting = await service.getImportJob(db, fifth.id);
  const busy = await service.runImport(db, fifth.id, { sleep: noSleep });
  check('429: a long Retry-After stops the run until then, with a plain message; no worker takes it meanwhile', long === 'waiting' && !!waiting.wait_until
    && Date.parse(waiting.wait_until) > Date.now() + 100_000 && /slow down/.test(waiting.message ?? '') && busy === 'busy', { long, waiting, busy });
  await q("UPDATE pm.import_jobs SET wait_until = now() - interval '1 second' WHERE id = $1", [fifth.id]);
  await drain(db, service, fifth.id);
  check('429: after the wait it carries on and finishes', (await service.getImportJob(db, fifth.id)).status === 'finished' && !!byTitle(await tasks(), 'Plan the launch party'));

  // ── Broken off mid-step, then resumed ──────────────────────────────────
  stub.data.tasks['2001'].push(
    { ...stub.data.tasks['2001'][3], gid: '3007', name: 'Order the banners' },
    { ...stub.data.tasks['2001'][3], gid: '3008', name: 'Book the venue' },
  );
  stub.data.stories['3008'] = [{ gid: '4008', type: 'comment', resource_subtype: 'comment_added', text: 'Venue booked', created_at: '2026-03-06T11:00:00.000Z', created_by: { gid: '9001', name: 'Max Member' } }];
  const sixth = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  stub.drop(/^\/api\/1\.0\/tasks\/3008\/stories$/, 3);
  const broken = await service.runImport(db, sixth.id, { sleep: noSleep });
  const brokenView = await service.getImportJob(db, sixth.id);
  const venueOnce = await q("SELECT 1 FROM pm.tasks WHERE title = 'Book the venue'");
  check('interrupted: a step broken off after its tasks went in waits a minute, saying so', broken === 'waiting' && venueOnce.length === 1 && /tries again/.test(brokenView.message ?? ''), { broken, brokenView });
  await q("UPDATE pm.import_jobs SET wait_until = NULL WHERE id = $1", [sixth.id]);
  await drain(db, service, sixth.id, 1);
  const sixthView = await service.importResults(db, sixth.id);
  check('interrupted: it resumes at that step and adds nothing twice (each task once, counted once, the comment arrives)', sixthView.status === 'finished'
    && (await q("SELECT 1 FROM pm.tasks WHERE title IN ('Book the venue', 'Order the banners')")).length === 2 && sixthView.counts.added.task === 2
    && (await q("SELECT 1 FROM pm.task_comments WHERE text = 'Venue booked'")).length === 1, sixthView.counts);

  // ── A page that needs more time than one call ──────────────────────────
  const longTasks = Array.from({ length: 6 }, (_, i) => ({ ...stub.data.tasks['2001'][3], gid: `36${i}0`, name: `Long page task ${i + 1}`, dependencies: [] }));
  stub.data.projects.push({ ...stub.data.projects[0], gid: '2003', name: 'Long page', permalink_url: null });
  stub.data.tasks['2003'] = longTasks;
  for (const t of longTasks) stub.data.stories[t.gid] = [{ gid: `c${t.gid}`, type: 'comment', resource_subtype: 'comment_added', text: `Note on ${t.name}`, created_at: '2026-03-07T11:00:00.000Z', created_by: { gid: '9001', name: 'Max Member' } }];
  const longJob = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2003'] });
  stub.delay(/^\/api\/1\.0\/tasks\/36\d0\/stories$/, 150);
  const outcomes: string[] = [];
  const positions: number[] = [];
  for (let i = 0; i < 40; i++) {
    const outcome = await service.runImport(db, longJob.id, { sleep: noSleep, budgetMs: 100 });
    outcomes.push(outcome);
    const row = (await q<{ cursor: { done?: string[] }; status: string }>('SELECT cursor, status FROM pm.import_jobs WHERE id = $1', [longJob.id]))[0];
    positions.push(row.cursor?.done?.length ?? 0);
    if (row.status !== 'running') break;
  }
  stub.delay(/^\/api\/1\.0\/tasks\/36\d0\/stories$/, 0);
  const longView = await service.importResults(db, longJob.id);
  check('long page: it takes several calls, saving its place inside the page between them, and finishes', longView.status === 'finished'
    && outcomes.filter((o) => o === 'more').length >= 2 && positions.some((n) => n > 0 && n < 6), { outcomes, positions, status: longView.status });
  check('long page: every task and comment once, counted once', longView.counts.added.task === 6 && longView.counts.added.comment === 6
    && (await q("SELECT 1 FROM pm.tasks WHERE title LIKE 'Long page task %'")).length === 6 && (await q("SELECT 1 FROM pm.task_comments WHERE text LIKE 'Note on Long page task %'")).length === 6, longView.counts);

  // ── A page that never gets further ─────────────────────────────────────
  stub.data.projects.push({ ...stub.data.projects[0], gid: '2004', name: 'Stuck project', permalink_url: null });
  stub.data.tasks['2004'] = [{ ...stub.data.tasks['2001'][3], gid: '3700', name: 'Stuck task', dependencies: [] }];
  stub.drop(/^\/api\/1\.0\/tasks\/3700\/stories$/, 1000);
  const stuck = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2004'] });
  let calls = 0;
  for (; calls < 20; calls++) {
    await q('UPDATE pm.import_jobs SET wait_until = NULL WHERE id = $1', [stuck.id]);
    await service.runImport(db, stuck.id, { sleep: noSleep });
    if ((await service.getImportJob(db, stuck.id)).status !== 'running') break;
  }
  const stuckView = await service.getImportJob(db, stuck.id);
  check('stuck: a run that gets no further, call after call, ends failed with the reason', stuckView.status === 'failed' && calls < 12
    && /tries in a row/.test(stuckView.message ?? '') && /could not be reached/.test(stuckView.message ?? ''), { calls, stuckView });
  stub.drop(/^\/api\/1\.0\/tasks\/3700\/stories$/, 0);

  // ── An expired page token ──────────────────────────────────────────────
  const expired = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await service.runImport(db, expired.id, { sleep: noSleep, budgetMs: 0, pageSize: 2 });
  await q(`UPDATE pm.import_jobs SET cursor = '{"project": 0, "stage": "tasks", "offset": "expired-token", "done": []}'::jsonb WHERE id = $1`, [expired.id]);
  await drain(db, service, expired.id);
  const expiredView = await service.importResults(db, expired.id);
  check('expired page token: Asana\'s 400 starts the project\'s pages again and the run finishes, with no trouble counted',
    expiredView.status === 'finished' && stub.log.some((line) => line.includes('offset=expired-token')) && expiredView.failure_count === 0
    && (await q<{ progress: { stalls?: number } }>('SELECT progress FROM pm.import_jobs WHERE id = $1', [expired.id]))[0].progress.stalls === undefined, expiredView);

  // ── A worker whose lease was taken over ────────────────────────────────
  const leased = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  const firstClaim = (await db.rpc('import_job_claim', { p_job_id: leased.id, p_seconds: 60 })).data as string | null;
  // The first worker overran: its lease ran out, and a second one took the run.
  await q("UPDATE pm.import_jobs SET lease_until = now() - interval '1 second' WHERE id = $1", [leased.id]);
  const oldLease = firstClaim as string;
  const secondClaim = (await db.rpc('import_job_claim', { p_job_id: leased.id, p_seconds: 60 })).data as string;
  await q("UPDATE pm.import_jobs SET pending = '[{\"external_id\":\"dep:new\",\"task_external_id\":\"1\",\"blocker_external_id\":\"2\"}]'::jsonb WHERE id = $1", [leased.id]);
  const staleWrite = await service.saveAsWorker(db, leased.id, oldLease, { pending: [], cursor: { project: 9, stage: 'done' } });
  await service.releaseAsWorker(db, leased.id, oldLease);
  const staleApply = await db.rpc('import_apply', { p_job_id: leased.id, p_kind: 'task', p_rows: [{ external_id: 'stale-1', title: 'Stale write', project_external_id: '2001' }], p_lease: oldLease });
  const after = (await q<{ lease: string; pending: unknown[]; cursor: { project?: number } }>('SELECT lease_token AS lease, pending, cursor FROM pm.import_jobs WHERE id = $1', [leased.id]))[0];
  check('lease: a worker that overran its lease cannot write over the next one (its lease, pending dependencies, place, rows)', !!firstClaim && !!secondClaim && firstClaim !== secondClaim && !staleWrite
    && after.lease === secondClaim && after.pending.length === 1 && after.cursor.project === 0
    && (staleApply.data as { stopped?: boolean })?.stopped === true && (await q("SELECT 1 FROM pm.tasks WHERE title = 'Stale write'")).length === 0, { staleWrite, after, secondClaim, staleApply: staleApply.data });
  const currentWrite = await service.saveAsWorker(db, leased.id, secondClaim, { message: null });
  check('lease: the worker holding it still writes', currentWrite === true);
  await service.cancelImport(db, leased.id);

  // ── A dependency on a task in a project not chosen ─────────────────────
  stub.data.tasks['2002'].push({ ...stub.data.tasks['2002'][0], gid: '3102', name: 'Unchosen blocker' });
  stub.data.tasks['2001'].push({ ...stub.data.tasks['2001'][3], gid: '3010', name: 'Needs the unchosen one', dependencies: [{ gid: '3102' }] });
  const outside = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, outside.id);
  const outsideView = await service.importResults(db, outside.id);
  check('dependency outside the chosen projects: skipped, said plainly, never a failure', outsideView.counts.skipped?.dependency === 1 && outsideView.failure_count === 0
    && service.resultsCsv(outsideView).includes('skipped: the other task was not imported,dependency,1'), { counts: outsideView.counts, failures: outsideView.failures });

  // ── Bringing back what was deleted here, on purpose ────────────────────
  const restoreKey = await call(jobs.POST, owner, 'POST', '/api/v1/imports/asana/jobs', {}, { workspace_id: '1001', project_ids: ['2001'], restore_deleted: 'yes' });
  check('restore: restore_deleted must be true or false (422)', restoreKey.status === 422, restoreKey.json);
  const restoring = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'], restore_deleted: true });
  await drain(db, service, restoring.id);
  const restoredView = await service.importResults(db, restoring.id);
  const copiesNow = await q<{ id: string; deleted_at: string | null }>("SELECT id, deleted_at FROM pm.tasks WHERE title = 'Write the copy' ORDER BY created_at");
  const liveCopy = copiesNow.find((c) => !c.deleted_at);
  check('restore: with the option, a task deleted here is imported again; the deleted one stays in Trash', restoredView.restore_deleted && copiesNow.length === 2
    && copiesNow.filter((c) => c.deleted_at).length === 1 && !!liveCopy && restoredView.counts.added.task === 1, { copiesNow, counts: restoredView.counts });
  check('restore: nothing that still exists changes (the edited task keeps its edit, no project is made again)', (await q("SELECT 1 FROM pm.tasks WHERE id = $1 AND title = 'Homepage (ours)'", [design?.id])).length === 1
    && (await q("SELECT 1 FROM pm.projects WHERE name LIKE 'Website relaunch%' AND deleted_at IS NULL AND id IN (SELECT entity_id FROM pm.import_sources)")).length === 1
    && (await q('SELECT 1 FROM pm.import_sources WHERE external_id = $1 AND entity_id = $2', ['3002', liveCopy?.id])).length === 1);
  const again2 = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, again2.id);
  check('restore: off again, the next run adds nothing', Object.values((await service.importResults(db, again2.id)).counts.added).every((n) => !n));
  const mcpRestore = await tool(owner, 'start_asana_import', { workspace_id: '1001', project_ids: ['2001'], restore_deleted: true });
  check('mcp: start_asana_import takes restore_deleted', mcpRestore.result.ok === true && mcpRestore.result.data?.restore_deleted === true, mcpRestore.result);
  await waitFor(h, mcpRestore.result.data?.id);

  // ── Pause, resume, cancel; removing the token ──────────────────────────
  stub.data.tasks['2001'].push({ ...stub.data.tasks['2001'][3], gid: '3009', name: 'Send the invites' });
  const seventh = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001', '2002'] });
  const paused = keep(await call(pause.POST, owner, 'POST', `/api/v1/imports/asana/jobs/${seventh.id}/pause`, { id: seventh.id }));
  const pausedRun = await service.runImport(db, seventh.id, { sleep: noSleep });
  check('pause: the run stops and no worker moves it', paused.status === 200 && paused.json.data?.status === 'paused' && pausedRun === 'busy'
    && (await q("SELECT 1 FROM pm.tasks WHERE title = 'Send the invites'")).length === 0, { paused: paused.json, pausedRun });
  const mcpResume = await tool(owner, 'resume_asana_import', { job_id: seventh.id });
  check('resume: over MCP, the run is running again', mcpResume.result.ok === true && mcpResume.result.data?.status === 'running', mcpResume.result);
  await waitFor(h, seventh.id);
  const view = keep(await call(job.GET, owner, 'GET', `/api/v1/imports/asana/jobs/${seventh.id}`, { id: seventh.id }));
  check('resume: it finished where it left off', view.json.data?.status === 'finished' && (await q("SELECT 1 FROM pm.tasks WHERE title = 'Send the invites'")).length === 1, view.json);
  const eighth = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  const removed = await call(token.DELETE, owner, 'DELETE', '/api/v1/imports/asana/token');
  check('token: removing it pauses the run in progress, with what to do', removed.status === 200 && removed.json.data?.token?.saved === false
    && (await service.getImportJob(db, eighth.id)).status === 'paused' && /token/.test((await service.getImportJob(db, eighth.id)).message ?? ''), removed.json);
  const noToken = await call(resume.POST, owner, 'POST', `/api/v1/imports/asana/jobs/${eighth.id}/resume`, { id: eighth.id });
  check('resume: without a token it says so (409 token_missing)', noToken.status === 409 && noToken.json.error?.details?.reason === 'token_missing', noToken.json);
  const cancelled = keep(await call(cancel.POST, owner, 'POST', `/api/v1/imports/asana/jobs/${eighth.id}/cancel`, { id: eighth.id }));
  const again = await call(cancel.POST, owner, 'POST', `/api/v1/imports/asana/jobs/${eighth.id}/cancel`, { id: eighth.id });
  check('cancel: it ends; a second cancel is 409', cancelled.json.data?.status === 'cancelled' && again.status === 409, { cancelled: cancelled.json, again: again.json });

  // ── The token is never answered ────────────────────────────────────────
  check('never: no answer carries the token', answers.every((text) => !text.includes('stub-token')), answers.filter((text) => text.includes('stub-token')).map((t) => t.slice(0, 200)));
  const audit = await q<{ request_body: unknown }>("SELECT request_body FROM pm.api_audit_log WHERE endpoint LIKE '/api/v1/imports/asana/token%'");
  check('never: the audit log names the token change, never the token', audit.length >= 2 && audit.every((row) => !JSON.stringify(row.request_body).includes('stub-token')), audit);
}

/** Waits for the route's background kick to finish the run (it may need a few calls). */
async function waitFor(h: Harness, id: string): Promise<string> {
  const service = await import('../src/lib/import/asana/service');
  const { getServiceClient } = await import('../src/lib/api/supabase-service');
  const db = getServiceClient();
  for (let i = 0; i < 300; i++) {
    const view = await service.getImportJob(db, id);
    if (view.status !== 'running') return view.status;
    if (!view.working) await service.runImport(db, id, { sleep: noSleep });
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return 'timeout';
}

/** Runs one step per call until the run is over, as many short calls would. */
async function drain(db: Parameters<typeof import('../src/lib/import/asana/service').runImport>[0], service: typeof import('../src/lib/import/asana/service'), id: string, budgetMs = 0) {
  for (let i = 0; i < 100; i++) {
    const outcome = await service.runImport(db, id, { sleep: noSleep, budgetMs, pageSize: 2 });
    if (outcome === 'done' || outcome === 'stopped') return outcome;
    if (outcome === 'waiting') return outcome;
  }
  return 'timeout';
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
