import { parsePagination } from '@/lib/api/pagination';
import { templateRunHistory } from '@/lib/api/template-runs';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ runId: string }> };

/** What changed in a run, newest first ({ rows, total }). */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { limit, offset } = parsePagination(new URL(request.url).searchParams);
    return templateRunHistory(service, caller, (await params).runId, { offset, limit });
  });
}
