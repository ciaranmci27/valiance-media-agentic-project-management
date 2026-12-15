import { withApi } from '@/lib/api/middleware';
import { completePreview, previewCompletionSchema, type PreviewCompletion } from '@/lib/api/profile-previews';
import { success } from '@/lib/api/response';

// Runtime transport only. No MCP tool can submit usage or write a sample answer.
export const POST = withApi<PreviewCompletion, { id: string }>(async ({ supabase, params, apiKeyId, headers, body }) =>
  success(await completePreview(supabase, apiKeyId, headers.get('x-runtime-instance'), params.id, body)), {
  returnsSecret: true, permission: 'agents.host', schema: previewCompletionSchema, maxBodyBytes: 32_000,
});
