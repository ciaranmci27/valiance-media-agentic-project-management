import { workspaceRoute } from '@/lib/api/workspace-route';
import { assertOwnerCaller } from '@/lib/api/people-only';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { auditAppWrite } from '@/lib/api/app-audit';
import { removeProviderPlan } from '@/lib/api/provider-plans';

export const dynamic = 'force-dynamic';

/** Removes a provider's plan (an Owner, with the AI agents module on), as DELETE /api/v1/workspace/provider-plans/{id}. Audited. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    assertOwnerCaller(access, 'changes provider plans');
    const { id } = await params;
    const removed = await removeProviderPlan(service, id);
    auditAppWrite(service, memberId, { method: 'DELETE', endpoint: `/api/workspace/provider-plans/${id}`, entityType: 'provider_plan', entityId: id, before: removed });
    return { id, removed: true };
  });
}
