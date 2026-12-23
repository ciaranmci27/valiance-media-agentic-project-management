import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { created, paginated } from '@/lib/api/response';
import { createProjectSchema } from '@/lib/schemas';
import { parsePagination, sanitizeSearch, validateSort, readPage } from '@/lib/api/pagination';
import { createProjectFromApi } from '@/lib/api/project-create';
import { logAudit } from '@/lib/api/audit';
import { accessAllows, sanitizeProjectForAccess } from '@/lib/api/access';
import { hiddenHomeProjectId } from '@/lib/api/home-project';

export const GET = withApi(async ({ supabase, searchParams, access }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const sort = validateSort('projects', searchParams.get('sort'));
  const order = searchParams.get('order') === 'asc';
  const search = searchParams.get('search');
  const status = searchParams.get('status');
  // Asking for archived projects by status includes them.
  const includeArchived = searchParams.get('include_archived') === 'true' || status === 'archived';

  // Archived projects are finished but readable; projects in Trash are deleted
  // and never listed, whatever include_archived says.
  let query = supabase.from('projects').select('*, project_members(member_id)', { count: 'exact' }).is('deleted_at', null);
  if (!accessAllows(access, 'projects.read_all', 'api')) {
    if (access.project_ids.length === 0) return paginated([], { page, limit, total: 0 });
    query = query.in('id', access.project_ids);
  }

  if (!includeArchived) {
    query = query.is('archived_at', null);
  }
  // Projects only hides the home project (is_home): left out unless asked for.
  if (searchParams.get('include_home') !== 'true') {
    const hiddenHome = await hiddenHomeProjectId(supabase);
    if (hiddenHome) query = query.neq('id', hiddenHome);
  }
  if (status) query = query.eq('status', status);
  const autonomousEnabled = searchParams.get('autonomous_enabled');
  if (autonomousEnabled === 'true' || autonomousEnabled === 'false') {
    query = query.eq('autonomous_enabled', autonomousEnabled === 'true');
  }
  if (search) {
    const s = sanitizeSearch(search);
    query = query.or(`name.ilike.%${s}%,description.ilike.%${s}%`);
  }

  const { data, count, error } = await readPage(query
    .order(sort, { ascending: order })
    .order('id'), { offset, limit });

  if (error) throw error;

  const projects = (data || []).map((p) => sanitizeProjectForAccess({
    ...p,
    member_ids: (p.project_members || []).map((pm: { member_id: string }) => pm.member_id),
    project_members: undefined,
  }, access, 'api'));

  return paginated(projects, { page, limit, total: count || 0 });
}, { permission: 'projects.read' });

export const POST = withApi(async ({ supabase, body, apiKeyId, teamMemberId, access, scopes, principalPersonal }) => {
  // The one create path (lib/api/project-create.ts), also behind project setup.
  const { project, ignored } = await createProjectFromApi(supabase, { access, scopes, teamMemberId, principalPersonal }, body as Record<string, unknown>);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/projects', entityType: 'project', entityId: project.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: project, statusCode: 201 });
  if (ignored.length === 0) return created(project);
  return NextResponse.json({ success: true, data: project, meta: { ignored_fields: ignored } }, { status: 201 });
}, { schema: createProjectSchema, permission: 'projects.manage' });
