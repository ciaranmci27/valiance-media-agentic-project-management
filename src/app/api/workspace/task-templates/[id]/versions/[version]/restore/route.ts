import { restoreTemplateVersion } from '@/lib/api/template-versions';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { restoreTemplateVersionSchema } from '@/lib/task-templates';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; version: string }> };

/** Saves an earlier version's content as the newest version (as for changing the template). Answers the template with notes. */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { id, version } = await params;
    const body = await readWorkspaceBody(request, restoreTemplateVersionSchema);
    const { template, notes } = await restoreTemplateVersion(service, caller, id, Number(version), body.expected_version);
    return { ...template, notes };
  });
}
