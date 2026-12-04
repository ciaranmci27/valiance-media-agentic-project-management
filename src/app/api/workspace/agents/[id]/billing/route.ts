import { agentBillingPatchSchema, getAgentBilling, setAgentBilling } from '@/lib/api/agent-billing';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** The agent's Billing tab: how its time is billed (lib/api/agent-billing.ts), for billing.manage. */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => getAgentBilling(service, caller, (await params).id));
}

/** Saves the Billing tab: the fields sent. Answers the settings as GET does. */
export async function PUT(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const body = await readWorkspaceBody(request, agentBillingPatchSchema);
    return (await setAgentBilling(service, caller, (await params).id, body)).after;
  });
}
