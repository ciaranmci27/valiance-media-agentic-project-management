import { sectionTemplate } from '@/lib/api/section-template';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/** A section as the template it would make, for the new template page. Saves nothing. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string; initiativeId: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { id, initiativeId } = await params;
    return sectionTemplate(service, caller, id, initiativeId);
  });
}
