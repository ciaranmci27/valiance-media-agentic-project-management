import { assistantRoutines, saveAssistantRoutine, saveRoutineSchema } from '@/lib/api/assistant-routines';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

// Only the signed-in person can authorize recurring access. An assistant
// cannot schedule itself or change its own instructions through a tool.
export async function GET(request: Request) {
  return workspaceRoute(request, ({ service, memberId, access }) => assistantRoutines(service, memberId, access), { noStore: true });
}

export async function PATCH(request: Request) {
  return workspaceRoute(request, async ({ service, memberId, access }) => {
    const input = await readWorkspaceBody(request, saveRoutineSchema);
    return saveAssistantRoutine(service, memberId, access, input);
  }, { noStore: true });
}
