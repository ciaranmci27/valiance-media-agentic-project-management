import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { badRequest } from '@/lib/api/errors';
import { searchWorkspace } from '@/lib/api/workspace-search';
import { normalizeQuickSearch } from '@/lib/quick-search';

export const dynamic = 'force-dynamic';

/**
 * Quick search for a key: the app's Ctrl K search (lib/api/workspace-search.ts)
 * on the api channel. Any one of the scopes lets the call in; each group
 * then needs its own scope on the key and the member's grant, so a key
 * finds exactly what its list routes would show. An agent acting for
 * someone else finds no conversations (the inbox routes refuse it too).
 */
export const GET = withApi(async (ctx) => {
  const q = normalizeQuickSearch(ctx.searchParams.get('q'));
  if (!q) throw badRequest('q is required: the text to search for');
  return success(await searchWorkspace({
    service: ctx.supabase,
    access: ctx.access,
    memberId: ctx.teamMemberId,
    channel: 'api',
    scopes: ctx.scopes,
    // As the inbox routes refuse it (middleware: inboxPath && !principal.personal).
    actingForOther: !!ctx.principalId && !ctx.principalPersonal,
  }, q));
}, { permission: ['tasks.read', 'projects.read', 'team.read', 'contacts.read', 'inbound_email.read'] });
