import { pendingPreviews } from '@/lib/api/profile-previews';
import { withApi } from '@/lib/api/middleware';
import { paginated } from '@/lib/api/response';
import { parsePagination } from '@/lib/api/pagination';
import { listAiServerAgents } from '@/lib/api/ai-server';

/**
 * The agents the AI server runs, by name, paged: every assistant (personal
 * agent) and every company agent set to run on the AI server, each with
 * kind, person, template, status, paused, retired, needs_key and its live
 * keys (never a secret). needs_key=true lists only those to collect a key
 * for (POST /api/v1/ai-server/agents/{id}/key). A company agent connected
 * by hand is never listed.
 *
 * Permission: assistants.provision, on the AI server key only (403
 * ai_server_key_only), with the AI agents module on.
 */
export const GET = withApi(async ({ supabase, access, scopes, teamMemberId, apiKeyId, searchParams, headers }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const result = await listAiServerAgents(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, {
    needsKey: searchParams.get('needs_key') === 'true', offset, limit,
  });
  const pending = await pendingPreviews(supabase, apiKeyId, headers.get('X-Runtime-Instance'));
  const first = new Map(pending.reverse().map((job) => [job.agent_id, job.id]));
  return paginated(result.rows.map((row) => ({ ...row, profile_preview_id: first.get(row.id) ?? null })), { page, limit, total: result.total });
}, { permission: 'assistants.provision' });
