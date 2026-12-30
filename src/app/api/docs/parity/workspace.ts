import type { EndpointDoc } from '../docs-data';

const OWNER = ["settings.manage (an Owner's key; every other member is refused, 403 owner_only)"];
const PEOPLE_OWNER = ["team.manage (an Owner's own key or connected AI tool; anyone else 403 owner_only, every agent key 403 people_only)"];
const PEOPLE_OWNER_NOTE = "Owner only, by role, and a person's own: a key whose member is not an Owner answers 403 owner_only, and an agent key (even one that works for an Owner) answers 403 people_only.";
const ANY_MEMBER = ['tasks.read (any member but a guest; no other scope needed)'];
const OWNER_NOTE = "Owner only, by role, as in Settings: a key whose member is not an Owner answers 403 owner_only, and the key must carry settings.manage (no role but Owner holds it on the API, so only an Owner's key can).";

const days = (name: string, description: string) => ({ name, type: 'number | null', required: false, description });

/** Pause every agent and workspace settings. */
export const WORKSPACE_ENDPOINTS: EndpointDoc[] = [
  // ─── Pause every agent ──────────────────────────────────────────────
  {
    method: 'GET', path: '/api/v1/agents/pause-all', group: 'Agent Setup', scopes: ['tasks.read (any member but a guest, 403 for a guest)'],
    description: 'Whether every agent in the workspace is paused (the kill switch in Settings > Security and on the Agents home). Answers { paused_at, paused_by: { id, name } }, both null while agents run. While paused, agent keys still read, beat and report telemetry; every other agent write answers 423 agents_paused. MCP: get_agents_pause.',
  },
  {
    method: 'PUT', path: '/api/v1/agents/pause-all', group: 'Agent Setup', scopes: OWNER,
    description: `Pauses (paused true) or resumes (false) every agent at once. People's keys are never paused, so an Owner's key can always resume them. Pausing again keeps when and by whom it was first paused. ${OWNER_NOTE} Answers { paused_at, paused_by }. MCP: set_agents_pause.`,
    body: [{ name: 'paused', type: 'boolean', required: true, description: 'true pauses every agent, false resumes them' }],
  },

  // ─── Retire, restore or delete an agent ─────────────────────────────
  {
    method: 'POST', path: '/api/v1/agents/:id/retire', group: 'Agent Setup', scopes: PEOPLE_OWNER,
    description: `Retires a company agent: it leaves AI Agents and pickers, and its history (time, comments, runs, activity, audit) stays. In one step it is suspended, its keys and delegations are revoked, it leaves AI server keys, inbox handling (an inbox it handled falls back to none, as before one was set) and the org chart, its open questions are withdrawn, its running and waiting runs are cancelled, its task claims and chat leases are freed and its timers finish now (a paused one at its pause). 409 orchestrates_agents, naming them, while it directs agents: move them to another orchestrator or to none first. 422 personal_agent for a personal assistant. Retiring it again changes nothing (already_retired true). ${PEOPLE_OWNER_NOTE} Answers { agent, already_retired, retired_at, keys_revoked, delegations_revoked, host_key_ids, inbox_ids, questions_withdrawn, run_ids, released_task_ids, chat_leases_released, time_entry_ids }. MCP: retire_agent.`,
  },
  {
    method: 'POST', path: '/api/v1/agents/:id/restore', group: 'Agent Setup', scopes: PEOPLE_OWNER,
    description: `Brings a retired agent back: active again, in AI Agents and pickers. Its keys stay revoked (make new ones), and it is not put back on AI server keys, inboxes or under an orchestrator. 409 not_retired for an agent that is not retired. ${PEOPLE_OWNER_NOTE} Answers { agent }. MCP: restore_agent.`,
  },
  {
    method: 'DELETE', path: '/api/v1/agents/:id', group: 'Agent Setup', scopes: PEOPLE_OWNER,
    description: `Deletes an agent for good, only when it has no history at all: no time entries, comments, runs, activity, questions, audit entries, task assignments, notifications or chat it sent (any record that names it, an install's own tables included). Its own setup (limits, owners, audience, keys, project and group membership, inbox handling) goes with it; its keys are revoked first. 409 has_history otherwise, with history (each { schema, table, column, label }): retire it instead. 409 orchestrates_agents while it directs agents. Cannot be undone. ${PEOPLE_OWNER_NOTE} Answers { deleted: true, agent: { id, name } }. MCP: delete_agent.`,
  },

  // ─── Workspace settings ─────────────────────────────────────────────
  {
    method: 'GET', path: '/api/v1/workspace/modules', group: 'Workspace', scopes: OWNER,
    description: `Settings > Features: which parts of the app the workspace uses. ${OWNER_NOTE} Answers { modules (the ids switched on), setupCompleted, setupCompletedAt }. MCP: get_workspace_modules.`,
  },
  {
    method: 'PUT', path: '/api/v1/workspace/modules', group: 'Workspace', scopes: OWNER,
    description: `Switches features to exactly the list sent (every id left out is switched off, for everyone). The same writer as Settings: a module whose requirements are off stays off (sales needs contacts; billing and team_pay need time), so read the answer. ${OWNER_NOTE} Answers the new state. MCP: set_workspace_modules.`,
    body: [
      { name: 'modules', type: 'string[]', required: true, description: 'Every module to have on: time, billing, team_pay, contacts, sales, portal, inbox, agents, credentials, webhooks' },
      { name: 'completeSetup', type: 'boolean', required: false, description: 'true marks first-run setup finished' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/workspace/brand', group: 'Workspace', scopes: OWNER,
    description: `Settings > Workspace > Brand and Sidebar. ${OWNER_NOTE} Answers { settings (as stored; null means the default), brand (resolved, defaults filled in), defaults }. MCP: get_workspace_brand.`,
  },
  {
    method: 'PATCH', path: '/api/v1/workspace/brand', group: 'Workspace', scopes: OWNER,
    description: `Changes only the brand fields sent, by the same checks and writer as Settings (null puts a text or color back to the default); everyone sees it on their next page load. Logos upload in Settings (multipart, not over the API). ${OWNER_NOTE} Answers as GET. MCP: update_workspace_brand.`,
    body: [
      { name: 'name', type: 'string | null', required: false, description: 'Up to 60 characters' },
      { name: 'tagline', type: 'string | null', required: false, description: 'Up to 60 characters' },
      { name: 'description', type: 'string | null', required: false, description: 'Up to 200 characters' },
      { name: 'brandColor', type: 'string | null', required: false, description: 'Hex color like #5B8A8A; the 50 to 700 scale is generated from it' },
      { name: 'brandShades', type: 'object | null', required: false, description: 'Shade to hex color, overriding the generated scale' },
      { name: 'accentColor', type: 'string | null', required: false, description: 'Hex color' },
      { name: 'invertLogoInSidebar', type: 'boolean', required: false, description: 'Show the logo inverted on the dark sidebar' },
      { name: 'showNameUnderLogo', type: 'boolean', required: false, description: 'Show the name under the logo' },
      { name: 'sidebarProjects', type: 'list|menu', required: false, description: 'How the sidebar shows projects' },
      { name: 'sidebarActiveProjects', type: 'boolean', required: false, description: 'Show the active projects section' },
      { name: 'sidebarSearch', type: 'boolean', required: false, description: 'Show the Search entry under Notifications (on by default); Ctrl K / Cmd K opens search either way' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/workspace/region', group: 'Workspace', scopes: OWNER,
    description: `Settings > Workspace > Region. ${OWNER_NOTE} Answers { region: { currency, locale, weekStart }, defaults }. MCP: get_workspace_region.`,
  },
  {
    method: 'PATCH', path: '/api/v1/workspace/region', group: 'Workspace', scopes: OWNER,
    description: `Changes only the fields sent, by the same checks and writer as Settings; every amount, date and week follows at once. ${OWNER_NOTE} Answers as GET. MCP: update_workspace_region.`,
    body: [
      { name: 'currency', type: 'string', required: false, description: 'ISO 4217, like USD or EUR' },
      { name: 'locale', type: 'string', required: false, description: 'A language tag, like en-US or de-DE' },
      { name: 'weekStart', type: '0|1|6', required: false, description: '1 Monday, 0 Sunday, 6 Saturday' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/workspace/working-days', group: 'Workspace', scopes: ['projects.read'],
    description: 'Settings > Workspace > Working days: what project and template dates follow until a project has a schedule_calendar of its own. Answers { ready, calendar: { weekdays, holidays, day_off } } with calendar null until someone sets it (Monday to Friday, no holidays). MCP: get_working_days.',
  },
  {
    method: 'PUT', path: '/api/v1/workspace/working-days', group: 'Workspace', scopes: OWNER,
    description: `Replaces the workspace's working days. No task moves: new dates follow them, and a run's dates change only when someone updates them. ${OWNER_NOTE} An agent key answers 403 people_only. Answers as GET. MCP: set_working_days.`,
    body: [
      { name: 'calendar', type: 'object|null', required: true, description: 'weekdays (one to seven distinct integers, Sunday 0 through Saturday 6), holidays (up to 366 YYYY-MM-DD dates) and day_off (next, previous, keep or null: where a date a template works out goes when it lands on a day off; null means next where steps have date rules). Null goes back to Monday to Friday.' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/projects/:id/schedule', group: 'Tasks', scopes: ['tasks.read'],
    description: 'Read a task’s date changes and delays in this project, newest first. Each event includes recorded_at, kind (dates, delay or resolved), note, previous_start, previous_due, start_date and due_date. MCP tool get_task_schedule_history takes project_id and task_id.',
    queryParams: [
      { name: 'task_id', type: 'uuid', description: 'Required. A live task in this project.' },
      { name: 'page', type: 'integer', description: 'Page number from 1.' },
      { name: 'limit', type: 'integer', description: 'Rows per page, 1 to 100. Defaults to 25.' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/projects/:id/schedule', group: 'Tasks', scopes: ['tasks.manage_all'],
    description: 'Preview returns policy, moves, conflicts, allowed and version without changing dates. Warn only moves the edited task. Consume uses spare time. Preserve keeps planned gaps. Both block on conflicts. Apply repeats the exact preview inputs and version and returns batch. The original caller can undo that batch until the next edit. A 409 means the schedule changed. Preview again. MCP tool plan_project_schedule takes project_id and this body in plan.',
    body: [
      { name: 'action', type: 'preview | apply | undo', required: true, description: 'Preview before applying. Undo takes only action and batch.' },
      { name: 'change', type: 'object', required: false, description: 'Preview and apply require id (task UUID), start_date and due_date. Each date is YYYY-MM-DD or null.' },
      { name: 'original', type: 'object', required: false, description: 'Preview and apply require the current start_date and due_date, each YYYY-MM-DD or null.' },
      { name: 'reason', type: 'string', required: false, description: 'Required for preview and apply. Up to 1000 characters, recorded with changed tasks.' },
      { name: 'version', type: 'string', required: false, description: 'Apply only. Use the version returned by the preview.' },
      { name: 'batch', type: 'uuid', required: false, description: 'Undo only. Use the batch returned by apply.' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/project-experience', group: 'Workspace', scopes: ['projects.read'],
    description: 'Read the applicable workspace policy, shared project views, your personal views and your own preferences for every project (member). A choice in member wins over the one set for the project, and one in personal wins over both, unless the workspace turned personal choices off (pins false). Each scope has its own revision, initially zero. Omit projectId for the current workspace policy and member. An Owner then also gets the workspace history and the IDs of visible projects with overrides. A pending migration returns ready false. MCP tool get_project_experience.',
    queryParams: [{ name: 'projectId', type: 'uuid', description: 'A project you can open. Required for project and personal settings.' }],
  },
  {
    method: 'PUT', path: '/api/v1/project-experience', group: 'Workspace',
    scopes: ['projects.read or a broader project grant for personal and member, projects.manage for project, settings.manage for workspace'],
    description: 'Replace one document. Read it first to preserve other saved views. Saving member clears what your single projects remembered for each choice that changed. A stale revision returns 409. Workspace changes require an Owner and cannot be made by an agent. MCP tool set_project_experience takes this body in change.',
    body: [
      { name: 'scope', type: 'workspace | project | personal | member', required: true, description: 'Which settings to replace.' },
      { name: 'revision', type: 'integer', required: true, description: 'Current revision of that scope.' },
      { name: 'projectId', type: 'uuid', required: false, description: 'Required for project and personal settings.' },
      { name: 'settings', type: 'object', required: false, description: 'For project or personal, optional start overrides and up to 30 views with id, name, start (layout, scope, group) and filters (status, priority, assigneeIds, tags and optional initiativeIds and unread). For member, only start with landing, layout, group, scope and foldDone. Use {} to reset.' },
      { name: 'defaults', type: 'object', required: false, description: 'Workspace only. Set landing (overview or tasks), layout (board, list, calendar or timeline), group (section or status), scope (mine or everyone), and booleans foldDone, priority, updated, showTags, showSection, assignMe and pins. Start overrides may set any subset except pins.' },
      { name: 'apply', type: 'all | new', required: false, description: 'Workspace only. Apply to all projects or only those created after this change.' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/workspace/projects-mode', group: 'Workspace', scopes: ['projects.read'],
    description: 'Settings > Workspace > Projects: whether the workspace uses its home project. The home project (is_home: true on project reads) holds work that belongs to no client project: internal tasks, follow-ups, reminders. It is internal (no client, portal or invoices; time on it is always internal), cannot go to Trash, be archived or completed, and triage files work with no fitting project on it (shared inboxes only). Every active person but a guest can open it, and so can agents that handle a shared inbox (as project members the app keeps in step); anyone else is added as on any project. Answers { ready (false before the migration), mode (projects_and_home, the default; projects_only; or home_only, where the app shows the home project alone), home_in_use, home_project: { id, name } or null }. Any key that reads projects. MCP: get_projects_mode.',
  },
  {
    method: 'PUT', path: '/api/v1/workspace/projects-mode', group: 'Workspace', scopes: OWNER,
    description: `projects_and_home shows the home project first in lists and pickers (made when missing); projects_only hides it everywhere (project lists leave it out unless include_home=true), never deletes it, and its tasks come back when switched back. home_only makes the app show the home project alone: the sidebar lists its tabs in place of Projects and pickers offer only it; the other projects are hidden in the app, not deleted, and API and MCP reads still list them. A person's decision: an agent's key answers 403 people_only. ${OWNER_NOTE} Answers as GET. MCP: set_projects_mode.`,
    body: [
      { name: 'mode', type: "'projects_and_home'|'projects_only'|'home_only'", required: true, description: 'projects_and_home (the default), projects_only or home_only.' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/workspace/data-retention', group: 'Workspace', scopes: OWNER,
    description: `Keeping data (Settings > Security): how long webhook deliveries, agent uptime history, agent events, agent runs and chat message text are kept, in days, or null to keep forever. ${OWNER_NOTE} MCP: get_data_retention.`,
  },
  {
    method: 'PUT', path: '/api/v1/workspace/data-retention', group: 'Workspace', scopes: OWNER,
    description: `Changes the settings sent and leaves the rest; a daily job applies them (preview a shorter one with POST /api/v1/workspace/retention-preview first). Each has its own minimum (422 names it). ${OWNER_NOTE} Answers every setting. MCP: update_data_retention.`,
    body: [
      days('webhook_retention_days', 'Webhook deliveries'),
      days('agent_health_history_days', 'Agent uptime history'),
      days('agent_activity_retention_days', 'Agent events'),
      days('agent_run_retention_days', 'Agent runs'),
      days('chat_retention_days', 'Chat message text'),
    ],
  },

  // ─── Audit ──────────────────────────────────────────────────────────
  {
    method: 'GET', path: '/api/v1/workspace/audit-settings', group: 'Audit Log', scopes: OWNER,
    description: `Keeping the log (Settings > Security): { retention_days (null keeps rows forever), redact_keys (the workspace's own field names to redact beside the built-in list) }. ${OWNER_NOTE} MCP: get_audit_settings.`,
  },
  {
    method: 'PUT', path: '/api/v1/workspace/audit-settings', group: 'Audit Log', scopes: OWNER,
    description: `Changes the audit log's retention or redacted field names (send at least one); the change is itself audited. ${OWNER_NOTE} Answers { retention_days, redact_keys }. MCP: update_audit_settings.`,
    body: [
      days('retention_days', '30 to 3650, or null to keep rows forever'),
      { name: 'redact_keys', type: 'string[]', required: false, description: 'Replaces the workspace\'s own field names to redact (letters, numbers, dots, dashes, underscores; up to 100)' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/workspace/retention-preview', group: 'Audit Log', scopes: OWNER,
    description: `Before a shorter keep period is saved: about how many rows each period sent would remove at the next daily cleanup. Changes nothing. ${OWNER_NOTE} Answers { rows: { <setting>: count | null } }. MCP: preview_retention.`,
    body: [
      days('webhook_retention_days', 'Days being considered'),
      days('agent_health_history_days', 'Days being considered'),
      days('agent_activity_retention_days', 'Days being considered'),
      days('agent_run_retention_days', 'Days being considered'),
      days('chat_retention_days', 'Days being considered'),
      days('audit_retention_days', 'Days being considered for the audit log'),
    ],
  },

  // ─── API keys ───────────────────────────────────────────────────────
  {
    method: 'GET', path: '/api/v1/workspace/key-settings', group: 'API Keys', scopes: OWNER,
    description: `How long a new agent key lasts: { agent_key_lifetime_days } (null: until revoked, the default). ${OWNER_NOTE} MCP: get_key_settings.`,
  },
  {
    method: 'PATCH', path: '/api/v1/workspace/key-settings', group: 'API Keys', scopes: OWNER,
    description: `Sets how long a new agent key lasts. Keys made before keep their own expiry. ${OWNER_NOTE} Answers { agent_key_lifetime_days }. MCP: update_key_settings.`,
    body: [days('agent_key_lifetime_days', '1 to 3650, or null for until revoked')],
  },
  {
    method: 'GET', path: '/api/v1/workspace/key-settings/personal', group: 'API Keys', scopes: ANY_MEMBER,
    description: "How long a person's new key lasts unless they choose otherwise, and for anyone but an Owner the longest they may choose: { personal_key_lifetime_days } (null: until revoked, no limit). Any member reads it, as the New key dialog does. MCP: get_personal_key_settings.",
  },
  {
    method: 'PATCH', path: '/api/v1/workspace/key-settings/personal', group: 'API Keys', scopes: OWNER,
    description: `Sets how long a person's new key lasts. Keys made before keep their own expiry. ${OWNER_NOTE} Answers { personal_key_lifetime_days }. MCP: update_personal_key_settings.`,
    body: [days('personal_key_lifetime_days', '1 to 3650, or null for until revoked with no limit')],
  },

  // ─── Webhooks ───────────────────────────────────────────────────────
  {
    method: 'GET', path: '/api/v1/workspace/webhook-retries', group: 'Webhook Endpoints', scopes: OWNER,
    description: `Whether failed webhook deliveries are retried. On by default: this turns them on by itself once the host has what they need, unless an Owner turned them off. ${OWNER_NOTE} Answers { on, source (app, env or null), turnedOff, appKey, appUrl, vault }. MCP: get_webhook_retries.`,
  },
  {
    method: 'PUT', path: '/api/v1/workspace/webhook-retries', group: 'Webhook Endpoints', scopes: OWNER,
    description: `on true sets retries up (a new scheduler secret, kept by the server and never answered; 409 says what the host lacks); false turns them off until an Owner turns them on again. ${OWNER_NOTE} Answers as GET. MCP: set_webhook_retries.`,
    body: [{ name: 'on', type: 'boolean', required: true, description: 'true turns retries on, false off' }],
  },

  // ─── Quick search ───────────────────────────────────────────────────
  {
    method: 'GET', path: '/api/v1/search', group: 'Workspace',
    scopes: ['any one of tasks.read, projects.read, team.read, contacts.read, inbound_email.read; each group needs its own'],
    description: "Quick search, as Ctrl K in the app: up to five tasks (by title), projects (name), people (name or email; a guest finds only the people on their projects, by name), contacts (name, email or company) and email conversations (subject), best match first (exact, then starts with, then newest). Answers { tasks, projects, people, contacts, emails }, each a list of { id, title, detail, href } (detail: a task's project, a contact's company, an email's inbox). Each group is read as its own list route reads it: tasks and projects only on projects the member reaches, contacts without contacts.read_all only those linked to their projects, email only from inboxes they read, and nothing in Trash. A group whose scope the key lacks answers empty. An agent acting for someone else (X-Act-For) finds no email. Read only. MCP: search_workspace.",
    queryParams: [{ name: 'q', type: 'string', description: 'The text to search for (required, up to 100 characters)' }],
  },
];
