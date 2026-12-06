import { requestFullAutonomy } from '@/lib/api/autonomy';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Request full autonomy, as POST /api/v1/agents/{id}/autonomy/request does. */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, memberId, access }) => requestFullAutonomy(service, { memberId, access, channel: 'app' }, (await params).id));
}
