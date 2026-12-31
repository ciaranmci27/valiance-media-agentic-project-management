import { replaceApiKey } from '@/lib/api/key-replace';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { replaceApiKeySchema } from '@/lib/schemas/api-keys';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * A new secret for the same key, in this answer only. The one in use keeps
 * working until the new one is used; stop_old_now ends it at once. A
 * rotation's rules apply. Answers { secret, prefix, expires_at, old_stopped }.
 */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, caller, granter }) => {
    const body = await readWorkspaceBody(request, replaceApiKeySchema);
    return replaceApiKey(service, { caller, granter, apiKeyId: null, endpoint: `/api/workspace/api-keys/${id}/replace`, via: 'app' }, id, body);
  }, { status: 201, noStore: true });
}
