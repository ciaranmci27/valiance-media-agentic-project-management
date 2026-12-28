import { z } from 'zod';
import { forbidden } from '@/lib/api/errors';
import { readWorkspaceDays, saveWorkspaceDays } from '@/lib/api/working-days';
import { auditSettingsInApp } from '@/lib/api/workspace-settings';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { workspaceDaysSchema } from '@/lib/working-days';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ calendar: workspaceDaysSchema.nullable() }).strict();

/** Settings > Workspace > Working days. Any member reads them (project and template dates follow them); only an Owner changes them. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service }) => readWorkspaceDays(service), { noStore: true });
}

export async function PUT(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    if (access.role !== 'owner') throw forbidden('Only an Owner changes the working days', { reason: 'owner_only' });
    const body = await readWorkspaceBody(request, bodySchema);
    const before = await readWorkspaceDays(service);
    const after = await saveWorkspaceDays(service, body.calendar);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      auditSettingsInApp(service, memberId, '/api/workspace/working-days', {
        method: 'PUT', entity_type: 'business_settings', request_body: body,
        before_snapshot: { working_calendar: before.calendar }, after_snapshot: { working_calendar: after.calendar },
      });
    }
    return after;
  }, { noStore: true });
}
