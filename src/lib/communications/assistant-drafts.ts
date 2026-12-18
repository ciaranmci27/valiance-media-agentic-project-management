import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { filterAssistantMail } from './assistant-mail';
import { comms } from './db';
import { extractNewText } from './email/quoted';

export function draftOnly(actions?: string[]): boolean {
  return !!actions?.includes('inbox.drafts') && !actions.includes('inbox.read');
}

interface Request {
  id: string; message_id: string; thread_id: string; instructions: string; status: string;
  message: { thread_id: string; subject: string | null; new_text?: string | null };
}

// Join on the message FK so a request cannot grant the rest of its thread.
// Only the detail read needs the message's own words. Never fall back to
// the whole text, which can include prior replies.
async function* requests(
  db: SupabaseClient, access: AccessContext, inboxIds: string[], messageId?: string,
) {
  if (!inboxIds.length || !access.principal_id) return;
  for (let from = 0;;) {
    const fields = messageId ? 'thread_id, subject, new_text' : 'thread_id, subject';
    let query = comms(db).from('reply_drafts')
      .select(`id, message_id, thread_id, instructions, status, message:messages!inner(${fields})`, { count: 'exact' })
      .in('message.inbox_id', inboxIds).neq('message.status', 'receiving').eq('status', 'requested').eq('requested_by', access.principal_id);
    if (messageId) query = query.eq('message_id', messageId);
    const { data, count, error } = await query.order('created_at').order('id').range(from, from + 49);
    if (error) throw error;
    if (!data?.length) break;
    const matching = (data as unknown as Request[]).filter(row =>
      row.status === 'requested' && row.message?.thread_id === row.thread_id && (!messageId || row.message_id === messageId));
    const visible = await filterAssistantMail(db, access, matching, row => row.thread_id);
    yield visible;
    from += data.length;
    if (messageId || (count != null && from >= count)) break;
  }
}

export async function requestedReplyCount(db: SupabaseClient, access: AccessContext, inboxIds: string[]) {
  let total = 0;
  for await (const page of requests(db, access, inboxIds)) total += page.length;
  return total;
}

export async function requestedReplies(
  db: SupabaseClient, access: AccessContext, inboxIds: string[], { messageId }: { messageId?: string } = {},
) {
  const result: { id: string; message_id: string; instructions: string; status: string; subject: string; new_text?: string }[] = [];
  for await (const page of requests(db, access, inboxIds, messageId)) {
    for (const row of page) {
      result.push({
        id: row.id, message_id: row.message_id, instructions: row.instructions, status: row.status,
        subject: row.message.subject ?? '',
        ...(messageId ? { new_text: extractNewText(row.message.new_text, false) } : {}),
      });
      if (result.length >= 50 || messageId) return result;
    }
  }
  return result;
}
