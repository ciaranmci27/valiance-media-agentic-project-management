import { privateFileContent } from '@/lib/api/private-file-content';
import { withApi } from '@/lib/api/middleware';

export const dynamic = 'force-dynamic';

export const GET = withApi<unknown, { id: string; fileId: string }>(async (ctx) =>
  privateFileContent(ctx, { taskId: ctx.params.id, fileId: ctx.params.fileId }),
{ permission: 'files.read' });
