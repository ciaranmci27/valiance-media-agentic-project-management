import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { getServiceClient } from '@/lib/api/supabase-service';
import { getImportJob } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

/** One import: its state, progress, what it added and skipped so far, and the first failures. */
export const GET = withApi<unknown, { id: string }>(async ({ params }) => success(await getImportJob(getServiceClient(), params.id)), { permission: 'data.import' });
