import { z } from 'zod';
import { routeTool, type PmTool } from '../core';
import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { AI_BUDGET_EXTEND_MAX_USD, AI_BUDGET_MAX_USD, AI_BUDGET_ROLES } from '@/lib/ai-budgets';
import { id, limit, page } from './shared';

const ABOUT = 'Amounts are about: tokens with no reported cost are priced from a table in code.';

/** AI budgets: a monthly amount of AI spend per role, per person with their assistants, and per agent. */
export const BUDGETS_TOOLS: PmTool[] = [
  routeTool({
    name: 'list_ai_budgets',
    lead: 'List the AI budgets: per role, per person and per agent.',
    progressLabel: 'Listing AI budgets',
    detail: 'Needs agents.budgets (Owners and Admins by default), as AI > Budgets. Answers { roles, people, agents, migration_pending }, each { scope (role, family or member), target, monthly_usd, period, updated_at, updated_by }. A role budget covers each person with that role and their assistants on their own, a person budget (family) one person with their assistants, an agent\'s (member) its own budget. The lowest that applies counts.',
    input: z.object({}).strict(),
    permission: 'agents.budgets',
    method: 'GET',
    path: '/api/v1/ai-budgets',
    request: () => ({}),
  }),
  routeTool({
    name: 'set_ai_budget',
    lead: 'Set or remove one monthly AI budget.',
    progressLabel: 'Setting AI budget',
    detail: `Needs agents.budgets, and a person's own key or connected AI tool: never an agent (403 people_only), so an agent never raises its own cap. scope role with role (${AI_BUDGET_ROLES.join(', ')}), family with member_id (a person, with their assistants; 422 not_a_person) or member with member_id (an agent's own budget; 422 not_an_agent). monthly_usd in US dollars (above 0, at most ${AI_BUDGET_MAX_USD.toLocaleString('en-US')}), or null to remove it. Whoever it covers is checked again (told at 80% and 100%). Answers the budget as set.`,
    input: z.object({
      scope: z.enum(['role', 'family', 'member']),
      role: z.enum(AI_BUDGET_ROLES).optional().describe('For scope role'),
      member_id: id('member_id').optional().describe('For scope family (a person) or member (an agent)'),
      monthly_usd: z.number().positive().max(AI_BUDGET_MAX_USD).nullable().describe('US dollars a month; null removes the budget'),
      budget_period: z.enum(['day', 'week', 'month']).optional().describe('Agent budgets (scope member) only: the period it runs over; month when left out'),
    }).strict(),
    permission: 'agents.budgets',
    peopleOnly: true,
    method: 'PUT',
    path: '/api/v1/ai-budgets',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'get_ai_budget_usage',
    lead: 'See this month\'s standing of every AI budget, worst first.',
    progressLabel: 'Reading AI budget usage',
    detail: `Needs agents.budgets. Each row: subject (person or agent, with a person's assistants), binding (member, family or role), base_usd, extended_usd, limit_usd, used_usd, percent (0.8 is 80%), state (under, near or used_up), period_start, period_end, warned_at, reached_at, told, extend_step_usd (the one-tap extension: 25% of base_usd rounded to $5, at least $5). ${ABOUT} state near keeps those from 80%, used_up those at 100%; member_id keeps one person (and their assistants) or agent.`,
    input: z.object({
      state: z.enum(['near', 'used_up']).optional(),
      member_id: id('member_id').optional(),
      page,
      limit: limit(25),
    }).strict(),
    permission: 'agents.budgets',
    method: 'GET',
    path: '/api/v1/ai-budgets/usage',
    request: (query) => ({ query }),
  }),
  routeTool({
    name: 'extend_ai_budget',
    lead: 'Extend one AI budget for this month.',
    progressLabel: 'Extending an AI budget',
    detail: `Needs agents.budgets, and a person's own key or connected AI tool: never an agent (403 people_only), so an agent never raises its own cap or anyone's. subject_id: an agent with its own budget, or a person (with their assistants). amount_usd in US dollars (-${AI_BUDGET_EXTEND_MAX_USD.toLocaleString('en-US')} to ${AI_BUDGET_EXTEND_MAX_USD.toLocaleString('en-US')}, never 0); negative takes an extension back (Undo), and what was added this month never goes below 0 (422 below_zero). It lasts this month only. 422 no_budget when no budget applies. Back under 100%, chat held for its agents goes to them and the person is told. Answers the subject's row as get_ai_budget_usage has it (extend_step_usd is the usual one-tap amount). ${ABOUT}`,
    input: z.object({
      subject_id: id('subject_id').describe('The agent with its own budget, or the person (with their assistants)'),
      amount_usd: z.number().min(-AI_BUDGET_EXTEND_MAX_USD).max(AI_BUDGET_EXTEND_MAX_USD).describe('US dollars to add this month; negative takes some back'),
    }).strict(),
    permission: 'agents.budgets',
    peopleOnly: true,
    method: 'POST',
    path: '/api/v1/ai-budgets/extend',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'get_my_ai_budget',
    lead: 'See your own AI budget this month.',
    progressLabel: 'Reading my AI budget',
    detail: `Any key. For a person: their budget (with their assistants) and each assistant's own; for an agent: its own and its person's. budget is the one that binds (or null with none); budgets every one that applies, as get_ai_budget_usage rows. ${ABOUT}`,
    input: z.object({}).strict(),
    permission: [...API_ENDPOINT_PERMISSIONS],
    module: 'agents',
    method: 'GET',
    path: '/api/v1/ai-budgets/mine',
    request: () => ({}),
  }),
];
