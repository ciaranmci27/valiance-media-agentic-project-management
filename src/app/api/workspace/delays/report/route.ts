import { workspaceRoute } from '@/lib/api/workspace-route';
import { reportDelays, reportFiltersFrom } from '@/lib/api/delay-report';

export const dynamic = 'force-dynamic';

/** Templates > Delays: working days lost, by reason and by who it waited on. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) => reportDelays(service, caller, reportFiltersFrom(new URL(request.url).searchParams)), { noStore: true });
}
