import { finishKeyReplace } from '@/lib/api/key-replace';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { finishKeyReplaceSchema } from '@/lib/schemas/api-keys';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Settles a key's replacement: { keep: 'new' } stops the old secret now, { keep: 'old' } drops the new one before it is used. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  return workspaceRoute(request, async ({ service, caller, granter }) => {
    const body = await readWorkspaceBody(request, finishKeyReplaceSchema);
    return finishKeyReplace(service, { caller, granter, apiKeyId: null, endpoint: `/api/workspace/api-keys/${id}/replace/finish`, via: 'app' }, id, body);
  });
}
