import { explainTemplateRunChange } from '@/lib/api/template-runs';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { delayInputSchema } from '@/lib/task-delays';

export const dynamic = 'force-dynamic';

export async function PUT(request: Request, { params }: { params: Promise<{ runId: string; changeId: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { runId, changeId } = await params;
    return explainTemplateRunChange(service, caller, runId, changeId, await readWorkspaceBody(request, delayInputSchema), 'app');
  });
}
