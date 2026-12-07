import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { listAppChatTopics, startAppChatTopic } from '@/lib/chat/app';

export const dynamic = 'force-dynamic';

/**
 * The topics of the key's person's conversation with one agent ({id}),
 * newest first (at most 30): each divider's id and time, and the first
 * message after it. current_started_at is where the current topic starts
 * (null: never). An agent's key is refused (403 people_only).
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, access, teamMemberId, params }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  const data = await listAppChatTopics(supabase, { id: teamMemberId, access, channel: 'api' }, params.id);
  return NextResponse.json({ success: true, data }, { headers: { 'Cache-Control': 'no-store' } });
}, { permission: 'notifications.manage_own' });

/**
 * Starts a new topic with the agent: from here on it reads only what is
 * said after the divider (on every channel), plus anything still open from
 * before and what a reply or quote points at; its running summary starts
 * again. The divider shows in the app and is posted once to each of the
 * person's DMs with the agent on Telegram, Slack or Discord. With nothing
 * said since the current topic started, nothing changes (started false).
 * Answers { started, started_at, message (the divider, or null) }. 404 for an
 * agent that is not yours to write to; an agent's key is refused (403
 * people_only): only a person starts a topic.
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const POST = withApi<Record<string, never>, { id: string }>(async ({ supabase, access, teamMemberId, apiKeyId, params }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  const result = await startAppChatTopic(supabase, { id: teamMemberId, access, channel: 'api' }, params.id);
  if (result.started) {
    logAudit(supabase, {
      method: 'POST', endpoint: `/api/v1/chat/app/conversations/${params.id}/topics`, entityType: 'chat_message', entityId: result.message?.id ?? params.id, apiKeyId, teamMemberId,
      requestBody: { agent_id: params.id }, afterSnapshot: { started_at: result.started_at }, statusCode: 200,
    });
  }
  return success(result);
}, { schema: z.object({}).strict(), optionalBody: true, permission: 'notifications.manage_own' });
