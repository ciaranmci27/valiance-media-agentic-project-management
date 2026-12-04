import 'server-only';
import { forbidden } from '@/lib/api/errors';
import { isDemoWorkspace } from '@/lib/api/owner-route';
import { workspaceRoute, type WorkspaceContext } from '@/lib/api/workspace-route';
import { hasPermission } from '@/lib/access-control';

/**
 * The screens' import routes (/api/workspace/imports/asana/...): a signed-in
 * member holding data.import, by the same service as v1. A person always:
 * nobody signs in as an agent.
 */
export function importRoute(request: Request, handler: (ctx: WorkspaceContext) => Promise<unknown>, options: { status?: number } = {}) {
  return workspaceRoute(request, async (ctx) => {
    if (isDemoWorkspace()) throw forbidden('The demo workspace has no database to import into.', { reason: 'demo' });
    if (!hasPermission(ctx.access, 'data.import')) throw forbidden('Importing needs the Import data permission. Ask an Owner.', { reason: 'missing_permission', permission: 'data.import' });
    return handler(ctx);
  }, { ...options, noStore: true });
}
