import { setTemplateGroup } from '@/lib/api/template-groups';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { setTemplateGroupSchema } from '@/lib/template-groups';

export const dynamic = 'force-dynamic';

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { template } = await setTemplateGroup(service, caller, (await params).id, (await readWorkspaceBody(request, setTemplateGroupSchema)).group_id);
    return { template_id: template.id, group: template.group ?? null };
  });
}
