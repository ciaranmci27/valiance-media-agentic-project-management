import { importRoute } from '@/lib/import/asana/session-route';
import { getImportJob } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return importRoute(request, ({ service }) => getImportJob(service, id));
}
