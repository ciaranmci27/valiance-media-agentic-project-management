import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { readAppChatSettings, updateAppChatSettings } from '@/lib/chat/app';
import { appChatSettingsSchema } from '@/lib/chat/app-chat';

export const dynamic = 'force-dynamic';

/** The signed-in person's in-app chat choices: the same as GET /api/v1/chat/app/settings. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    return readAppChatSettings(service, { id: memberId, access, channel: 'app' });
  }, { noStore: true });
}

/** Turns away_forward on or off: the same as PATCH /api/v1/chat/app/settings. */
export async function PATCH(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    const { after } = await updateAppChatSettings(service, { id: memberId, access, channel: 'app' }, await readWorkspaceBody(request, appChatSettingsSchema));
    return after;
  });
}
