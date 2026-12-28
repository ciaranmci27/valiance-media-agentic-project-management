import { settleTemplateStep } from '@/lib/api/template-runs';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { settleTemplateStepSchema } from '@/lib/template-run-view';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ runId: string }> };

/**
 * After the signed-in member finished, reopened or re-dated a step where
 * tasks are edited (the list, the board, the task panel): moves what follows
 * it. Null when nothing does.
 */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { task_id } = await readWorkspaceBody(request, settleTemplateStepSchema);
    return settleTemplateStep(service, caller, { id: task_id, template_run_id: (await params).runId }, 'app');
  });
}
