import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';
import { DEFAULT_SWITCHES } from '../src/lib/assistant';
import { assistantRouteActions, disabledAssistantPlanItems } from '../src/lib/api/assistant-routes';

const id = '10000000-0000-4000-8000-000000000001';
let checks = 0;
function check(route: string, expected: string[] | null, body?: unknown) {
  const [method, path] = route.split(' ');
  const template = '/api/v1' + path;
  const concrete = template.replaceAll('{n}', '0').replace(/\{\w+\}/g, id);
  for (const url of new Set([template, concrete, template.replace(/\{(\w+)\}/g, '[$1]')])) {
    assert.deepEqual(assistantRouteActions(method, url, body), expected, `${method} ${url} ${JSON.stringify(body)}`);
    checks++;
  }
}

check('GET /projects', ['projects.read']);
check('GET /team-members', ['team.read']);
check('GET /team-members/{id}', ['team.read']);
check('POST /chat/messages/{id}/attachments/0/share', ['chat.attachments.read', 'files.read', 'files.upload', 'tasks.read'], { task_id: id });
check('POST /chat/messages/{id}/attachments/0/share', ['chat.attachments.read', 'files.read', 'files.upload', 'projects.read'], { project_id: id });
check('GET /tasks/{id}/files/{fileId}/content', ['tasks.read', 'files.read']);
check('GET /inbox/messages/{id}/attachments/{aid}/content', ['inbox.read', 'files.read']);
check('PATCH /inbox/messages/{id}/attachments/{aid}', ['inbox.read', 'inbox.triage', 'files.read']);
check('GET /team-members/{id}/profile', ['projects.read']);
check('GET /projects/{id}/initiatives', ['sections.read']);
check('POST /projects/{id}/initiatives/{initiativeId}/entries', ['entries.edit']);
check('PATCH /projects/{id}', ['projects.edit'], { name: 'Sample' });
for (const field of ['member_ids', 'budget_value', 'hourly_rate', 'repo_path', 'autonomous_enabled', 'auto_merge_enabled', 'time_tracking_enabled']) {
  check('PATCH /projects/{id}', null, { [field]: false });
}
check('POST /projects', ['projects.edit'], { name: 'Example', member_ids: [], client_time_billing: 'included' });
check('POST /projects', null, { member_ids: [id] });
check('POST /tasks', ['tasks.create'], { assignee_ids: [] });
check('POST /tasks', ['tasks.create', 'tasks.assign', 'subtasks.edit'], { assignee_ids: [id], parent_task_id: id });
check('PATCH /tasks/{id}', ['tasks.edit'], { title: 'Changed' });
check('PATCH /tasks/{id}', ['tasks.edit', 'tasks.assign'], { assignee_ids: [] });
check('PATCH /tasks/{id}', null, { project_id: id, lost_access: 'add_to_project' });
check('POST /tasks/{id}/subtasks', ['subtasks.edit', 'tasks.create']);
check('POST /tasks/{id}/delegate', ['tasks.assign', 'tasks.create', 'subtasks.edit']);
check('GET /tasks/{id}', ['tasks.read', 'comments.read', 'questions.read']);
check('POST /tasks/{id}/comments', ['comments.create']);
check('POST /tasks/{id}/files', ['files.upload'], { url: 'https://example.invalid' });
check('POST /tasks/{id}/files', ['files.upload', 'files.read', 'inbox.read'], { email_attachment_id: id });
check('POST /reminders', ['reminders.create', 'inbox.read'], { source_message_id: id });
check('POST /reminders', ['reminders.create'], { source_message_id: null });
check('PATCH /reminders/{id}', ['reminders.edit']);
check('POST /projects/{id}/time-entries', ['time.edit'], { start_time: '09:00', end_time: '10:00' });
check('POST /projects/{id}/time-entries', ['timers.manage'], { member_id: id });
check('POST /projects/{id}/time-entries/{entryId}/stop', ['timers.manage']);
check('PATCH /projects/{id}/time-entries/{entryId}', ['time.edit', 'timers.manage'], { end_time: null });
check('GET /context?scope_type=member', ['memory.read']);
check('GET /context/search?scope_types=member', ['memory.read']);
check('GET /context/search?scope_types=member%2Cproject', ['memory.read', 'project_context.read']);
check('POST /context', ['project_context.write'], { scope_type: 'initiative' });
check('POST /context', null, { scope_type: 'workspace' });
check('GET /inbox/queue', ['inbox.read', 'inbox.triage']);
for (const prefix of ['/inbox/messages', '/inbound-emails']) {
  check(`GET ${prefix}/{id}/`, ['inbox.read']);
  check(`POST ${prefix}/{id}/tasks`, ['tasks.create', 'inbox.read', 'inbox.triage'], { assignee_ids: [] });
  check(`POST ${prefix}/{id}/tasks`, ['tasks.create', 'inbox.read', 'inbox.triage'], {});
  check(`POST ${prefix}/{id}/tasks`, ['tasks.create', 'inbox.read', 'inbox.triage', 'tasks.assign'], { assignee_ids: [id] });
  check(`POST ${prefix}/{id}/triage`, ['inbox.read', 'inbox.triage', 'inbox.drafts'], { suggested_reply: 'Hi' });
  check(`GET ${prefix}/{id}/attachments/{aid}/url`, ['inbox.read', 'files.read']);
}
for (const prefix of ['/inbox', '/inbound-emails']) {
  check(`GET ${prefix}/reply-drafts`, ['inbox.read', 'inbox.drafts']);
  check(`PUT ${prefix}/reply-drafts/{id}`, ['inbox.read', 'inbox.drafts']);
  check(`GET ${prefix}/triage/unsummarized`, ['inbox.read']);
}
check('POST /inbox/messages/{id}/plan', ['inbox.read', 'inbox.triage', 'tasks.create'], { items: [{ type: 'create_task' }] });
check('POST /inbox/messages/{id}/plan', [
  'inbox.read', 'inbox.triage', 'tasks.create', 'tasks.assign', 'subtasks.edit', 'files.read', 'files.upload',
  'tasks.edit', 'comments.create', 'reminders.create', 'reminders.edit', 'project_context.write', 'leads.edit',
], { items: [
  { type: 'create_task', suggested_assignee_id: id, parent_item: 0, attachment_ids: [id] }, { type: 'attach_file' }, { type: 'update_task' },
  { type: 'comment' }, { type: 'add_reminder' }, { type: 'complete_reminder' }, { type: 'add_context' }, { type: 'create_lead' },
] });
for (const type of ['unknown', 'revert_item', 'propose_mapping']) {
  check('POST /inbox/messages/{id}/plan', null, { items: [{ type: 'comment' }, { type }] });
}
const switches = { ...DEFAULT_SWITCHES, sort_inbox: true, create_tasks: false, assign_tasks: true, remind_me: false };
const planPath = `/api/v1/inbox/messages/${id}/plan`;
const plan = { items: [{ type: 'create_task' }, { type: 'reply_owed' }, { type: 'add_reminder' }] };
assert.deepEqual(disabledAssistantPlanItems('POST', planPath, plan, switches), [
  { index: 0, reason: 'assistant_switch_off_create_tasks' },
  { index: 2, reason: 'assistant_switch_off_remind_me' },
]);
assert.deepEqual(disabledAssistantPlanItems('POST', planPath + '/?detail=1', {
  items: [{ type: 'create_task', suggested_assignee_id: id, parent_item: 0, attachment_ids: [id] }, { type: 'complete_reminder' }],
}, { ...switches, assign_tasks: false, edit_tasks: false, share_files: false }), [
  { index: 0, reason: 'assistant_switch_off_create_tasks' },
  { index: 0, reason: 'assistant_switch_off_assign_tasks' },
  { index: 0, reason: 'assistant_switch_off_edit_tasks' },
  { index: 0, reason: 'assistant_switch_off_share_files' },
  { index: 1, reason: 'assistant_switch_off_remind_me' },
]);
assert.deepEqual(disabledAssistantPlanItems('POST', planPath, plan, { ...switches, sort_inbox: false }), []);
assert.deepEqual(disabledAssistantPlanItems('POST', planPath, plan, { ...switches, create_tasks: true, remind_me: true }), []);
assert.deepEqual(disabledAssistantPlanItems('GET', planPath, plan, switches), []);
assert.deepEqual(disabledAssistantPlanItems('POST', '/api/v1/task-templates', plan, switches), []);
assert.deepEqual(disabledAssistantPlanItems('POST', planPath, { items: [{ type: 'unknown' }] }, switches), []);
checks += 7;
check('POST /task-templates', ['templates.edit', 'templates.read']);
check('PATCH /task-templates/{id}', ['templates.edit', 'templates.read']);
check('POST /task-templates/validate', ['templates.edit', 'templates.read']);
check('GET /tasks/{id}/emails', ['tasks.read', 'inbox.read']);
check('GET /tasks/{id}/messages', ['tasks.read', 'inbox.read']);
check('GET /chat/messages/{id}/attachments/{n}', ['chat.attachments.read']);
check('GET /chat/messages/{id}', []);
check('POST /chat/messages', [], { text: 'A private update' });
check('GET /inbound-emails/{id}/context', null);
check('POST /inbound-emails/{id}/plan', null);
check('POST /agents/health', null);
check('PATCH /projects/{id}/contacts/{contactId}', null, { is_primary_client: true });
check('POST /projects/{id}/contacts', ['contacts.edit'], { is_primary_client: false });
check('POST /assistant/messages/{id}/reply', []);
check('PUT /agents/me/assistant-support', []);
for (const root of ['inbox', 'inbound-emails']) {
  check('GET /' + root + '/signal', ['inbox.read']);
  assert.deepEqual(assistantRouteActions('GET', '/api/v1/' + root + '/signal?handled=me', undefined, ['inbox.drafts']), ['inbox.drafts']);
  assert.deepEqual(assistantRouteActions('GET', '/api/v1/' + root + '/reply-drafts', undefined, ['inbox.drafts']), ['inbox.drafts']);
}
check('GET /agents/me/status', []);
check('GET /events?types=chat.message', []);
check('GET /events?since=3.5&types=chat.message&wait=5&limit=10', []);
for (const query of ['', '?types=', '?types=chat.message,task.assigned', '?types=chat.message&types=agent_event.created',
  '?types=chat.message&agents=' + id, '?types=chat.message&agent_event_types=work.done', '?types=question.answered']) {
  check('GET /events' + query, null);
}
check('GET /projects/{id}/invoices/{invoiceId}/payments', ['invoices.read']);
check('POST /projects/{id}/invoice-drafts', ['invoices.draft']);
check('GET /billing/earned-work', ['reports.read', 'invoices.read']);
check('POST /billing/draft-notices/relayed', ['invoices.notices']);
check('POST /projects/{id}/communications', null, { action: 'preview', type: 'invoice' });
check('POST /projects/{id}/communications', null, { action: 'send', type: 'invoice' });
check('POST /projects/{id}/communications', null, { action: 'send', type: 'portal_welcome' });
check('POST /projects/{id}/portal/updates/{updateId}/attachments', null);
check('POST /projects/{id}/client-notifications', ['communications.send'], { type: 'project_summary' });
check('POST /projects/{id}/client-notifications', null, { type: 'portal_welcome' });
check('GET /projects/{id}/retainers', ['retainers.read', 'invoices.read']);
check('POST /projects/{id}/portal/updates', ['portal.publish']);
check('GET /projects/{id}/portal/updates', ['portal.read', 'files.read']);
check('POST /leads/{id}/convert', ['leads.convert', 'projects.edit', 'contacts.edit']);
check('POST /leads/{id}/proposals', ['proposals.edit'], { status: 'draft' });
check('PATCH /leads/{id}/proposals/{proposalId}', null, { status: 'accepted' });

for (const route of [
  'POST /projects/{id}/invoices', 'PATCH /projects/{id}/invoices/{invoiceId}', 'POST /projects/{id}/invoices/{invoiceId}/payments',
  'DELETE /projects/{id}/invoices/{invoiceId}/payments/{paymentId}', 'GET /projects/{id}/credentials/{credentialId}/reveal',
  'POST /projects/{id}/time-entries/review', 'PATCH /time/hour-approvals', 'POST /payroll/payouts', 'POST /api-keys',
  'GET /projects/{id}/portal', 'PUT /projects/{id}/portal', 'PATCH /projects/{id}/communications/{communicationId}',
  'POST /questions/{id}/answer', 'POST /task-suggestions/{id}/approve', 'POST /task-templates/drafts/{id}/approve',
  'POST /inbox/plan-items/{id}/accept', 'POST /inbox/meetings', 'GET /search', 'POST /context/clear',
  'DELETE /tasks/{id}', 'PUT /projects/{id}/agents/{agentId}', 'PUT /workspace/modules', 'GET /tasks/new-endpoint',
  'GET /projects/{id}/unexpected', 'POST /inbox/new-action', 'GET /unknown', 'PATCH /me/assistant',
]) check(route, null);

// Exercise the parsed body, effective actions and actual list projection.
// Both keys lack project_members.manage. Only the personal one has a
// separate ceiling on reading comments in GET /tasks.
async function workRoutes() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' });
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    const person = randomUUID(), assistant = randomUUID(), project = randomUUID(), task = randomUUID();
    const scopes = ['projects.read', 'projects.manage', 'tasks.read'];
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='agents'");
    await q("INSERT INTO pm.team_members(id,name,email,role) VALUES ($1,'Owner','owner@example.test','owner')", [person]);
    await q("INSERT INTO pm.team_members(id,name,email,role,delegate_of,autonomy) VALUES ($1,'Assistant','helper@example.test','agent',$2,'autonomous')", [assistant, person]);
    await q("INSERT INTO pm.projects(id,name) VALUES ($1,'Sample')", [project]);
    await q("INSERT INTO pm.tasks(id,project_id,title) VALUES ($1,$2,'Visible task')", [task, project]);
    await q("INSERT INTO pm.task_comments(task_id,user_id,text) VALUES ($1,$2,'Comment text')", [task, person]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [assistant, scopes]);
    const issue = async (member: string) => {
      const key = randomUUID();
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions)
        VALUES ($1,'Fixture','pk_live',$2,$3,$4,'scoped')`, [key, createHash('sha256').update(secret).digest('hex'), member, scopes]);
      return { key, secret };
    };
    const personal = await issue(assistant), human = await issue(person);
    await q('INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions) VALUES ($1,$2,$3,$4)',
      [personal.key, assistant, person, ['tasks.read', 'projects.read', 'projects.edit']]);
    await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches)
      VALUES ($1,$2,'{"read_work":true,"edit_work":true}')`, [assistant, person]);

    const tasks = await import('../src/app/api/v1/tasks/route');
    const projects = await import('../src/app/api/v1/projects/route');
    const list = async (secret: string) => {
      const response = await tasks.GET(new NextRequest('http://localhost/api/v1/tasks?project_id=' + project, {
        headers: { 'x-api-key': secret },
      }));
      const result = await response.json();
      assert.equal(response.status, 200, JSON.stringify(result.error));
      assert.equal(result.data[0]?.id, task);
      return result.data[0];
    };
    const create = async (secret: string, name: string, member_ids?: string[]) => {
      const response = await projects.POST(new NextRequest('http://localhost/api/v1/projects', {
        method: 'POST', headers: { 'x-api-key': secret, 'content-type': 'application/json' },
        body: JSON.stringify({ name, member_ids }),
      }));
      return response.status;
    };
    const limited = await list(personal.secret);
    const normal = await list(human.secret);
    await q("UPDATE pm.assistant_key_support SET actions=array_append(actions,'comments.read') WHERE api_key_id=$1", [personal.key]);
    const full = await list(personal.secret);
    const created = await create(personal.secret, 'No members');
    const assigned = await create(personal.secret, 'With members', [person]);
    const unchanged = await create(human.secret, 'Other key');
    assert.deepEqual({
      hidden: !Object.hasOwn(limited, 'comments'), normal: normal.comments?.[0]?.text, full: full.comments?.[0]?.text,
      created, assigned, unchanged,
    }, { hidden: true, normal: 'Comment text', full: 'Comment text', created: 201, assigned: 403, unchanged: 403 });
    assert.deepEqual(await q(`SELECT p.name, count(m.member_id)::int AS members FROM pm.projects p
      LEFT JOIN pm.project_members m ON m.project_id=p.id WHERE p.name IN ('No members','With members','Other key') GROUP BY p.id`),
    [{ name: 'No members', members: 0 }]);
    // Reuse the same database, with a new person and key for the mail fixture.
    const owner = randomUUID();
    await q("INSERT INTO pm.team_members(id,name,email,role) VALUES ($1,'Second','second@example.test','owner')", [owner]);
    const { checkAssistantMail } = await import('./assistant-mail-fixture');
    await checkAssistantMail(db, owner, project);
  } finally {
    // Let the local handler's post-response audit writes drain before closing.
    await new Promise(resolve => setTimeout(resolve, 150));
    await server.close();
    await db.close();
  }
}

workRoutes().then(() => console.log(`Assistant route policy passed ${checks} checks and work route fixtures.`)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
