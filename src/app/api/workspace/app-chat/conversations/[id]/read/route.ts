import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { markAppChatRead } from '@/lib/chat/app';
import { appChatReadSchema } from '@/lib/chat/app-chat';

export const dynamic = 'force-dynamic';

/** Marks a conversation read (or only on screen): the same as POST /api/v1/chat/app/conversations/{id}/read. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    const body = await readWorkspaceBody(request, appChatReadSchema);
    return markAppChatRead(service, { id: memberId, access, channel: 'app' }, id, body.seen_only === true);
  }, { noStore: true });
}
