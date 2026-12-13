import { withApi } from '@/lib/api/middleware';
import { created, paginated } from '@/lib/api/response';
import { parsePagination } from '@/lib/api/pagination';
import { logAudit } from '@/lib/api/audit';
import { createProjectSection, projectSectionFiltersFrom, listProjectSections } from '@/lib/api/project-sections';
import { createProjectSectionSchema, type CreateProjectSectionInput } from '@/lib/project-sections';

/**
 * A project's sections (bodies of work, each with its own board and log),
 * in order, paged. Done ones are left out unless include_done=true, or
 * status names one. Each with its owner, progress (top-level tasks done of
 * those the key's member can see; null without a task permission) and, for
 * whoever may read the log, open_issue_count and last_entry_at.
 *
 * Permission: projects.read (and the project), as before sections had their own.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, searchParams, teamMemberId, access, scopes }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const { rows, total } = await listProjectSections(supabase, { memberId: teamMemberId, access, scopes }, params.id,
    { ...projectSectionFiltersFrom(searchParams), offset, limit });
  return paginated(rows, { page, limit, total });
}, { permission: 'projects.read' });

/**
 * Creates a section in the project: name, description, an owner (a
 * member or a group), status (default planned), health (active only),
 * start_date and target_date (YYYY-MM-DD). It goes last in the project's
 * order unless sort_order says otherwise.
 *
 * Permission: initiatives.manage (and the project).
 */
export const POST = withApi<CreateProjectSectionInput, { id: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const initiative = await createProjectSection(supabase, { memberId: teamMemberId, access, scopes }, params.id, body);
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/projects/${params.id}/initiatives`, entityType: 'initiative', entityId: initiative.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: initiative, statusCode: 201 });
  return created(initiative);
}, { schema: createProjectSectionSchema, permission: 'initiatives.manage' });
