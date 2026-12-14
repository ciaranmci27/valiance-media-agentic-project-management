import { scheduleRequest } from '@/lib/project-plan';
import { projectSchedule } from '@/lib/api/project-schedule';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) =>
    projectSchedule(service, caller, await readWorkspaceBody(request, scheduleRequest)),
  { noStore: true, idempotent: true });
}
