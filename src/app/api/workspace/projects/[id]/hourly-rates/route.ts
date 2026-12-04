import { z } from 'zod';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { accessAllows, accessAllowsProject } from '@/lib/api/access';
import { auditAppWrite } from '@/lib/api/app-audit';
import { ApiError, conflict, forbidden, notFound } from '@/lib/api/errors';

export const dynamic = 'force-dynamic';

const createRateSchema = z.object({
  hourly_rate: z.number().min(0),
  effective_at: z.string().datetime({ offset: true }),
}).strict();

/**
 * Schedules the project's client billing rate from a time (Billing > Hourly
 * rate), as POST /api/v1/projects/{id}/hourly-rates: billing.manage on a
 * project the member opens. 409 when a rate already starts then. Audited.
 * Answers the rate (201).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    const { id } = await params;
    if (!accessAllows(access, 'billing.manage')) throw forbidden('Scheduling rates needs permission to manage billing rates', { reason: 'missing_permission', needs: 'billing.manage' });
    if (!accessAllowsProject(access, id)) throw notFound('Project');
    const body = await readWorkspaceBody(request, createRateSchema);
    const { data, error } = await service.from('project_hourly_rates').insert({ project_id: id, ...body }).select().single();
    if (error?.code === '23505') throw conflict('A rate already starts on that date');
    if (error?.code === '23503') throw new ApiError(404, 'NOT_FOUND', 'Project not found');
    if (error) throw error;
    auditAppWrite(service, memberId, { method: 'POST', endpoint: `/api/workspace/projects/${id}/hourly-rates`, entityType: 'project_hourly_rate', entityId: (data as { id: string }).id, body, after: data, statusCode: 201 });
    return data;
  }, { status: 201 });
}
