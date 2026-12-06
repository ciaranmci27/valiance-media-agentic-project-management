import { aiBudgetMonth, aiBudgetPercent, budgetState, extendStep, sortUsage, type AiBudgetUsage } from '@/lib/ai-budgets';
import type { AiBudgetEntry, AiBudgetList, MyAiBudget } from '@/lib/api/ai-budgets';
import { demoTeam } from '@/lib/demo-data';

/**
 * AI budgets in the demo: sample budgets and this month's standing, so AI >
 * Budgets and the Your assistant card show every state. Nothing is saved.
 */

const SARAH = demoTeam[0];
const MARCUS = demoTeam[1];
const EMILY = demoTeam[2];
const ATLAS = demoTeam[5];
const SCOUT = demoTeam[6];
const SAGE = { id: 'a5a5a5a5-0001-4000-8000-000000000001', name: 'Sage' };
const NOVA = { id: 'a5a5a5a5-0002-4000-8000-000000000002', name: 'Nova' };
const ORION = { id: 'a5a5a5a5-0003-4000-8000-000000000003', name: 'Orion' };

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const by = { id: SARAH.id, name: SARAH.name };

const target = (member: { id: string; name: string }, kind: 'person' | 'agent', assistants: { id: string; name: string }[] = []): AiBudgetEntry['target'] => ({
  id: member.id, role: null, name: member.name, kind, avatar_url: null, delegate_of: null, assistants,
});

export const DEMO_AI_BUDGETS: AiBudgetList = {
  roles: [
    { scope: 'role', target: { id: null, role: 'member', name: 'Members', kind: 'role', avatar_url: null, delegate_of: null, assistants: [] }, monthly_usd: 50, period: 'month', updated_at: daysAgo(20), updated_by: by },
  ],
  people: [
    { scope: 'family', target: target(EMILY, 'person', [ORION]), monthly_usd: 40, period: 'month', updated_at: daysAgo(12), updated_by: by },
    { scope: 'family', target: target(SARAH, 'person', [SAGE]), monthly_usd: 50, period: 'month', updated_at: daysAgo(30), updated_by: by },
  ],
  agents: [
    { scope: 'member', target: target(ATLAS, 'agent'), monthly_usd: 200, period: 'month', updated_at: daysAgo(40), updated_by: by },
    { scope: 'member', target: target(SCOUT, 'agent'), monthly_usd: 5, period: 'day', updated_at: daysAgo(9), updated_by: by },
  ],
  migration_pending: false,
};

function usage(subject: AiBudgetUsage['subject'], binding: AiBudgetUsage['binding'], base: number, used: number, extended = 0): AiBudgetUsage {
  const { start, end } = aiBudgetMonth();
  const limit = base + extended;
  const state = budgetState(used, limit);
  return {
    subject, binding, base_usd: base, extended_usd: extended, limit_usd: limit, used_usd: used, percent: aiBudgetPercent(used, limit), state,
    period_start: start.toISOString(), period_end: end.toISOString(),
    warned_at: state === 'under' ? null : daysAgo(2), reached_at: state === 'used_up' ? daysAgo(1) : null,
    told: state === 'used_up' ? by : null, extend_step_usd: extendStep(base), about: true,
  };
}

const person = (member: { id: string; name: string; role: string }, assistants: { id: string; name: string }[]): AiBudgetUsage['subject'] => ({
  id: member.id, kind: 'person', name: member.name, avatar_url: null, role: member.role, delegate_of: null, assistants,
});
const agent = (member: { id: string; name: string }): AiBudgetUsage['subject'] => ({
  id: member.id, kind: 'agent', name: member.name, avatar_url: null, role: 'agent', delegate_of: null, assistants: [],
});

const SARAH_USAGE = usage(person(SARAH, [SAGE]), 'family', 50, 41.2);

export const DEMO_AI_BUDGET_USAGE: AiBudgetUsage[] = sortUsage([
  usage(person(EMILY, [ORION]), 'family', 40, 34.1),
  usage(person(MARCUS, [NOVA]), 'role', 50, 52.3),
  SARAH_USAGE,
  usage(agent(ATLAS), 'member', 200, 63.4, 50),
]);

/** The demo person (Sarah, with Sage) at about 82%, so the Your assistant card shows the line. */
export const DEMO_MY_AI_BUDGET: MyAiBudget = { member_id: SARAH.id, kind: 'person', budget: SARAH_USAGE, budgets: [SARAH_USAGE], about: true };
