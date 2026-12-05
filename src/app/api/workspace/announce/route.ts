import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { accessAllowsEntity, requireSessionAccess } from '@/lib/api/access';
import { readJsonBody } from '@/lib/api/body-limit';
import { ApiError } from '@/lib/api/errors';
import { deliverTeamNotice, type CanSee, type TeamNotice } from '@/lib/api/team-notice';
import { entityFileNotice } from '@/lib/api/entity-file-notice';
import { teamCommentNotice } from '@/lib/api/task-comment-notice';

export const dynamic = 'force-dynamic';

const announceSchema = z.object({
  kind: z.enum(['task_comment', 'entity_file']),
  id: z.string().uuid(),
});

/** A record is announced only by its author, right after making it. */
const ANNOUNCE_WINDOW_MS = 15 * 60_000;

/**
 * Tells the team about something the caller just added: a comment on a task
 * or a file on a project, lead or contact. Every word of the notice comes
 * from the record (the server composes the title, message, link and email),
 * and it reaches only active members who can open that record. The caller
 * names the record, nothing else, and must be its author, within a few
 * minutes of making it. Guests use this too: a client's comment or upload
 * still reaches the team, though guests never send notices of their own
 * (/api/notifications refuses them).
 */
export async function POST(request: NextRequest) {
  const session = await requireSessionAccess();
  if (session.error) return session.error;
  const { memberId: callerId, service } = session.data;

  let body: z.infer<typeof announceSchema>;
  try {
    body = announceSchema.parse(await readJsonBody(request));
  } catch (err) {
    if (err instanceof ApiError) return NextResponse.json({ error: err.message }, { status: err.statusCode });
    return NextResponse.json({ error: 'Name a task_comment or entity_file by id' }, { status: 422 });
  }

  const { data: caller } = await service.from('team_members').select('name').eq('id', callerId).maybeSingle();
  const actor = (caller as { name?: string } | null)?.name || 'Someone';
  const recent = (createdAt: string) => Date.now() - new Date(createdAt).getTime() < ANNOUNCE_WINDOW_MS;
  const notFound = () => NextResponse.json({ error: 'Nothing to announce' }, { status: 404 });

  let notice: TeamNotice;
  let canSee: CanSee;
  if (body.kind === 'task_comment') {
    const { data: comment } = await service.from('task_comments')
      .select('id, task_id, user_id, text, created_at, deleted_at').eq('id', body.id).maybeSingle();
    const row = comment as { task_id: string; user_id: string; text: string; created_at: string; deleted_at: string | null } | null;
    if (!row || row.deleted_at || row.user_id !== callerId || !recent(row.created_at)) return notFound();
    const composed = await teamCommentNotice(service, row, actor);
    if (!composed) return notFound();
    ({ notice, canSee } = composed);
  } else {
    const { data: file } = await service.from('entity_files')
      .select('id, entity_type, entity_id, uploaded_by, created_at, deleted_at').eq('id', body.id).maybeSingle();
    const row = file as { entity_type: 'project' | 'lead' | 'contact'; entity_id: string; uploaded_by: string | null; created_at: string; deleted_at: string | null } | null;
    if (!row || row.deleted_at || row.uploaded_by !== callerId || !recent(row.created_at)) return notFound();
    canSee = (access, memberId) => accessAllowsEntity(service, access, memberId, row.entity_type, row.entity_id, 'app');
    notice = entityFileNotice(row, actor);
  }

  const { data: team } = await service.from('team_members').select('id').eq('status', 'active');
  const delivered = await deliverTeamNotice(service, {
    recipientIds: ((team ?? []) as { id: string }[]).map((member) => member.id),
    callerId,
    notice,
    canSee,
  });
  if (delivered.error) return NextResponse.json({ error: delivered.error }, { status: 500 });
  return NextResponse.json({ notified: delivered.notified, emailed: delivered.emailed });
}
