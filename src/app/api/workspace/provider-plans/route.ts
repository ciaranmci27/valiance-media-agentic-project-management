import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { assertOwnerCaller } from '@/lib/api/people-only';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { auditAppWrite } from '@/lib/api/app-audit';
import { providerPlanSchema, saveProviderPlan } from '@/lib/api/provider-plans';

export const dynamic = 'force-dynamic';

/**
 * Saves a provider's plan from AI Agents > Company AI > Analytics, as
 * PUT /api/v1/workspace/provider-plans: an Owner, with the AI agents module
 * on; a provider already listed has its plan changed. Audited. Answers the
 * plan with created.
 */
export async function PUT(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    assertOwnerCaller(access, 'changes provider plans');
    const body = await readWorkspaceBody(request, providerPlanSchema);
    const { before, plan, created } = await saveProviderPlan(service, memberId, body);
    auditAppWrite(service, memberId, { method: 'PUT', endpoint: '/api/workspace/provider-plans', entityType: 'provider_plan', entityId: plan.id, body, before, after: plan });
    return { ...plan, created };
  });
}
