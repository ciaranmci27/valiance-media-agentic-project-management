import { hasPermission } from '@/lib/access-control';
import { assertBudgetManager, auditBudgetExtend, extendAiBudget, extendAiBudgetSchema } from '@/lib/api/ai-budgets';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/**
 * Extend on AI > Budgets, Needs you and the chat's wait line: adds
 * amount_usd to one budget this month (negative for Undo), as POST
 * /api/v1/ai-budgets/extend does, audited the same. Answers the subject's
 * usage row. For whoever manages AI budgets.
 */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    assertBudgetManager(hasPermission(access, 'agents.budgets'));
    const body = await readWorkspaceBody(request, extendAiBudgetSchema);
    const { usage, before } = await extendAiBudget(service, { memberId, access }, body);
    auditBudgetExtend(service, { memberId, body, before, usage });
    return usage;
  }, { noStore: true });
}
