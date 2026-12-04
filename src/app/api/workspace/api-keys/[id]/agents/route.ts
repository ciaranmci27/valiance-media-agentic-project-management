import { hostKeyAgentsInApp, setHostAgentsSchema, setHostKeyAgentsInApp } from '@/lib/api/host-keys';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * The agents a host key serves, for AI > Setup > AI server and Settings >
 * Developers: the app's GET /api/v1/api-keys/{id}/agents, same rules
 * (lib/api/host-keys.ts). Answers { data: { key_id, agent_ids, agents } }.
 */
export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  return workspaceRoute(request, ({ service, access, memberId }) => hostKeyAgentsInApp(service, { access, memberId }, id), { noStore: true });
}

/**
 * Binds a host key to the agents it serves (replaces the list): the app's
 * PUT /api/v1/api-keys/{id}/agents (MCP set_host_key_agents), same rules.
 * Answers as GET.
 */
export async function PUT(request: Request, { params }: Params) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    const body = await readWorkspaceBody(request, setHostAgentsSchema);
    return setHostKeyAgentsInApp(service, { access, memberId }, id, body);
  }, { noStore: true });
}
