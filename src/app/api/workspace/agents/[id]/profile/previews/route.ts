import { profilePreviewSchema } from '@/lib/agent-personalization';
import { startPreview } from '@/lib/api/profile-previews';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const input = await readWorkspaceBody(request, profilePreviewSchema, 40_000);
    return startPreview(service, caller, (await params).id, input, null);
  }, { noStore: true });
}
