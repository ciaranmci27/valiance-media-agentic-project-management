import { importRoute } from '@/lib/import/asana/session-route';
import { listImportPeople, peopleQuery } from '@/lib/import/asana/people';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Who is who for the chosen projects: people email matching misses, and the picks made before. */
export async function GET(request: Request) {
  return importRoute(request, ({ service }) => listImportPeople(service, peopleQuery(new URL(request.url).searchParams)));
}
