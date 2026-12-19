import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { assistantReceipt } from '@/lib/api/assistant-receipts';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';

export const dynamic = 'force-dynamic';

// The exact operation and its current permissions come from the stored write.
export const GET = withApi<unknown, { id: string }>(async (ctx) => {
  const response = success(await assistantReceipt(ctx));
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}, { permission: [...API_ENDPOINT_PERMISSIONS] });
