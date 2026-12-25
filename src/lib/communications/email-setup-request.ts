import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { resolveMemberAccess } from '@/lib/api/access';
import { upsertNotification } from '@/lib/api/notifications';
import { ASSISTANT_SETUP_PATH } from '@/lib/setup/gate';
import { readAll } from '@/lib/api/read-all';
import { configuredRelay } from './email/relay';
import { holdsEmailSetup, InboxError, type InboxContext } from './inbox-service';

export const setupRequestSchema = z.object({ source: z.enum(['assistant', 'inbox']) }).strict();
type Source = z.infer<typeof setupRequestSchema>['source'];
export type EmailSetupState = { state: 'available' | 'pending' | 'configured' | 'unavailable' };

// These categories have no external delivery preference. Opening or dismissing
// the owner's notice does not resolve the request. Only a saved domain does.
const categories = { assistant: 'email_setup_assistant_v1', inbox: 'email_setup_inbox_v1' };
const receiving = '/settings/email/receiving';
const entity = (id: string) => 'email-setup-' + id;
type Notice = { id: string; actor_id: string; user_id: string; entity_id: string; category: string };

function personal(person: AccessContext) {
  return person.role !== 'agent' && person.role !== 'guest' && !person.principal_id
    && isModuleEnabled(person, 'inbox') && hasPermission(person, 'inbound_email.personal');
}

async function workspace(db: SupabaseClient) {
  const { data, error } = await db.from('business_settings').select('inbound_email_domain, assistants_enabled').limit(1).maybeSingle();
  if (error) throw error;
  if (!data) throw new InboxError(404, 'Workspace settings not found');
  return { configured: !!configuredRelay(data.inbound_email_domain), assistants: data.assistants_enabled === true };
}

function pending(db: SupabaseClient, personId?: string) {
  return readAll<Notice>((from, to) => {
    let query = db.from('team_member_notifications').select('id, actor_id, user_id, entity_id, category')
      .eq('entity_type', 'member').in('category', Object.values(categories)).eq('link', receiving);
    if (personId) query = query.eq('actor_id', personId).eq('entity_id', entity(personId));
    return query.order('created_at').order('id').range(from, to);
  });
}

export async function emailSetupRequest(ctx: InboxContext, source: Source, submit = false): Promise<EmailSetupState> {
  const { memberId, access, service } = ctx;
  const denied = () => new InboxError(403, 'Email setup requests are unavailable.');
  if (ctx.scopes || memberId !== access.member_id || !personal(access) || holdsEmailSetup(ctx)) throw denied();
  const settings = await workspace(service);
  if (source === 'assistant' && (!settings.assistants || !isModuleEnabled(access, 'agents'))) throw denied();
  if (settings.configured) return { state: 'configured' };

  const [owners, notices] = await Promise.all([
    service.from('team_members').select('id').eq('role', 'owner').eq('status', 'active'),
    pending(service, memberId),
  ]);
  if (owners.error) throw owners.error;
  if (!owners.data.length) return { state: 'unavailable' };
  const missing = owners.data.filter(owner => !notices.some(row => row.user_id === owner.id));
  if (!missing.length) return { state: 'pending' };
  if (!submit) return { state: 'available' };

  for (const owner of missing) {
    try {
      await upsertNotification(service, {
        userId: owner.id, actorId: memberId, title: 'Email setup requested',
        message: 'Set up receiving so a teammate can connect a personal inbox.',
        link: receiving, entityType: 'member', entityId: entity(memberId), category: notices[0]?.category ?? categories[source],
      });
    } catch (error) {
      // A simultaneous request can win the unique unread-notification insert.
      if ((error as { code?: string }).code !== '23505' || !(await pending(service, memberId)).some(row => row.user_id === owner.id)) throw error;
    }
  }
  // Also handle a relay saved between the first read and the last notice.
  if ((await workspace(service)).configured) {
    await finishEmailSetupRequests(service, memberId);
    return { state: 'configured' };
  }
  return { state: 'pending' };
}

export async function finishEmailSetupRequests(db: SupabaseClient, personId?: string) {
  const requests = new Map<string, Notice[]>();
  for (const row of await pending(db, personId)) {
    if (!row.actor_id || row.entity_id !== entity(row.actor_id)) continue;
    const list = requests.get(row.actor_id) ?? [];
    list.push(row);
    requests.set(row.actor_id, list);
  }
  if (!requests.size) return;
  const settings = await workspace(db);
  if (!settings.configured) return;
  const notify = async ([id, rows]: [string, Notice[]]) => {
    const person = await resolveMemberAccess(db, id);
    if (!person) throw new Error('Could not check access to email setup');
    if (personal(person)) {
      const assistant = rows[0].category === categories.assistant && settings.assistants && isModuleEnabled(person, 'agents');
      await upsertNotification(db, {
        userId: id, title: 'Continue your inbox setup',
        message: 'The workspace receiving domain is saved. Set up forwarding and send a test email to check that it arrives.',
        link: assistant ? ASSISTANT_SETUP_PATH : '/settings/email/inbox',
        entityType: 'member', entityId: entity(id), category: 'email_setup_ready_v1',
      });
    }
    const { error } = await db.from('team_member_notifications')
      .update({ is_read: true, done_at: new Date().toISOString(), category: 'email_setup_closed_v1' })
      .eq('actor_id', id).eq('entity_id', entity(id)).in('category', Object.values(categories)).in('id', rows.map(row => row.id));
    if (error) throw error;
  };
  const recipients = [...requests];
  let failed = false;
  for (let i = 0; i < recipients.length; i += 4) {
    const results = await Promise.allSettled(recipients.slice(i, i + 4).map(notify));
    if (results.some(result => result.status === 'rejected')) failed = true;
  }
  if (failed) throw new Error('Some email setup notifications are still pending');
}
