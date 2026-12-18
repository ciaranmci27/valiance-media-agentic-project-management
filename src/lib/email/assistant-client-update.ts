import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';
import { checkAssistantDelivery } from '@/lib/api/assistant-delivery';
import { ApiError, conflict } from '@/lib/api/errors';
import { getBrand } from '@/lib/brand/server';
import { ASSISTANT_UPDATE_SUBJECT, type assistantClientUpdate } from '@/lib/schemas/assistant-delivery';
import { sendTransactional } from './send-mail';
import { clientEmailLayout } from './templates/client/layout';
import { escapeHtml, paragraph, withEmailBrand } from './templates/shared';

// The general summary template reads account balances and includes a portal
// token. This version sends just the reviewed text in the usual client layout.
export async function sendAssistantClientUpdate(db: SupabaseClient, projectId: string, agentId: string, writeId: string,
  input: z.infer<typeof assistantClientUpdate>) {
  const html = withEmailBrand(await getBrand(), () => clientEmailLayout({
    body: paragraph(escapeHtml(input.summary).replace(/\r?\n/g, '<br>')),
  }));
  await checkAssistantDelivery(db, `/api/v1/projects/${projectId}/client-notifications`, input);
  // Reserve this approval before SMTP. The general pending queue can be
  // sent separately, so keep an unconfirmed attempt out of it and out of sent.
  const { error } = await db.from('client_communications').insert({
    id: writeId, project_id: projectId, contact_id: input.contact_id, triggered_by: agentId,
    notification_type: input.type, subject: ASSISTANT_UPDATE_SUBJECT, status: 'failed',
    recipients: { to: [input.recipient], cc: [], bcc: [] }, rendered_html: html, rendered_text: input.summary,
  });
  if (error?.code === '23505') throw conflict('This email was already attempted. Check client history before sending again.');
  if (error) throw error;
  const result = await sendTransactional({ to: input.recipient, subject: ASSISTANT_UPDATE_SUBJECT, html, text: input.summary });
  if (!result.success) throw new ApiError(400, 'SEND_FAILED', 'The mail service did not confirm delivery.');
  const { data, error: recordError } = await db.from('client_communications')
    .update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', writeId).eq('project_id', projectId)
    .eq('status', 'failed').select('id').maybeSingle();
  if (recordError || !data) throw conflict('The mail service accepted the email but history was not updated. Do not resend.');
}
