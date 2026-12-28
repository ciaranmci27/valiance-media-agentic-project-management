import { correctDelay } from '@/lib/api/task-delays';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { delayInputSchema } from '@/lib/task-delays';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => correctDelay(service, caller, (await params).id, await readWorkspaceBody(request, delayInputSchema), 'app'));
}
