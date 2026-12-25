import { agentTroublesView } from '@/lib/api/agent-trouble';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/**
 * Agents that are connected but not getting work done, and why: the AI
 * account cannot be used, or their last jobs all failed. Each person reads
 * only the agents they see (lib/api/agent-trouble.ts).
 */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return agentTroublesView(service, access, memberId);
  }, { noStore: true });
}
