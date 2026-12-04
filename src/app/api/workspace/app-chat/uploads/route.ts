import { workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { createAppChatUpload } from '@/lib/chat/app-files';

export const dynamic = 'force-dynamic';

/** A two-hour link the browser uploads one chat file to: the same as POST /api/v1/chat/app/uploads (one code path). */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return createAppChatUpload(service, { id: memberId, access, channel: 'app' });
  }, { status: 201, noStore: true });
}
