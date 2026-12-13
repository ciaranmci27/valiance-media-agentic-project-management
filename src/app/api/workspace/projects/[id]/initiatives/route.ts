import { createProjectSection, projectSectionFiltersFrom, listProjectSections } from '@/lib/api/project-sections';
import { pageFrom, pageMeta, readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { createProjectSectionSchema } from '@/lib/project-sections';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * The project's sections the signed-in member reads, in order, paged
 * (limit up to 200). Done ones only with include_done=true. Answers
 * { initiatives, meta }.
 */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const searchParams = new URL(request.url).searchParams;
    const { page, limit, offset } = pageFrom(searchParams, 200, 200);
    const { rows, total } = await listProjectSections(service, caller, (await params).id, { ...projectSectionFiltersFrom(searchParams), offset, limit });
    return { initiatives: rows, meta: pageMeta(page, limit, total) };
  });
}

/** Creates a section in the project (initiatives.manage there). */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const body = await readWorkspaceBody(request, createProjectSectionSchema);
    return createProjectSection(service, caller, (await params).id, body);
  }, { status: 201 });
}
