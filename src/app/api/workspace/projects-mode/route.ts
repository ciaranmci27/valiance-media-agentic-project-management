import { z } from 'zod';
import { forbidden } from '@/lib/api/errors';
import { readProjectsMode, setProjectsMode } from '@/lib/api/home-project';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { SELECTABLE_PROJECTS_MODES } from '@/lib/home-project';

export const dynamic = 'force-dynamic';

const modeSchema = z.object({ mode: z.enum(SELECTABLE_PROJECTS_MODES) }).strict();

/**
 * Settings > Workspace > Projects (business_settings.projects_mode): Projects
 * + the home project (the default) or Projects only, which hides the home
 * project without deleting it, or <name> only, where the app shows the home
 * project alone (the others hidden, not deleted). Any member reads it; only an Owner changes it.
 * Answers { ready, mode, home_in_use, home_project: { id, name } | null }.
 */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service }) => readProjectsMode(service), { noStore: true });
}

export async function PUT(request: Request) {
  return workspaceRoute(request, async ({ service, access }) => {
    if (access.role !== 'owner') throw forbidden('Only an Owner changes how projects are set up', { reason: 'owner_only' });
    const body = await readWorkspaceBody(request, modeSchema);
    return setProjectsMode(service, body.mode);
  }, { noStore: true });
}
