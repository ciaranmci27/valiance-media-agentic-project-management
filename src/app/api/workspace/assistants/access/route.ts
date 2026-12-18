import { accessDecisionSchema, decideFeature, reviewFeatures } from '@/lib/api/assistant-management';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

// A workspace owner's decisions about delegation are never available to an agent.
export function GET(request: Request) {
  return workspaceRoute(request, ({ service, access }) => reviewFeatures(service, access), { noStore: true });
}

export function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access }) =>
    decideFeature(service, access, await readWorkspaceBody(request, accessDecisionSchema)), { noStore: true });
}
