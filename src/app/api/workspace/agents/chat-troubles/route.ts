import { requireAgentsEnabled } from '@/lib/api/agents';
import { workspaceRoute } from '@/lib/api/workspace-route';
import { chatTroublesView } from '@/lib/chat/health';

export const dynamic = 'force-dynamic';

/**
 * Chat bots that stopped receiving messages, for the banner on every page and
 * the pages of the agents they reach. Each person reads the bots of the agents
 * they see (lib/chat/health.ts). Apart from the agents' own troubles:
 * every page asks for this, and it is one small query while all is well.
 */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return chatTroublesView(service, access, memberId);
  }, { noStore: true });
}
