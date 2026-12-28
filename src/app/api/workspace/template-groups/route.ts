import { createTemplateGroup, listTemplateGroups } from '@/lib/api/template-groups';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { templateGroupSchema } from '@/lib/template-groups';

export const dynamic = 'force-dynamic';

/** Templates: its groups. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) => listTemplateGroups(service, caller), { noStore: true });
}

export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) => createTemplateGroup(service, caller, (await readWorkspaceBody(request, templateGroupSchema)).name), { status: 201 });
}
