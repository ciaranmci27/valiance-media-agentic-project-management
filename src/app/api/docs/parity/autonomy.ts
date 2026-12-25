import type { EndpointDoc } from '../docs-data';

const AGENT_ID = { name: 'id', type: 'uuid', required: true, description: "The agent's member id" };
const PEOPLE = 'People only: an agent\'s key is refused (403 people_only), so an agent never raises its own autonomy.';
const VIEW = 'Answers the view as GET does.';

/** Autonomy levels (2026-12-05): how much each agent asks before it changes things. */
export const AUTONOMY_ENDPOINTS: EndpointDoc[] = [
  {
    method: 'GET', path: '/api/v1/agents/:id/autonomy', group: 'Agent Setup', scopes: ['team.read'], params: [AGENT_ID],
    description: "How much an agent asks before it changes things, as its Abilities tab (or AI Agents > Your assistant) shows it: { agent_id, name, personal, level, set_by { id, name } | null, set_at, asks_for, outside_content_until, may_set, can_request, open_request { approval_ids, asked [{ id, name }], requested_by, requested_at } | null, approved_30d { '2', '3', '4', '5' }, hint { approved, next_level, needs_request } | null }. level is ask_all (Ask me first: every change asks), ask_risky (Ask for risky things, the default: emailing clients, posting outside the company, money, deleting and access ask) or autonomous (Fully autonomous: money, deleting and access still ask, and outward changes too for 60 minutes after it read outside content). asks_for lists the risk classes that ask now (2 internal, 3 outward, 4 money, 5 deleting, access and keys). may_set is what you may choose: anyone who manages the agent ask_all and ask_risky, whoever holds agents.autonomy all three. hint (Trust more) is shown to its managers after 5 or more approved writes in 30 days that the next level would have let through, unless dismissed in the last 30 days. Another person's assistant reads as missing (404) unless you manage it. 503 migration_pending before the database update. MCP: get_agent_autonomy.",
  },
  {
    method: 'PUT', path: '/api/v1/agents/:id/autonomy', group: 'Agent Setup', scopes: ['team.read (who may set what is decided inside)'], params: [AGENT_ID],
    body: [{ name: 'level', type: 'string', required: true, description: 'ask_all, ask_risky or autonomous' }],
    description: `Sets how much an agent asks. Anyone who manages it (an Owner, team.manage, its owners, an assistant's own person) sets ask_all or ask_risky, and can always lower it (403 not_your_agent otherwise); autonomous needs agents.autonomy on the key and its member (403 autonomy_needs_permission), and a holder may set any level on any agent. Recorded as set_by and set_at, and in the audit log. Setting autonomous closes any open request for it. ${PEOPLE} 503 migration_pending before the database update. ${VIEW} MCP: set_agent_autonomy.`,
  },
  {
    method: 'POST', path: '/api/v1/agents/:id/autonomy/request', group: 'Agent Setup', scopes: ['team.read'], params: [AGENT_ID],
    description: `Request full autonomy for an agent you manage but cannot make Fully autonomous yourself: every active person who holds agents.autonomy gets one approval (kind approval, action agent.autonomy with details { agent_id, agent_name }) in My Tasks. The first to approve makes it Fully autonomous (set_by is the approver) and closes the others; you are told. Asking again while one is open asks nobody twice. Answers 201 { created: true, approval_ids, view }, or 200 with created false and the open ones. 409 already_autonomous, can_set_yourself (you hold agents.autonomy: use PUT), no_approver; 403 not_your_agent. agent.autonomy is the app's own: POST /api/v1/approvals refuses it (422 reserved_action_type). ${PEOPLE} MCP: request_full_autonomy.`,
  },
  {
    method: 'POST', path: '/api/v1/agents/:id/autonomy/hint/dismiss', group: 'Agent Setup', scopes: ['team.read'], params: [AGENT_ID],
    description: `Not now on an agent's Trust more hint: hidden for 30 days. Its managers (and holders of agents.autonomy) only (403 not_your_agent). ${PEOPLE} ${VIEW} MCP: dismiss_autonomy_hint.`,
  },
];
