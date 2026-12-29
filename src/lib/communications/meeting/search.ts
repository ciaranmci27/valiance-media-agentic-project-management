import type { SupabaseClient } from '@supabase/supabase-js';
import { pmStorage } from '@/lib/supabase/storage';
import { comms } from '../db';
import { INBOUND_EMAIL_BUCKET } from '../email/storage-limits';
import { isMissingColumn } from '../inbox-visibility';

/** How many a night: a workspace with years of meetings is caught up over a few. */
export const MEETING_SEARCH_BATCH = 100;

/**
 * Meetings recorded before their words were searchable (and one whose words
 * could not be kept as it arrived): reads the stored transcript or notes and
 * keeps its words, newest first. Nightly, beside retention, so an upgrade
 * needs nobody to run anything. One that cannot be read is tried again the
 * next night and never stops the others.
 */
export async function catchUpMeetingSearch(service: SupabaseClient, limit = MEETING_SEARCH_BATCH): Promise<{ done: number; failed: number }> {
  const { data, error } = await comms(service).from('attachments')
    .select('id, storage_path, message:messages!inner(channel, received_at)')
    .eq('message.channel', 'meeting').is('search_text', null).not('uploaded_at', 'is', null).not('storage_path', 'is', null)
    .order('created_at', { ascending: false }).limit(limit);
  if (error) {
    // Before 20261228204500_inbox_assistant.sql there is nowhere to keep them.
    if (isMissingColumn(error)) return { done: 0, failed: 0 };
    throw error;
  }
  const waiting = (data ?? []) as unknown as { id: string; storage_path: string }[];
  const result = { done: 0, failed: 0 };
  const next = async (): Promise<void> => {
    for (let file = waiting.shift(); file; file = waiting.shift()) {
      try {
        const stored = await pmStorage(service).from(INBOUND_EMAIL_BUCKET).download(file.storage_path);
        if (stored.error) throw stored.error;
        const { error: kept } = await comms(service).rpc('attachment_searchable', { p_attachment_id: file.id, p_text: await stored.data.text() });
        if (kept) throw kept;
        result.done++;
      } catch (reason) {
        result.failed++;
        console.error(`[meeting] ${file.id} is still not searchable:`, (reason as Error)?.message ?? reason);
      }
    }
  };
  await Promise.all(Array.from({ length: 5 }, next));
  return result;
}
