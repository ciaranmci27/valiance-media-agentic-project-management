import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { appChatUnread } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/**
 * How many answers in the app the key's person has not read, over every
 * agent, and which agents they are from: { unread, agents }. Never cached.
 * An agent's key is refused (403 people_only).
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi(async ({ supabase, access, teamMemberId }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  return NextResponse.json({ success: true, data: await appChatUnread(supabase, { id: teamMemberId, access, channel: 'api' }) }, { headers: { 'Cache-Control': 'no-store' } });
}, { permission: 'notifications.manage_own' });
