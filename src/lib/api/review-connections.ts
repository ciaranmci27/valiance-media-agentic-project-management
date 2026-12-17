import { chatProviderLabel } from '@/lib/chat/types';
import { comms } from '@/lib/communications/db';
import { managesInboxesForRead } from '@/lib/communications/inbox-service';
import { providerLabel } from '@/lib/identities';
import { callerHolds } from './agent-owners';
import type { QuestionsContext } from './questions';

export type ConnectionRef = 'address' | 'domain' | 'identity' | 'connection' | 'channel' | 'webhook' | 'delivery';

type Target = { name: string; parent?: string };

/** A display field can itself contain a pasted URL or a raw reference. Leave
 * the target unresolved if it cannot be identified safely. */
function label(value: string | null | undefined): string | undefined {
  const text = value?.trim();
  if (!text || /[\r\n]|:\/\/|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i.test(text)) return;
  return text;
}

/** One batch of route targets. The caller must match a nested record's
 * parent to the separately resolved route parent before showing its name. */
export async function connectionNames(ctx: QuestionsContext, kind: ConnectionRef, ids: string[]): Promise<Map<string, Target>> {
  const names = new Map<string, Target>();
  if (!ids.length) return names;
  const { access, db, memberId } = ctx;
  const scopes = ctx.channel === 'api' ? ctx.scopes ?? [] : null;
  const caller = { access, memberId, scopes };

  if (kind === 'address' || kind === 'domain') {
    // Same access and address precedence as Settings > Email's listYourAddresses.
    if (!managesInboxesForRead({ service: db, access, memberId, scopes: scopes ?? undefined })) return names;
    if (kind === 'address') {
      const { data } = await comms(db).from('endpoints').select('id, public_address, routing_address').in('id', ids);
      for (const row of data ?? []) {
        const name = label(row.public_address ?? row.routing_address);
        if (name) names.set(row.id, { name });
      }
    } else {
      const { data } = await comms(db).from('own_domains').select('id, domain').in('id', ids);
      for (const row of data ?? []) {
        const name = label(row.domain);
        if (name) names.set(row.id, { name });
      }
    }
  } else if (kind === 'identity') {
    if (!callerHolds(caller, 'team.manage')) return names;
    // member_id owns the linked account. created_by may be a different person.
    const { data } = await db.from('member_identities')
      .select('id, provider, handle, external_id, member:team_members!member_identities_member_id_fkey!inner(name)').in('id', ids);
    for (const row of data ?? []) {
      const member = label((row.member as unknown as { name: string } | null)?.name);
      const account = label(row.handle) ?? label(row.external_id);
      const provider = label(providerLabel(row.provider));
      if (member && account && provider) names.set(row.id, { name: `${member} · ${provider} · ${account}` });
    }
  } else if (kind === 'connection' || kind === 'channel') {
    if (access.role !== 'owner' || !callerHolds(caller, 'team.manage')) return names;
    if (kind === 'connection') {
      const { data } = await db.from('chat_connections').select('id, provider, display_name, kind').in('id', ids);
      for (const row of data ?? []) {
        const name = label(row.display_name);
        if (name && row.provider !== 'app') {
          const use = row.kind === 'company' ? 'Company' : 'Personal';
          names.set(row.id, { name: `${name} · ${chatProviderLabel(row.provider)} · ${use}` });
        }
      }
    } else {
      // channelId in the route is the mapping's UUID, not the provider's channel_id.
      const { data } = await db.from('chat_channel_routes').select('id, connection_id, channel_name, channel_id').in('id', ids);
      for (const row of data ?? []) {
        const name = label(row.channel_name) ?? label(row.channel_id);
        if (name) names.set(row.id, { name, parent: row.connection_id });
      }
    }
  } else if (kind === 'webhook' || kind === 'delivery') {
    if (!callerHolds(caller, 'webhooks.manage')) return names;
    // Never read the endpoint URL, signing secret, event payload or delivery response.
    if (kind === 'webhook') {
      const { data } = await db.from('webhook_endpoints').select('id, name').in('id', ids);
      for (const row of data ?? []) {
        const name = label(row.name);
        if (name) names.set(row.id, { name });
      }
    } else {
      const { data } = await db.from('webhook_deliveries')
        .select('id, endpoint_id, created_at, webhook_events!inner(event_type)').in('id', ids);
      for (const row of data ?? []) {
        const event = label((row.webhook_events as unknown as { event_type: string } | null)?.event_type);
        const at = Date.parse(row.created_at);
        if (!event || !Number.isFinite(at)) continue;
        const time = new Date(at).toISOString().slice(0, 19).replace('T', ' ');
        names.set(row.id, { name: `${event} · ${time} UTC`, parent: row.endpoint_id });
      }
    }
  }
  return names;
}
