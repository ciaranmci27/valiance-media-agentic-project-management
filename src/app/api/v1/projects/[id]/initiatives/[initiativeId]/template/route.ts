import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { sectionTemplate } from '@/lib/api/section-template';

/**
 * A section as the task template it would make, saving nothing: { template,
 * notes }. template is what create takes (POST /api/v1/task-templates); notes
 * say in words what a template could not keep.
 *
 * Permission: templates.manage or projects.manage, tasks.read (and the project).
 */
export const GET = withApi<unknown, { id: string; initiativeId: string }>(async ({ supabase, params, teamMemberId, access, scopes }) =>
  success(await sectionTemplate(supabase, { memberId: teamMemberId, access, scopes }, params.id, params.initiativeId)),
{ permission: ['templates.manage', 'projects.manage'] });
