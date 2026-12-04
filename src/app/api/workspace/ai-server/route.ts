import { aiServerView } from '@/lib/api/ai-server';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/** The AI server card's read (GET /api/v1/ai-server/status from the app). Owner only. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access }) => aiServerView(service, access), { noStore: true });
}
