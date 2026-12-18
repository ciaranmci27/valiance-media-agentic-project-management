import { z } from 'zod';
import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { actionRules } from '@/lib/assistant-actions';
import { ACT_FOR_HEADER } from '@/lib/delegation';
import { forbidden } from '@/lib/api/errors';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';

const schema = z.object({
  version: z.literal(1),
  actions: z.array(z.string().max(64).refine(id => Object.hasOwn(actionRules, id), 'Unknown action')).max(128),
}).strict();

// Installation metadata about this key only. It never edits the person's
// settings, agent permissions or key scopes. Empty explicitly disables all.
export const PUT = withApi(async ({ supabase, apiKeyId, teamMemberId, principalId, principalPersonal, body, headers }) => {
  if (!principalPersonal || !principalId || headers.has(ACT_FOR_HEADER)) {
    throw forbidden('A personal assistant reports its own tools directly.');
  }
  const actions = [...new Set(body.actions)].sort();
  const { error } = await supabase.from('assistant_key_support').upsert({
    api_key_id: apiKeyId, agent_id: teamMemberId, person_id: principalId, actions, reported_at: new Date().toISOString(),
  }, { onConflict: 'api_key_id' });
  if (error) throw error;
  return success({ version: 1, actions });
}, { permission: [...API_ENDPOINT_PERMISSIONS], schema });
