import { listTaskDelays, reportTaskDelay } from '@/lib/api/task-delays';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { reportDelaySchema } from '@/lib/task-delays';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Why this task was late, for a member with View delays. */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => listTaskDelays(service, caller, (await params).id), { noStore: true });
}

/** Says why it is late, with its new date when that is known. */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => reportTaskDelay(service, caller, (await params).id, await readWorkspaceBody(request, reportDelaySchema), 'app'), { status: 201 });
}
