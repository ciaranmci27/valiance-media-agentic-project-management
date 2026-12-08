import { NextRequest } from 'next/server';
import { ZodError } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertDeclaredBodySize, readBodyText } from '@/lib/api/body-limit';
import { ApiError, badRequest } from '@/lib/api/errors';
import { errorResponse, success } from '@/lib/api/response';
import { getServiceClient } from '@/lib/api/supabase-service';
import { requireCaller } from '@/lib/chat/messages';
import {
  cachedAgentKey, chatProgressSchema, postChatProgress, rememberAgentKey, type ChatProgressInput,
} from '@/lib/chat/stream';

export const dynamic = 'force-dynamic';

/** A progress post is small: the text so far and the steps. */
const PROGRESS_BODY_LIMIT = 256 * 1024;

/**
 * The full check, as every v1 route: the key, its agent, the permission,
 * the rate limits and the pause. Once it passes, this server trusts the key
 * for a short while (lib/chat/stream.ts, keyCacheMs) so the posts that
 * follow, a few a second, read nothing from the database.
 */
const checked = withApi<ChatProgressInput, { id: string }>(async ({ supabase, params, body, access, teamMemberId, principalId, apiKeyId, headers }) => {
  requireAgentsEnabled(access);
  await requireCaller(supabase, { memberId: teamMemberId, access, principalId });
  // A key acting for someone (X-Act-For) is checked in full every time.
  if (!headers.get('x-act-for')) rememberAgentKey(headers.get('x-api-key'), { memberId: teamMemberId, keyId: apiKeyId });
  return success(await postChatProgress(supabase, teamMemberId, params.id, body));
}, { schema: chatProgressSchema, permission: 'notifications.manage_own', maxBodyBytes: PROGRESS_BODY_LIMIT });

/**
 * Sends what an agent has written so far, while it answers a chat request
 * it started (POST /api/v1/chat/messages/{id}/start answered stream true),
 * to the person's open screens over Realtime: a delta (delta at offset of
 * the current segment's text) or a checkpoint (text: the whole current
 * segment, steps: every step so far; every 2.5 seconds and at each step
 * change). segment goes up by one when a tool call starts. Checks the
 * worker's lease (instance, attempt; 409 claim_expired, claimed_by_other,
 * stale_attempt), and the same gates as a reply: 409 not_streaming when the
 * answer does not stream (why: channel, held, act_for_required,
 * connection_off, realtime_off, stopped, stream_replies_off, edit_failed).
 * In Telegram, Slack and Discord only checkpoints count: the first sends a
 * draft where the reply goes, later ones edit it, at most one edit per gap
 * (others answer sent false). At most 4 posts a second per message (429
 * progress_rate_limited with retry_after_ms). Answers { ok, sent }.
 *
 * Permission: notifications.manage_own, with the AI agents module on. Agents only.
 */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const known = request.headers.get('x-act-for') ? null : cachedAgentKey(request.headers.get('x-api-key'));
  if (!known) return checked(request, context);
  // A key checked lately: the post itself, with no database read on a warm server.
  try {
    assertDeclaredBodySize(request.headers, PROGRESS_BODY_LIMIT);
    const text = await readBodyText(request, PROGRESS_BODY_LIMIT);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw badRequest('Request body must be valid JSON');
    }
    const body = chatProgressSchema.parse(raw);
    const { id } = await context.params;
    return success(await postChatProgress(getServiceClient(), known.memberId, id, body));
  } catch (error) {
    if (error instanceof ZodError) return errorResponse(422, 'VALIDATION_ERROR', 'Validation failed', error.issues);
    if (error instanceof ApiError) {
      const response = errorResponse(error.statusCode, error.code, error.message, error.details);
      const wait = Number((error.details as { retry_after_ms?: unknown } | undefined)?.retry_after_ms);
      if (error.statusCode === 429 && wait > 0) response.headers.set('Retry-After', String(Math.max(1, Math.ceil(wait / 1000))));
      return response;
    }
    console.error('[chat] progress failed', (error as { code?: string })?.code ?? error);
    return errorResponse(500, 'INTERNAL_ERROR', 'Something went wrong on the server.');
  }
}
