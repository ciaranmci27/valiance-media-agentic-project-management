import { accessChoiceSchema, chooseFeature, readPersonalOptions } from '@/lib/api/assistant-management';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';

// Only the signed-in person can consent to a capability for their own assistant.
export function GET(request: Request) {
  return workspaceRoute(request, ({ service, access }) => readPersonalOptions(service, access), { noStore: true });
}

export function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access }) =>
    chooseFeature(service, access, await readWorkspaceBody(request, accessChoiceSchema)), { noStore: true });
}
