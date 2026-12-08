import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { badRequest } from '@/lib/api/errors';
import { reviewTargets } from '@/lib/api/review-targets';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Work waiting for the key's member to review: in_review and ai_ready tasks
 * whose latest review is not approved and that the member is not assigned
 * to, oldest first, each with its PR link (from its comments), acceptance
 * criteria and latest review. meta.total is how many wait.
 */
export const GET = withApi(async ({ supabase, searchParams, teamMemberId, access }) => {
  const projectId = searchParams.get('project_id');
  if (projectId && !UUID.test(projectId)) throw badRequest('project_id must be a uuid');
  const rawLimit = searchParams.get('limit');
  const limit = rawLimit === null ? 25 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw badRequest('limit must be a whole number from 1 to 100');
  const { targets, total } = await reviewTargets(supabase, { memberId: teamMemberId, access }, { projectId, limit });
  return NextResponse.json({ success: true, data: targets, meta: { limit, total } });
}, { permission: 'tasks.read' });
