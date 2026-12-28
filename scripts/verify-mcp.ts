/**
 * PM MCP server end to end. The real /api/mcp route resolves real keys
 * (resolveApiKey with the real supabase-js client, against a pglite database
 * holding the access tables behind the PostgREST stand-in), in both protocol
 * eras and as Hermes's raw legacy posts. notify_owner runs the real v1
 * notifications route through withApi, so the audit row's via = mcp is
 * checked for real. Every other tool runs against a stand-in for its route
 * handler that records exactly what the tool sent, which is what the MCP
 * layer owns: argument checks, path/query/body mapping, fields filled from
 * the key, result mapping and size caps. The real routes stay covered by
 * the drift check (every tool's routes resolve to an exported handler).
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-mcp.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { emptyDatabase } from './lib/pglite';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startFakePostgrest } from './fake-postgrest';
import { toolDefinition, type PmTool } from '../src/lib/mcp/core';
import { GUIDE_TOOL, PM_TOOLS } from '../src/lib/mcp/tools';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 700)}`);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- payloads are checked field by field
type Payload = Record<string, any>;
type ToolResult = { isError?: boolean; structuredContent?: Payload; content?: { type: string; text?: string }[] };

const OWNER = randomUUID();
const AGENT = randomUUID();
const ADMIN = randomUUID();
const PROJECT = randomUUID();
const TASK = randomUUID();
const hash = (key: string) => createHash('sha256').update(key).digest('hex');

async function seed(db: PGlite) {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA pm; SET search_path TO pm, public;
    GRANT USAGE ON SCHEMA pm TO service_role;
    CREATE TABLE pm.team_members (id uuid PRIMARY KEY, name text NOT NULL, role text NOT NULL, status text NOT NULL DEFAULT 'active',
      agent_profile text NOT NULL DEFAULT 'generic');
    CREATE TABLE pm.api_keys (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), key_hash text NOT NULL, permissions text NOT NULL DEFAULT 'scoped',
      team_member_id uuid, scopes text[] NOT NULL DEFAULT '{}', expires_at timestamptz, disabled_at timestamptz, revoked_at timestamptz,
      last_used_at timestamptz);
    CREATE TABLE pm.business_settings (id serial PRIMARY KEY, api_enabled boolean NOT NULL DEFAULT true);
    CREATE TABLE pm.role_permissions (role text, permission_key text, access_channel text);
    CREATE TABLE pm.team_member_permissions (member_id uuid, permission_key text, access_channel text, effect text);
    CREATE TABLE pm.project_members (member_id uuid, project_id uuid);
    CREATE TABLE pm.notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, title text, message text, link text,
      entity_type text, entity_id text);
    CREATE TABLE pm.api_audit_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), method text, endpoint text, entity_type text,
      entity_id uuid, api_key_id uuid, team_member_id uuid, request_body jsonb, before_snapshot jsonb, after_snapshot jsonb,
      status_code integer, error text, via text NOT NULL DEFAULT 'rest');
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer) RETURNS jsonb
      LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1, 'reset_at', now() + make_interval(secs => p_window_seconds)) $$;
    CREATE FUNCTION pm.upsert_notification(p_user_id uuid, p_title text, p_message text, p_link text, p_entity_type text, p_entity_id text)
      RETURNS void LANGUAGE sql AS $$ INSERT INTO pm.notifications(user_id, title, message, link, entity_type, entity_id)
      VALUES (p_user_id, p_title, p_message, p_link, p_entity_type, p_entity_id) $$;
    GRANT ALL ON ALL TABLES IN SCHEMA pm TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA pm TO service_role;
    INSERT INTO pm.business_settings DEFAULT VALUES;
  `);
  await db.query(
    "INSERT INTO team_members(id,name,role,agent_profile) VALUES ($1,'Owner','owner','generic'),($2,'Builder','agent','builder'),($3,'Ada','admin','generic')",
    [OWNER, AGENT, ADMIN],
  );
  const agentPermissions = ['tasks.read', 'tasks.manage_assigned', 'notifications.send', 'agent_activity.write', 'time.manage_own', 'projects.read', 'suggestions.create'];
  for (const key of agentPermissions)
    await db.query("INSERT INTO role_permissions VALUES ('agent',$1,'api')", [key]);
  for (const key of ['tasks.read', 'projects.read', 'agent_activity.write', 'suggestions.create', 'team.read'])
    await db.query("INSERT INTO role_permissions VALUES ('admin',$1,'api')", [key]);
  await db.query('INSERT INTO project_members VALUES ($1,$2),($3,$2)', [AGENT, PROJECT, ADMIN]);
}

const MEMBER_ID_TARGETS = ['list_time_entries', 'list_api_keys', 'list_webhook_endpoints', 'create_webhook_endpoint', 'update_webhook_endpoint',
  // Who leaves a group, whose accounts to read, and who alone may confirm a link.
  'remove_group_member', 'set_group_member_role', 'get_member_identities', 'create_identity_link',
  // Whose pay changes (Team pay): the payee, never the caller.
  'schedule_pay_rate', 'add_pay_adjustment', 'record_payout',
  // Who work waited on: a filter.
  'list_delays',
  // Which teammate an Asana person's work goes to on import: the target, never the caller.
  'set_asana_import_person',
  // Who joins a shared inbox: the person added, never the caller (add_me_to_email_inbox adds the caller).
  'set_email_inbox_member',
  // Whose AI budget is set or read: the person or agent budgeted, never the caller.
  'set_ai_budget', 'get_ai_budget_usage',
  // Who joins a project: the member added, never the caller.
  'add_project_member'];

/**
 * What one tool costs a turn's input, the way Hermes estimates it: its JSON
 * schema plus its description, characters divided by 4.
 */
function toolTokens(tool: PmTool): number {
  const definition = toolDefinition(tool);
  return Math.ceil((JSON.stringify(definition.inputSchema).length + definition.description.length) / 4);
}

/**
 * Each lean profile: the role it serves, the key scopes such an agent holds
 * (a core template's where one fits), whether it is someone's own agent, the
 * tools the role cannot work without, and its token budget (measured
 * 2026-12-07 at 16.6k, 9.1k, 11.1k, 4.7k and 6.2k, and lean-auditor 2026-12-08
 * at 6.3k, with about 15% headroom: a
 * profile that grows past it means choosing, not drifting). The runtime's chat, claim, typing and event
 * plumbing runs over REST, so no lean profile lists it.
 */
const LEAN_ROLES: Array<{ profile: string; template?: string; extraScopes?: string[]; personal?: boolean; needs: string[]; budget: number }> = [
  { profile: 'lean-assistant', template: 'personal-assistant', personal: true, budget: 19000,
    needs: ['search_workspace', 'create_task', 'update_task', 'add_reminder', 'list_reminders', 'list_notifications', 'ask_human', 'list_inbox_threads', 'write_reply_draft', 'submit_triage_plan',
      'get_chat_message', 'reply_in_chat', 'list_chat_messages', 'send_chat_message', 'search_context', 'add_context'] },
  { profile: 'lean-coordinator', template: 'orchestrator', extraScopes: ['tasks.manage_all', 'projects.manage', 'project_members.manage', 'project_context.manage', 'approvals.decide', 'agents.manage', 'notifications.send'], budget: 10500,
    needs: ['list_projects', 'get_project_context', 'search_tasks', 'create_task', 'delegate_task', 'list_team', 'add_project_member', 'answer_question', 'list_runs'] },
  { profile: 'lean-builder', template: 'builder', budget: 12800,
    needs: ['next_task', 'start_task', 'claim_task', 'get_task_brief', 'get_task_file_link', 'start_run', 'finish_run', 'create_task', 'update_acceptance_criterion', 'update_subtask', 'task_timer', 'hand_off_task', 'ask_human'] },
  { profile: 'lean-reviewer', template: 'builder', extraScopes: ['tasks.manage_all', 'questions.ask', 'approvals.decide'], budget: 5300,
    needs: ['list_review_targets', 'record_verdict', 'get_task_brief', 'list_task_reviews', 'add_task_comment', 'answer_question'] },
  { profile: 'lean-auditor', extraScopes: ['projects.read', 'tasks.read', 'project_context.read', 'goals.read', 'audit.read', 'suggestions.create', 'notifications.send', 'agent_activity.write'], budget: 7200,
    needs: ['list_projects', 'get_project_context', 'list_project_goals', 'search_tasks', 'get_audit_history', 'list_task_suggestions', 'create_task_suggestion', 'update_task_suggestion', 'notify_owner'] },
  { profile: 'lean-bookkeeper', template: 'external-agent', budget: 7100,
    needs: ['get_my_status', 'heartbeat', 'start_run', 'update_run', 'finish_run', 'log_activity', 'request_approval', 'ask_human'] },
];
const RUNTIME_PLUMBING = ['list_chat_messages', 'get_chat_message', 'reply_in_chat', 'send_chat_message', 'mark_chat_handled', 'claim_chat_message', 'start_chat_message', 'post_chat_progress',
  'finish_chat_message', 'save_chat_transcript', 'extend_chat_message_claim', 'release_chat_message', 'get_chat_conversation', 'claim_chat_conversation', 'extend_chat_conversation_claim',
  'release_chat_conversation', 'send_chat_typing', 'get_events', 'heartbeat'];
/** What the runtime does itself: no lean profile lists these (reading and answering chat stay with the assistant, heartbeat with the bookkeeper). */
const NEVER_LEAN = RUNTIME_PLUMBING.filter((name) => !['list_chat_messages', 'get_chat_message', 'reply_in_chat', 'send_chat_message', 'heartbeat'].includes(name));

/** Lean profiles: real tools only, under budget, what the role needs, nothing a role's key could not use. Prints before and after. */
async function leanProfileChecks() {
  const { CORE_AGENT_PROFILES } = await import('../src/lib/mcp/profiles');
  const { CORE_AGENT_TEMPLATES } = await import('../src/lib/agent-templates');
  const { toolsFor } = await import('../src/lib/mcp/visibility');
  const byName = new Map(PM_TOOLS.map((tool) => [tool.name, tool]));
  const sum = (tools: PmTool[]) => tools.reduce((total, tool) => total + toolTokens(tool), 0);
  const lines: string[] = [];
  for (const role of LEAN_ROLES) {
    const profile = CORE_AGENT_PROFILES.find((p) => p.value === role.profile);
    check(`lean: ${role.profile} is a core profile with a tool list`, !!profile?.tools?.length);
    const listed = profile?.tools ?? [];
    const unknown = listed.filter((name) => !byName.has(name));
    check(`lean: ${role.profile} lists only real tools`, unknown.length === 0, unknown);
    check(`lean: ${role.profile} lists no deprecated tool`, listed.every((name) => !byName.get(name)?.deprecated), listed.filter((name) => byName.get(name)?.deprecated));
    const ownTools = listed.map((name) => byName.get(name)).filter((tool): tool is PmTool => !!tool);
    const tokens = sum(ownTools);
    check(`lean: ${role.profile} stays under its budget (${tokens} of ${role.budget} tokens)`, tokens <= role.budget, tokens);
    const missing = role.needs.filter((name) => !listed.includes(name));
    check(`lean: ${role.profile} has what its role needs`, missing.length === 0, missing);
    check(`lean: ${role.profile} carries none of the runtime's plumbing`, !listed.some((name) => NEVER_LEAN.includes(name)), listed.filter((name) => NEVER_LEAN.includes(name)));
    const template = CORE_AGENT_TEMPLATES.find((t) => t.key === role.template);
    const scopes = [...new Set([...(template?.scopes ?? []), ...(role.extraScopes ?? [])])];
    const access = { member_id: AGENT, role: 'agent' as const, status: 'active' as const, app_permissions: ['*' as const], api_permissions: ['*' as const], project_ids: [],
      ...(role.personal ? { principal_id: OWNER, principal_role: 'member' as const } : {}) };
    const viewer = { access, scopes, readOnly: false };
    const before = toolsFor({ ...viewer, profile: 'generic' });
    const after = toolsFor({ ...viewer, profile: role.profile });
    const unseen = listed.filter((name) => !after.some((tool) => tool.name === name));
    // Every listed tool works for the role's key: a profile only narrows, so one it cannot use is a wasted slot.
    check(`lean: every ${role.profile} tool is one its role's key can use`, unseen.length === 0, unseen);
    check(`lean: ${role.profile} offers fewer tools than generic for the same key`, after.length < before.length, [after.length, before.length]);
    lines.push(`  ${role.profile.padEnd(17)} ${String(before.length).padStart(4)} tools ${String(sum(before)).padStart(6)} tokens -> ${String(after.length).padStart(3)} tools ${String(sum(after)).padStart(5)} tokens (generic vs lean, ${role.template ?? 'own'} scopes${role.extraScopes ? ' +' + role.extraScopes.length : ''})`);
  }
  for (const [key, profile] of [['personal-assistant', 'lean-assistant'], ['builder', 'lean-builder']]) {
    check(`lean: the ${key} template starts new agents on ${profile}`, CORE_AGENT_TEMPLATES.find((t) => t.key === key)?.profile === profile);
  }
  const plumbing = RUNTIME_PLUMBING.map((name) => byName.get(name)).filter((tool): tool is PmTool => !!tool);
  console.log(`Tool schemas per turn (JSON schema plus description, characters / 4):\n${lines.join('\n')}\n  runtime plumbing alone: ${plumbing.length} tools, ${sum(plumbing)} tokens`);
}

async function assistantProfileChecks(db: PGlite, url: string) {
  const { createClient } = await import('@supabase/supabase-js');
  const { API_ENDPOINT_PERMISSIONS } = await import('../src/lib/access-control');
  const { actionRules, assistantPolicy } = await import('../src/lib/assistant-actions');
  const { DEFAULT_SWITCHES } = await import('../src/lib/assistant');
  const { CORE_AGENT_TEMPLATES } = await import('../src/lib/agent-templates');
  const { toolsFor, callableToolsFor } = await import('../src/lib/mcp/visibility');
  const access = { member_id: AGENT, role: 'agent' as const, status: 'active' as const, app_permissions: ['*' as const],
    api_permissions: ['*' as const], project_ids: [], principal_id: OWNER };
  const viewer = { access, profile: 'lean-assistant', scopes: [...API_ENDPOINT_PERMISSIONS], readOnly: false, assistantActions: Object.keys(actionRules) };
  const actual = toolsFor(viewer).map(tool => tool.name);
  for (const name of ['prepare_invoice_draft', 'list_invoices', 'get_invoice', 'list_billing_draft_notices', 'mark_billing_draft_notices_relayed',
    'get_inbox_signal', 'get_triage_queue', 'submit_triage_plan', 'get_email', 'list_questions', 'list_task_templates', 'preview_task_template_run', 'draft_template_run',
    'create_template_schedule', 'set_task_repeat', 'timer', 'list_context', 'add_task_file', 'update_lead', 'post_portal_update']) {
    check(`personal: can discover ${name} when granted`, actual.includes(name));
  }
  check('personal: no destructive, restricted or deprecated tools', !['create_invoice', 'update_invoice', 'delete_task',
    'record_invoice_payment', 'approve_template_run_draft', 'record_email_triage', 'search_workspace'].some(name => actual.includes(name)));
  const denied = (name: string, changes: Partial<import('../src/lib/mcp/visibility').ToolViewer>) => {
    const caller = { ...viewer, ...changes };
    return [toolsFor, callableToolsFor].every(list => !list(caller).some(tool => tool.name === name));
  };
  check('personal: an acting-for company key gets no extra tools', denied('list_invoices', { assistantActions: undefined }));
  check('personal: same profile without a person stays lean', denied('list_invoices', { access: { ...access, principal_id: undefined } }));
  check('personal: no invoice drafting with a missing switch, scope, module, permission or write access', [
    { assistantActions: ['invoices.read'] }, { scopes: ['invoices.draft'] }, { scopes: ['invoices.read'] },
    { access: { ...access, modules: [] } }, { access: { ...access, api_permissions: [] } }, { readOnly: true },
  ].every(change => denied('prepare_invoice_draft', change)));
  check('personal: missing assignment closes the template run', denied('run_task_template',
    { assistantActions: viewer.assistantActions.filter(id => id !== 'tasks.assign') }));
  const draftTools = toolsFor({ ...viewer, assistantActions: ['inbox.drafts'] }).map(tool => tool.name);
  check('personal: only the requested message and draft tools remain without sorting',
    ['get_email', 'list_reply_drafts', 'write_reply_draft'].every(name => draftTools.includes(name))
    && ['list_inbox', 'list_inbox_questions', 'list_inbox_senders', 'add_sender_rule'].every(name => !draftTools.includes(name)), draftTools);
  check('personal: a temporary delegation never offers assistant-only writes',
    ['generic', 'lean-assistant'].every(profile => denied('create_project', { profile, assistantActions: undefined })));
  check('personal: no parent change without subtasks', denied('set_task_parent', { assistantActions: ['tasks.edit'] }));

  const { assistantMcpSupport } = await import('../src/lib/mcp/assistant-support');
  const service = createClient(url, 'fake-service-key', { auth: { persistSession: false }, db: { schema: 'pm' } }) as unknown as SupabaseClient;
  const member = randomUUID();
  await db.query("INSERT INTO team_members(id,name,role,agent_profile) VALUES ($1,'Assistant','agent','lean-assistant')", [member]);
  const support = () => assistantMcpSupport(service, member);
  const stock = await support();
  check('personal: stock covers the MCP inventory and private chat downloads',
    stock.mcp_actions.slice().sort().join() === Object.keys(actionRules).sort().join(), stock);
  check('personal: stock supports all four routines', stock.mcp_routines.slice().sort().join() === 'email-summary,invoice-drafts,open-asks,triage', stock);
  const scopes = [...CORE_AGENT_TEMPLATES.find(t => t.key === 'personal-assistant')!.scopes];
  const starter = assistantPolicy({ agent: access, person: { ...access, role: 'owner', member_id: OWNER, principal_id: undefined },
    switches: DEFAULT_SWITCHES, hasInbox: false, running: true, scopes, readOnly: false, supported: stock.mcp_actions });
  const tools = toolsFor({ ...viewer, scopes, assistantActions: starter.actions });
  const tokens = tools.reduce((sum, tool) => sum + toolTokens(tool), 0);
  check('personal: a new assistant stays under its lean budget', tokens <= LEAN_ROLES.find(role => role.personal)!.budget, tokens);
  check('personal: a new assistant sees no invoice, sorting or schedule writes',
    !tools.some(tool => ['prepare_invoice_draft', 'submit_triage_plan', 'create_template_schedule'].includes(tool.name)));

  await db.exec(`CREATE TABLE pm.mcp_profile_rows(value text PRIMARY KEY, tools text[], archived_at timestamptz);
    GRANT SELECT ON pm.mcp_profile_rows TO service_role;
    INSERT INTO pm.mcp_profile_rows(value, tools) VALUES ('limited', ARRAY['prepare_invoice_draft','get_earned_work',
      'get_triage_queue','list_inbox_threads','search_tasks','create_template_schedule','list_billing_draft_notices']);`);
  await db.query("UPDATE team_members SET agent_profile='limited' WHERE id=$1", [member]);
  const limited = await support();
  check('personal: profile cuts remove actions missing direct tools or prerequisites',
    limited.mcp_actions.slice().sort().join() === 'inbox.read,tasks.read' && limited.mcp_routines.join() === 'email-summary', limited);
  await db.exec("UPDATE pm.mcp_profile_rows SET tools=ARRAY['get_invoice','prepare_invoice_draft','list_billing_draft_notices'] WHERE value='limited'");
  const changed = await support();
  check('personal: an edited profile is read again', changed.mcp_actions.slice().sort().join() === 'invoices.draft,invoices.notices,invoices.read'
    && changed.mcp_routines.join() === 'invoice-drafts', changed);
  await db.exec("UPDATE pm.mcp_profile_rows SET tools=ARRAY['get_email','list_reply_drafts','write_reply_draft'] WHERE value='limited'");
  const drafts = await support();
  check('personal: requested drafts alone support the inbox routine', drafts.mcp_routines.join() === 'triage', drafts);
  await db.exec("UPDATE pm.mcp_profile_rows SET tools=ARRAY['get_email','write_reply_draft'] WHERE value='limited'");
  check('personal: the draft routine requires the waiting list too', !(await support()).mcp_routines.length);
  await db.exec("UPDATE pm.mcp_profile_rows SET archived_at=now() WHERE value='limited'");
  const archived = await support();
  check('personal: an archived profile supplies no support', !archived.mcp_actions.length && !archived.mcp_routines.length, archived);
}

async function main() {
  // The catalog, before anything runs.
  const names = PM_TOOLS.map((tool) => tool.name);
  check('catalog: names are unique', new Set(names).size === names.length);
  check('catalog: snake_case names short enough for mcp__pm__ and the 64-character cap', names.every((n) => /^[a-z][a-z0-9_]{0,55}$/.test(n)), names);
  check('catalog: the guide is first', names[0] === GUIDE_TOOL);
  for (const tool of PM_TOOLS) {
    const definition = toolDefinition(tool);
    const schema = definition.inputSchema as { type: string; properties?: Record<string, unknown>; additionalProperties?: boolean };
    check(`catalog: ${tool.name} lead is one sentence of 60 characters or fewer`, tool.lead.length <= 60 && tool.lead.endsWith('.') && !tool.lead.slice(0, -1).includes('. '), tool.lead);
    check(`schema: ${tool.name} has a closed object root`, schema.type === 'object' && schema.additionalProperties === false && !('$schema' in schema));
    check(`annotations: ${tool.name} read-only exactly when it writes nothing`, definition.annotations.readOnlyHint === !tool.write);
    // The acting member always comes from the key. A member_id is only ever
    // a target or a filter: list_time_entries reads someone else's
    // (time.read_all), list_api_keys narrows to one member's keys, and a
    // webhook endpoint's member_id is its member filter.
    check(`catalog: ${tool.name} never asks who is acting`, !['user_id', 'reviewer_member_id', 'created_by'].some((f) => f in (schema.properties ?? {})) && (!('member_id' in (schema.properties ?? {})) || MEMBER_ID_TARGETS.includes(tool.name)));
  }
  check('catalog: no tool exposes notification audience', !('audience' in ((toolDefinition(PM_TOOLS.find((t) => t.name === 'notify_owner') as PmTool).inputSchema.properties as object) ?? {})));
  check('catalog: no tool offers free-text custom events', !JSON.stringify(toolDefinition(PM_TOOLS.find((t) => t.name === 'log_activity') as PmTool).inputSchema).includes('"custom"'));
  check('catalog: telemetry events stay with the host publishers', !JSON.stringify(toolDefinition(PM_TOOLS.find((t) => t.name === 'log_activity') as PmTool).inputSchema).includes('usage.recorded'));
  check('catalog: inbox tools use the channel-neutral /api/v1/inbox paths, never the older inbound-emails ones', PM_TOOLS.every((tool) => tool.routes.every((route) => !route.path.includes('inbound-email'))));
  check('catalog: server-composed events are not loggable', !JSON.stringify(toolDefinition(PM_TOOLS.find((t) => t.name === 'log_activity') as PmTool).inputSchema).includes('email.triaged'));
  await leanProfileChecks();

  const db = await emptyDatabase();
  await seed(db);
  const keys = { owner: `pk_live_${randomUUID()}`, agent: `pk_live_${randomUUID()}`, readOnly: `pk_live_${randomUUID()}`, admin: `pk_live_${randomUUID()}` };
  const agentScopes = ['tasks.read', 'tasks.manage_assigned', 'notifications.send', 'agent_activity.write', 'time.manage_own', 'projects.read', 'suggestions.create'];
  await db.query("INSERT INTO api_keys(key_hash,team_member_id,scopes) VALUES ($1,$2,$3)", [hash(keys.owner), OWNER, ['tasks.read', 'tasks.manage_all', 'tasks.create', 'projects.read', 'leads.read', 'team.read', 'notifications.send', 'audit.read']]);
  await db.query("INSERT INTO api_keys(key_hash,team_member_id,scopes) VALUES ($1,$2,$3)", [hash(keys.agent), AGENT, agentScopes]);
  await db.query("INSERT INTO api_keys(key_hash,team_member_id,scopes,permissions) VALUES ($1,$2,$3,'read_only')", [hash(keys.readOnly), AGENT, agentScopes]);
  await db.query("INSERT INTO api_keys(key_hash,team_member_id,scopes) VALUES ($1,$2,$3)", [hash(keys.admin), ADMIN, ['tasks.read', 'projects.read', 'agent_activity.write', 'suggestions.create', 'team.read']]);
  const server = await startFakePostgrest(db);
  process.env.NEXT_PUBLIC_SUPABASE_URL = server.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake-service-key';
  // New webhook signing secrets are only stored encrypted (lib/webhooks/secret.ts).
  process.env.APP_ENCRYPTION_KEY = 'e'.repeat(64);

  try {
    const { ROUTE_MODULES, routeHandler } = await import('../src/lib/mcp/handlers');
    const { outcomeResult } = await import('../src/lib/mcp/server');
    const mcpRoute = await import('../src/app/api/mcp/route');

    for (const tool of PM_TOOLS)
      for (const route of tool.routes)
        check(`drift: ${tool.name} calls ${route.method} ${route.path}, which exists`, !!routeHandler(route.path, route.method));

    // Stand-ins record what each tool sends; the real notifications route stays.
    type Captured = { method: string; url: URL; headers: Headers; params: Record<string, string>; body: unknown };
    const captured: Captured[] = [];
    let respond: (c: Captured) => { status: number; body: unknown } = () => ({ status: 200, body: { success: true, data: { ok: 'stand-in' } } });
    const realNotifications = ROUTE_MODULES['/api/v1/notifications'];
    const standIn = async (request: NextRequest, context: { params: Promise<Record<string, string>> }) => {
      const text = await request.text();
      const entry: Captured = { method: request.method, url: new URL(request.url), headers: request.headers, params: await context.params, body: text ? JSON.parse(text) : undefined };
      captured.push(entry);
      const { status, body } = respond(entry);
      return Response.json(body, { status });
    };
    for (const path of Object.keys(ROUTE_MODULES))
      ROUTE_MODULES[path] = path === '/api/v1/notifications'
        ? { ...realNotifications, GET: standIn }
        : { GET: standIn, POST: standIn, PATCH: standIn, PUT: standIn, DELETE: standIn };

    const post = (body: unknown, headers: Record<string, string> = {}) =>
      mcpRoute.POST(new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
      }));
    const rpc = async (response: Response): Promise<Payload> => {
      const text = await response.text();
      return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as Payload;
    };
    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'hermes', version: '2026.7.20' } } };

    // The door.
    check('http: GET is 405', (await mcpRoute.GET()).status === 405);
    const noKey = await post(initialize);
    check('http: no key is 401 missing_api_key', noKey.status === 401 && (await rpc(noKey)).error?.data?.reason === 'missing_api_key');
    const bogus = await post(initialize, { 'x-api-key': 'pk_live_nope' });
    check('http: an unknown key is 401', bogus.status === 401 && (await rpc(bogus)).error?.data?.reason === 'invalid_api_key');
    check('http: a foreign Origin is 403', (await post(initialize, { 'x-api-key': keys.agent, origin: 'https://evil.example' })).status === 403);
    check('http: Authorization: Bearer works', (await post(initialize, { authorization: `Bearer ${keys.agent}` })).status === 200);
    const hello = await post(initialize, { 'x-api-key': keys.agent });
    const helloBody = await rpc(hello);
    check('legacy: initialize answers with tools', hello.status === 200 && helloBody.result?.serverInfo?.name === 'project-management' && !!helloBody.result?.capabilities?.tools, helloBody);
    const legacyHeaders = { 'x-api-key': keys.agent, 'mcp-protocol-version': String(helloBody.result?.protocolVersion) };
    check('legacy: initialized notification is accepted', (await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, legacyHeaders)).status === 202);
    const rawList = await rpc(await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, legacyHeaders));
    check('legacy: tools/list without a session', Array.isArray(rawList.result?.tools) && rawList.result.tools.length > 5, rawList);

    const connect = async (key: string, era: 'legacy' | 'modern') => {
      const client = new Client({ name: 'verify-mcp', version: '1.0.0' }, era === 'modern' ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {});
      await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), {
        requestInit: { headers: { 'x-api-key': key } },
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          const request = new NextRequest(input instanceof Request ? input : String(input), init as ConstructorParameters<typeof NextRequest>[1]);
          if (request.method === 'POST') return mcpRoute.POST(request);
          return request.method === 'DELETE' ? mcpRoute.DELETE() : mcpRoute.GET();
        },
      }));
      return client;
    };
    const call = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as ToolResult;
    const listNames = async (client: Client) => (await client.listTools()).tools.map((t) => t.name);

    const agent = await connect(keys.agent, 'legacy');
    const agentModern = await connect(keys.agent, 'modern');
    const readOnly = await connect(keys.readOnly, 'legacy');
    const admin = await connect(keys.admin, 'legacy');
    const owner = await connect(keys.owner, 'modern');
    try {
      // Which tools each key sees.
      const agentTools = await listNames(agent);
      check('per key: both eras list the same tools', JSON.stringify(agentTools) === JSON.stringify(await listNames(agentModern)));
      check('per key: the agent sees its granted tools', ['get_task', 'update_task', 'add_task_comment', 'timer', 'notify_owner', 'log_activity', 'create_task_suggestion', 'list_projects'].every((n) => agentTools.includes(n)), agentTools);
      check('per key: nothing outside its scopes', !['submit_task_review', 'list_leads', 'list_team', 'create_task', 'list_agent_activity', 'add_project_context'].some((n) => agentTools.includes(n)), agentTools);
      const readOnlyTools = await listNames(readOnly);
      check('per key: a read-only key sees no write tools', readOnlyTools.length > 2 && !readOnlyTools.some((n) => PM_TOOLS.find((t) => t.name === n)?.write), readOnlyTools);
      const adminTools = await listNames(admin);
      check('per key: agent-only tools are hidden from people', !adminTools.includes('log_activity') && !adminTools.includes('create_task_suggestion') && adminTools.includes('list_team'), adminTools);
      const ownerTools = await listNames(owner);
      check('per key: tasks.manage_all opens reviews and implies task writes', ownerTools.includes('submit_task_review') && ownerTools.includes('update_task') && ownerTools.includes('create_task'), ownerTools);

      await db.query("INSERT INTO team_member_permissions VALUES ($1,'notifications.send','api','deny')", [AGENT]);
      check('per key: a member permission taken away hides the tool', !(await listNames(agent)).includes('notify_owner'));
      await db.query("DELETE FROM team_member_permissions WHERE member_id=$1", [AGENT]);

      const guide = await call(agent, GUIDE_TOOL);
      check('guide: conventions, who you are, your tools', /dependencies_met/.test(guide.structuredContent?.guide) && guide.structuredContent?.you?.profile === 'builder' && guide.structuredContent?.tools?.length === agentTools.length - 1, guide.structuredContent?.you);

      // What reaches the routes.
      const last = () => captured[captured.length - 1];
      captured.length = 0;
      respond = () => ({ status: 200, body: { success: true, data: [{ id: TASK, title: 'T', description: 'x'.repeat(900), comments: [{}, {}, {}], subtasks: [{ completed: true }, { completed: false }], acceptance_criteria: [{ satisfied: true }] }], meta: { page: 1, limit: 20, total: 1, total_pages: 1 } } });
      const found = await call(agent, 'search_tasks', { project_id: PROJECT, status: 'in_progress' });
      check('map: search_tasks sends a GET with the filters and default limit', last()?.method === 'GET' && last()?.url.pathname === '/api/v1/tasks' && last()?.url.searchParams.get('status') === 'in_progress' && last()?.url.searchParams.get('project_id') === PROJECT && last()?.url.searchParams.get('limit') === '20', last()?.url.search);
      check('map: the key travels with every call, and no via header (the label is set in process)', last()?.headers.get('x-api-key') === keys.agent && last()?.headers.get('x-api-via') === null);
      const row = found.structuredContent?.data?.[0];
      check('present: task lists are summaries with counts', row?.comment_count === 3 && row?.subtasks?.done === 1 && row?.subtasks?.total === 2 && !('comments' in row) && row?.description.length < 400, row);
      check('present: list meta passes through', found.structuredContent?.meta?.total === 1);

      const comments = Array.from({ length: 15 }, (_, i) => ({ id: randomUUID(), text: `${i}:${'c'.repeat(3000)}` }));
      respond = () => ({ status: 200, body: { success: true, data: { id: TASK, title: 'Big', description: 'd'.repeat(60_000), comments, latest_review: { verdict: 'approved', summary: 's'.repeat(9000) } } } });
      const bigTask = await call(agent, 'get_task', { task_id: TASK });
      const shown = bigTask.structuredContent?.data;
      check('present: a huge task still reads, cut and flagged', bigTask.structuredContent?.ok === true && shown?.description_truncated === true && shown?.description.length <= 15_001 && shown?.latest_review?.summary.length <= 3001, bigTask.structuredContent?.error ?? Object.keys(shown ?? {}));
      check('present: get_task shows the newest 10 comments and says how many there are', shown?.comments?.length === 10 && shown?.comment_count === 15 && shown?.comments?.[9]?.text.startsWith('14:') && /list_task_comments/.test(shown?.comments_note), shown?.comments_note);
      respond = () => ({ status: 200, body: { success: true, data: [], meta: { page: 2, limit: 5, total: 15, total_pages: 3 } } });
      await call(agent, 'list_task_comments', { task_id: TASK, page: 2, limit: 5 });
      check('map: list_task_comments pages the comments route', last()?.url.pathname === `/api/v1/tasks/${TASK}/comments` && last()?.url.searchParams.get('page') === '2' && last()?.url.searchParams.get('limit') === '5');

      respond = () => ({ status: 201, body: { success: true, data: { id: randomUUID() } } });
      await call(agent, 'add_task_comment', { task_id: TASK, text: 'Done with the migration.' });
      check('map: comments are posted as the key member', last()?.url.pathname === `/api/v1/tasks/${TASK}/comments` && (last()?.body as Payload)?.user_id === AGENT && (last()?.body as Payload)?.text === 'Done with the migration.', last()?.body);
      await call(agent, 'timer', { action: 'start', project_id: PROJECT, description: 'Spec', task_ids: [TASK] });
      check('map: timer start posts for the key member', last()?.url.pathname === `/api/v1/projects/${PROJECT}/time-entries` && (last()?.body as Payload)?.member_id === AGENT && !('action' in (last()?.body as Payload)), last()?.body);
      const entry = randomUUID();
      await call(agent, 'timer', { action: 'pause', project_id: PROJECT, entry_id: entry });
      check('map: timer pause hits the pause route with no body', last()?.url.pathname === `/api/v1/projects/${PROJECT}/time-entries/${entry}/pause` && last()?.body === undefined && last()?.params.entryId === entry, last()?.url.pathname);
      respond = () => ({ status: 200, body: { success: true, data: { id: entry, end_time: '2026-10-02T10:00:00Z' } } });
      const resumed = await call(agent, 'timer', { action: 'resume', project_id: PROJECT, entry_id: entry });
      check('present: a resume that closed the entry says finalized', resumed.structuredContent?.data?.finalized === true);
      const before = captured.length;
      const noEntry = await call(agent, 'timer', { action: 'stop', project_id: PROJECT });
      check('args: timer stop without entry_id is refused before any route', noEntry.isError !== true && noEntry.structuredContent?.status === 422 && captured.length === before, noEntry.structuredContent);
      const loneStart = await call(agent, 'timer', { action: 'start', project_id: PROJECT, start_time: '2026-10-02T09:00:00Z' });
      check('args: a start_time on start is refused (it would silently start a live timer)', loneStart.structuredContent?.status === 422 && captured.length === before);
      const badEnum = await call(agent, 'search_tasks', { status: 'blocked' });
      check('args: an enum the database would 500 on is a 422', badEnum.structuredContent?.status === 422 && badEnum.isError !== true && captured.length === before);
      const extra = await call(agent, 'get_task', { task_id: TASK, include: 'everything' });
      check('args: unknown arguments are refused', extra.structuredContent?.status === 422 && /include/.test(JSON.stringify(extra.structuredContent?.error?.issues)));
      const emptyUpdate = await call(agent, 'update_task', { task_id: TASK });
      check('args: an update with nothing to change is refused', emptyUpdate.structuredContent?.status === 422);

      respond = () => ({ status: 201, body: { success: true, data: { id: randomUUID() } } });
      await call(owner, 'submit_task_review', { task_id: TASK, verdict: 'approved', summary: 'Good', pr_url: 'https://github.com/o/r/pull/1', head_sha: 'a'.repeat(40) });
      check('map: review body is the verdict, summary, PR and SHA', JSON.stringify(Object.keys(last()?.body as object).sort()) === JSON.stringify(['head_sha', 'pr_url', 'summary', 'verdict']));
      respond = () => ({ status: 201, body: { success: true, data: { id: randomUUID(), verdict: 'changes_requested', summary: 'Needs work' } } });
      const repeat = await call(owner, 'submit_task_review', { task_id: TASK, verdict: 'approved', summary: 'Good', pr_url: 'https://github.com/o/r/pull/1', head_sha: 'a'.repeat(40) });
      check('present: a repeat review of the same commit says already_reviewed', repeat.structuredContent?.data?.already_reviewed === true);
      respond = () => ({ status: 201, body: { success: true, data: { id: randomUUID(), verdict: 'approved', summary: 'Earlier words' } } });
      const sameVerdict = await call(owner, 'submit_task_review', { task_id: TASK, verdict: 'approved', summary: 'Good', pr_url: 'https://github.com/o/r/pull/1', head_sha: 'a'.repeat(40) });
      check('present: a repeat with the same verdict but other words is flagged too', sameVerdict.structuredContent?.data?.already_reviewed === true);

      // ── Timer: worked_until on pause, update of notes only (A1) ──
      respond = () => ({ status: 200, body: { success: true, data: { id: entry } } });
      await call(agent, 'timer', { action: 'pause', project_id: PROJECT, entry_id: entry, worked_until: '2026-10-02T09:30:00+02:00' });
      check('map: timer pause sends worked_until, as given, only when set', last()?.url.pathname === `/api/v1/projects/${PROJECT}/time-entries/${entry}/pause`
        && JSON.stringify(last()?.body) === JSON.stringify({ worked_until: '2026-10-02T09:30:00+02:00' }), last()?.body);
      let count = captured.length;
      const localTime = await call(agent, 'timer', { action: 'pause', project_id: PROJECT, entry_id: entry, worked_until: '2026-10-02T09:30:00' });
      check('args: worked_until without an offset is refused before any route', localTime.structuredContent?.status === 422 && captured.length === count, localTime.structuredContent);
      for (const action of ['resume', 'stop', 'update']) {
        const misplaced = await call(agent, 'timer', { action, project_id: PROJECT, entry_id: entry, worked_until: '2026-10-02T09:30:00Z', description: 'x' });
        check(`args: worked_until on ${action} is refused (422)`, misplaced.structuredContent?.status === 422 && /worked_until/.test(JSON.stringify(misplaced.structuredContent?.error?.issues)) && captured.length === count, misplaced.structuredContent);
      }
      await call(agent, 'timer', { action: 'update', project_id: PROJECT, entry_id: entry, description: 'Checkout and docs', task_ids: [TASK] });
      check('map: timer update PATCHes the entry with only description and task_ids', last()?.method === 'PATCH' && last()?.url.pathname === `/api/v1/projects/${PROJECT}/time-entries/${entry}`
        && JSON.stringify(Object.keys(last()?.body as object).sort()) === JSON.stringify(['description', 'task_ids']), last()?.body);
      await call(agent, 'timer', { action: 'update', project_id: PROJECT, entry_id: entry, task_ids: [] });
      check('map: timer update with only task_ids sends only task_ids (an empty list clears the links)', JSON.stringify(last()?.body) === JSON.stringify({ task_ids: [] }), last()?.body);
      count = captured.length;
      for (const [label, extra] of [['work_type', { work_type: 'internal' }], ['start_time', { start_time: '2026-10-02T09:00:00Z' }], ['end_time', { end_time: '2026-10-02T09:00:00Z' }], ['nothing', {}]] as const) {
        const refusedUpdate = await call(agent, 'timer', { action: 'update', project_id: PROJECT, entry_id: entry, ...(label === 'nothing' ? {} : { description: 'x' }), ...extra });
        check(`args: timer update with ${label} is refused before any route (never times or work type)`, refusedUpdate.structuredContent?.status === 422 && captured.length === count, refusedUpdate.structuredContent);
      }
      const unknownField = await call(agent, 'timer', { action: 'update', project_id: PROJECT, entry_id: entry, segments: [] });
      check('args: timer takes no segments', unknownField.structuredContent?.status === 422 && captured.length === count);

      // ── Builder tools: start_task, hand_off_task, task_timer (A2) ──
      check('per key: an agent with task and time rights sees the builder tools', ['start_task', 'hand_off_task', 'task_timer'].every((n) => agentTools.includes(n)), agentTools);
      check('per key: people never see the builder tools', !['start_task', 'hand_off_task', 'task_timer'].some((n) => adminTools.includes(n) || ownerTools.includes(n)), [adminTools, ownerTools]);
      const ready = (over: Payload = {}): Payload => ({
        id: TASK, title: 'Checkout redesign', project_id: PROJECT, status: 'todo', ai_readiness: 'ai_ready', description: 'Build the new checkout.',
        acceptance_criteria: [{ id: randomUUID(), criterion: 'Pays with a card', satisfied: false }], dependencies_met: true, blocked_by: [], assignee_ids: [AGENT], ...over,
      });
      let taskRow: Payload = ready();
      let entries: Payload[] = [];
      let claimStatus = 200;
      let resumeEnd: string | null = null;
      let taskComments: Payload[] = [];
      respond = (c) => {
        const path = c.url.pathname;
        if (c.method === 'GET' && path === `/api/v1/tasks/${TASK}`) return { status: 200, body: { success: true, data: taskRow } };
        if (path.endsWith('/claim')) return claimStatus === 200
          ? { status: 200, body: { success: true, data: { ...taskRow, claim: { member_id: AGENT, expires_at: '2026-10-02T10:30:00Z' }, renewed: false } } }
          : { status: claimStatus, body: { success: false, error: { code: 'CONFLICT', message: 'Held by Ada', details: { reason: 'claimed' } } } };
        if (c.method === 'PATCH' && path === `/api/v1/tasks/${TASK}`) return { status: 200, body: { success: true, data: { ...taskRow, ...(c.body as Payload) } } };
        if (c.method === 'GET' && path.endsWith('/comments')) {
          const page = Number(c.url.searchParams.get('page') ?? 1);
          const limit = Number(c.url.searchParams.get('limit') ?? 20);
          return { status: 200, body: { success: true, data: taskComments.slice((page - 1) * limit, page * limit), meta: { page, limit, total: taskComments.length } } };
        }
        if (path.endsWith('/comments')) {
          const posted = { id: `comment-${taskComments.length + 1}`, user_id: (c.body as Payload).user_id, text: (c.body as Payload).text };
          taskComments.push(posted);
          return { status: 201, body: { success: true, data: posted } };
        }
        if (c.method === 'GET' && path.endsWith('/time-entries')) return { status: 200, body: { success: true, data: entries, meta: { page: 1, limit: 100, total: entries.length, total_pages: 1 } } };
        if (c.method === 'POST' && path.endsWith('/time-entries')) return { status: 201, body: { success: true, data: { id: 'new-entry', ...(c.body as Payload) } } };
        if (path.endsWith('/resume')) return { status: 200, body: { success: true, data: { id: c.params.entryId, end_time: resumeEnd, segments: [] } } };
        if (c.method === 'PATCH' && path.includes('/time-entries/')) return { status: 200, body: { success: true, data: { id: c.params.entryId, ...(c.body as Payload) } } };
        return { status: 200, body: { success: true, data: { id: 'stand-in' } } };
      };
      const writesSince = (from: number) => captured.slice(from).filter((c) => c.method !== 'GET');

      // start_task: the gate refuses before anything is written.
      const gateCases: Array<[string, Payload, RegExp]> = [
        ['needs_spec has its own words', { ai_readiness: 'needs_spec' }, /needs_spec, so its spec is not finished/],
        ['no readiness is not ai_ready', { ai_readiness: null }, /not ai_ready/],
        ['a blank description', { description: '   ' }, /no description/],
        ['criteria without text', { acceptance_criteria: [{ criterion: '  ', satisfied: false }] }, /no acceptance criteria/],
        ['an unfinished blocker', { dependencies_met: false, blocked_by: [{ id: 'b', title: 'Payments API', status: 'in_progress' }] }, /unfinished tasks block it \(Payments API\)/],
        ['not an assignee', { assignee_ids: [ADMIN] }, /not assigned to you/],
        ['in_review without a reason', { status: 'in_review' }, /in_review: work starts only from todo or in_progress/],
      ];
      for (const [label, over, words] of gateCases) {
        taskRow = ready(over);
        count = captured.length;
        const gated = await call(agent, 'start_task', { task_id: TASK });
        const problems = gated.structuredContent?.error?.problems as string[] | undefined;
        check(`start_task: ${label} is 422 spec_gate_failed, nothing written`, gated.isError !== true && gated.structuredContent?.status === 422
          && gated.structuredContent?.error?.reason === 'spec_gate_failed' && problems?.length === 1 && words.test(problems[0]) && writesSince(count).length === 0, gated.structuredContent);
      }
      taskRow = ready({ ai_readiness: 'human_only', description: '', assignee_ids: [] });
      const many = await call(agent, 'start_task', { task_id: TASK });
      check('start_task: every problem is listed at once', many.structuredContent?.error?.problems?.length === 3, many.structuredContent?.error);

      taskRow = ready();
      count = captured.length;
      const started = await call(agent, 'start_task', { task_id: TASK, lease_minutes: 90, instance_id: 'w1' });
      const startWrites = writesSince(count);
      check('start_task: claims, then moves a todo task to in_progress', started.structuredContent?.ok === true && startWrites.length === 2
        && startWrites[0].url.pathname === `/api/v1/tasks/${TASK}/claim` && JSON.stringify(startWrites[0].body) === JSON.stringify({ lease_minutes: 90, instance_id: 'w1' })
        && startWrites[1].method === 'PATCH' && JSON.stringify(startWrites[1].body) === JSON.stringify({ status: 'in_progress' }), startWrites.map((c) => [c.method, c.url.pathname, c.body]));
      check('start_task: answers the task, the claim and where it came from', started.structuredContent?.data?.task?.status === 'in_progress'
        && started.structuredContent?.data?.claim?.member_id === AGENT && started.structuredContent?.data?.previous_status === 'todo' && started.structuredContent?.data?.reentry_reason === null, started.structuredContent?.data);
      taskRow = ready({ status: 'in_progress' });
      count = captured.length;
      await call(agent, 'start_task', { task_id: TASK });
      check('start_task: on a task already in_progress it only renews the claim', writesSince(count).length === 1 && writesSince(count)[0].url.pathname.endsWith('/claim'));
      taskRow = ready({ status: 'in_review' });
      count = captured.length;
      const reentered = await call(agent, 'start_task', { task_id: TASK, reentry_reason: 'Ciaran asked for the card fix in chat' });
      check('start_task: in_review re-enters work with a reason, and says why', reentered.structuredContent?.ok === true && writesSince(count).length === 2
        && reentered.structuredContent?.data?.reentry_reason === 'Ciaran asked for the card fix in chat', reentered.structuredContent);
      taskRow = ready();
      claimStatus = 409;
      count = captured.length;
      const held = await call(agent, 'start_task', { task_id: TASK });
      check('start_task: a claim someone else holds stops it before the status moves (409 passes through)', held.structuredContent?.status === 409 && writesSince(count).length === 1, held.structuredContent);
      claimStatus = 200;

      // hand_off_task: every criterion met, then the comment, then in_review.
      taskRow = ready({ status: 'in_progress', acceptance_criteria: [{ criterion: 'Pays with a card', satisfied: true }, { criterion: 'Shows a receipt', satisfied: false }] });
      count = captured.length;
      const unmet = await call(agent, 'hand_off_task', { task_id: TASK, pr_url: 'https://github.com/o/r/pull/7' });
      check('hand_off_task: an open criterion is 422 criteria_unmet naming it, nothing written', unmet.structuredContent?.status === 422 && unmet.structuredContent?.error?.reason === 'criteria_unmet'
        && JSON.stringify(unmet.structuredContent?.error?.unmet) === JSON.stringify(['Shows a receipt']) && writesSince(count).length === 0, unmet.structuredContent);
      taskRow = ready({ status: 'in_progress', acceptance_criteria: [] });
      const none = await call(agent, 'hand_off_task', { task_id: TASK });
      check('hand_off_task: no criteria at all is criteria_unmet too', none.structuredContent?.error?.reason === 'criteria_unmet' && /no acceptance criteria/.test(none.structuredContent?.error?.message) && writesSince(count).length === 0, none.structuredContent);
      taskRow = ready({ status: 'todo', acceptance_criteria: [{ criterion: 'Pays with a card', satisfied: true }] });
      const notStarted = await call(agent, 'hand_off_task', { task_id: TASK });
      check('hand_off_task: a task not in_progress is 422 invalid_status', notStarted.structuredContent?.error?.reason === 'invalid_status' && notStarted.structuredContent?.error?.status === 'todo' && writesSince(count).length === 0, notStarted.structuredContent);
      taskRow = ready({ status: 'in_progress', acceptance_criteria: [{ criterion: 'Pays with a card', satisfied: true }] });
      const handed = await call(agent, 'hand_off_task', { task_id: TASK, pr_url: 'https://github.com/o/r/pull/7', note: 'Card and receipt done.' });
      const handWrites = writesSince(count);
      check('hand_off_task: comments with the PR link and note as you, then moves to in_review', handed.structuredContent?.ok === true && handWrites.length === 2
        && handWrites[0].url.pathname === `/api/v1/tasks/${TASK}/comments` && (handWrites[0].body as Payload).user_id === AGENT
        && (handWrites[0].body as Payload).text === 'Ready for review.\nPR: https://github.com/o/r/pull/7\n\nCard and receipt done.'
        && handWrites[1].method === 'PATCH' && JSON.stringify(handWrites[1].body) === JSON.stringify({ status: 'in_review' }), handWrites.map((c) => [c.method, c.url.pathname, c.body]));
      const handKey = handWrites[0]?.headers.get('idempotency-key');
      const handText = 'Ready for review.\nPR: https://github.com/o/r/pull/7\n\nCard and receipt done.';
      // The comment already on the task (an earlier run, or a held one the server posted on approval),
      // past the first page of comments: a rerun finds it and only moves the task.
      taskComments = [
        ...Array.from({ length: 105 }, (_, i) => ({ id: `note-${i}`, user_id: ADMIN, text: `${i}: note` })),
        { id: 'approved-comment', user_id: AGENT, text: handText },
      ];
      count = captured.length;
      const rerunFound = await call(agent, 'hand_off_task', { task_id: TASK, pr_url: 'https://github.com/o/r/pull/7', note: 'Card and receipt done.' });
      check('hand_off_task: a rerun finds its comment on any page and only moves the task', rerunFound.structuredContent?.ok === true && writesSince(count).length === 1
        && writesSince(count)[0].method === 'PATCH' && rerunFound.structuredContent?.data?.comment?.id === 'approved-comment', [writesSince(count).map((c) => [c.method, c.url.pathname]), rerunFound.structuredContent]);
      taskComments = [{ id: 'theirs', user_id: ADMIN, text: handText }];
      count = captured.length;
      await call(agent, 'hand_off_task', { task_id: TASK, pr_url: 'https://github.com/o/r/pull/7', note: 'Card and receipt done.' });
      check('hand_off_task: the same words from someone else are not its comment, and the post keeps its Idempotency-Key', !!handKey
        && writesSince(count)[0]?.method === 'POST' && writesSince(count)[0]?.headers.get('idempotency-key') === handKey, handKey);
      count = captured.length;
      await call(agent, 'hand_off_task', { task_id: TASK, pr_url: 'https://github.com/o/r/pull/8' });
      check('hand_off_task: other words are another comment (another key)', writesSince(count)[0]?.method === 'POST' && writesSince(count)[0]?.headers.get('idempotency-key') !== handKey);

      // task_timer start: the gate, then the day's entry.
      taskRow = ready({ status: 'todo' });
      count = captured.length;
      const notInProgress = await call(agent, 'task_timer', { action: 'start', task_id: TASK });
      check('task_timer: start on a task not in_progress is spec_gate_failed, nothing written', notInProgress.structuredContent?.error?.reason === 'spec_gate_failed'
        && /timer runs only on a task in_progress/.test(notInProgress.structuredContent?.error?.problems?.[0]) && writesSince(count).length === 0, notInProgress.structuredContent);
      taskRow = ready({ status: 'in_progress', assignee_ids: [] });
      const notMine = await call(agent, 'task_timer', { action: 'start', task_id: TASK });
      check('task_timer: start runs the spec gate too', notMine.structuredContent?.error?.reason === 'spec_gate_failed' && writesSince(count).length === 0, notMine.structuredContent);
      taskRow = ready({ status: 'in_progress' });
      entries = [];
      count = captured.length;
      const fresh = await call(agent, 'task_timer', { action: 'start', task_id: TASK });
      const freshWrites = writesSince(count);
      const listCall = captured.slice(count).find((c) => c.method === 'GET' && c.url.pathname.endsWith('/time-entries'));
      check('task_timer: with no open entry it makes one, as you, linked to the task, with no work type or times', fresh.structuredContent?.data?.joined === false && freshWrites.length === 1
        && freshWrites[0].url.pathname === `/api/v1/projects/${PROJECT}/time-entries`
        && JSON.stringify(freshWrites[0].body) === JSON.stringify({ member_id: AGENT, description: 'Work on: Checkout redesign', task_ids: [TASK] }), freshWrites.map((c) => c.body));
      check('task_timer: it looks for your own open entries on the task\'s project', listCall?.url.searchParams.get('member_id') === AGENT && listCall?.url.searchParams.get('running') === 'true', listCall?.url.search);
      const OTHER_TASK = randomUUID();
      entries = [
        { id: 'copy-entry', member_id: AGENT, instance_id: 'w2', end_time: null, segments: [{ start: '2026-10-02T08:00:00Z', end: null }], task_ids: [] },
        { id: 'day-entry', member_id: AGENT, instance_id: null, end_time: null, segments: [{ start: '2026-10-02T08:00:00Z', end: '2026-10-02T09:00:00Z' }], task_ids: [OTHER_TASK] },
      ];
      resumeEnd = null;
      count = captured.length;
      const joined = await call(agent, 'task_timer', { action: 'start', task_id: TASK, description: 'ignored on a join' });
      const joinWrites = writesSince(count);
      check('task_timer: your paused entry for the day is resumed and the task added to its links (not another copy\'s entry)', joined.structuredContent?.data?.joined === true
        && joined.structuredContent?.data?.resumed === true && joinWrites.length === 2 && joinWrites[0].url.pathname.endsWith('/day-entry/resume')
        && joinWrites[1].method === 'PATCH' && joinWrites[1].url.pathname.endsWith('/time-entries/day-entry') && JSON.stringify(joinWrites[1].body) === JSON.stringify({ task_ids: [OTHER_TASK, TASK] }),
      joinWrites.map((c) => [c.method, c.url.pathname, c.body]));
      entries = [{ id: 'day-entry', member_id: AGENT, instance_id: null, end_time: null, segments: [{ start: '2026-10-02T08:00:00Z', end: null }], task_ids: [OTHER_TASK, TASK] }];
      count = captured.length;
      const already = await call(agent, 'task_timer', { action: 'start', task_id: TASK });
      check('task_timer: a running entry that already names the task changes nothing', already.structuredContent?.data?.joined === true && already.structuredContent?.data?.task_linked === false
        && already.structuredContent?.data?.entry?.id === 'day-entry' && writesSince(count).length === 0, already.structuredContent);
      entries = [{ id: 'old-entry', member_id: AGENT, instance_id: 'w1', end_time: null, segments: [{ start: '2026-10-01T08:00:00Z', end: '2026-10-01T17:00:00Z' }], task_ids: [] }];
      resumeEnd = '2026-10-01T17:00:00Z';
      count = captured.length;
      const nextDay = await call(agent, 'task_timer', { action: 'start', task_id: TASK, instance_id: 'w1' });
      const nextWrites = writesSince(count);
      check('task_timer: an entry paused on an earlier day is closed by the resume, and today\'s is made for the same copy', nextDay.structuredContent?.data?.closed_entry_id === 'old-entry'
        && nextDay.structuredContent?.data?.joined === false && nextWrites.length === 2 && nextWrites[1].method === 'POST' && (nextWrites[1].body as Payload).instance_id === 'w1'
        && captured.slice(count).find((c) => c.method === 'GET' && c.url.pathname.endsWith('/time-entries'))?.url.searchParams.get('instance_id') === 'w1', nextWrites.map((c) => [c.method, c.url.pathname, c.body]));
      resumeEnd = null;
      await call(agent, 'task_timer', { action: 'pause', project_id: PROJECT, entry_id: entry, worked_until: '2026-10-02T09:30:00Z' });
      check('task_timer: pause takes worked_until as timer does', last()?.url.pathname.endsWith(`/${entry}/pause`) && (last()?.body as Payload)?.worked_until === '2026-10-02T09:30:00Z', last()?.body);
      await call(agent, 'task_timer', { action: 'update', project_id: PROJECT, entry_id: entry, description: 'Checkout' });
      check('task_timer: update changes only the description', last()?.method === 'PATCH' && JSON.stringify(last()?.body) === JSON.stringify({ description: 'Checkout' }), last()?.body);
      count = captured.length;
      for (const [label, args] of [
        ['log is not an action', { action: 'log', project_id: PROJECT }],
        ['start needs task_id', { action: 'start' }],
        ['start takes no project_id', { action: 'start', task_id: TASK, project_id: PROJECT }],
        ['pause needs entry_id', { action: 'pause', project_id: PROJECT }],
        ['stop takes no description', { action: 'stop', project_id: PROJECT, entry_id: entry, description: 'x' }],
        ['update takes no work_type', { action: 'update', project_id: PROJECT, entry_id: entry, description: 'x', work_type: 'internal' }],
        ['worked_until is for pause only', { action: 'resume', project_id: PROJECT, entry_id: entry, worked_until: '2026-10-02T09:30:00Z' }],
      ] as const) {
        const refusedArgs = await call(agent, 'task_timer', args as Record<string, unknown>);
        check(`task_timer args: ${label} (422 before any route)`, refusedArgs.structuredContent?.status === 422 && captured.length === count, refusedArgs.structuredContent);
      }
      taskRow = ready({ status: 'todo' });

      respond = () => ({ status: 201, body: { success: true, data: { id: randomUUID() } } });
      const event = await call(agent, 'log_activity', { activity_type: 'work.claimed', payload: { task_id: TASK, task_title: 'Ship MCP' }, project_id: PROJECT });
      check('map: typed events pass through', event.structuredContent?.ok === true && (last()?.body as Payload)?.activity_type === 'work.claimed');
      const badPayload = await call(agent, 'log_activity', { activity_type: 'work.claimed', payload: { task_id: TASK } });
      check('args: an event payload is checked against the vocabulary', badPayload.structuredContent?.status === 422 && /payload/.test(JSON.stringify(badPayload.structuredContent?.error?.issues)));
      const custom = await call(agent, 'log_activity', { activity_type: 'custom', payload: {} });
      check('args: custom events are refused', custom.structuredContent?.status === 422);

      // Error mapping: fixable refusals are results, key and server faults are errors.
      const statusOf = async (status: number, details: unknown) => {
        respond = () => ({ status, body: { success: false, error: { code: 'X', message: 'm', details } } });
        return call(agent, 'get_task', { task_id: TASK });
      };
      const scope = await statusOf(403, { reason: 'project_scope' });
      check('errors: a task outside your reach is ok:false, not isError', scope.isError !== true && scope.structuredContent?.status === 403 && scope.structuredContent?.error?.reason === 'project_scope');
      const keyScope = await statusOf(403, { reason: 'missing_key_scope' });
      check('errors: a key without the scope is isError', keyScope.isError === true);
      const notFound = await statusOf(404, undefined);
      check('errors: 404 is ok:false', notFound.isError !== true && notFound.structuredContent?.status === 404);
      const zod = await statusOf(422, [{ path: ['title'], message: 'Required' }]);
      check('errors: route validation issues come through', zod.isError !== true && Array.isArray(zod.structuredContent?.error?.issues));
      const crash = await statusOf(500, { request_id: 'r' });
      check('errors: a server error is isError', crash.isError === true);
      const limited = await statusOf(429, undefined);
      check('errors: the rate limit is isError', limited.isError === true);

      const big = outcomeResult({ kind: 'route', result: { status: 200, envelope: { success: true, data: 'x'.repeat(50_000) } } }, false);
      check('size: a read over the cap is ok:false result_too_large', big.isError !== true && (big.structuredContent as Payload)?.error?.reason === 'result_too_large');
      const bigWrite = outcomeResult({ kind: 'route', result: { status: 200, envelope: { success: true, data: 'x'.repeat(50_000) } } }, true);
      check('size: a write always reports what happened', (bigWrite.structuredContent as Payload)?.ok === true);

      // The real route, end to end: withApi, the audit row, via = mcp.
      const notified = await call(agent, 'notify_owner', { title: 'Question', message: 'Which branch?', entity_type: 'task', entity_id: TASK });
      check('real route: notify_owner reaches the owner', notified.structuredContent?.ok === true && notified.structuredContent?.data?.notified === 1, notified.structuredContent);
      const inbox = await db.query<{ user_id: string }>('SELECT user_id FROM notifications');
      check('real route: only the owner was notified', inbox.rows.length === 1 && inbox.rows[0].user_id === OWNER, inbox.rows);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const audit = await db.query<{ via: string; team_member_id: string }>("SELECT via, team_member_id FROM api_audit_log WHERE endpoint='/api/v1/notifications'");
      check('real route: the audit row says via mcp, under the agent', audit.rows.length === 1 && audit.rows[0].via === 'mcp' && audit.rows[0].team_member_id === AGENT, audit.rows);
      const used = await db.query<{ last_used_at: string | null }>('SELECT last_used_at FROM api_keys WHERE key_hash=$1', [hash(keys.agent)]);
      check('real route: last_used_at still recorded', !!used.rows[0]?.last_used_at);
      const restPost = realNotifications.POST as (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
      const restCall = await restPost(new NextRequest('http://localhost/api/v1/notifications', {
        method: 'POST',
        headers: { 'x-api-key': keys.agent, 'content-type': 'application/json', 'x-api-via': 'mcp' },
        body: JSON.stringify({ title: 'REST', message: 'Plain REST call' }),
      }), { params: Promise.resolve({}) });
      await new Promise((resolve) => setTimeout(resolve, 300));
      const restAudit = await db.query<{ via: string }>("SELECT via FROM api_audit_log WHERE request_body->>'title'='REST'");
      check('real route: a REST call is logged via rest, even when it claims mcp in a header', restCall.status === 201 && restAudit.rows[0]?.via === 'rest', restAudit.rows);

      // A key that stops working is refused at the door.
      await db.query("UPDATE team_members SET status='suspended' WHERE id=$1", [AGENT]);
      const suspended = await post({ jsonrpc: '2.0', id: 9, method: 'tools/list' }, legacyHeaders);
      check('door: a suspended member is 403', suspended.status === 403, suspended.status);
      await db.query("UPDATE team_members SET status='active' WHERE id=$1", [AGENT]);
      await db.query('UPDATE business_settings SET api_enabled=false');
      check('door: the workspace API switch closes MCP too', (await post({ jsonrpc: '2.0', id: 10, method: 'tools/list' }, legacyHeaders)).status === 403);
      await db.query('UPDATE business_settings SET api_enabled=true');
    } finally {
      await Promise.allSettled([agent.close(), agentModern.close(), readOnly.close(), admin.close(), owner.close()]);
    }
    await assistantProfileChecks(db, server.url);
  } finally {
    await server.close();
    await db.close();
  }
  if (failures.length) {
    console.error(`PM MCP server: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
    process.exitCode = 1;
  } else {
    console.log(`PM MCP server: ${passed} checks passed.`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack ?? e.message : e);
  process.exitCode = 1;
});
