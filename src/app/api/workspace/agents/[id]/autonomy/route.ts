import { autonomyView, setAutonomy, setAutonomySchema } from '@/lib/api/autonomy';
import { auditAppWrite } from '@/lib/api/app-audit';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** How much an agent asks (Rules tab, Your assistant), as GET /api/v1/agents/{id}/autonomy answers it. */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, memberId, access }) => autonomyView(service, { memberId, access, channel: 'app' }, (await params).id));
}

/** Sets it, by the same rules as PUT /api/v1/agents/{id}/autonomy. Answers the view. */
export async function PUT(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, memberId, access }) => {
    const id = (await params).id;
    const body = await readWorkspaceBody(request, setAutonomySchema);
    const { before, view } = await setAutonomy(service, { memberId, access, channel: 'app' }, id, body.level);
    auditAppWrite(service, memberId, {
      method: 'PUT', endpoint: `/api/workspace/agents/${id}/autonomy`, entityType: 'team_member', entityId: id,
      body, before: { autonomy: before }, after: { autonomy: view.level },
    });
    return view;
  });
}
