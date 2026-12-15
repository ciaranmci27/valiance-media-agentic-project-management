import { profileSaveSchema } from '@/lib/agent-personalization';
import { readAgentProfile, saveAgentProfile } from '@/lib/api/agent-personalization';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) =>
    readAgentProfile(service, caller, (await params).id), { noStore: true });
}

export async function PATCH(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) =>
    saveAgentProfile(service, caller, (await params).id, await readWorkspaceBody(request, profileSaveSchema, 400_000)),
  { noStore: true });
}
