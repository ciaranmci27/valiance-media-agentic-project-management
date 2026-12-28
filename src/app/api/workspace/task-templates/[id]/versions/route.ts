import { listTemplateVersions } from '@/lib/api/template-versions';
import { pageFrom, pageMeta, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Every version of a template, newest first, paged (limit up to 100): who saved it, when, and what it held in short. Answers { rows, meta }. */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { page, limit, offset } = pageFrom(new URL(request.url).searchParams, 100, 25);
    const { rows, total } = await listTemplateVersions(service, caller, (await params).id, { offset, limit });
    return { rows, meta: pageMeta(page, limit, total) };
  });
}
