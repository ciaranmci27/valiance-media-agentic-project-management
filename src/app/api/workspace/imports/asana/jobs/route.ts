import { readWorkspaceBody } from '@/lib/api/workspace-route';
import { importRoute } from '@/lib/import/asana/session-route';
import { startAsanaImport } from '@/lib/import/asana/service';
import { kickImport, startSchema } from '@/lib/import/asana/route-helpers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Starts the import of the chosen projects; it runs on in the background. */
export async function POST(request: Request) {
  const startedAt = Date.now();
  return importRoute(request, async ({ service, memberId }) => {
    const job = await startAsanaImport(service, memberId, await readWorkspaceBody(request, startSchema));
    kickImport(job.id, { setUpScheduler: true, startedAt });
    return job;
  }, { status: 201 });
}
