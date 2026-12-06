import type { EndpointDoc } from '../docs-data';

const MANAGE = ['agents.budgets (Owners by role, Admins by default; module AI agents)'];
const ABOUT = 'Amounts are about: tokens with no reported cost are priced from a table in code (src/lib/ai-prices.ts).';
const USAGE_ROW = '{ subject { id, kind (person or agent), name, avatar_url, role, delegate_of, assistants }, binding (member, family or role), base_usd, extended_usd, limit_usd, used_usd, percent (0.8 is 80%), state (under, near or used_up), period_start, period_end (UTC month), warned_at, reached_at, told { id, name }, extend_step_usd (the one-tap extension: 25% of base_usd rounded to $5, at least $5), about: true }';

/** AI budgets: a monthly amount of AI spend per role, per person with their assistants, and per agent. */
export const BUDGETS_ENDPOINTS: EndpointDoc[] = [
  {
    method: 'GET', path: '/api/v1/ai-budgets', group: 'AI Budgets', scopes: MANAGE,
    description: 'Every AI budget, as AI > Budgets lists them: { roles, people, agents, migration_pending }, each { scope (role, family or member), target { id, role, name, kind, avatar_url, delegate_of, assistants }, monthly_usd, period, updated_at, updated_by }. A role budget covers each person with that role and their assistants on their own (never one pool); a person budget (family) one person with their assistants; an agent\'s (member) is its own budget_usd from its limits (period day or week when set on its Rules). The lowest that applies counts. MCP: list_ai_budgets.',
  },
  {
    method: 'PUT', path: '/api/v1/ai-budgets', group: 'AI Budgets', scopes: [...MANAGE, 'people only: an agent\'s key is 403 people_only'],
    description: 'Sets one budget\'s monthly amount, or removes it with monthly_usd null. scope member writes the agent\'s own budget_usd (monthly) on its limits. Whoever it covers is checked again: told once at 80% and once at 100% this month. 422 not_a_person, not_an_agent, invalid_body; 503 migration_pending before 20261206700000_ai_budgets.sql. Audited. Answers the budget as GET lists it. MCP: set_ai_budget.',
    body: [
      { name: 'scope', type: 'string', required: true, description: 'role, family (a person with their assistants) or member (one agent)' },
      { name: 'role', type: 'string', required: false, description: 'For scope role: owner, admin, member or guest' },
      { name: 'member_id', type: 'uuid', required: false, description: 'For scope family (a person) or member (an agent)' },
      { name: 'monthly_usd', type: 'number|null', required: true, description: 'US dollars a UTC month (above 0, at most 1,000,000, 2 decimals); null removes it' },
      { name: 'budget_period', type: 'string', required: false, description: 'Agent budgets (scope member) only: day, week or month (the default). Keeps a budget set per day or week on the agent\'s Rules; 422 token_budget_period when it differs from the period of the agent\'s token budget' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/ai-budgets/usage', group: 'AI Budgets', scopes: MANAGE,
    description: `This month's standing of every budget, worst first: each agent with a monthly budget of its own and each person with assistants and a person or role budget. Rows: ${USAGE_ROW}. ${ABOUT} Paginated. MCP: get_ai_budget_usage.`,
    queryParams: [
      { name: 'state', type: 'string', description: 'near (from 80%, used up too) or used_up (from 100%). Anything else is 400 invalid_state.' },
      { name: 'member_id', type: 'uuid', description: 'One person (and their assistants\' own budgets) or agent' },
      { name: 'page', type: 'number', description: 'From 1' },
      { name: 'limit', type: 'number', description: '1-100, default 25' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/ai-budgets/extend', group: 'AI Budgets', scopes: [...MANAGE, 'people only: an agent\'s key is 403 people_only (an agent must never raise its own cap)'],
    description: `Adds to one budget for this month only (the next month starts from its monthly amount again). A negative amount takes an extension back (Undo); what was added this month never goes below 0 (422 below_zero). When it brings the budget back under 100%, chat held for its agents goes to them and the person is told "Your AI budget was extended. <Assistant> is back.". 404 for no such member; 422 no_budget when no budget applies to it, invalid_body; 503 migration_pending. Audited. Answers the subject's row: ${USAGE_ROW}. MCP: extend_ai_budget.`,
    body: [
      { name: 'subject_id', type: 'uuid', required: true, description: 'An agent with its own budget, or a person (their budget covers their assistants)' },
      { name: 'amount_usd', type: 'number', required: true, description: 'US dollars to add this month, -100000 to 100000, 2 decimals, never 0; negative takes some back' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/ai-budgets/mine', group: 'AI Budgets', scopes: ['any scope (your own budget needs nothing more)'],
    description: `The key's own member's AI budget this month: { member_id, kind (person or agent), budget (the one that binds, or null), budgets (every one that applies: a person's own and each of their assistants' own; an agent's own and its person's), about: true }, rows as /api/v1/ai-budgets/usage. ${ABOUT} Never cached. MCP: get_my_ai_budget.`,
  },
];
