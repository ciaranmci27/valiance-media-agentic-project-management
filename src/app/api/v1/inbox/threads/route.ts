import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { badRequest } from '@/lib/api/errors';
import { inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { listThreads } from '@/lib/communications/inbox-service';
import { noteOutsideRead } from '@/lib/api/autonomy';
import { INBOX_FILTERS, INBOX_TABS } from '@/lib/communications/inbox-types';
import { isInboxFilter, isInboxTab } from '@/lib/communications/inbox-view';

export const dynamic = 'force-dynamic';

const MAX_LIMIT = 200;

/**
 * Conversations (threads), as the Inbox lists them: what waits on the key's
 * member first, then newest activity first,
 * from the inboxes the key's member reads (the same rule as the app, on the
 * api channel), with each tab's count. status is the tab (default all);
 * state (one of the filters) narrows it within the tab; inbox_id, project_id,
 * task_id and q narrow it. limit 1-200 (default 50),
 * offset from 0. The messages routes stay: these are the app's unit, a
 * conversation with its state, flags and projects.
 */
export const GET = withApi(async (ctx) => {
  const { searchParams } = ctx;
  const status = searchParams.get('status');
  if (status && !isInboxTab(status)) throw badRequest(`status must be one of ${INBOX_TABS.join(', ')}`);
  const state = searchParams.get('state');
  if (state && !isInboxFilter(state)) throw badRequest(`state must be one of ${INBOX_FILTERS.join(', ')}`);
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 50, 1), MAX_LIMIT);
  const offset = Math.max(Number(searchParams.get('offset')) || 0, 0);
  const page = await inboxApi(() => listThreads(inboxContextOf(ctx), {
    inboxId: searchParams.get('inbox_id') || null,
    projectId: searchParams.get('project_id') || null,
    taskId: searchParams.get('task_id') || null,
    tab: isInboxTab(status) ? status : 'all',
    state: isInboxFilter(state) ? state : null,
    search: (searchParams.get('q') ?? '').slice(0, 200),
    limit,
    offset,
  }));
  // Snippets of outside email: a fully autonomous agent asks before outward changes for a while.
  if (page.threads.some((thread) => thread.snippet)) noteOutsideRead(ctx.supabase, ctx.access, ctx.teamMemberId);
  return success(page);
}, { permission: 'inbound_email.read' });
