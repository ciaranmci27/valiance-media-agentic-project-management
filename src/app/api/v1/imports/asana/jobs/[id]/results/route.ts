import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { getServiceClient } from '@/lib/api/supabase-service';
import { importResults, resultsCsv } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

/**
 * An import's results: added and updated per type, skipped because already here or
 * deleted here, Asana people with no member of the same email, and every
 * failure (the first 500) with its reason. ?format=csv answers a CSV file.
 */
export const GET = withApi<unknown, { id: string }>(async ({ params, searchParams }) => {
  const job = await importResults(getServiceClient(), params.id);
  if (searchParams.get('format') === 'csv') {
    return new Response(resultsCsv(job), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="asana-import-${job.id.slice(0, 8)}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }
  return success(job);
}, { permission: 'data.import' });
