import { z } from 'zod';
import { moveAiServerRuntime } from '@/lib/api/ai-server';
import { badRequest } from '@/lib/api/errors';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ key_id: z.string().max(64) }).strict();

/** The AI server card's Move to this server (POST /api/v1/ai-server/keys/{id}/move-runtime from the app). Owner only. */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw badRequest('Send key_id', { reason: 'invalid_body' });
    return moveAiServerRuntime(service, access, memberId, parsed.data.key_id, 'app');
  }, { noStore: true });
}
