import { experienceWriteSchema } from '@/lib/project-experience';
import { readExperience, writeExperience } from '@/lib/api/project-experience';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

export function GET(request: Request) {
  return workspaceRoute(request, ({ service, caller }) =>
    readExperience(service, caller, new URL(request.url).searchParams.get('projectId') ?? undefined), { noStore: true });
}

export function PUT(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) =>
    writeExperience(service, caller, await readWorkspaceBody(request, experienceWriteSchema)), { noStore: true });
}
