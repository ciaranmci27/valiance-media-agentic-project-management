import { isModuleEnabled } from '@/lib/access-control';
import { moduleOff } from '@/lib/api/errors';
import { myAiBudget } from '@/lib/api/ai-budgets';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/**
 * The signed-in person's own AI budget this month (Your assistant), as GET
 * /api/v1/ai-budgets/mine answers it. Any member, with the AI agents module on.
 */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    if (!isModuleEnabled(access, 'agents')) throw moduleOff('agents');
    return myAiBudget(service, memberId, access.role);
  }, { noStore: true });
}
