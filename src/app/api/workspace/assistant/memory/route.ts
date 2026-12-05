import { myAssistantMemory } from '@/lib/api/assistant-setup';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/** What the signed-in person's assistant remembers about them, grouped: everything the app holds as its memory of them. */
export async function GET(request: Request) {
  return workspaceRoute(request, ({ service, memberId, access }) => myAssistantMemory(service, memberId, access), { noStore: true });
}
