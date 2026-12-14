import 'server-only';
import { sectionMappings } from '@/lib/import/asana/section-mappings';
import { z } from 'zod';
import { afterResponse } from '@/lib/api/after-response';
import { getServiceClient } from '@/lib/api/supabase-service';
import { ensureSchedulerSecret } from '@/lib/webhooks/retries';
import { runImport } from './service';

/** What the import routes read, shared by the screens' routes and v1. */
export const tokenSchema = z.object({ token: z.string().trim().min(1, 'Paste your Asana token').max(400) }).strict();
export const startSchema = z.object({
  workspace_id: z.string().trim().regex(/^\d{1,40}$/, 'workspace_id is an Asana workspace id'),
  project_ids: z.array(z.string().trim().regex(/^\d{1,40}$/, 'Each project id is an Asana project id')).min(1, 'Choose at least one project').max(500),
  section_mappings: sectionMappings.optional(), restore_deleted: z.boolean().optional(),
}).strict();
export const workspaceQuery = (value: string | null) => (value && /^\d{1,40}$/.test(value) ? value : null);

/** Every import route's maxDuration, in ms (each route says 60). */
export const ROUTE_MAX_MS = 60_000;
/** Kept free at the end of a route's time: a request in flight (GRACE in service.ts) and saving. */
const ROUTE_RESERVE_MS = 15_000;
/** Less than this left, the route leaves the run to the scheduler or the open page. */
const MIN_RUN_MS = 3_000;

/**
 * Moves a run on once the answer is out (Next's after()), inside the same
 * function's 60 seconds: the time the route already spent (a start reads
 * Asana first) is taken off, so the run never starts work it cannot finish.
 * The database wakes it again every minute while it waits for a worker
 * (pm.import_jobs_kick), and the open import screen nudges it, so a run
 * finishes whether or not anyone stays.
 */
export function kickImport(jobId: string, options: { setUpScheduler?: boolean; startedAt: number }): void {
  afterResponse('asana import', async () => {
    const service = getServiceClient();
    if (options.setUpScheduler) await ensureSchedulerSecret(service);
    const budgetMs = ROUTE_MAX_MS - ROUTE_RESERVE_MS - (Date.now() - options.startedAt);
    if (budgetMs < MIN_RUN_MS) return;
    await runImport(service, jobId, { budgetMs });
  });
}
