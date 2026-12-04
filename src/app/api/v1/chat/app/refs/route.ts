import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { listAppChatRefs } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/**
 * What the key's person may point a chat message at (refs on
 * POST /api/v1/chat/app/messages), only ever records they can open. q (1 to
 * 100 characters) finds tasks, projects, initiatives and people by name;
 * left out, their recent ones (tasks assigned to them that are not done,
 * their active projects, initiatives in them). ids (comma separated, at most
 * 20) reads those records instead, any kind. agent_id (an agent they write
 * to) adds agent_can_open to each. Answers { results: [{ kind, id, name,
 * path, meta, status, assignee, due_date, avatar, agent_can_open }] }. Never
 * cached. An agent's key is refused (403 people_only).
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi(async ({ supabase, access, teamMemberId, searchParams }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  const data = await listAppChatRefs(supabase, { id: teamMemberId, access, channel: 'api' }, {
    q: searchParams.get('q'), agentId: searchParams.get('agent_id'), ids: searchParams.get('ids'),
  });
  return NextResponse.json({ success: true, data }, { headers: { 'Cache-Control': 'no-store' } });
}, { permission: 'notifications.manage_own' });
