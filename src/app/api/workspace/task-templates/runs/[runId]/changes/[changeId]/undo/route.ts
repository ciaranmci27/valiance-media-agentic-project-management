import { undoTemplateRunChange } from '@/lib/api/template-runs';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ runId: string; changeId: string }> };

/** Takes one change back, unless something it changed was changed again (409 changed_since). */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, caller }) => {
    const { runId, changeId } = await params;
    return undoTemplateRunChange(service, caller, runId, changeId, 'app');
  });
}
