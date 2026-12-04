import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { getServiceClient } from '@/lib/api/supabase-service';
import { importStatus } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

/**
 * Import from Asana (Settings > Data): whether a token is saved (never the
 * token), whether the app key is there to save one, the run in progress and
 * the newest run.
 */
export const GET = withApi(async () => success(await importStatus(getServiceClient())), { permission: 'data.import' });
