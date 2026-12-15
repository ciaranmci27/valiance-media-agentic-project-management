import { readPreview } from '@/lib/api/profile-previews';
import { workspaceRoute } from '@/lib/api/workspace-route';

export async function GET(request: Request, { params }: { params: Promise<{ id: string; previewId: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { id, previewId } = await params;
    return readPreview(service, caller, id, previewId);
  }, { noStore: true });
}
