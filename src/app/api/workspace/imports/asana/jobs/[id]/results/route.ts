import { importRoute } from '@/lib/import/asana/session-route';
import { importResults, resultsCsv } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

/** The results, or ?format=csv to download them. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const csv = new URL(request.url).searchParams.get('format') === 'csv';
  return importRoute(request, async ({ service }) => {
    const job = await importResults(service, id);
    if (!csv) return job;
    return new Response(resultsCsv(job), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="asana-import-${job.id.slice(0, 8)}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  });
}
