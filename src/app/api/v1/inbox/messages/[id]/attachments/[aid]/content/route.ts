import { privateFileContent } from '@/lib/api/private-file-content';
import { withApi } from '@/lib/api/middleware';

export const dynamic = 'force-dynamic';

export const GET = withApi<unknown, { id: string; aid: string }>(async (ctx) =>
  privateFileContent(ctx, { messageId: ctx.params.id, attachmentId: ctx.params.aid }),
{ permission: 'inbound_email.read' });
