import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { presets, resolveExperience, type ExperienceWrite } from '@/lib/project-experience';
import type { AgentCaller } from '@/lib/api/agent-owners';

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db);
  try {
    const service = createClient(server.url, 'fake-service-key', { auth: { persistSession: false }, db: { schema: 'pm' } }) as unknown as SupabaseClient;
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
    const { readExperience, writeExperience } = await import('../src/lib/api/project-experience');
    const id = async (sql: string) => (await db.query<{ id: string }>(sql)).rows[0].id;
    const projectId = await id("INSERT INTO pm.projects(name,created_at) VALUES ('Older','2020-01-01') RETURNING id");
    const newer = await id("INSERT INTO pm.projects(name,created_at) VALUES ('New','2099-01-01') RETURNING id");
    const ownerId = await id("INSERT INTO pm.team_members(name,email,role) VALUES ('Owner','owner@fixture.example','owner') RETURNING id");
    const memberId = await id("INSERT INTO pm.team_members(name,email,role) VALUES ('Member','member@fixture.example','member') RETURNING id");
    const owner: AgentCaller = { memberId: ownerId, scopes: null, access: {
      member_id: ownerId, status: 'active', role: 'owner', app_permissions: ['*'], api_permissions: ['*'], project_ids: [],
    } };
    const member: AgentCaller = { memberId, scopes: null, access: {
      ...owner.access, member_id: memberId, role: 'member', app_permissions: ['projects.read'], project_ids: [projectId],
    } };
    const migration = readFileSync('supabase/migrations/20261214030435_project_experience.sql','utf8');
    await db.exec(migration);
    await db.exec(migration);
    // The newest version of the table and its save, safe to run twice.
    const latest = readFileSync('supabase/migrations/' + readdirSync('supabase/migrations').find(name => name.endsWith('_member_preferences.sql')), 'utf8');
    await db.exec('BEGIN;' + latest + 'COMMIT; BEGIN;' + latest + 'COMMIT;');
    assert.equal(await id("SELECT has_table_privilege('authenticated','pm.project_experience','SELECT')::text AS id"), 'false');
    // A workspace publication won between reading permission to pin and the personal write.
    const stale = await service.rpc('save_project_experience', {
      p_key: `personal:${projectId}:${memberId}`, p_project: projectId, p_member: memberId, p_revision: 0,
      p_workspace_revision: 99, p_document: { start: { layout: 'calendar' } },
    });
    assert.equal(stale.error, null);
    assert.equal(stale.data, false);
    const { patchProject } = await import('../src/lib/supabase/queries');
    const unknown = await Promise.allSettled([
      patchProject(service, randomUUID(), { start_date: '2026-12-05' }),
      readExperience(service, { ...owner, scopes: ['projects.read_all'] }, projectId),
      readExperience(service, { ...owner, scopes: ['projects.manage'] }, projectId),
    ]);
    assert.deepEqual(unknown.map(r => r.status === 'fulfilled' ? 200 : r.reason.statusCode), [404, 200, 200]);
    await assert.rejects(readExperience(service, { ...owner, scopes: ['settings.manage'] }, projectId), { statusCode: 403 });
    const first: ExperienceWrite = { scope: 'workspace', revision: 0, apply: 'all', defaults: presets.list };
    const personal: ExperienceWrite = { scope: 'personal', revision: 0, projectId, settings: { start: { layout: 'board' } } };
    const project: ExperienceWrite = { ...personal, scope: 'project' };
    await assert.rejects(writeExperience(service, member, first), { statusCode: 403 });
    await assert.rejects(writeExperience(service, member, project), { statusCode: 403 });
    await assert.rejects(readExperience(service, member, newer), { statusCode: 403 });
    await writeExperience(service, owner, first);
    await assert.rejects(writeExperience(service, owner, first), { statusCode: 409 });
    await writeExperience(service, owner, { ...first, apply: 'new', revision: 1, defaults: presets.calendar });
    const older = await readExperience(service, member, projectId);
    assert.equal(older.workspace.history.length, 1);
    assert.equal(resolveExperience(older, '2020-01-01').layout, 'list');
    assert.equal(resolveExperience(await readExperience(service, owner, newer), '2099-01-01').layout, 'calendar');
    const race = await Promise.allSettled([writeExperience(service, member, personal), writeExperience(service, member, personal)]);
    assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal(race.find(r => r.status === 'rejected')?.reason.statusCode, 409);
    assert.deepEqual((await readExperience(service, owner, projectId)).personal.settings, {});
    assert.deepEqual((await readExperience(service, member, projectId)).personal.settings, personal.settings);
    await writeExperience(service, owner, project);
    assert.deepEqual((await readExperience(service, owner)).overrides, [projectId]);
    await writeExperience(service, owner, { ...project, revision: 1, settings: {} });
    assert.deepEqual((await readExperience(service, owner)).overrides, []);
    await writeExperience(service, owner, { ...first, revision: 2, defaults: { ...presets.list, pins: false } });
    await assert.rejects(writeExperience(service, member, { ...personal, revision: 1, settings: { start: { layout: 'calendar' } } }), { statusCode: 403 });
    await writeExperience(service, member, { ...personal, revision: 1, settings: { ...personal.settings, views: [] } });
    await writeExperience(service, member, { ...personal, revision: 2, settings: {} });
    // Preferences for every project: private, under the same policy, and newer than what one project remembered.
    await writeExperience(service, owner, { ...first, revision: 3, defaults: presets.list });
    const prefer = (start: object | undefined, revision: number): ExperienceWrite => ({ scope: 'member', revision, settings: start ? { start } : {} } as ExperienceWrite);
    await writeExperience(service, member, { ...personal, revision: 3, settings: { start: { layout: 'calendar', group: 'status', landing: 'tasks' }, views: [] } });
    await writeExperience(service, owner, { ...personal, revision: 0 });
    const preferred = await writeExperience(service, member, prefer({ layout: 'board' }, 0));
    assert.equal(preferred.workspace.history.length, 1);
    assert.equal(preferred.overrides, undefined);
    const remembered = await readExperience(service, member, projectId);
    assert.deepEqual(remembered.personal, { revision: 5, settings: { start: { landing: 'tasks' }, views: [] } });
    assert.equal(resolveExperience(remembered, '2020-01-01').layout, 'board');
    assert.deepEqual((await readExperience(service, owner, projectId)).personal.settings, personal.settings);
    assert.deepEqual((await readExperience(service, owner)).member, { revision: 0, settings: {} });
    assert.deepEqual((await readExperience(service, owner)).overrides, []);
    await assert.rejects(writeExperience(service, member, prefer({ layout: 'list' }, 0)), { statusCode: 409 });
    await writeExperience(service, owner, { ...first, revision: 4, defaults: { ...presets.list, pins: false } });
    await assert.rejects(writeExperience(service, member, prefer({ layout: 'list' }, 1)), { statusCode: 403 });
    await writeExperience(service, member, prefer(undefined, 1));
    await db.exec('RESET ROLE; BEGIN;' + latest + 'COMMIT;');
    assert.equal((await readExperience(service, member)).member.revision, 2);
    const key = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await db.query("INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,created_by,scopes,permissions) VALUES ('Fixture','pk_live',$1,$2,$2,ARRAY['projects.read'],'scoped')", [createHash('sha256').update(key).digest('hex'), ownerId]);
    const route = await import('../src/app/api/v1/project-experience/route');
    const origin = 'https://fixture.example';
    const request = (body?: unknown) => new NextRequest(`${origin}/api/v1/project-experience?projectId=${projectId}`, {
      headers: { 'x-api-key': key, 'content-type': 'application/json' }, method: body ? 'PUT' : 'GET', body: body ? JSON.stringify(body) : undefined,
    });
    const ctx = { params: Promise.resolve({}) };
    assert.equal((await route.GET(request(), ctx)).status, 200);
    assert.equal((await route.PUT(request(project), ctx)).status, 403);
    assert.equal((await route.PUT(request({ ...personal, memberId }), ctx)).status, 422);
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { routeCaller, outcomeResult } = await import('../src/lib/mcp/server');
    const tool = PM_TOOLS.find(t => t.name === 'get_project_experience')!;
    const read = outcomeResult(await tool.run(tool.input.parse({ projectId }), routeCaller({ key, origin }), { memberId: ownerId }), tool.write);
    assert.ok(JSON.stringify(read).includes('"ready":true'));
    const setter = PM_TOOLS.find(t => t.name === 'set_project_experience')!;
    const change = { ...personal, revision: 1, settings: { views: [] } };
    const saved = outcomeResult(await setter.run(setter.input.parse({ change }), routeCaller({ key, origin }), { memberId: ownerId }), setter.write);
    assert.ok(JSON.stringify(saved).includes('"views":[]'));
    const { riskOf } = await import('../src/lib/api/write-risk');
    const path = `/api/v1/projects/${projectId}/schedule`;
    assert.equal(riskOf('POST', path, { action: 'preview' }).class, 1);
    assert.equal(riskOf('POST', path, { action: 'apply' }).class, 2);
    assert.equal(riskOf('POST', path, { action: 'undo' }).class, 2);
    const schedule = await import('../src/app/api/v1/projects/[id]/schedule/route');
    const task = await id(`INSERT INTO pm.tasks(project_id,title) VALUES ('${projectId}','Print') RETURNING id`);
    const scheduleKey = async (scope: string) => {
      const token = 'pk_live_' + randomUUID().replaceAll('-', '');
      await db.query("INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,created_by,scopes,permissions) VALUES ('Schedule','pk_live',$1,$2,$2,ARRAY[$3::text],'scoped')",
        [createHash('sha256').update(token).digest('hex'), ownerId, scope]);
      return token;
    };
    const reader = await scheduleKey('tasks.read');
    const writer = await scheduleKey('tasks.manage_all');
    const taskCtx = { params: Promise.resolve({ id: projectId }) };
    const scheduleRequest = (token: string, body?: unknown) => new NextRequest(`${origin}${path}?task_id=${task}`, {
      headers: { 'x-api-key': token, 'content-type': 'application/json' }, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    });
    const plan = { action: 'preview', change: { id: task, start_date: null, due_date: '2027-01-08' },
      original: { start_date: null, due_date: null }, reason: 'Printer deadline' };
    assert.equal((await schedule.GET(scheduleRequest(key), taskCtx)).status, 403);
    assert.equal((await schedule.POST(scheduleRequest(reader, plan), taskCtx)).status, 403);
    assert.equal((await schedule.POST(scheduleRequest(writer, { ...plan, project: newer }), taskCtx)).status, 422);
    const preview = await schedule.POST(scheduleRequest(writer, plan), taskCtx);
    assert.equal(preview.status, 200);
    const { data: proposed } = await preview.json();
    assert.equal(proposed.moves.length, 1);
    assert.equal((await schedule.GET(scheduleRequest(reader), taskCtx)).status, 200);
    const apply = { ...plan, action: 'apply', version: proposed.version };
    assert.equal((await schedule.POST(scheduleRequest(writer, { ...apply, reason: 'Another reason' }), taskCtx)).status, 409);
    const applied = await schedule.POST(scheduleRequest(writer, apply), taskCtx);
    assert.equal(applied.status, 200);
    const { data: { batch } } = await applied.json();
    const historyTool = PM_TOOLS.find(t => t.name === 'get_task_schedule_history')!;
    const history = outcomeResult(await historyTool.run(historyTool.input.parse({ project_id: projectId, task_id: task }), routeCaller({ key: reader, origin }), { memberId: ownerId }), historyTool.write);
    assert.ok(JSON.stringify(history).includes('Printer deadline'));
    const planTool = PM_TOOLS.find(t => t.name === 'plan_project_schedule')!;
    const undoArgs = planTool.input.parse({ project_id: projectId, plan: { action: 'undo', batch } });
    const undone = outcomeResult(await planTool.run(undoArgs, routeCaller({ key: writer, origin }), { memberId: ownerId }), planTool.write);
    assert.ok(JSON.stringify(undone).includes('"undone":true'));
    const { taskScheduleHistory } = await import('../src/lib/api/project-schedule');
    const page = { page: 1, limit: 1, offset: 0 };
    await assert.rejects(taskScheduleHistory(service, { ...member, access: { ...member.access, app_permissions: ['projects.read', 'tasks.read_assigned'] } }, projectId, task, page), { statusCode: 403 });
    await assert.rejects(taskScheduleHistory(service, { ...member, access: { ...member.access, app_permissions: ['projects.read', 'tasks.read'] } }, newer, task, page), { statusCode: 403 });
    const past = await taskScheduleHistory(service, owner, projectId, task, page);
    assert.equal(past.total, 2);
    assert.equal(past.entries.length, 1);
    await db.query("UPDATE pm.tasks SET project_id=$1 WHERE id=$2", [newer, task]);
    assert.equal((await schedule.GET(scheduleRequest(reader), taskCtx)).status, 404);
    assert.deepEqual((await taskScheduleHistory(service, owner, newer, task, page)).entries, []);
    await db.query("UPDATE pm.projects SET deleted_at=now() WHERE id=$1", [newer]);
    await assert.rejects(taskScheduleHistory(service, owner, newer, task, page), { statusCode: 404 });
    await db.query('UPDATE pm.projects SET deleted_at=NULL WHERE id=$1', [newer]);
    console.log('Schedule REST and MCP grants, preview, apply, history, undo and project changes passed');

    // Delivery metadata cannot add a person to a project or task.
    const delivery = { lead_id: memberId, project_brief: 'Launch', delivery_health: 'on_track' as const, health_note: 'Ready',
      schedule_calendar: { weekdays: [1, 3], holidays: [], policy: 'warn' as const } };
    const { createProjectFromSession } = await import('../src/lib/api/project-create');
    await assert.rejects(createProjectFromSession(service, owner.access, ownerId, { name: 'Invalid', ...delivery }), { status: 422 });
    await assert.rejects(patchProject(service, newer, delivery), { statusCode: 400 });
    await db.query('INSERT INTO pm.project_members(project_id, member_id) VALUES ($1,$2)', [newer, memberId]);
    assert.equal((await patchProject(service, newer, delivery)).lead_id, memberId);
    const updateProject = PM_TOOLS.find(t => t.name === 'update_project')!;
    assert.ok(updateProject.input.safeParse({ project_id: newer, ...delivery }).success);
    assert.ok(!updateProject.input.safeParse({ project_id: newer, schedule_calendar: { ...delivery.schedule_calendar, weekdays: [0, 0] } }).success);
    const taskId = await id(`INSERT INTO pm.tasks(project_id,title) VALUES ('${newer}','Review') RETURNING id`);
    await db.query('INSERT INTO pm.task_assignees(task_id,member_id) VALUES ($1,$2)', [taskId, ownerId]);
    const updateTask = PM_TOOLS.find(t => t.name === 'update_task')!;
    assert.ok(updateTask.input.safeParse({ task_id: taskId, reviewer_id: ownerId }).success);
    const taskRoute = await import('../src/app/api/v1/tasks/[id]/route');
    const editTask = async (all: boolean, body: Record<string, unknown>) => {
      const token = `pk_live_${randomUUID().replace(/-/g, '')}`;
      const scopes = ['projects.read', 'tasks.read', 'tasks.manage_assigned', ...(all ? ['tasks.manage_all'] : [])];
      await db.query("INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,created_by,scopes,permissions) VALUES ('Review','pk_live',$1,$2,$2,$3,'scoped')",
        [createHash('sha256').update(token).digest('hex'), ownerId, scopes]);
      return taskRoute.PATCH(new NextRequest(`${origin}/api/v1/tasks/${taskId}`, {
        method: 'PATCH', headers: { 'x-api-key': token, 'content-type': 'application/json' }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ id: taskId }) });
    };
    assert.equal((await editTask(false, { reviewer_id: ownerId })).status, 403);
    assert.equal((await editTask(true, { reviewer_id: memberId })).status, 400);
    assert.equal((await editTask(true, { reviewer_id: ownerId, start_date: '2026-12-05', buffer_days: 2, fixed_date: true, milestone: true, delay_note: 'Waiting' })).status, 200);
    const assigned = (await db.query('SELECT reviewer_id, buffer_days, fixed_date, milestone, delay_note, delayed_since IS NOT NULL AS late, (SELECT details FROM pm.task_delays WHERE task_id = tasks.id) AS why FROM pm.tasks WHERE id=$1', [taskId])).rows[0];
    assert.deepEqual(assigned, { reviewer_id: ownerId, buffer_days: 2, fixed_date: true, milestone: true, delay_note: null, late: true, why: 'Waiting' });
    assert.equal((await editTask(true, { due_date: '2026-12-01' })).status, 400);
    assert.equal((await editTask(true, { reviewer_id: ownerId, assignee_ids: [] })).status, 400);
    assert.equal((await editTask(true, { reviewer_id: null })).status, 200);
    const summaries = PM_TOOLS.find(t => t.name === 'search_tasks')!;
    const listed = outcomeResult(await summaries.run({ project_id: newer }, routeCaller({ key: reader, origin }), { memberId: ownerId }), summaries.write);
    assert.ok(JSON.stringify(listed).includes('2026-12-05') && JSON.stringify(listed).includes('reviewer_id'));
    console.log('Delivery and reviewer checks passed');
    await db.exec('RESET ROLE; ALTER TABLE pm.project_experience RENAME TO project_experience_pending');
    assert.equal((await readExperience(service, owner, projectId)).ready, false);
    await assert.rejects(writeExperience(service, owner, first), { code: 'MIGRATION_REQUIRED' });
    console.log('Project experience migration, scopes, defaults, privacy, concurrent writes and API checks passed');
  } finally {
    await server.close();
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
