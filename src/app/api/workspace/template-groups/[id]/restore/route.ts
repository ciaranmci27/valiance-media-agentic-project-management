import { restoreTemplateGroup } from '@/lib/api/template-groups';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => restoreTemplateGroup(service, caller, (await params).id));
}
