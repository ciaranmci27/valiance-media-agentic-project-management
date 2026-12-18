import { assistantInboxes, chooseAssistantInboxes, chooseAssistantInboxesSchema } from '@/lib/api/assistant-inboxes';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

// Session only. An AI tool must never choose which private mail it can read.
export async function GET(request: Request) {
  return workspaceRoute(request, ({ service, memberId, access }) => assistantInboxes(service, memberId, access), { noStore: true });
}

export async function PATCH(request: Request) {
  return workspaceRoute(request, async ({ service, memberId, access }) => {
    const input = await readWorkspaceBody(request, chooseAssistantInboxesSchema);
    return chooseAssistantInboxes(service, memberId, access, input);
  }, { noStore: true });
}
