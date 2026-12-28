import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { getTemplateVersion } from '@/lib/api/template-versions';

/** One version of a template with everything it held. Permission: tasks.create or templates.manage. */
export const GET = withApi<unknown, { id: string; version: string }>(async ({ supabase, params, teamMemberId, access, scopes }) =>
  success(await getTemplateVersion(supabase, { memberId: teamMemberId, access, scopes }, params.id, Number(params.version))), { permission: ['tasks.create', 'templates.manage'] });
