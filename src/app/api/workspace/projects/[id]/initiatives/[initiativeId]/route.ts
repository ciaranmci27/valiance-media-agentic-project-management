import { getProjectSection, trashProjectSection, updateProjectSection } from '@/lib/api/project-sections';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { updateProjectSectionSchema } from '@/lib/project-sections';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; initiativeId: string }> };

/** The section page's read: header, open issues, recent entries, pinned brief and what the member may do. */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { id, initiativeId } = await params;
    return getProjectSection(service, caller, id, initiativeId);
  });
}

/** Changes a section: only what is sent (initiatives.manage in the project). */
export async function PATCH(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { id, initiativeId } = await params;
    const body = await readWorkspaceBody(request, updateProjectSectionSchema);
    return (await updateProjectSection(service, caller, id, initiativeId, body)).initiative;
  });
}

/** Moves a section to Trash; its tasks keep the link (projects.manage, or whoever made it). */
export async function DELETE(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { id, initiativeId } = await params;
    return trashProjectSection(service, caller, id, initiativeId);
  });
}
