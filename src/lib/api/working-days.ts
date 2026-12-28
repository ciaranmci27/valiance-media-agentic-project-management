import type { SupabaseClient } from '@supabase/supabase-js';
import { workspaceDaysSchema, type WorkspaceDays, type WorkspaceDaysView } from '@/lib/working-days';
import { ApiError } from './errors';
import { missingBusinessColumn } from './home-project';

/** The workspace's working days. ready: false until the database has the column; what cannot be read counts as not set. */
export async function readWorkspaceDays(service: SupabaseClient): Promise<WorkspaceDaysView> {
  const { data, error } = await service.from('business_settings').select('working_calendar').limit(1).maybeSingle();
  if (error) {
    if (missingBusinessColumn(error)) return { ready: false, calendar: null };
    throw error;
  }
  const parsed = workspaceDaysSchema.safeParse((data as { working_calendar?: unknown } | null)?.working_calendar);
  return { ready: true, calendar: parsed.success ? parsed.data : null };
}

/** Owner only (the routes check the role). Null goes back to Monday to Friday with no holidays. */
export async function saveWorkspaceDays(service: SupabaseClient, calendar: WorkspaceDays | null): Promise<WorkspaceDaysView> {
  const { data: row, error: readError } = await service.from('business_settings').select('id').limit(1).maybeSingle();
  if (readError) throw readError;
  if (!row) throw new ApiError(409, 'CONFLICT', 'The workspace settings row is missing. Finish setup first.');
  const { error } = await service.from('business_settings').update({ working_calendar: calendar }).eq('id', (row as { id: string }).id);
  if (error) {
    if (missingBusinessColumn(error)) throw new ApiError(409, 'MIGRATION_REQUIRED', 'Run the latest database migration first.', { reason: 'migration_required' });
    throw error;
  }
  return readWorkspaceDays(service);
}
