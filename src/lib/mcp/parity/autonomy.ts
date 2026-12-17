import { z } from 'zod';
import { routeTool, type PmTool } from '../core';
import { id } from './shared';

const LEVELS = ['ask_all', 'ask_risky', 'autonomous'] as const;
const PEOPLE = 'Your own key or connected AI tool: agents are refused (403 people_only), so an agent never raises its own autonomy.';

/**
 * Autonomy levels over MCP (2026-12-05): how much an agent asks before it
 * changes things, as the agent's Rules tab and AI Agents > Your assistant set it.
 * Same routes and permissions as the app.
 */
export const AUTONOMY_TOOLS: PmTool[] = [
  routeTool({
    name: 'get_agent_autonomy',
    lead: 'Read how much an agent asks before it acts.',
    progressLabel: 'Reading an agent autonomy',
    detail: 'level is ask_all (Ask me first: every change), ask_risky (Ask for risky things, the default: emailing clients, posting outside, money, deleting, access) or autonomous (Fully autonomous: still asks for money, deleting and access). Also set_by, set_at, asks_for (risk classes 2 internal, 3 outward, 4 money, 5 deleting, access and keys), may_set (the levels you may choose), can_request, open_request, approved_30d by class and hint (Trust more). Another person\'s assistant reads as missing unless you manage it.',
    input: z.object({ agent_id: id('agent_id') }).strict(),
    module: 'agents',
    permission: 'team.read',
    method: 'GET',
    path: '/api/v1/agents/{id}/autonomy',
    request: ({ agent_id }) => ({ params: { id: agent_id } }),
  }),
  routeTool({
    name: 'set_agent_autonomy',
    lead: 'Choose how much an agent asks before it acts.',
    progressLabel: 'Setting agent autonomy',
    detail: `Anyone who manages the agent sets ask_all or ask_risky (403 not_your_agent otherwise); autonomous needs agents.autonomy on your key and you (403 autonomy_needs_permission: use request_full_autonomy). ${PEOPLE} Answers the same view as get_agent_autonomy.`,
    input: z.object({ agent_id: id('agent_id'), level: z.enum(LEVELS) }).strict(),
    module: 'agents',
    permission: 'team.read',
    peopleOnly: true,
    method: 'PUT',
    path: '/api/v1/agents/{id}/autonomy',
    idempotent: true,
    request: ({ agent_id, level }) => ({ params: { id: agent_id }, body: { level } }),
  }),
  routeTool({
    name: 'request_full_autonomy',
    lead: 'Ask to let an agent you manage work fully on its own.',
    progressLabel: 'Requesting full autonomy',
    detail: `Every person who holds agents.autonomy gets one approval in My Tasks; the first to approve makes it Fully autonomous and closes the rest. Asking again while one is open asks nobody twice (created false). 409 already_autonomous, can_set_yourself (use set_agent_autonomy), no_approver; 403 not_your_agent. ${PEOPLE}`,
    input: z.object({ agent_id: id('agent_id') }).strict(),
    module: 'agents',
    permission: 'team.read',
    peopleOnly: true,
    method: 'POST',
    path: '/api/v1/agents/{id}/autonomy/request',
    idempotent: true,
    request: ({ agent_id }) => ({ params: { id: agent_id }, body: {} }),
  }),
  routeTool({
    name: 'dismiss_autonomy_hint',
    lead: 'Hide an agent\'s Trust more hint for 30 days.',
    progressLabel: 'Dismissing autonomy hint',
    detail: `For its managers. ${PEOPLE} Answers the same view as get_agent_autonomy.`,
    input: z.object({ agent_id: id('agent_id') }).strict(),
    module: 'agents',
    permission: 'team.read',
    peopleOnly: true,
    method: 'POST',
    path: '/api/v1/agents/{id}/autonomy/hint/dismiss',
    idempotent: true,
    request: ({ agent_id }) => ({ params: { id: agent_id }, body: {} }),
  }),
];
