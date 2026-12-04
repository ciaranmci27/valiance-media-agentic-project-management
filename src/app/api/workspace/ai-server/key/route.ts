import { z } from 'zod';
import { makeAiServerKey } from '@/lib/api/ai-server';
import { badRequest } from '@/lib/api/errors';
import { workspaceRoute } from '@/lib/api/workspace-route';

const bodySchema = z.object({ replace_key_id: z.string().max(64).optional() }).strict();

export const dynamic = 'force-dynamic';

/**
 * Makes the AI server key for the signed-in Owner, shown once. App only,
 * with no v1 route or MCP tool: the key collects every agent's own key, so
 * making it is a secret path that never passes through an agent (as pasting
 * a bot token). replace_key_id (Replace key on the card): the old AI server
 * key is revoked, with every key it collected, once the new one exists; the
 * AI server key itself is never rotated. Answers { key, secret, scopes,
 * revoked_key_ids? }.
 */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    const text = await request.text();
    const parsed = bodySchema.safeParse(text ? JSON.parse(text) : {});
    if (!parsed.success) throw badRequest('Send replace_key_id or nothing', { reason: 'invalid_body' });
    return makeAiServerKey(service, access, memberId, { replaceKeyId: parsed.data.replace_key_id });
  }, { status: 201, noStore: true });
}
