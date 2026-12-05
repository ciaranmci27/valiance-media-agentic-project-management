import { hasPermission } from '@/lib/access-control';
import { assertBudgetManager, auditBudgetChange, listAiBudgets, setAiBudget } from '@/lib/api/ai-budgets';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { setAiBudgetSchema } from '@/lib/ai-budgets';

export const dynamic = 'force-dynamic';

/**
 * AI > Budgets: every budget, as GET /api/v1/ai-budgets answers it
 * ({ roles, people, agents, migration_pending }). For whoever manages AI
 * budgets (agents.budgets, with the AI agents module on).
 */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access }) => {
    assertBudgetManager(hasPermission(access, 'agents.budgets'));
    return listAiBudgets(service);
  }, { noStore: true });
}

/** Sets or removes one budget, as PUT /api/v1/ai-budgets does, audited the same. Answers the budget as set. */
export async function PUT(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    assertBudgetManager(hasPermission(access, 'agents.budgets'));
    const body = await readWorkspaceBody(request, setAiBudgetSchema);
    const { budget, before } = await setAiBudget(service, { memberId, access }, body);
    auditBudgetChange(service, { memberId, body, before, budget });
    return budget;
  }, { noStore: true });
}
