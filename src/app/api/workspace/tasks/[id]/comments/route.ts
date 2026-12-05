import { z } from 'zod';
import { afterResponse } from '@/lib/api/after-response';
import { ApiError, notFound } from '@/lib/api/errors';
import { announceTeamComment } from '@/lib/api/task-comment-notice';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { kickWebhooks } from '@/lib/webhooks/kick';
import { commentText } from '@/lib/schemas/shared';
import type { Comment } from '@/lib/types';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const commentSchema = z.object({ text: commentText() }).strict();

/**
 * A person comments on a task from the app (a reply to an agent stuck on its
 * task, among others). Written with their own session, so the same row
 * security as before decides who may (they can open the task; the comment is
 * theirs). Takes an Idempotency-Key: a retried send never posts twice. The
 * team hears of it once the answer is out, as /api/workspace/announce tells
 * them. Answers the comment.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ sessionClient, service, access, memberId }) => {
    const { id } = await params;
    if (!UUID.test(id)) throw notFound('Task');
    const { text } = await readWorkspaceBody(request, commentSchema);
    const { data, error } = await sessionClient.from('task_comments')
      .insert({ task_id: id, user_id: memberId, text }).select().single();
    if (error) {
      // Row security refuses a task they cannot open (or one in Trash) as it would a missing one.
      if (error.code === '42501' || error.code === '23503') throw notFound('Task');
      throw new ApiError(500, 'INTERNAL_ERROR', 'The comment was not saved. Try again.');
    }
    const comment = data as Comment;
    kickWebhooks(access);
    afterResponse('comment notice', () => announceTeamComment(service, { task_id: id, user_id: memberId, text }));
    return comment;
  }, { status: 201, idempotent: true });
}
