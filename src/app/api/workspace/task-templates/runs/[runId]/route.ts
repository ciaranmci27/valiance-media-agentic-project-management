import { readTemplateRun } from '@/lib/api/template-runs';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ runId: string }> };

/** One run as the signed-in member may see it, and what the screens preview changes with ({ run, state }). */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => readTemplateRun(service, caller, (await params).runId));
}
