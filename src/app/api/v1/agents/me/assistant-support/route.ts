import { z } from 'zod';
import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { actionRules } from '@/lib/assistant-actions';
import { routineIds } from '@/lib/assistant-routines';
import { ACT_FOR_HEADER } from '@/lib/delegation';
import { missingAssistantColumns } from '@/lib/api/assistant-schema';
import { ApiError, forbidden } from '@/lib/api/errors';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';

const schema = z.object({
  version: z.literal(1),
  runtime: z.enum(['stock', 'custom']).optional(),
  routines: z.array(z.enum(routineIds)).max(16).optional(),
  actions: z.array(z.string().max(64).refine(id => Object.hasOwn(actionRules, id), 'Unknown action')).max(128),
}).strict();

// Installation metadata about this key only. It never edits the person's
// settings, agent permissions or key scopes. Empty explicitly disables all.
export const PUT = withApi(async ({ supabase, apiKeyId, teamMemberId, principalId, principalPersonal, body, headers }) => {
  if (!principalPersonal || !principalId || headers.has(ACT_FOR_HEADER)) {
    throw forbidden('A personal assistant reports its own tools directly.');
  }
  const actions = [...new Set(body.actions)].sort();
  const routines = [...new Set(body.routines)].sort();
  const report = { api_key_id: apiKeyId, agent_id: teamMemberId, person_id: principalId, actions, reported_at: new Date().toISOString() };
  const write = (row: typeof report & { runtime?: string; routines?: string[] }) =>
    supabase.from('assistant_key_support').upsert(row, { onConflict: 'api_key_id' });
  let { error } = await write({ ...report, routines, runtime: body.runtime ?? 'custom' });
  if (missingAssistantColumns(error)) {
    if (body.runtime || body.routines) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Reporting routines needs the latest database update.', { reason: 'migration_pending' });
    }
    ({ error } = await write(report));
  }
  if (error) throw error;
  return success({ version: 1, actions, ...(body.runtime ? { runtime: body.runtime } : {}), ...(body.routines ? { routines } : {}) });
}, { permission: [...API_ENDPOINT_PERMISSIONS], schema });
