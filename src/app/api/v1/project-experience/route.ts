import { experienceWriteSchema, type ExperienceWrite } from '@/lib/project-experience';
import { readExperience, writeExperience } from '@/lib/api/project-experience';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';

export const dynamic = 'force-dynamic';

export const GET = withApi(async ({ supabase, teamMemberId, access, scopes, searchParams }) =>
  success(await readExperience(supabase, { memberId: teamMemberId, access, scopes }, searchParams.get('projectId') ?? undefined)),
{ permission: 'projects.read' });

export const PUT = withApi<ExperienceWrite>(async ({ supabase, teamMemberId, access, scopes, body }) =>
  success(await writeExperience(supabase, { memberId: teamMemberId, access, scopes }, body)),
{ permission: ['projects.read', 'projects.manage', 'settings.manage'], schema: experienceWriteSchema });
