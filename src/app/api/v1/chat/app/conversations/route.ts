import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { listAppChats } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/**
 * The key's person's chats in the app: every agent they may write to (their
 * own assistant first, then company agents they may reach), each with its
 * state, the last message with them on any channel, and how many of its
 * answers in the app are unread. Answers { chats, open_agent_id } (the chat
 * to open when none is named: the agent talked to last, else the assistant).
 * Never cached. An
 * agent's key is refused (403 people_only).
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi(async ({ supabase, access, teamMemberId }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  return NextResponse.json({ success: true, data: await listAppChats(supabase, { id: teamMemberId, access, channel: 'api' }) }, { headers: { 'Cache-Control': 'no-store' } });
}, { permission: 'notifications.manage_own' });
