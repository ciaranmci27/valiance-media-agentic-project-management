import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_PROJECTS_MODE, homeProjectInUse, parseProjectsMode, type ProjectsMode, type ProjectsModeView } from '@/lib/home-project';
import { ApiError } from './errors';

/**
 * The home project on the server: the workspace setting
 * (business_settings.projects_mode), the home project row, and what is
 * hidden while the setting is Projects only. Rules and words are in
 * src/lib/home-project.ts; the database enforces what the home project may
 * never do (20261204000000_home_project.sql).
 */

/** business_settings (or its table) lacks the column: the database is behind the app. */
export const missingBusinessColumn = (error: { code?: string; message?: string } | null) =>
  !!error && (['42703', 'PGRST204', '42P01', 'PGRST205'].includes(error.code ?? '') || /does not exist|schema cache/i.test(error.message ?? ''));

async function homeRow(service: SupabaseClient): Promise<{ id: string; name: string } | null> {
  const { data, error } = await service.from('projects').select('id, name').eq('is_home', true).is('deleted_at', null).maybeSingle();
  if (error) {
    if (missingBusinessColumn(error)) return null;
    throw error;
  }
  return (data as { id: string; name: string } | null) ?? null;
}

export async function readProjectsMode(service: SupabaseClient): Promise<ProjectsModeView> {
  const { data, error } = await service.from('business_settings').select('projects_mode').limit(1).maybeSingle();
  if (error) {
    if (missingBusinessColumn(error)) return { ready: false, mode: DEFAULT_PROJECTS_MODE, home_in_use: false, home_project: null };
    throw error;
  }
  const mode = parseProjectsMode((data as { projects_mode?: unknown } | null)?.projects_mode);
  return { ready: true, mode, home_in_use: homeProjectInUse(mode), home_project: await homeRow(service) };
}

/**
 * Owner only (the routes check the role): change the setting. A setting that
 * uses the home project makes it when it is missing (a database trigger);
 * Projects only hides it and never deletes it.
 */
export async function setProjectsMode(service: SupabaseClient, mode: ProjectsMode): Promise<ProjectsModeView> {
  const { data: row, error: readError } = await service.from('business_settings').select('id').limit(1).maybeSingle();
  if (readError) throw readError;
  if (!row) throw new ApiError(409, 'CONFLICT', 'The workspace settings row is missing. Finish setup first.');
  const { error } = await service.from('business_settings').update({ projects_mode: mode }).eq('id', (row as { id: string }).id);
  if (error) {
    if (missingBusinessColumn(error)) throw new ApiError(409, 'MIGRATION_REQUIRED', 'Run the latest database migration first.', { reason: 'migration_required' });
    throw error;
  }
  return readProjectsMode(service);
}

/**
 * The home project's id while Projects only hides it, else null. Lists leave
 * it out (an API list includes it when asked, include_home=true); its row
 * and its tasks stay.
 */
export async function hiddenHomeProjectId(service: SupabaseClient): Promise<string | null> {
  const state = await readProjectsMode(service);
  return state.ready && !state.home_in_use ? state.home_project?.id ?? null : null;
}

/** The home project's id while the setting uses it, else null. */
export async function homeProjectInUseId(service: SupabaseClient): Promise<string | null> {
  const state = await readProjectsMode(service);
  return state.ready && state.home_in_use ? state.home_project?.id ?? null : null;
}

/** The database's refusal for the home project, as an API error in its own words; anything else unchanged. */
export function homeProjectError(error: unknown): unknown {
  const message = (error as { message?: string } | null)?.message ?? '';
  if (!message.includes('HOME_PROJECT:')) return error;
  return new ApiError(409, 'CONFLICT', message.replace(/^.*HOME_PROJECT:\s*/, ''), { reason: 'home_project' });
}
