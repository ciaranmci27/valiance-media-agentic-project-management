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
const FINISH = '20261209000000_asana_import_finish.sql';
const FINISH_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', FINISH), 'utf8');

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
  const finishBanner = schema.indexOf(`-- ASANA IMPORT FINISH (${FINISH})`);
  check('schema.sql carries the finish migration under its banner, word for word', finishBanner > updatesBanner && schema.slice(finishBanner).includes(FINISH_SQL.trim()));

  const h = await createHarness(check);
  const stub: Stub = await startAsanaStub(sampleData());
  process.env.ASANA_API_URL = stub.url;
  try {
    const currentApply = (await h.q<{ sql: string }>("SELECT pg_get_functiondef('pm.import_apply(uuid,text,jsonb,uuid)'::regprocedure) AS sql"))[0].sql;
    // Both migrations again, in order (the later one replaces pm.import_apply).
    await h.db.exec(MIGRATION_SQL);
    await h.db.exec(UPDATES_SQL);
    await h.db.exec(UPDATES_SQL);
    await h.db.exec(FINISH_SQL);
    await h.db.exec(FINISH_SQL);
    check('the migrations run twice', true);
    // Restore the current implementation after replaying the historical migrations.
    await h.db.exec(currentApply);
    Object.assign(stub.data.tasks['2001'][2], { resource_subtype: 'milestone' });
    await scenario(h, stub);
    await finishScenario(h);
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
  // An emoji cut in half by a label once stalled a real import: the broken
  // character made the whole page of comments invalid for the database.
  const rowsLib = await import('../src/lib/import/asana/rows');
  const emojiAt79 = rowsLib.commentRow({ gid: 'e1', text: 'x'.repeat(79) + '\u{1F389} party', created_at: '2026-01-01T00:00:00Z' } as never, 't1', new Map());
  check('a comment label never cuts an emoji in half', emojiAt79.label.isWellFormed(), emojiAt79.label.length);
  const healed = service.wellFormed({ a: ['ok \uD83C', { b: '\uDF89 x' }], n: 1, z: null }) as { a: [string, { b: string }] };
  check('rows sent to the database never carry a broken character', healed.a[0].isWellFormed() && healed.a[1].b.isWellFormed() && healed.a[0].startsWith('ok '));

  // A task with hundreds of subtasks once stalled a real import: the id list
  // went in one request address and was refused as "URI too long".
  const sliceSizes: number[] = [];
  const read = await service.readByIds<{ id: string }>(Array.from({ length: 250 }, (_, i) => `id-${i}`), async (slice) => {
    sliceSizes.push(slice.length);
    return { data: slice.map((id) => ({ id })), error: null };
  });
  check('id lookups go a slice at a time, so a long list never makes one huge request',
    read.length === 250 && sliceSizes.length === 3 && Math.max(...sliceSizes) <= service.ID_SLICE, sliceSizes);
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

  type TaskRow = { start_date: string | null; milestone: boolean; id: string; title: string; status: string; priority: string; due_date: string | null; tags: string[]; completed_at: string | null; parent_task_id: string | null; description: string; created_via: string; created_note: string | null };
  const tasks = async () => q<TaskRow>("SELECT t.id, t.start_date::text, t.milestone, t.title, t.status, t.priority, t.due_date, t.tags, t.completed_at, t.parent_task_id, t.description, t.created_via, t.created_note FROM pm.tasks t JOIN pm.import_sources s ON s.entity_id = t.id AND s.entity_type = 'task'");
  const byTitle = (rows: TaskRow[], title: string) => rows.find((t) => t.title === title);
  let rows = await tasks();
  const design = byTitle(rows, 'Design the homepage');
  const copy = byTitle(rows, 'Write the copy');
  const checklist = byTitle(rows, 'Launch checklist');
  const forms = byTitle(rows, 'Check the forms');
  const contact = byTitle(rows, 'Test the contact form');
  check('tasks: structured starts and milestones are available to schedules', design?.start_date === '2026-04-01' && checklist?.milestone === true);
  check('tasks: all six made, each once', rows.length === 6, rows.map((r) => r.title));
  check('tasks: a heading alone leaves work open; Priority sets the priority; due date kept', design?.status === 'todo' && design.priority === 'high'
    && design.due_date === '2026-04-15' && JSON.stringify(design.tags) === JSON.stringify(['Design']), design);
  check('tasks: the Asana link, start date and other custom fields are lines under the notes', design?.description
    === 'Design the homepage notes\n\nFrom Asana: [Open in Asana](https://app.asana.com/0/0/3001)\nStart date: 2026-04-01\nEffort: 3', design?.description);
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
  check('second run: files and links already here are counted as already here', secondView.counts.present.file === 1 && secondView.counts.present.link === 1, secondView.counts.present);
  check('second run: the unmatched person is listed again (their task and comment are already here)', secondView.unmatched.some((p) => p.id === '9002' && p.items === 2), secondView.unmatched);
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
  await q("UPDATE pm.tasks SET start_date = '2026-04-12', milestone = true WHERE id = $1", [design?.id]);
  Object.assign(stub.data.tasks['2001'][0], { due_on: '2026-04-10' });
  await q("UPDATE pm.tasks SET start_date = '2026-03-05', milestone = true WHERE id = $1", [copy?.id]);
  await q("UPDATE pm.tasks SET title = 'Forms (ours)' WHERE id = $1", [editedHere.id]);
  await q('UPDATE pm.tasks SET deleted_at = now() WHERE id = $1', [trashed.id]);
  Object.assign(stub.data.tasks['2001'][2], { name: 'Launch checklist (final)', start_on: '2026-04-25', resource_subtype: 'default_task', completed: true, completed_at: '2026-04-02T09:00:00.000Z', due_on: '2026-04-30' });
  Object.assign(stub.data.subtasks['3003'][0], { name: 'Check every form', due_on: '2026-04-20' });
  Object.assign(stub.data.subtasks['3201'][0], { name: 'Test the contact form again' });
  const updating = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, updating.id);
  const updatingView = await service.importResults(db, updating.id);
  const one = async (id: string) => (await q<TaskRow & { deleted_at: string | null }>('SELECT title, start_date::text, milestone, status, due_date, completed_at, deleted_at FROM pm.tasks WHERE id = $1', [id]))[0];
  check('update: tasks imported before this release can be marked as such (snapshot column)', legacy.length === 2, legacy);
  check('update (1): a task whose Asana assignee now matches a member by email is assigned to them', JSON.stringify(await assignees(copy?.id)) === JSON.stringify([zed]),
    await assignees(copy?.id));
  const reauthored = (await q<{ user_id: string; text: string }>('SELECT user_id, text FROM pm.task_comments WHERE id = $1', [zedComment]))[0];
  check('update (2): a "From Asana: <name>" comment moves to the member who now matches, without the prefix', reauthored?.user_id === zed && reauthored.text === 'Can we try blue?', reauthored);
  const final = await one(untouched.id);
  check('update: untouched starts and milestones follow Asana', final.start_date === '2026-04-25' && !final.milestone, final);
  const planned = await one(design!.id);
  const oldPlan = await one(copy!.id);
  check('update: manual edits win even when the new deadline conflicts', planned.start_date === '2026-04-12' && planned.milestone && planned.due_date === '2026-04-15', planned);
  check('update: legacy tasks keep their local plans', oldPlan.start_date === '2026-03-05' && oldPlan.milestone, oldPlan);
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

  // ── A page read twice (its place lost) counts each item once ──────────
  const twiceRun = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  for (let i = 0; i < 10; i++) {
    await service.runImport(db, twiceRun.id, { sleep: noSleep, budgetMs: 0, pageSize: 2 });
    const place = (await q<{ cursor: { stage?: string; offset?: string | null } }>('SELECT cursor FROM pm.import_jobs WHERE id = $1', [twiceRun.id]))[0].cursor;
    if (place.stage === 'tasks' && place.offset) break;
  }
  await q(`UPDATE pm.import_jobs SET cursor = '{"project": 0, "stage": "tasks", "offset": null, "done": []}'::jsonb WHERE id = $1`, [twiceRun.id]);
  await drain(db, service, twiceRun.id);
  const cleanRun = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: ['2001'] });
  await drain(db, service, cleanRun.id);
  const met = (view: Awaited<ReturnType<typeof service.importResults>>) => Object.fromEntries((['task', 'subtask', 'comment', 'file', 'link'] as const).map((type) =>
    [type, (view.counts.present[type] ?? 0) + (view.counts.updated[type] ?? 0) + (view.counts.deleted[type] ?? 0)]));
  const twiceMet = met(await service.importResults(db, twiceRun.id));
  const cleanMet = met(await service.importResults(db, cleanRun.id));
  check('a page read twice counts each item already here once, as a clean run does', twiceMet.task > 0 && JSON.stringify(twiceMet) === JSON.stringify(cleanMet), { twiceMet, cleanMet });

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

/**
 * The finished mapping (20261209000000_asana_import_finish.sql), on a second
 * Asana: sections to initiatives (order, status, re-runs), the word lists,
 * home projects, subtasks also in a project, rich text, the details block,
 * person picks, project members, description updates and older rows.
 */
async function finishScenario(h: Harness) {
  const { q, members } = h;
  const rows = await import('../src/lib/import/asana/rows');
  const service = await import('../src/lib/import/asana/service');
  const { getServiceClient } = await import('../src/lib/api/supabase-service');
  const db = getServiceClient();

  // ── The word lists, on their own ───────────────────────────────────────
  const kinds: [string, string][] = [
    ['Backlog', 'status:backlog'], ['On-hold', 'status:backlog'], ['Hold', 'status:backlog'], ['Deferred', 'status:backlog'], ['Waiting', 'status:backlog'], ['Potential', 'status:backlog'],
    ['To-do', 'status:todo'], ['Not started', 'status:todo'], ['Por hacer', 'status:todo'],
    ['In process', 'status:in_progress'], ['WIP 🚧', 'status:in_progress'], ['En progreso', 'status:in_progress'], ['En curso', 'status:in_progress'],
    ['Ready to review / In review', 'status:in_review'], ['QA', 'status:in_review'], ['En revisión', 'status:in_review'],
    ['✅ Done', 'status:done'], ['Complete', 'status:done'], ['Hecho', 'status:done'], ['Completado', 'status:done'],
    ['High priority', 'priority:high'], ['Low priotity', 'priority:low'], ['Urgent', 'priority:urgent'], ['Important', 'priority:high'], ['Medium priority', 'priority:medium'],
    ['Untitled section', 'none'], ['Sección sin nombre', 'none'], ['Section sans titre', 'none'], ['(no section)', 'none'], ['🔥 Overdue', 'none'], ['Due this week', 'none'], ['No due date', 'none'], ['Scheduled later', 'none'],
    ['Phase 1', 'initiative:Phase 1'], ['Design / Build', 'initiative:Design / Build'], [`  ${'x'.repeat(130)}  `, `initiative:${'x'.repeat(120)}`],
  ];
  const kindOf = (name: string) => {
    const made = rows.classifySection(name);
    return made.kind === 'status' ? `status:${made.status}` : made.kind === 'priority' ? `priority:${made.priority}` : made.kind === 'initiative' ? `initiative:${made.name}` : 'none';
  };
  const wrongKinds = kinds.filter(([name, want]) => kindOf(name) !== want).map(([name, want]) => ({ name, want, got: kindOf(name) }));
  check('sections: status, priority, unnamed and due-bucket words (case, accents, emoji and punctuation aside; any "/" part), else an initiative trimmed to 120', wrongKinds.length === 0, wrongKinds);
  const priorityOf = (fields: [string, string][]) => rows.taskPriority({ gid: '1', custom_fields: fields.map(([name, display_value], i) => ({ gid: `f${i}`, name, display_value })) });
  check('priority: Priority, Priority level or Criticality (the first with a priority value; P0 to P4; the highest of several)', priorityOf([['Priority level', 'P1']]) === 'high'
    && priorityOf([['Priority', 'Blocker'], ['Criticality', 'Low, Critical']]) === 'urgent' && priorityOf([['Priority', 'P3']]) === 'low' && priorityOf([['Effort', 'High']]) === 'medium'
    && rows.taskPriority({ gid: '1' }, 'Low priority', true) === 'low' && rows.taskPriority({ gid: '1', custom_fields: [{ gid: 'f', name: 'Priority', display_value: 'Urgent' }] }, 'Low priority') === 'urgent');
  const status = (completed: boolean, section: string) => rows.taskStatus({ gid: '1', completed }, section);
  check('status: only explicit completion closes a task', status(true, 'Backlog') === 'done'
    && status(false, 'Shipped') === 'todo' && status(false, 'Testing') === 'todo' && status(false, 'Phase 1') === 'todo');
  check('status: even explicit mapping never finishes open work', rows.taskStatus({ gid: '1', completed: false }, 'Done', true) === 'todo');
  check('priority: default is independent of the section', rows.taskPriority({ gid: '1' }, 'Low priority') === 'medium');
  // ── Rich text, on its own ──────────────────────────────────────────────
  const people = new Map([
    ['9001', { id: '9001', name: 'Max Member', email: null, member_id: 'm1', member_name: 'Max (here)' }],
    ['9002', { id: '9002', name: 'Zed Outsider', email: null, member_id: null }],
  ]);
  const html = '<body>See <a href="https://example.com/a">the doc</a> and <a href="https://example.com/b">https://example.com/b</a>.\n'
    + '<ul>\n<li>One</li>\n<li>Two<ol><li>Sub one</li><li>Sub two</li></ol></li>\n</ul><h2>Heading</h2><strong>Bold</strong> <em>it</em> <u>u</u> <s>s</s> <code>c</code> <custom-tag>kept</custom-tag>\n'
    + '<table><tr><th>a</th><th>b</th></tr>\n<tr><td>c</td><td>d &amp; e</td></tr></table><blockquote>Quoted\nline</blockquote><hr/>'
    + 'Links: <a href="https://x.test/p(1)">paren url</a>; <a href="https://x.test/q">a [b] c</a>; <a href="https://x.test/r">[x]</a> '
    + '<a data-asana-type="user" data-asana-gid="9001" href="https://app.asana.com/0/profile/9001">@Max Member</a> <a data-asana-type="user" data-asana-gid="9002">@Zed Outsider</a> '
    + '<a data-asana-type="task" data-asana-gid="7101" href="https://app.asana.com/0/0/7101/f">Alpha task</a> <img src="https://x.test/y.png" alt="shot.png"> [plain brackets]</body>';
  const want = [
    'See [the doc](https://example.com/a) and https://example.com/b.',
    '- One',
    '- Two',
    '  1. Sub one',
    '  2. Sub two',
    'Heading',
    'Bold it u s c kept',
    'a | b',
    'c | d & e',
    '> Quoted',
    '> line',
    '',
    'Links: paren url: https://x.test/p(1); a [b] c: https://x.test/q; [x]: https://x.test/r @Max (here) @Zed Outsider [Alpha task](https://app.asana.com/0/0/7101/f) [image: shot.png] [plain brackets]',
  ].join('\n');
  const got = rows.htmlToText(html, people);
  check('html: links as [text](url) or the bare url; lists; headings; formatting dropped; unknown tags keep their text; tables as rows; quotes; hr; mentions by the member\'s name; task links; images; brackets made safe', got === want, { got, want });
  check('html: a space at the edge of a link\'s text stays, outside the link',
    rows.htmlToText('<body>Go to the<a href="https://x.test/list"> influencer list</a>now, <a href="https://x.test/b">this </a>one and<a data-asana-type="user" data-asana-gid="9002"> @Zed Outsider</a>.</body>', people)
      === 'Go to the [influencer list](https://x.test/list)now, [this](https://x.test/b) one and @Zed Outsider.',
    rows.htmlToText('<body>Go to the<a href="https://x.test/list"> influencer list</a>now, <a href="https://x.test/b">this </a>one and<a data-asana-type="user" data-asana-gid="9002"> @Zed Outsider</a>.</body>', people));
  const dated = rows.detailLines({ gid: '1', custom_fields: [
    { gid: 'd1', name: 'Goal Date', display_value: '2024-07-05T00:00:00.000Z' },
    { gid: 'd2', name: 'Tracking to date', display_value: '2024-07-05', date_value: { date: '2024-07-05', date_time: null } },
    { gid: 'd3', name: 'Call at', display_value: '2024-07-05T14:30:00.000Z', date_value: { date: '2024-07-05', date_time: '2024-07-05T14:30:00.000Z' } },
    { gid: 'd4', name: 'End SKU', display_value: 'SKU-2024-07' },
  ] }, { zone: 'UTC' }).slice(1);
  check('details: a date field reads as a date (with its time only when Asana has one), never raw ISO; other values as they are',
    JSON.stringify(dated) === JSON.stringify(['Goal Date: Jul 5, 2024', 'Tracking to date: Jul 5, 2024', 'Call at: Jul 5, 2024, 2:30 PM (UTC)', 'End SKU: SKU-2024-07']), dated);
  check('html: what does not parse falls back to Asana\'s plain text', rows.htmlToText('<body>a < b <a href="x"</body>') === null
    && rows.htmlToText('<body>one</i></body>') === null && rows.richText('<body>a < b</body>', 'a < b plain') === 'a < b plain' && rows.richText(null, ' notes ') === 'notes');

  // ── The second Asana ───────────────────────────────────────────────────
  const data = sampleData();
  data.users.push({ gid: '9003', name: 'Pia Picked', email: 'pia@elsewhere.test' }, { gid: '9004', name: 'Nora Nobody', email: 'nora@elsewhere.test' },
    { gid: '9005', name: 'Uma Unmatched', email: 'uma@elsewhere.test' });
  const base = (gid: string, name: string, extra: Record<string, unknown> = {}) => ({
    gid, name, notes: `${name} notes`, resource_subtype: 'default_task', assignee: null, completed: false, completed_at: null,
    created_at: '2026-05-01T10:00:00.000Z', due_on: null, due_at: null, start_on: null, tags: [], memberships: [], custom_fields: [],
    dependencies: [], num_subtasks: 0, parent: null, permalink_url: `https://app.asana.com/0/0/${gid}`, ...extra,
  });
  const P1 = '7001';
  const P2 = '7002';
  const sec = (gid: string, name: string) => ({ gid, name });
  const at = (project: string, projectName: string, section: { gid: string; name: string }) => ({ project: { gid: project, name: projectName }, section });
  const S = {
    phase2: sec('71', 'Phase 2'), phase1: sec('72', 'Phase 1'), doing: sec('73', 'In progress'), untitled: sec('74', 'Untitled section'), sinNombre: sec('75', 'Sección sin nombre'),
    done: sec('76', '✅ Done'), review: sec('77', 'Ready to review / In review'), high: sec('78', 'High priority'), dueWeek: sec('79', 'Due this week'), phase1b: sec('80', 'Phase 1'),
    empty: sec('81', 'Empty phase'), enProgreso: sec('82', 'En progreso'), onHold: sec('83', 'On-hold'), build: sec('91', 'Build'),
  };
  const r = (s: { gid: string; name: string }) => [at(P1, 'Roadmap', s)];
  data.projects = [
    { gid: P1, name: 'Roadmap', notes: 'Plain roadmap notes', html_notes: '<body>The <strong>roadmap</strong>: <a href="https://example.com/plan">plan</a></body>', color: 'blue', archived: false, completed: false, created_at: '2026-04-01T09:00:00.000Z', permalink_url: 'https://app.asana.com/0/7001' },
    { gid: P2, name: 'Platform', notes: '', color: 'green', archived: false, completed: false, created_at: '2026-04-01T09:00:00.000Z', permalink_url: 'https://app.asana.com/0/7002' },
  ];
  data.sections = {
    [P1]: [S.phase2, S.phase1, S.doing, S.untitled, S.sinNombre, S.done, S.review, S.high, S.dueWeek, S.phase1b, S.empty, S.enProgreso, S.onHold],
    [P2]: [S.build],
  };
  data.projectMembers = { [P2]: ['9000', '9001', '9003', '9004', '9005'] };
  const richHtml = '<body>Read <a href="https://docs.example.com/spec">the spec</a>\n<ul><li>first</li><li>second</li></ul>Ask <a data-asana-type="user" data-asana-gid="9001" href="https://app.asana.com/0/profile/9001">@Max Member</a></body>';
  const muChildRow = base('7114', 'Mu child in the project', { memberships: r(S.phase2), parent: { gid: '7112', name: 'Mu' } });
  data.tasks = {
    [P1]: [
      base('7101', 'Alpha', { memberships: r(S.phase2), completed: true, completed_at: '2026-05-02T10:00:00.000Z' }),
      base('7102', 'Beta', { memberships: r(S.phase1), completed: true, completed_at: '2026-05-02T10:00:00.000Z' }),
      base('7103', 'Gamma', { memberships: r(S.phase1) }),
      base('7104', 'Delta', { memberships: r(S.done) }),
      base('7105', 'Epsilon', { memberships: r(S.review) }),
      base('7106', 'Zeta', { memberships: r(S.high) }),
      base('7107', 'Eta', { memberships: r(S.untitled) }),
      base('7108', 'Theta', { memberships: r(S.sinNombre) }),
      base('7109', 'Iota', { memberships: r(S.dueWeek), assignee: { gid: '9003', name: 'Pia Picked', email: 'pia@elsewhere.test' } }),
      base('7110', 'Kappa', { memberships: r(S.enProgreso), assignee: { gid: '9001', name: 'Max Member', email: 'member@example.com' } }),
      base('7111', 'Lambda', { memberships: r(S.onHold), assignee: { gid: '9004', name: 'Nora Nobody', email: 'nora@elsewhere.test' } }),
      // Before its parent on the page: the subtask also in the project waits for its parent.
      muChildRow,
      base('7112', 'Mu', { memberships: r(S.phase1b), completed: true, completed_at: '2026-05-03T10:00:00.000Z', num_subtasks: 2 }),
      base('7115', 'Rich', {
        memberships: r(S.doing), html_notes: richHtml, resource_subtype: 'approval', approval_status: 'changes_requested',
        due_on: '2026-06-01', due_at: '2026-06-01T14:30:00.000Z', start_on: '2026-05-20',
        custom_type: { gid: 'ct', name: 'Bug' }, custom_type_status_option: { gid: 'cto', name: 'Triaged' },
        custom_fields: [{ gid: 'cf1', name: 'Status', display_value: 'On track' }, { gid: 'cf2', name: 'Priority level', display_value: 'P1' }, { gid: 'cf3', name: 'Empty', display_value: null }, { gid: 'cf4', name: 'Department', display_value: 'Ops' }],
      }),
      base('7116', 'Broken html', { memberships: r(S.doing), notes: 'a < b, said plainly', html_notes: '<body>a < b <a href="x"</body>' }),
      // In both projects, Platform first: it lives in Platform.
      base('7120', 'Moved', { memberships: [at(P2, 'Platform', S.build), at(P1, 'Roadmap', S.phase1)] }),
    ],
    [P2]: [
      base('7120', 'Moved', { memberships: [at(P2, 'Platform', S.build), at(P1, 'Roadmap', S.phase1)] }),
      base('7201', 'Platform task', { memberships: [at(P2, 'Platform', S.build)] }),
    ],
  };
  data.subtasks = { '7112': [base('7301', 'Mu subtask', { parent: { gid: '7112', name: 'Mu' } }), muChildRow] };
  data.stories = {
    '7115': [{ gid: '7401', type: 'comment', resource_subtype: 'comment_added', text: 'Plain fallback', html_text: '<body>Done, see <a href="https://example.com/pr/1">the PR</a> <a data-asana-type="user" data-asana-gid="9003">@Pia Picked</a></body>', created_at: '2026-05-04T10:00:00.000Z', created_by: { gid: '9003', name: 'Pia Picked' } }],
  };
  // An Asana-held file whose download fails the first time.
  data.attachments = { '7115': [{ gid: '7501', name: 'late.pdf', host: 'asana', download_url: '/files/late.pdf', view_url: null, permanent_url: 'https://app.asana.com/app/asana/-/get_asset?asset_id=7501', size: 10, created_at: '2026-05-04T12:00:00.000Z' },
    // One that fails the first time and is over the size cap the next.
    { gid: '7502', name: 'huge.bin', host: 'asana', download_url: '/files/huge.bin', view_url: null, permanent_url: 'https://app.asana.com/app/asana/-/get_asset?asset_id=7502', size: 10, created_at: '2026-05-04T12:00:00.000Z' }] };
  const stub = await startAsanaStub(data);
  process.env.ASANA_API_URL = stub.url;
  try {
    await service.saveAsanaToken(db, 'stub-token', members.owner);
    // Picks: Pia (no email match) is Max Member here; Max (matched by email) is picked as Zed; Nora is Nobody.
    const zed = (await q<{ id: string }>("SELECT id FROM pm.team_members WHERE email = 'zed@elsewhere.test'"))[0].id;
    await q("INSERT INTO pm.team_members (name, email, role) VALUES ('Nora Here', 'nora@elsewhere.test', 'member')");
    await q(`INSERT INTO pm.import_people (source, external_id, name, email, member_id, set_by) VALUES
      ('asana', '9003', 'Pia Picked', 'pia@elsewhere.test', $1, $3), ('asana', '9001', 'Max Member', 'member@example.com', $2, $3), ('asana', '9004', 'Nora Nobody', 'nora@elsewhere.test', NULL, $3)`,
      [members.member, zed, members.owner]);
    await q(`INSERT INTO pm.webhook_endpoints (name, url, secret, events) VALUES ('Sections', 'https://hooks.example.com/i', 'whsec_test', $1)`,
      [['initiative.created', 'initiative.updated', 'initiative.deleted']]);

    // Run A: Platform alone (Moved lives there).
    const runA = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [P2] });
    await drain(db, service, runA.id);
    // Run B: Roadmap first, then Platform; a new task in both is made in Platform, its home.
    const sharedRow = () => base('7121', 'Shared later', { memberships: [at(P2, 'Platform', S.build), at(P1, 'Roadmap', S.phase2)] });
    data.tasks[P1].push(sharedRow());
    data.tasks[P2].push(sharedRow());
    const runB = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [P1, P2],
      section_mappings: [S.review, S.high, S.done, { ...S.enProgreso, name: 'Stale name' }].map(s => ({ project_id: P1, section_id: s.gid, name: s.name })),
    });
    await drain(db, service, runB.id);
    const viewA = await service.importResults(db, runA.id);
    const viewB = await service.importResults(db, runB.id);
    check('finish: both runs finish with no failures', viewA.status === 'finished' && viewB.status === 'finished' && viewB.failure_count === 0, viewB);

    const projectId = async (gid: string) => (await q<{ entity_id: string }>("SELECT entity_id FROM pm.import_sources WHERE external_id = $1 AND entity_type = 'project'", [gid]))[0]?.entity_id;
    const roadmap = await projectId(P1);
    const platform = await projectId(P2);
    type Ini = { id: string; name: string; status: string; sort_order: number; owner_member_id: string | null; start_date: string | null; health: string | null; deleted_at: string | null };
    const inis = async (project: string) => q<Ini>('SELECT id, name, status, sort_order, owner_member_id, start_date, health, deleted_at FROM pm.initiatives WHERE project_id = $1 ORDER BY sort_order, created_at', [project]);
    const iniOf = async (sectionGid: string) => (await q<{ entity_id: string }>("SELECT entity_id FROM pm.import_sources WHERE external_id = $1 AND entity_type = 'initiative'", [sectionGid]))[0]?.entity_id ?? null;
    const roadmapInis = await inis(roadmap);
    check('initiatives: every named section in order, including duplicate names and status, priority or date words',
      JSON.stringify(roadmapInis.map((i) => [i.name, i.sort_order])) === JSON.stringify(data.sections[P1].map((s, i) => [s.name, i]))
      && roadmapInis.every((i) => !i.owner_member_id && !i.start_date && !i.health), roadmapInis);
    const statusOf = async (gid: string) => (await q<{ status: string }>('SELECT status FROM pm.initiatives WHERE id = $1', [await iniOf(gid)]))[0]?.status;
    // Phase 2's open "Mu child" is a subtask here (it follows Mu), so only Alpha, completed, counts.
    check('initiatives: done when it has tasks and Asana completed them all; open tasks or none at all is active; a subtask here does not count',
      await statusOf('80') === 'done' && await statusOf('72') === 'active' && await statusOf('71') === 'done' && await statusOf('81') === 'active',
      { phase1b: await statusOf('80'), phase1: await statusOf('72'), phase2: await statusOf('71'), empty: await statusOf('81') });

    type T = { id: string; title: string; status: string; priority: string; project_id: string; parent_task_id: string | null; initiative_id: string | null; description: string; completed_at: string | null; tags: string[] };
    const task = async (gid: string) => (await q<T>("SELECT t.id, t.title, t.status, t.priority, t.project_id, t.parent_task_id, t.initiative_id, t.description, t.completed_at, t.tags FROM pm.tasks t JOIN pm.import_sources s ON s.entity_id = t.id AND s.entity_type = 'task' WHERE s.external_id = $1", [gid]))[0];
    const [alpha, gamma, delta, epsilon, zeta, eta, theta, iota, kappa, lambda, mu, muSub, muChild, rich, broken, moved, platformTask, shared] = await Promise.all(
      ['7101', '7103', '7104', '7105', '7106', '7107', '7108', '7109', '7110', '7111', '7112', '7301', '7114', '7115', '7116', '7120', '7201', '7121'].map(task));
    check('tasks: a section\'s tasks join its initiative, and section names are no tags', alpha?.initiative_id === await iniOf('71') && gamma?.initiative_id === await iniOf('72')
      && mu?.initiative_id === await iniOf('80') && [alpha, gamma, mu, epsilon].every((x) => x?.tags.length === 0), { alpha, gamma, mu });
    check('tasks: headings stay as sections, incomplete work stays open, and only selected unchanged headings also set status or priority',
      delta?.status === 'todo' && !delta.completed_at && delta.initiative_id === await iniOf('76')
      && epsilon?.status === 'in_review' && epsilon.initiative_id === await iniOf('77')
      && zeta?.priority === 'high' && zeta.initiative_id === await iniOf('78') && kappa?.status === 'todo' && lambda?.status === 'todo', { delta, epsilon, zeta, kappa, lambda });
    check('tasks: untitled and date bucket headings stay attached', [eta, theta, iota].every((x) => x?.status === 'todo' && !!x.initiative_id), { eta, theta, iota });
    check('subtasks: follow their parent\'s initiative; one also in the project is a subtask, never a top-level copy', muSub?.parent_task_id === mu?.id && muSub?.initiative_id === mu?.initiative_id
      && muChild?.parent_task_id === mu?.id && (await q("SELECT 1 FROM pm.tasks WHERE title = 'Mu child in the project'")).length === 1, { muSub, muChild });
    check('home project: a task in several chosen projects is made once, in the first of its projects chosen, whatever order they run in, with that project\'s initiative',
      shared?.project_id === platform && shared.initiative_id === await iniOf('91') && (await q("SELECT 1 FROM pm.tasks WHERE title = 'Shared later'")).length === 1
      && shared.description.includes('Also in: Roadmap'), shared);
    check('R1: a task already here in another project stays there, with that project\'s section and initiative, and nothing fails',
      moved?.project_id === platform && moved.initiative_id === await iniOf('91') && (await q("SELECT 1 FROM pm.tasks WHERE title = 'Moved'")).length === 1 && platformTask?.initiative_id === await iniOf('91'), moved);
    const wantRich = [
      'Read [the spec](https://docs.example.com/spec)',
      '- first',
      '- second',
      'Ask @Zed Outsider',
      '',
      'From Asana: [Open in Asana](https://app.asana.com/0/0/7115)',
      'Start date: 2026-05-20',
      'Due at: 14:30 (UTC)',
      'Approval: changes requested',
      'Type: Bug (Triaged)',
      'Status: On track',
      'Department: Ops',
    ].join('\n');
    check('description: formatting kept, then the details block in order (the priority field leaves it and sets the priority)', rich?.description === wantRich && rich.priority === 'high', { got: rich?.description, want: wantRich });
    check('description: html that does not parse falls back to Asana\'s plain text', broken?.description.startsWith('a < b, said plainly\n\nFrom Asana:') === true, broken?.description);
    const roadmapRow = (await q<{ description: string }>('SELECT description FROM pm.projects WHERE id = $1', [roadmap]))[0];
    check('project: its notes keep their formatting too', roadmapRow?.description.startsWith('The roadmap: [plan](https://example.com/plan)') === true, roadmapRow);
    const comment = (await q<{ user_id: string; text: string }>('SELECT user_id, text FROM pm.task_comments WHERE task_id = $1', [rich?.id]))[0];
    check('comments: html kept as text, the picked author writes it, a mention names the member', comment?.user_id === members.member && comment.text === 'Done, see [the PR](https://example.com/pr/1) @Max Member', comment);
    const assignee = async (id?: string) => (await q<{ member_id: string }>('SELECT member_id FROM pm.task_assignees WHERE task_id = $1', [id])).map((x) => x.member_id);
    check('people: a pick beats email; Nobody matches nobody (email aside), and is not reported unmatched', JSON.stringify(await assignee(iota?.id)) === JSON.stringify([members.member])
      && JSON.stringify(await assignee(kappa?.id)) === JSON.stringify([zed]) && (await assignee(lambda?.id)).length === 0
      && !viewB.unmatched.some((p) => p.id === '9004'), { iota: await assignee(iota?.id), kappa: await assignee(kappa?.id), lambda: await assignee(lambda?.id), unmatched: viewB.unmatched });
    const platformMembers = (await q<{ member_id: string }>('SELECT member_id FROM pm.project_members WHERE project_id = $1', [platform])).map((x) => x.member_id).sort();
    check('project members: Asana members who match (pick or email) join; Nobody does not', JSON.stringify(platformMembers) === JSON.stringify([members.owner, members.member, zed].sort()), platformMembers);
    const loud = await q("SELECT 1 FROM pm.activities WHERE entity_type = 'initiative'");
    const hooks = await q("SELECT 1 FROM pm.webhook_events WHERE event_type LIKE 'initiative.%'");
    check('quiet: making initiatives writes no activity lines or webhook events', loud.length === 0 && hooks.length === 0, { loud: loud.length, hooks: hooks.length });
    check('counts: initiatives counted as added', viewB.counts.added.initiative === data.sections[P1].length && viewA.counts.added.initiative === 1, { a: viewA.counts, b: viewB.counts });
    check('counts: a task already here and listed in two chosen projects counts once as already here', viewB.counts.present.task === 2, viewB.counts.present);
    check('people: an unmatched Asana project member is listed with the run\'s unmatched people', viewA.unmatched.some((p) => p.id === '9005'), viewA.unmatched);
    const lateFile = async () => (await q<{ id: string; kind: string; url: string | null; storage_path: string | null }>("SELECT f.id, f.kind, f.url, f.storage_path FROM pm.task_files f JOIN pm.import_sources s ON s.entity_id = f.id WHERE s.external_id = '7501'"))[0];
    const lateBefore = await lateFile();
    check('files: an Asana file that failed to download is a link for now, marked to try again', lateBefore?.kind === 'link' && lateBefore.url?.includes('asset_id=7501') === true
      && (await q("SELECT 1 FROM pm.import_sources WHERE external_id = '7501' AND snapshot ->> 'retry_download' = 'true'")).length === 1, lateBefore);
    data.files['late.pdf'] = Buffer.from('%PDF-1.4 late', 'binary');
    data.files['huge.bin'] = Buffer.alloc(50 * 1024 * 1024 + 1);

    // ── Re-runs ──────────────────────────────────────────────────────────
    // Asana renames and reorders sections, adds one, completes Gamma, edits notes; here
    // one initiative is renamed, one deleted, a description and an initiative changed.
    const phase1 = (await iniOf('72'))!;
    const empty = (await iniOf('81'))!;
    await q("UPDATE pm.initiatives SET name = 'Our phase' WHERE id = $1", [phase1]);
    await q('UPDATE pm.initiatives SET deleted_at = now() WHERE id = $1', [empty]);
    await q("UPDATE pm.tasks SET description = 'Ours' WHERE id = $1", [kappa?.id]);
    await q('UPDATE pm.tasks SET initiative_id = $2 WHERE id = $1', [alpha?.id, await iniOf('80')]);
    // Older rows: Theta had no snapshot at all, Eta's is from before initiatives.
    // Simulate legacy imports where placeholder headings left the section empty.
    await q("UPDATE pm.tasks SET initiative_id = NULL WHERE id IN ($1, $2)", [eta.id, theta.id]);
    await q("UPDATE pm.import_sources SET snapshot = snapshot - 'initiative_id' WHERE external_id = '7107'");
    await q("UPDATE pm.import_sources SET snapshot = NULL WHERE external_id = '7108'");
    const sections1 = data.sections[P1];
    sections1.splice(0, 2, { gid: '72', name: 'Phase 1 renamed' }, { gid: '71', name: 'Phase two' });
    sections1.push({ gid: '84', name: 'Phase 3' });
    const t = (gid: string) => data.tasks[P1].find((x) => x.gid === gid)!;
    for (const done of [t('7103'), t('7120'), data.tasks[P2].find((x) => x.gid === '7120')!]) Object.assign(done, { completed: true, completed_at: '2026-05-05T10:00:00.000Z' });
    Object.assign(t('7105'), { notes: 'Epsilon notes, edited in Asana' });
    Object.assign(t('7110'), { notes: 'Kappa notes, edited in Asana' });
    Object.assign(t('7107'), { memberships: r(S.phase2) });
    Object.assign(t('7108'), { memberships: r(S.phase2) });
    data.tasks[P1].push(base('7130', 'In the new phase', { memberships: r({ gid: '84', name: 'Phase 3' }) }), base('7131', 'In the deleted phase', { memberships: r(S.empty) }));
    data.projectMembers![P1] = ['9001'];
    const runC = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [P1, P2] });
    await drain(db, service, runC.id);
    const viewC = await service.importResults(db, runC.id);
    const after = await inis(roadmap);
    const byId = (id: string | null) => after.find((i) => i.id === id);
    check('re-run: an initiative follows Asana\'s name and order unless renamed here; status follows too; a new section adds one',
      byId(await iniOf('71'))?.name === 'Phase two' && byId(await iniOf('71'))?.sort_order === 1 && byId(phase1)?.name === 'Our phase' && byId(phase1)?.sort_order === 0
      && byId(phase1)?.status === 'done' && byId(await iniOf('84'))?.name === 'Phase 3' && viewC.counts.added.initiative === 1
      && viewC.counts.deleted.initiative === 1 && viewC.counts.present.initiative === 11 && viewC.counts.updated.initiative === 2, { after, counts: viewC.counts });
    const newPhase = await task('7130');
    const inDeleted = await task('7131');
    check('re-run: an initiative deleted here stays deleted, and its new tasks get none; a new section\'s task joins its new initiative',
      !!byId(empty)?.deleted_at && (await q("SELECT 1 FROM pm.initiatives WHERE name = 'Empty phase' AND deleted_at IS NULL")).length === 0
      && !!inDeleted && !inDeleted.initiative_id && newPhase?.initiative_id === await iniOf('84'), { inDeleted, newPhase });
    check('re-run: a description nobody changed here takes Asana\'s; one changed here keeps the change', (await task('7105'))?.description.startsWith('Epsilon notes, edited in Asana\n\n') === true
      && (await task('7110'))?.description === 'Ours', { epsilon: (await task('7105'))?.description, kappa: (await task('7110'))?.description });
    check('re-run: an initiative changed here keeps the change', (await task('7101'))?.initiative_id === await iniOf('80'));
    check('R2: an older row with an empty initiative gets it filled (with or without a snapshot)', (await task('7107'))?.initiative_id === await iniOf('71') && (await task('7108'))?.initiative_id === await iniOf('71'),
      { eta: await task('7107'), theta: await task('7108') });
    const roadmapMembers = (await q<{ member_id: string }>('SELECT member_id FROM pm.project_members WHERE project_id = $1', [roadmap])).map((x) => x.member_id);
    check('project members: a project already here gains its Asana members who match; nobody is removed', roadmapMembers.includes(zed) && roadmapMembers.includes(members.owner), roadmapMembers);
    check('re-run: no failures', viewC.failure_count === 0, viewC.failures);
    const lateAfter = await lateFile();
    check('files: a re-run downloads a file that failed before; its link becomes the file, counted as updated', lateAfter?.id === lateBefore?.id && lateAfter?.kind === 'upload'
      && !!lateAfter.storage_path && !lateAfter.url && viewC.counts.updated.file === 1, { lateAfter, counts: viewC.counts });
    const hugeFile = (await q<{ kind: string; url: string | null }>("SELECT f.kind, f.url FROM pm.task_files f JOIN pm.import_sources s ON s.entity_id = f.id WHERE s.external_id = '7502'"))[0];
    check('files: a retried download over the size cap stays a plain link and is not tried again', hugeFile?.kind === 'link' && hugeFile.url?.includes('asset_id=7502') === true
      && (await q("SELECT 1 FROM pm.import_sources WHERE external_id = '7502' AND snapshot ->> 'retry_download' = 'true'")).length === 0, hugeFile);
    // Emptied here: it stays empty on later runs.
    await q('UPDATE pm.tasks SET initiative_id = NULL WHERE id = $1', [alpha?.id]);
    const runD = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [P1] });
    await drain(db, service, runD.id);
    check('re-run: an initiative emptied here stays empty', (await task('7101'))?.initiative_id === null, await task('7101'));

    // ProjectSection status counts only tasks placed in its project: a task in the section that lives in another project says nothing.
    data.sections[P1].push({ gid: '85', name: 'Phase 4' }, { gid: '86', name: 'Phase 5' });
    const elsewhere = (gid: string, name: string, section: { gid: string; name: string }, completed: boolean) => base(gid, name, {
      memberships: [at(P2, 'Platform', S.build), at(P1, 'Roadmap', section)], completed, completed_at: completed ? '2026-05-06T10:00:00.000Z' : null,
    });
    for (const list of [data.tasks[P1], data.tasks[P2]]) list.push(elsewhere('7140', 'Done elsewhere', { gid: '85', name: 'Phase 4' }, true), elsewhere('7141', 'Open elsewhere', { gid: '86', name: 'Phase 5' }, false));
    data.tasks[P1].push(base('7142', 'Done here', { memberships: r({ gid: '86', name: 'Phase 5' }), completed: true, completed_at: '2026-05-06T10:00:00.000Z' }));
    const runE = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [P1, P2] });
    await drain(db, service, runE.id);
    check('initiatives: status counts only tasks placed in the project (none placed: active, never done; open ones elsewhere do not hold it open)',
      await statusOf('85') === 'active' && await statusOf('86') === 'done' && (await task('7140'))?.project_id === platform,
      { phase4: await statusOf('85'), phase5: await statusOf('86') });

    // A task with no placement still takes its status from the Asana project being read.
    const doingB = { gid: '92', name: 'In progress' };
    data.sections[P2].push(doingB);
    data.tasks[P1].push(base('7150', 'Moving on', { memberships: r(S.doing) }), base('7151', 'Later a subtask', { memberships: r(S.doing) }));
    const runF = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [P1],
      section_mappings: [[P1, S.doing.gid]].map(([project_id, section_id]) => ({ project_id, section_id, name: 'In progress' })),
    });
    await drain(db, service, runF.id);
    const firstStatus = [(await task('7150'))?.status, (await task('7151'))?.status];
    // In Asana: Moving on leaves Roadmap for Platform's In progress; Later a subtask goes under Gamma (still in Roadmap's In progress).
    data.tasks[P1] = data.tasks[P1].filter((x) => x.gid !== '7150');
    data.tasks[P2].push(base('7150', 'Moving on', { memberships: [at(P2, 'Platform', doingB)] }));
    const subRow = base('7151', 'Later a subtask', { memberships: r(S.doing), parent: { gid: '7103', name: 'Gamma' } });
    data.tasks[P1] = data.tasks[P1].map((x) => (x.gid === '7151' ? subRow : x.gid === '7103' ? { ...x, num_subtasks: 1 } : x));
    data.subtasks['7103'] = [subRow];
    const runG = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [P1, P2],
      section_mappings: [[P1, S.doing.gid], [P2, doingB.gid]].map(([project_id, section_id]) => ({ project_id, section_id, name: 'In progress' })),
    });
    await drain(db, service, runG.id);
    const movingOn = await task('7150');
    const laterSub = await task('7151');
    check('re-run: a task moved to another Asana project keeps the status of the section it sits in there',
      JSON.stringify(firstStatus) === JSON.stringify(['in_progress', 'in_progress']) && movingOn?.status === 'in_progress' && movingOn.project_id === roadmap, { firstStatus, movingOn });
    check('re-run: a task imported at the top that is now a subtask keeps its section\'s status', laterSub?.status === 'in_progress', laterSub);

    // Recreate a pre-upgrade run using the real writer, including its snapshots.
    const oldProject = '8200';
    const ordinary = sec('8201', 'Delivery');
    const headings = [sec('8202', 'In progress'), sec('8203', 'Done'), sec('8204', 'High priority'), ordinary];
    data.projects.push({ gid: oldProject, name: 'Legacy' });
    data.sections[oldProject] = headings;
    data.tasks[oldProject] = headings.map((section, i) => base(String(8300 + i), section.name, {
      memberships: [at(oldProject, 'Legacy', section)],
    }));
    const legacy = await service.startAsanaImport(db, members.owner, { workspace_id: '1001', project_ids: [oldProject] });
    await q("UPDATE pm.import_jobs SET selection = $1::jsonb WHERE id = $2", [JSON.stringify([{ id: oldProject, name: 'Legacy' }]), legacy.id]);
    const writeLegacy = async (kind: string, payload: object[]) => {
      await q('SELECT pm.import_apply($1, $2, $3::jsonb)', [legacy.id, kind, JSON.stringify(payload)]);
    };
    await writeLegacy('project', [{ external_id: oldProject, name: 'Legacy' }]);
    await writeLegacy('initiative', [{ external_id: ordinary.gid, project_external_id: oldProject, name: ordinary.name, sort_order: 0 }]);
    await writeLegacy('task', data.tasks[oldProject].map((t, i) => ({
      external_id: t.gid, title: t.name, project_external_id: oldProject,
      status: ['in_progress', 'done', 'todo', 'todo'][i], priority: i === 2 ? 'high' : 'medium',
      initiative_external_id: i === 3 ? ordinary.gid : null,
    })));
    await q("UPDATE pm.import_jobs SET status = 'finished', finished_at = now() WHERE id = $1", [legacy.id]);
    const rerun = async (map = false) => {
      const job = await service.startAsanaImport(db, members.owner, {
        workspace_id: '1001', project_ids: [oldProject],
        section_mappings: map ? [{ project_id: oldProject, section_id: headings[0].gid, name: headings[0].name }] : [],
      });
      await drain(db, service, job.id);
    };
    const stamp = (await task('8301')).completed_at;
    await rerun();
    const oldRows = await Promise.all(['8300', '8301', '8302', '8303'].map(task));
    check('legacy: a repeat keeps previously mapped open status, inferred Done time and priority',
      oldRows[0].status === 'in_progress' && oldRows[1].status === 'done' && !!stamp && !!oldRows[1].completed_at
      && new Date(oldRows[1].completed_at).getTime() === new Date(stamp).getTime()
      && oldRows[2].priority === 'high', { stamp, oldRows });
    const oldSections = await inis(await projectId(oldProject));
    check('legacy: a repeat never materializes previously skipped headings, shifts order or moves old tasks',
      oldSections.length === 1 && oldSections[0].sort_order === 0 && oldSections[0].name === 'Delivery'
      && oldRows.slice(0, 3).every(t => !t.initiative_id) && oldRows[3].initiative_id === oldSections[0].id, oldSections);
    headings[0].name = 'Review';
    Object.assign(data.tasks[oldProject][2], { completed: true, completed_at: '2026-12-01T10:00:00Z' });
    await rerun(true);
    check('legacy: an explicit new choice and a real completion still apply', (await task('8300')).status === 'in_review' && (await task('8302')).status === 'done');
    Object.assign(data.tasks[oldProject][2], { completed: false, completed_at: null });
    await rerun();
    check('legacy: explicit completion can reopen and a previous mapping survives a later repeat',
      (await task('8300')).status === 'in_review' && (await task('8302')).status === 'todo');
  } finally {
    await q("DELETE FROM pm.import_people WHERE source = 'asana'");
    await stub.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
