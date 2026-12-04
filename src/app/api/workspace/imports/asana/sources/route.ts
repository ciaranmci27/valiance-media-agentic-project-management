import { importRoute } from '@/lib/import/asana/session-route';
import { previewAsana } from '@/lib/import/asana/service';
import { workspaceQuery } from '@/lib/import/asana/route-helpers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** What the saved token sees in Asana: workspaces, projects with counts, people with their matches. */
export async function GET(request: Request) {
  return importRoute(request, ({ service }) => previewAsana(service, workspaceQuery(new URL(request.url).searchParams.get('workspace_id'))));
}
