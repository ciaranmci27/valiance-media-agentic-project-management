import { importRoute } from '@/lib/import/asana/session-route';
import { importStatus } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

/** Settings > Data > Import from Asana: the token's state, the app key and the newest run. */
export async function GET(request: Request) {
  return importRoute(request, ({ service }) => importStatus(service));
}
