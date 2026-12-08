import { inboxRoute } from '@/lib/communications/inbox-route';
import { listThreads } from '@/lib/communications/inbox-service';
import { isInboxFilter, isInboxTab } from '@/lib/communications/inbox-view';

export const dynamic = 'force-dynamic';

const MAX_THREAD_LIMIT = 1000;

/** Threads for the Inbox list: what waits on the reader first, then newest activity first; filtered and paged. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const tab = params.get('status');
  const state = params.get('state');
  // A quiet refresh re-reads every page already on screen in one request.
  const limit = Math.min(Math.max(Number(params.get('limit')) || 50, 1), MAX_THREAD_LIMIT);
  const offset = Math.max(Number(params.get('offset')) || 0, 0);
  return inboxRoute((ctx) => listThreads(ctx, {
    inboxId: params.get('inbox_id') || null,
    projectId: params.get('project_id') || null,
    taskId: params.get('task_id') || null,
    tab: isInboxTab(tab) ? tab : 'all',
    state: isInboxFilter(state) ? state : null,
    search: (params.get('q') ?? '').slice(0, 200),
    limit,
    offset,
  }));
}
