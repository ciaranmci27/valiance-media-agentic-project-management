import type { SupabaseClient } from '@supabase/supabase-js';
import { accessAllowsEntity } from '@/lib/api/access';
import { deliverTeamNotice, type TeamNotice } from '@/lib/api/team-notice';

export interface AnnouncedFile {
  entity_type: 'project' | 'lead' | 'contact';
  entity_id: string;
  uploaded_by: string;
}

/** The notice for a file on a project, lead or contact: every word from the record, as the app's own (/api/workspace/announce). */
export function entityFileNotice(file: Pick<AnnouncedFile, 'entity_type' | 'entity_id'>, actor: string): TeamNotice {
  return {
    title: `File attached to ${file.entity_type}`,
    message: `${actor} uploaded a file.`,
    link: file.entity_type === 'project' ? `/projects/${file.entity_id}` : file.entity_type === 'lead' ? `/leads/${file.entity_id}` : `/contacts/${file.entity_id}`,
    entity_type: file.entity_type,
    entity_id: file.entity_id,
    category: 'entity_files',
  };
}

/**
 * Tells the team about a file just added (POST /api/v1/entity-files with
 * notify: true, and the app's announce): every active member who can open
 * the project, lead or contact, never the uploader, as their preferences
 * allow. Answers how many were told in the bell.
 */
export async function announceEntityFile(service: SupabaseClient, file: AnnouncedFile): Promise<{ notified: number; emailed: number }> {
  const [{ data: author }, { data: team, error: teamError }] = await Promise.all([
    service.from('team_members').select('name').eq('id', file.uploaded_by).maybeSingle(),
    service.from('team_members').select('id').eq('status', 'active'),
  ]);
  if (teamError) throw teamError;
  const actor = (author as { name?: string } | null)?.name || 'Someone';
  const delivered = await deliverTeamNotice(service, {
    recipientIds: ((team ?? []) as { id: string }[]).map((member) => member.id),
    callerId: file.uploaded_by,
    notice: entityFileNotice(file, actor),
    canSee: (access, memberId) => accessAllowsEntity(service, access, memberId, file.entity_type, file.entity_id, 'app'),
  });
  if (delivered.error) throw new Error(delivered.error);
  return { notified: delivered.notified, emailed: delivered.emailed };
}
