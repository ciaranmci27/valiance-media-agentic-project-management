import { getTemplateVersion } from '@/lib/api/template-versions';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; version: string }> };

/** One version of a template with everything it held. */
export async function GET(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { id, version } = await params;
    return getTemplateVersion(service, caller, id, Number(version));
  });
}
