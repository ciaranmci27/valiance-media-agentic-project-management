import { pilotSchema, readAssistantPilot, sendAssistantPilot } from '@/lib/api/assistant-pilot';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

// Owner consent to send a private setup request belongs to the signed-in
// person. Never let an agent trigger or attest to its own trial over v1.
export async function GET(request: Request) {
  return workspaceRoute(request, ({ service, access }) => readAssistantPilot(service, access), { noStore: true });
}

export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access }) =>
    sendAssistantPilot(service, access, await readWorkspaceBody(request, pilotSchema)), { noStore: true });
}
