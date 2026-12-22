import { z } from 'zod';
import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { withdrawAssistantRequest } from '@/lib/api/assistant-receipts';
import { logAudit } from '@/lib/api/audit';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';

const schema = z.object({ pending_write_id: z.uuid().transform(id => id.toLowerCase()) }).strict();

/** A personal assistant takes back its own request before anyone decides it. 409 once it is closed. */
export const POST = withApi<z.infer<typeof schema>, { id: string }>(async (ctx) => {
  const withdrawn = await withdrawAssistantRequest(ctx, ctx.body.pending_write_id);
  logAudit(ctx.supabase, {
    method: 'POST', endpoint: `/api/v1/agents/me/assistant-receipts/${withdrawn.id}/withdraw`, entityType: 'question',
    entityId: withdrawn.id, apiKeyId: ctx.apiKeyId, teamMemberId: ctx.teamMemberId, afterSnapshot: withdrawn, statusCode: 200,
  });
  return success(withdrawn);
}, { schema, permission: [...API_ENDPOINT_PERMISSIONS] });
