import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { getAppThread } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/**
 * The key's person's timeline with one agent ({id}): their messages with it
 * across every channel (the app, and their DMs on Telegram, Slack and
 * Discord; never a channel conversation), oldest first, each with its
 * provider, status (waiting, answered, handled, not_sent) and what it is
 * about (context, refs, quote_of). before (a message id) pages back; limit 1 to 100 (default 50).
 * around (a message id of yours) answers the page around it instead: up to 10
 * before it, it, and up to 100 after it, with has_newer.
 * Also the agent and its state, has_more, read_at, working_until (while the
 * agent holds one of your messages or shows typing) and example prompts.
 * Someone else's assistant reads as missing (404). An agent's key is
 * refused (403 people_only).
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, access, teamMemberId, params, searchParams }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  const limit = Number(searchParams.get('limit') ?? '') || undefined;
  const data = await getAppThread(supabase, { id: teamMemberId, access, channel: 'api' }, params.id, { before: searchParams.get('before'), limit, around: searchParams.get('around') });
  return NextResponse.json({ success: true, data }, { headers: { 'Cache-Control': 'no-store' } });
}, { permission: 'notifications.manage_own' });
