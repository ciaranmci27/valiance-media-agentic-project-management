import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertOwnerCaller, assertPersonCaller } from '@/lib/api/people-only';
import { auditSettingsForKey } from '@/lib/api/workspace-settings';
import { readProjectsMode, setProjectsMode } from '@/lib/api/home-project';
import { SELECTABLE_PROJECTS_MODES } from '@/lib/home-project';

export const dynamic = 'force-dynamic';

const modeSchema = z.object({ mode: z.enum(SELECTABLE_PROJECTS_MODES) }).strict();

/**
 * Settings > Workspace > Projects over the API. GET (any key that reads
 * projects, agents too): { ready, mode, home_in_use, home_project }. PUT
 * { mode: projects_and_home | projects_only | home_only }: an Owner's own key or
 * connected AI tool only, on a key that carries settings.manage. It is the
 * person's decision about how the workspace is laid out, so an agent never
 * changes it (people only). Projects only hides the home project (never
 * deletes it); switching back shows it and its tasks again. home_only makes the app show the
 * home project alone; API reads still list every project.
 */
export const GET = withApi(async ({ supabase }) => success(await readProjectsMode(supabase)), { permission: 'projects.read' });

export const PUT = withApi<z.infer<typeof modeSchema>>(async ({ supabase, access, body, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  assertOwnerCaller(access, 'changes how projects are set up');
  const before = await readProjectsMode(supabase);
  const after = await setProjectsMode(supabase, body.mode);
  auditSettingsForKey(supabase, '/api/v1/workspace/projects-mode', { apiKeyId, teamMemberId }, before.mode === after.mode ? null : {
    method: 'PUT', entity_type: 'business_settings', request_body: body,
    before_snapshot: { projects_mode: before.mode }, after_snapshot: { projects_mode: after.mode },
  });
  return success(after);
}, { permission: 'settings.manage', schema: modeSchema });
