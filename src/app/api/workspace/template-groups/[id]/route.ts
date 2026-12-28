import { deleteTemplateGroup, renameTemplateGroup } from '@/lib/api/template-groups';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { templateGroupSchema } from '@/lib/template-groups';

export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  return workspaceRoute(request, async ({ service, caller }) => (await renameTemplateGroup(service, caller, (await params).id, (await readWorkspaceBody(request, templateGroupSchema)).name)).group);
}

export async function DELETE(request: Request, { params }: Context) {
  return workspaceRoute(request, async ({ service, caller }) => ({ id: (await deleteTemplateGroup(service, caller, (await params).id)).id, deleted: true }));
}
