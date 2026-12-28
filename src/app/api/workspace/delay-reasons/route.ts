import { createDelayReason, listDelayReasons, updateDelaySettings } from '@/lib/api/task-delays';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { createDelayReasonSchema, delaySettingsSchema } from '@/lib/task-delays';

export const dynamic = 'force-dynamic';

/** Templates > Delay reasons: the list and how the workspace asks. */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) => listDelayReasons(service, caller), { noStore: true });
}

export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) => createDelayReason(service, caller, await readWorkspaceBody(request, createDelayReasonSchema)), { status: 201 });
}

/** The settings beside the list. */
export async function PATCH(request: Request) {
  return workspaceRoute(request, async ({ service, caller }) => updateDelaySettings(service, caller, await readWorkspaceBody(request, delaySettingsSchema)));
}
