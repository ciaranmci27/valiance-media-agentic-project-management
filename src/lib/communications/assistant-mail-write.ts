import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { notFound } from '@/lib/api/errors';
import { assertUuid, loadAccessibleMessage, loadTriageableMessage, memberTriageInboxIds } from './agent-access';
import { filterAssistantMail } from './assistant-mail';
import { comms } from './db';

// Recheck the source before a stored response or a queued approval can
// bypass the checks in the handler. Bulk summaries must pass as a whole.
export async function guardAssistantMailWrite(
  db: SupabaseClient, access: AccessContext, pathname: string, input: unknown,
) {
  const member = access.member_id;
  const path = pathname.replace(/\/$/, '');
  const body = input as { source_message_id?: string; email_attachment_id?: string; triage_ids?: string[] } | undefined;
  const direct = path.match(/^\/api\/v1\/(?:inbound-emails|inbox\/messages)\/([^/]+)\/(?:plan|tasks|triage|attachments\/[^/]+)$/);
  if (direct) {
    await loadTriageableMessage(db, member, access, direct[1]);
  } else if (path === '/api/v1/reminders' && body?.source_message_id) {
    await loadAccessibleMessage(db, member, access, body.source_message_id);
  } else if (/^\/api\/v1\/tasks\/[^/]+\/files$/.test(path) && body?.email_attachment_id) {
    const { data, error } = await comms(db).from('attachments').select('message_id').eq('id', assertUuid(body.email_attachment_id, 'email_attachment_id')).maybeSingle();
    if (error) throw error;
    if (!data) throw notFound('Email attachment');
    await loadAccessibleMessage(db, member, access, data.message_id);
  } else if (/^\/api\/v1\/(?:inbound-emails|inbox)\/reply-drafts\/[^/]+$/.test(path)) {
    const { data, error } = await comms(db).from('reply_drafts').select('message_id').eq('id', assertUuid(path.split('/').at(-1), 'id')).maybeSingle();
    if (error) throw error;
    if (!data) throw notFound('Reply draft');
    await loadTriageableMessage(db, member, access, data.message_id);
  } else if (/^\/api\/v1\/(?:inbound-emails|inbox)\/triage\/mark-summarized$/.test(path)) {
    const ids = [...new Set(body?.triage_ids?.map(id => assertUuid(id, 'triage_id')))];
    if (!ids.length) throw notFound('Triage');
    const inboxes = await memberTriageInboxIds(db, member, access);
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const triage = await comms(db).from('triage').select('message_id').in('id', chunk);
      if (triage.error) throw triage.error;
      if (triage.data?.length !== chunk.length) throw notFound('Triage');
      const messages = [...new Set(triage.data.map(row => row.message_id))];
      const { data, error } = await comms(db).from('messages').select('thread_id').in('id', messages).in('inbox_id', inboxes);
      if (error) throw error;
      const allowed = await filterAssistantMail(db, access, data ?? [], m => m.thread_id);
      if (allowed.length !== messages.length) throw notFound('Triage');
    }
  }
}
