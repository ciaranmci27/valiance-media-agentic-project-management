import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { searchAppChat } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/**
 * Searches the key's person's own chat messages with agents and the answers
 * to them, across agents and channels (q, at least 2 characters; agent_id:
 * only with that agent), on what a person reads (plain text and the replies
 * under quotes, never a link's address), newest first:
 * { results: [{ agent, message }] (at most 30), hits: [{ id, at, agent_id }]
 * (at most 500), total }. Never cached. An agent's key is refused (403 people_only).
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi(async ({ supabase, access, teamMemberId, searchParams }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  const data = await searchAppChat(supabase, { id: teamMemberId, access, channel: 'api' }, searchParams.get('q') ?? '', { agentId: searchParams.get('agent_id') });
  return NextResponse.json({ success: true, data }, { headers: { 'Cache-Control': 'no-store' } });
}, { permission: 'notifications.manage_own' });
