import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { recordRoutineOutcome, routineOutcomeSchema, type RoutineOutcome } from '@/lib/api/assistant-routines';
import { forbidden } from '@/lib/api/errors';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { ACT_FOR_HEADER } from '@/lib/delegation';

export const dynamic = 'force-dynamic';

// A receipt from this installation only. No message content or customer fields.
export const PUT = withApi<RoutineOutcome, { id: string }>(async ({ supabase, apiKeyId, teamMemberId, principalId, principalPersonal, body, headers, params }) => {
  if (!principalPersonal || !principalId || headers.has(ACT_FOR_HEADER)) {
    throw forbidden('A personal assistant reports its own routine outcomes directly.');
  }
  return success(await recordRoutineOutcome(supabase, teamMemberId, principalId, apiKeyId, params.id, body));
}, { permission: [...API_ENDPOINT_PERMISSIONS], schema: routineOutcomeSchema });
