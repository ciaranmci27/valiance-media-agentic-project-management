import { changeTemplateRun } from '@/lib/api/template-runs';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { changeTemplateRunSchema } from '@/lib/template-run-view';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ runId: string }> };

/** Changes a run as the signed-in member (dry_run true for the preview), moving what follows by the template's rules. */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const body = await readWorkspaceBody(request, changeTemplateRunSchema);
    return changeTemplateRun(service, caller, (await params).runId, body, { via: 'app' });
  });
}
