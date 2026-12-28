import { updateDelayReason } from '@/lib/api/task-delays';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { updateDelayReasonSchema } from '@/lib/task-delays';

export const dynamic = 'force-dynamic';

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => updateDelayReason(service, caller, (await params).id, await readWorkspaceBody(request, updateDelayReasonSchema)));
}
