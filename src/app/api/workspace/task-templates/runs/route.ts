import { pageFrom, pageMeta, workspaceRoute } from '@/lib/api/workspace-route';
import { listTemplateRuns, runFiltersFrom } from '@/lib/api/template-runs';

export const dynamic = 'force-dynamic';

/** Templates > In use: started work, a line each. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { searchParams } = new URL(request.url);
    const { page, limit, offset } = pageFrom(searchParams, 100, 25);
    const { rows, total, counts, complete } = await listTemplateRuns(service, caller, { ...runFiltersFrom(searchParams), offset, limit });
    return { runs: rows, counts, complete, meta: pageMeta(page, limit, total) };
  }, { noStore: true });
}
