import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { getAppThread } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/** The signed-in person's timeline with one agent: the same answer as GET /api/v1/chat/app/conversations/{id}. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get('limit') ?? '') || undefined;
    return getAppThread(service, { id: memberId, access, channel: 'app' }, id, { before: url.searchParams.get('before'), limit, around: url.searchParams.get('around'), since: url.searchParams.get('since') });
  }, { noStore: true });
}
