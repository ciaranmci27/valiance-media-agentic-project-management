import { forbidden } from '@/lib/api/errors';
import { accessAllows } from '@/lib/api/access';
import { getActorClient } from '@/lib/api/supabase-service';
import { convertLeadById } from '@/lib/api/lead-convert';
import { convertLeadSchema } from '@/lib/schemas/leads';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/**
 * Convert to project, from the app: the same service and rights as
 * POST /api/v1/leads/{id}/convert (leads.manage, and a lead the member can
 * open). Members hold no INSERT on projects, so the browser cannot run
 * pm.convert_lead itself; this runs it named as the member.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return workspaceRoute(request, async ({ access, memberId }) => {
    if (!accessAllows(access, 'leads.manage', 'app')) throw forbidden('You cannot manage leads');
    const body = await readWorkspaceBody(request, convertLeadSchema);
    const result = await convertLeadById(getActorClient(memberId, 'app'), id, body, memberId, { access, memberId });
    return { lead: result.lead, project: result.project, contact: result.contact, projectContact: result.projectContact, additionalProjectContacts: result.additionalProjectContacts };
  });
}
