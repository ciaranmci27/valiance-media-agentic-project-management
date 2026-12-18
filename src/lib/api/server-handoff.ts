import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { AccessContext } from '@/lib/access-control';
import { requireAgentsEnabled } from './agents';
import { conflict, forbidden, notFound } from './errors';

export const handoffAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('invite'), technician: z.uuid() }).strict(),
  z.object({ action: z.literal('revoke'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('ready'), id: z.uuid() }).strict(),
]);

type Action = z.infer<typeof handoffAction> | { action: 'current' } | { action: 'view'; id: string };
export interface ServerHandoffView {
  state: 'none' | 'pending' | 'revoked' | 'expired' | 'ready';
  id?: string;
  technician?: string;
  expires_at?: string;
}

/** Only the owner can invite. The recipient's link is a locator, never an access grant. */
export async function serverHandoff(db: SupabaseClient, access: AccessContext, input: Action): Promise<ServerHandoffView> {
  requireAgentsEnabled(access);
  const recipient = input.action === 'view' || input.action === 'ready';
  if (access.status !== 'active' || access.principal_id || (recipient
    ? !['owner', 'admin', 'member'].includes(access.role)
    : access.role !== 'owner')) throw forbidden('This setup step is unavailable.');
  if ('id' in input && !z.uuid().safeParse(input.id).success) throw notFound('Invitation');
  const { data, error } = await db.rpc('ai_server_handoff', {
    p_actor: access.member_id, p_action: input.action,
    p_technician: input.action === 'invite' ? input.technician : null,
    p_id: 'id' in input ? input.id : null,
  });
  if (error) throw error;
  if (!data) throw notFound(input.action === 'invite' ? 'Active teammate' : 'Active invitation for this account');
  if (data.state === 'conflict') throw conflict('An invitation is already open. Refresh to review it.');
  return data;
}
