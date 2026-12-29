import type { AssistantSwitches } from '../assistant';
import { actionRules } from '../assistant-actions';

/**
 * The personal assistant's extra gate. Both REST and MCP use these route
 * names. The handler still checks its own key, member and object permissions.
 * Only named operations pass, so adding a route never gives an assistant a
 * new power by accident. See docs/agents/assistant-actions.md.
 */
type Body = Record<string, unknown>;
type Policy = (body: Body, query: URLSearchParams) => string[] | null;
const routes = new Map<string, Policy>();

function allow(actions: string[] | Policy, ...keys: string[]) {
  const policy = typeof actions === 'function' ? actions : () => [...actions];
  for (const key of keys) routes.set(key, policy);
}

function record(value: unknown): Body {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Body : {};
}

const nonempty = (value: unknown) => Array.isArray(value) && value.length > 0;

// The agent's working connection, its own notifications, run reporting,
// private replies and discovery. Their normal route guards still apply.
allow([],
  'GET agents/me/status', 'GET agents/me/assistant-receipts/:', 'POST agents/me/assistant-receipts/:/withdraw', 'GET agents/me/context', 'PUT agents/me/assistant-support', 'PUT agents/me/assistant-routines/:/outcome', 'GET mcp/tools',
  'GET workspace/projects-mode', 'GET workspace/working-days', 'GET groups', 'GET groups/:', 'GET groups/:/members',
  'GET ai-budgets/mine', 'POST agents/heartbeat', 'POST agent-activities',
  'GET agents/runs', 'GET agents/runs/:', 'GET agents/runs/:/tree', 'POST agents/runs', 'PATCH agents/runs/:', 'POST agents/runs/:/finish',
  'GET notifications', 'GET notifications/:', 'PATCH notifications/:', 'GET notifications/groups',
  'POST notifications/done', 'POST notifications/mark-all-read', 'GET notifications/snoozes', 'POST notifications/snoozes',
  'GET chat/messages', 'POST chat/messages', 'GET chat/messages/:', 'GET chat/conversations/:',
  'POST chat/messages/:/start', 'POST chat/messages/:/progress', 'POST chat/messages/:/transcript', 'POST chat/messages/:/finish',
  'POST chat/messages/:/claim', 'POST chat/messages/:/extend', 'POST chat/messages/:/release',
  'POST chat/messages/:/reply', 'POST chat/messages/:/handled',
  'POST chat/conversations/:/claim', 'POST chat/conversations/:/extend', 'POST chat/conversations/:/release', 'POST chat/conversations/:/typing',
  'GET assistant/messages', 'GET assistant/messages/:', 'POST assistant/messages/:/reply', 'POST assistant/messages/:/handled');
// An unfiltered feed includes other resources. The personal chat poller
// explicitly asks for its own messages, including while work is on hold.
allow((_, query) => query.getAll('types').length === 1 && query.get('types') === 'chat.message'
  && [...query.keys()].every(key => ['types', 'since', 'limit', 'wait'].includes(key)) ? [] : null, 'GET events');
allow(['chat.attachments.read'], 'GET chat/messages/:/attachments/:');
allow(body => ['chat.attachments.read', 'files.read', 'files.upload', body.project_id ? 'projects.read' : 'tasks.read'],
  'POST chat/messages/:/attachments/:/share');
allow(['questions.read'], 'GET questions', 'GET questions/:', 'GET approvals', 'GET approvals/:');
// Questions can embed executable actions (e.g. changing project settings).
allow((body) => body.action ? null : [], 'POST questions');
// Only one it asked itself: the handler checks who is asking.
allow([], 'POST questions/:/cancel');

allow(['team.read'], 'GET team-members', 'GET team-members/:');
allow(['projects.read'], 'GET projects', 'GET projects/:', 'GET team-members/:/profile', 'GET agents/me/projects', 'GET projects/:/agents');
const projectFields = new Set(['name', 'description', 'color', 'status', 'start_date', 'due_date', 'project_brief', 'delivery_health', 'health_note']);
// POST's parsed schema includes defaults even when the caller supplied just a name.
const projectDefaults: Body = {
  hourly_tracking: false, time_tracking_enabled: false, client_time_billing: 'included', autonomous_enabled: false,
  auto_merge_enabled: false, integration_branch: 'dev', production_branch: 'main', suggestions_per_cycle: 3,
  suggestion_queue_cap: 10, audit_interval_hours: 4,
};
allow((body) => {
  if (body.status === 'archived' || nonempty(body.member_ids)) return null;
  const extra = Object.keys(body).filter((key) => !projectFields.has(key) && !['member_ids', 'contact', 'contact_id'].includes(key));
  if (extra.some((key) => !Object.hasOwn(projectDefaults, key) || body[key] !== projectDefaults[key])) return null;
  return body.contact || body.contact_id ? ['projects.edit', 'contacts.edit'] : ['projects.edit'];
}, 'POST projects');
allow((body) => body.status === 'archived' || Object.keys(body).some((key) => !projectFields.has(key)) ? null : ['projects.edit'], 'PATCH projects/:');
allow(['sections.read'], 'GET projects/:/initiatives');
allow(['sections.read', 'entries.read', 'project_context.read'], 'GET projects/:/initiatives/:');
allow(['sections.edit'], 'POST projects/:/initiatives', 'PATCH projects/:/initiatives/:');
allow(['entries.read'], 'GET projects/:/initiatives/:/entries');
allow(['entries.edit'], 'POST projects/:/initiatives/:/entries', 'PATCH projects/:/initiatives/:/entries/:');
allow(['goals.read'], 'GET projects/:/goals', 'GET projects/:/goals/:');
allow(['goals.edit'], 'POST projects/:/goals', 'PATCH projects/:/goals/:');
allow(['project_context.read'], 'GET projects/:/context', 'GET projects/:/context/search');
allow(['project_context.write'], 'POST projects/:/context', 'PATCH projects/:/context/:');

function contextReads(scopes: string[]) {
  if (!scopes.length) return ['memory.read', 'project_context.read'];
  const project = (scope: string) => scope === 'project' || scope === 'initiative';
  return [...(scopes.some((scope) => !project(scope)) ? ['memory.read'] : []), ...(scopes.some(project) ? ['project_context.read'] : [])];
}
allow((_, query) => contextReads([query.get('scope_type') ?? 'member']), 'GET context');
allow((_, query) => contextReads((query.get('scope_types') ?? '').split(',').map((scope) => scope.trim()).filter(Boolean)), 'GET context/search');
allow((body) => {
  if (body.scope_type === 'project' || body.scope_type === 'initiative') return ['project_context.write'];
  return body.scope_type === undefined || body.scope_type === 'member' || body.scope_type === 'agent' ? ['memory.write'] : null;
}, 'POST context');

allow(['tasks.read'], 'GET tasks', 'GET tasks/next', 'GET tasks/:/reviews', 'GET tasks/:/subtasks', 'GET tasks/:/acceptance-criteria');
allow(['tasks.read', 'comments.read', 'questions.read'], 'GET tasks/:');
allow(['tasks.read', 'comments.read', 'questions.read', 'projects.read', 'sections.read', 'project_context.read', 'memory.read', 'files.read'], 'GET tasks/:/brief');
allow(['tasks.read', 'inbox.read'], 'GET tasks/:/messages', 'GET tasks/:/emails');
allow((body) => [
  'tasks.create',
  ...(nonempty(body.assignee_ids) ? ['tasks.assign'] : []),
  ...(body.parent_task_id ? ['subtasks.edit'] : []),
  ...(body.occurrence_note ? ['comments.create'] : []),
], 'POST tasks');
allow((body) => {
  if (body.lost_access === 'add_to_project' || body.acceptance_criteria !== undefined) return null;
  const actions = ['tasks.edit'];
  if (body.assignee_ids !== undefined || body.reviewer_id !== undefined || body.lost_access === 'unassign') actions.push('tasks.assign');
  if (body.parent_task_id !== undefined) actions.push('subtasks.edit');
  if (body.project_id) actions.push('tasks.create');
  return actions;
}, 'PATCH tasks/:');
allow((body) => body.mode === 'assign' ? ['tasks.assign', 'tasks.edit'] : ['tasks.assign', 'tasks.create', 'subtasks.edit'], 'POST tasks/:/delegate');
allow(['tasks.edit'], 'POST tasks/reorder', 'POST tasks/:/acceptance-criteria', 'PATCH tasks/:/acceptance-criteria/:');
allow(['tasks.read'], 'POST tasks/:/claim', 'POST tasks/:/claim/extend', 'DELETE tasks/:/claim');
allow(['subtasks.edit', 'tasks.create'], 'POST tasks/:/subtasks');
allow(['subtasks.edit', 'tasks.edit'], 'PATCH tasks/:/subtasks/:', 'PUT tasks/:/subtasks/reorder');
allow(['comments.read'], 'GET tasks/:/comments');
allow(['comments.create'], 'POST tasks/:/comments');
allow(['tasks.read', 'files.read'], 'GET tasks/:/files/:/content');
allow(['inbox.read', 'files.read'], 'GET inbox/messages/:/attachments/:/content');
allow(['files.read'], 'GET tasks/:/files', 'GET tasks/:/files/:', 'GET tasks/:/files/:/url', 'GET entity-files', 'GET entity-files/:');
allow(['files.upload'], 'POST tasks/:/files/uploads', 'POST entity-files');
allow((body) => {
  if (body.email_attachment_id) return ['files.upload', 'files.read', 'inbox.read'];
  return body.entity_file_id ? ['files.upload', 'files.read'] : ['files.upload'];
}, 'POST tasks/:/files');
allow(['reminders.read'], 'GET reminders', 'GET reminders/:');
allow((body) => body.source_message_id ? ['reminders.create', 'inbox.read'] : ['reminders.create'], 'POST reminders');
allow(['reminders.edit'], 'PATCH reminders/:');

allow(['templates.read'], 'GET task-templates', 'GET task-templates/:', 'GET task-templates/schema', 'GET task-templates/:/runs',
  'GET task-templates/drafts', 'GET task-templates/drafts/:', 'POST task-templates/:/preview');
allow(['templates.edit', 'templates.read'], 'POST task-templates', 'PATCH task-templates/:', 'POST task-templates/validate');
// A stored template or repeat may include assigned work and children even
// when the caller didn't include either in the body of this request.
function templateRun(body: Body) {
  return ['templates.read', 'tasks.create', 'tasks.assign', 'subtasks.edit', ...(body.create_initiative ? ['sections.edit'] : [])];
}
allow(templateRun, 'POST task-templates/:/run', 'POST task-templates/:/drafts');
allow(['templates.read'], 'GET task-templates/runs', 'GET task-templates/runs/:', 'GET task-templates/runs/:/changes', 'GET template-groups', 'GET template-groups/:');
allow(['templates.edit'], 'POST template-groups', 'PATCH template-groups/:', 'POST template-groups/:/restore', 'PUT task-templates/:/group');
allow(['templates.read', 'tasks.edit'], 'POST task-templates/runs/:/reflow', 'POST task-templates/runs/:/changes/:/undo');
allow((body) => ['templates.read', 'tasks.edit', ...(body.roles ? ['tasks.assign' as const] : [])], 'POST task-templates/runs/:/change');
allow(['templates.read', 'tasks.edit'], 'PUT task-templates/runs/:/changes/:/delay');
allow(['tasks.read'], 'GET delay-reasons', 'GET tasks/:/delays', 'GET delays', 'GET delays/:', 'GET delays/report');
allow(['tasks.edit'], 'POST tasks/:/delays', 'POST delays/:/correct');
allow(['templates.edit'], 'POST delay-reasons', 'PATCH delay-reasons/:', 'PATCH delay-reasons/settings');
allow(['schedules.read'], 'GET schedules', 'GET schedules/:', 'GET schedules/:/occurrences', 'GET tasks/:/repeat', 'GET task-templates/:/schedules', 'GET projects/:/schedule');
allow(['recurring.edit', 'tasks.create', 'tasks.assign', 'subtasks.edit'], 'PUT tasks/:/repeat');
allow((body) => ['schedules.edit', ...templateRun(body)], 'POST task-templates/:/schedules');
allow((body) => ['schedules.edit', 'recurring.edit', ...templateRun(body)], 'PATCH schedules/:');
allow((body) => body.action === 'preview' ? ['schedules.read'] : ['schedules.edit', 'tasks.edit'], 'POST projects/:/schedule');

allow(['time.read'], 'GET projects/:/time-entries', 'GET projects/:/time-entries/:');
allow((body) => body.end_time ? ['time.edit'] : ['timers.manage'], 'POST projects/:/time-entries');
allow((body) => body.end_time !== undefined || body.segments !== undefined ? ['time.edit', 'timers.manage'] : ['time.edit'], 'PATCH projects/:/time-entries/:');
allow(['timers.manage'], 'POST projects/:/time-entries/:/pause', 'POST projects/:/time-entries/:/resume', 'POST projects/:/time-entries/:/stop');

allow(['inbox.read'], 'GET inbox/signal', 'GET inbox/messages', 'GET inbox/messages/:', 'GET inbox/count', 'GET inbox/threads', 'GET inbox/threads/:',
  'GET inbox/memberships', 'GET inbox/questions', 'GET inbox/senders', 'GET inbox/sender-rules', 'GET inbox/triage/unsummarized');
allow(['inbox.read', 'files.read'], 'GET inbox/messages/:/attachments/:/url');
allow(['inbox.read', 'inbox.triage'], 'GET inbox/queue', 'GET inbox/plans', 'POST inbox/triage/mark-summarized',
  'POST inbox/sender-rules', 'PATCH inbox/sender-rules/:');
allow(['inbox.read', 'inbox.triage', 'files.read'], 'PATCH inbox/messages/:/attachments/:');
allow(['inbox.read', 'inbox.triage', 'projects.read', 'tasks.read', 'reminders.read'], 'GET inbox/messages/:/context');
allow(['inbox.read', 'inbox.drafts'], 'GET inbox/reply-drafts', 'PUT inbox/reply-drafts/:');
allow((body) => [
  'inbox.read', 'inbox.triage',
  ...(body.suggested_reply ? ['inbox.drafts'] : []),
  ...(nonempty(body.links) ? ['tasks.read'] : []),
], 'POST inbox/messages/:/triage');
allow((body) => [
  'tasks.create', 'inbox.read', 'inbox.triage',
  // Existing Inbox policy chooses defaults. [] opts out of assignment.
  ...(nonempty(body.assignee_ids) ? ['tasks.assign'] : []),
], 'POST inbox/messages/:/tasks');

const planRoute = 'POST inbox/messages/:/plan';

function planItemActions(item: Body): string[] | null {
  switch (item.type) {
    case 'create_task': return [
      'tasks.create',
      ...(item.suggested_assignee_id ? ['tasks.assign'] : []),
      ...(item.parent_task_id || item.parent_item !== undefined ? ['subtasks.edit'] : []),
      ...(nonempty(item.attachment_ids) ? ['files.read', 'files.upload'] : []),
    ];
    case 'update_task': return record(item.changes).project_id ? ['tasks.edit', 'tasks.create'] : ['tasks.edit'];
    case 'link_task': return ['tasks.read'];
    case 'comment': return ['comments.create'];
    case 'attach_file': return ['files.read', 'files.upload'];
    case 'add_reminder': return ['reminders.create'];
    case 'update_reminder':
    case 'complete_reminder': return ['reminders.edit'];
    case 'add_context': return ['project_context.write'];
    case 'create_lead':
    case 'log_interaction': return ['leads.edit'];
    case 'create_contact': return ['contacts.edit'];
    case 'reply_owed':
    case 'ask':
    case 'mute_conversation':
    case 'file_project': return [];
    // Reversals, sender mapping administration and future item types.
    default: return null;
  }
}

/** Triage, and what each suggested item takes. */
function planActionsOf(items: unknown): string[] | null {
  const actions = ['inbox.read', 'inbox.triage'];
  if (items === undefined) return actions;
  if (!Array.isArray(items)) return null;
  for (const value of items) {
    const item = planItemActions(record(value));
    if (!item) return null;
    actions.push(...item);
  }
  return [...new Set(actions)];
}
allow((body) => planActionsOf(body.items), planRoute);
// Asked for in the chat: suggestions that wait, so the same as a plan's.
allow((body) => planActionsOf(body.add), 'POST inbox/threads/:/plan-changes');
allow(['inbox.read', 'inbox.triage'], 'POST inbox/plan-changes/:/undo');

allow(['communications.read'], 'GET projects/:/communications');
// Only the approved plain text to the verified primary contact. The schema
// requires type on execution. MCP discovery has no arguments yet.
allow((body) => body.type === undefined || body.type === 'project_summary' ? ['communications.send'] : null, 'POST projects/:/client-notifications');
allow(['portal.read', 'files.read'], 'GET projects/:/portal/updates', 'GET projects/:/portal/updates/:/attachments');
allow(['portal.publish'], 'POST projects/:/portal/updates');

allow(['contacts.read'], 'GET contacts', 'GET contacts/:', 'GET contacts/:/emails', 'GET projects/:/contacts', 'GET projects/:/contacts/:');
allow(['contacts.edit'], 'POST contacts', 'PATCH contacts/:', 'POST contacts/:/photo');
allow((body) => body.is_primary_client ? null : ['contacts.edit'], 'POST projects/:/contacts');
allow((body) => body.is_primary_client !== undefined ? null : ['contacts.edit'], 'PATCH projects/:/contacts/:');
allow(['leads.read'], 'GET leads', 'GET leads/:', 'GET leads/:/interactions', 'GET leads/:/interactions/:', 'GET leads/:/fields', 'GET leads/:/fields/:');
allow(['leads.read', 'contacts.read'], 'GET leads/:/contacts', 'GET leads/:/contacts/:');
allow(['leads.edit', 'contacts.edit'], 'POST leads/:/contacts', 'PATCH leads/:/contacts/:');
allow(['leads.edit'], 'POST leads/:/interactions', 'PATCH leads/:/interactions/:');
function changeLead(body: Body) {
  if (body.status === 'won' || body.assigned_to) return null;
  return body.contact_id ? ['leads.edit', 'contacts.edit'] : ['leads.edit'];
}
allow((body) => nonempty(body.member_ids) ? null : changeLead(body), 'POST leads');
allow((body) => body.member_ids !== undefined || body.assigned_to !== undefined ? null : changeLead(body), 'PATCH leads/:');
allow(['leads.convert', 'projects.edit', 'contacts.edit'], 'POST leads/:/convert');
allow(['proposals.read'], 'GET leads/:/proposals', 'GET leads/:/proposals/:');
// The create schema fills in draft status and nulls. Updates never set or
// clear those fields. The PATCH itself also guards the saved proposal.
const proposalText = new Set(['title', 'description']);
const proposalDefaults: Body = { status: 'draft', estimated_value: null, sent_at: null };
allow((body) => Object.keys(body).every(key => proposalText.has(key)
  || (Object.hasOwn(proposalDefaults, key) && body[key] === proposalDefaults[key])) ? ['proposals.edit'] : null, 'POST leads/:/proposals');
allow((body) => Object.keys(body).every(key => proposalText.has(key)) ? ['proposals.edit'] : null, 'PATCH leads/:/proposals/:');

allow(['invoices.read'], 'GET invoices', 'GET projects/:/invoices', 'GET projects/:/invoices/:', 'GET projects/:/invoices/:/payments', 'GET projects/:/unbilled-hours');
allow(['invoices.draft'], 'POST projects/:/invoice-drafts', 'POST projects/:/invoice-drafts/:');
allow(['invoices.notices'], 'GET billing/draft-notices', 'POST billing/draft-notices/relayed');
allow(['retainers.read', 'invoices.read'], 'GET projects/:/retainers');
allow(['reports.read', 'invoices.read'], 'GET billing/earned-work');

const mailAliases = new Map<string, string>();
for (const suffix of ['GET ', 'GET /:', 'GET /:/attachments/:/url', 'PATCH /:/attachments/:', 'POST /:/tasks', 'POST /:/triage']) {
  mailAliases.set(suffix.replace(' ', ' inbound-emails'), suffix.replace(' ', ' inbox/messages'));
}
for (const suffix of ['GET signal', 'GET questions', 'GET reply-drafts', 'PUT reply-drafts/:', 'GET sender-rules', 'POST sender-rules',
  'GET senders', 'GET triage/unsummarized', 'POST triage/mark-summarized']) {
  mailAliases.set(suffix.replace(' ', ' inbound-emails/'), suffix.replace(' ', ' inbox/'));
}

const identifier = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\{\w+\}|\[\w+\])$/i;

function routeFor(method: string, path: string) {
  const question = path.indexOf('?');
  const pathname = question < 0 ? path : path.slice(0, question);
  if (!pathname.startsWith('/api/v1/')) return null;
  const route = pathname.slice('/api/v1/'.length).replace(/\/$/, '').split('/')
    .map((part) => identifier.test(part) ? ':' : part).join('/');
  // Keep legacy aliases explicit. Modern-only endpoints such as /plan
  // have no alias, even if a future handler has the same suffix.
  const key = `${method.toUpperCase()} ${route.replace(/^(chat\/messages\/:\/attachments\/)\d+(?=\/share$|$)/, '$1:')}`;
  if (/^PUT agents\/me\/assistant-routines\/(triage|open-asks|email-summary|invoice-drafts)\/outcome$/.test(key)) return 'PUT agents/me/assistant-routines/:/outcome';
  return mailAliases.get(key) ?? key;
}

export function isAssistantPlan(method: string, path: string) {
  return routeFor(method, path) === planRoute;
}

/** Preserve the plan validation contract. A disabled route or unsupported
 * item still uses the ordinary access error.
 */
export function disabledAssistantPlanItems(method: string, path: string, body: unknown, switches: AssistantSwitches, planActions: string[] = []) {
  const problems: { index: number; reason: string }[] = [];
  if (!switches.sort_inbox || routeFor(method, path) !== planRoute) return problems;
  const items = record(body).items;
  if (!Array.isArray(items)) return problems;
  for (const [index, value] of items.entries()) {
    const actions = planItemActions(record(value));
    if (!actions) return [];
    for (const setting of new Set(actions.filter(id => !planActions.includes(id)).map(id => actionRules[id].setting))) {
      if (!switches[setting]) problems.push({ index, reason: `assistant_switch_off_${setting}` });
    }
  }
  return problems;
}

const draftOnly = new Set(['GET inbox/messages/:', 'GET inbox/signal', 'GET inbox/reply-drafts', 'PUT inbox/reply-drafts/:']);

/** All listed actions are required. [] keeps the normal platform checks.
 * null is unavailable to personal assistants, including an unknown v1 route.
 */
export function assistantRouteActions(method: string, path: string, body?: unknown, actions?: string[]): string[] | null {
  const routeKey = routeFor(method, path);
  if (!routeKey) return null;
  const question = path.indexOf('?');
  // These handlers limit every read to an explicitly requested draft when sorting is off.
  if (actions?.includes('inbox.drafts') && !actions.includes('inbox.read') && draftOnly.has(routeKey)) return ['inbox.drafts'];
  const policy = routes.get(routeKey);
  return policy ? policy(record(body), new URLSearchParams(question < 0 ? '' : path.slice(question + 1))) : null;
}

/** The fields that close a route the assistant may otherwise use, each on its own. Empty when the whole route is closed. */
export function assistantRefusedFields(method: string, path: string, body: unknown): string[] {
  if (!assistantRouteActions(method, path)) return [];
  return Object.entries(record(body)).filter(([field, value]) => !assistantRouteActions(method, path, { [field]: value })).map(([field]) => field);
}
