import { handoffAction, serverHandoff } from '@/lib/api/server-handoff';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

// Session-only AI setup. An agent must never invite someone to prepare its own
// server or report human verification on a technician's behalf.
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('id');
  return workspaceRoute(request, ({ service, access }) =>
    serverHandoff(service, access, id === null ? { action: 'current' } : { action: 'view', id }), { noStore: true });
}

export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access }) =>
    serverHandoff(service, access, await readWorkspaceBody(request, handoffAction, 1024)), { noStore: true });
}
