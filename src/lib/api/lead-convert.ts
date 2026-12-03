import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllows } from '@/lib/api/access';
import { conflict, forbidden, notFound } from '@/lib/api/errors';
import { convertLead } from '@/lib/supabase/queries';
import type { Lead } from '@/lib/types';

/**
 * Converting a lead into a project: the one service behind
 * POST /api/v1/leads/{id}/convert (and the MCP tool) and the app's
 * POST /api/workspace/leads/{id}/convert.
 *
 * pm.convert_lead runs as its caller, and members hold no INSERT on
 * pm.projects (project writes go through server routes), so it is called
 * here with a server client (`db`, named as the actor). The rights are
 * checked by the caller (leads.manage) and, for the app, the lead's reach
 * below; over the API the middleware checks that reach.
 */

export interface ConvertLeadInput {
  project_name: string;
  project_color: string;
  project_description: string;
}

/** Who converts from the app: the same reach the leads list gives them. */
export interface LeadConvertViewer {
  access: AccessContext;
  memberId: string;
}

export type LeadConvertResult = Awaited<ReturnType<typeof convertLead>> & { before: Lead };

export async function convertLeadById(
  db: SupabaseClient,
  leadId: string,
  input: ConvertLeadInput,
  createdBy: string | null,
  viewer?: LeadConvertViewer,
): Promise<LeadConvertResult> {
  const { data: leadData, error: leadError } = await db
    .from('leads')
    .select('*, lead_members(member_id)')
    .eq('id', leadId)
    .is('deleted_at', null)
    .maybeSingle();
  if (leadError) throw leadError;

  const memberIds: string[] = (leadData?.lead_members || []).map((row: { member_id: string }) => row.member_id);
  if (viewer && !accessAllows(viewer.access, 'leads.read_all', 'app')) {
    // A lead they cannot open is no lead of theirs, there or not.
    const assigned = !!leadData && (leadData.assigned_to === viewer.memberId || memberIds.includes(viewer.memberId));
    if (!accessAllows(viewer.access, 'leads.read', 'app') || !assigned) throw forbidden('You cannot open this lead', { reason: 'lead_scope' });
  }
  if (!leadData) throw notFound('Lead');
  if (leadData.status === 'won') throw conflict('Lead has already been converted');

  const lead = { ...leadData, member_ids: memberIds, lead_members: undefined } as Lead;
  try {
    const result = await convertLead(db, lead, input.project_name, input.project_color, input.project_description, createdBy);
    return { ...result, before: lead };
  } catch (err) {
    const error = err as { code?: string; message?: string } | null;
    // The convert_lead RPC raises LC409 when it loses a conversion race to a
    // concurrent request; surface that as a conflict, not a server error
    if (error?.code === 'LC409' || /already been converted/i.test(error?.message || '')) {
      throw conflict('Lead has already been converted');
    }
    if (error?.code === 'P0002') throw notFound('Lead');
    throw err;
  }
}
