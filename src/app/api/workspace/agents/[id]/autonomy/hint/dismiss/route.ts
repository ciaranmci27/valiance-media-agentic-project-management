import { dismissTrustHint } from '@/lib/api/autonomy';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Not now on the Trust more hint, as POST /api/v1/agents/{id}/autonomy/hint/dismiss does. */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, memberId, access }) => dismissTrustHint(service, { memberId, access, channel: 'app' }, (await params).id));
}
