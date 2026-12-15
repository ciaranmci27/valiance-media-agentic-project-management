import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { claimPreview } from '@/lib/api/profile-previews';
import { success } from '@/lib/api/response';

// Runtime transport only. No MCP tool or stored idempotency response for a private prompt.
export const POST = withApi<unknown, { id: string }>(async ({ supabase, params, apiKeyId, headers }) => {
  const response = success(await claimPreview(supabase, apiKeyId, headers.get('x-runtime-instance'), params.id));
  response.headers.set('Cache-Control', 'no-store');
  return response;
}, { permission: 'agents.host', returnsSecret: true, schema: z.object({}).strict(), maxBodyBytes: 1024 });
