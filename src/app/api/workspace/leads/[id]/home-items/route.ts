import { z } from 'zod';
import { forbidden } from '@/lib/api/errors';
import { accessAllows } from '@/lib/api/access';
import { getActorClient } from '@/lib/api/supabase-service';
import { leadHomeItems, moveLeadHomeItems } from '@/lib/api/lead-home-items';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

const moveSchema = z.object({ project_id: z.string().uuid() }).strict();

/**
 * After a lead becomes a project, its work on the home project can move
 * with it (Convert to project offers it). The same service and rules as
 * /api/v1/leads/{id}/home-items.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, access }) => {
    if (!accessAllows(access, 'leads.read', 'app') && !accessAllows(access, 'leads.manage', 'app')) throw forbidden('You cannot read leads');
    return leadHomeItems(service, id, { access, channel: 'app' });
  }, { noStore: true });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ access, memberId }) => {
    if (!accessAllows(access, 'leads.manage', 'app')) throw forbidden('You cannot manage leads');
    const body = await readWorkspaceBody(request, moveSchema);
    return moveLeadHomeItems({ db: getActorClient(memberId, 'app'), access, memberId, channel: 'app' }, id, body.project_id);
  });
}
