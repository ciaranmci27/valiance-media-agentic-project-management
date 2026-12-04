import { notFound } from '@/lib/api/errors';
import { importRoute } from '@/lib/import/asana/session-route';
import { cancelImport, getImportJob, pauseImport, resumeImport } from '@/lib/import/asana/service';
import { kickImport } from '@/lib/import/asana/route-helpers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ACTIONS = { pause: pauseImport, resume: resumeImport, cancel: cancelImport } as const;

/**
 * Pause, Resume and Cancel. The open import screen also sends Resume with
 * ?nudge=1 while a run waits for a worker: that moves it on, and on a run
 * that is not paused (running, or ended meanwhile) it just answers the run.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string; action: string }> }) {
  const startedAt = Date.now();
  const { id, action } = await params;
  const nudge = new URL(request.url).searchParams.get('nudge') === '1';
  return importRoute(request, async ({ service }) => {
    if (!Object.hasOwn(ACTIONS, action)) throw notFound('Action');
    const current = nudge && action === 'resume' ? await getImportJob(service, id) : null;
    const job = current && current.status !== 'paused' ? current : await ACTIONS[action as keyof typeof ACTIONS](service, id);
    if (action === 'resume' && job.status === 'running' && !job.working && !job.wait_until) kickImport(job.id, { startedAt });
    return job;
  });
}
