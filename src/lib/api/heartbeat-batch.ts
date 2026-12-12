import type { SupabaseClient } from '@supabase/supabase-js';
import { appKeyReady, open, seal } from '@/lib/crypto/app-key';
import { accessAllows } from './access';
import { afterResponse } from './after-response';
import type { AiServerHeartbeatInput } from './ai-server';
import { hostAgentIds } from './host-keys';
import { checkLiveKey, permissionAlternatives } from './middleware';
import { passRequestGate } from './request-gate';
import { withRequestMemo } from './request-memo';
import { getActorClient } from './supabase-service';

type Beats = NonNullable<AiServerHeartbeatInput['agent_beats']>;
const permissions = [...permissionAlternatives('tasks.read'), ...permissionAlternatives('agent_activity.write')];

/** Issued only after the agent's regular heartbeat. The host must still hold
 * the AI server key that created this key, and serve this agent on every use. */
export function heartbeatReceipt(memberId: string, keyId: string, headers: Headers): string | null {
  const instance = headers.get('x-runtime-instance')?.trim();
  if (!instance || instance.length > 100 || headers.has('idempotency-key') || headers.has('x-act-for') || !appKeyReady()) return null;
  return seal('agent-beat', JSON.stringify({ keyId, until: Date.now() + 30 * 60_000 }), JSON.stringify([memberId, instance]));
}

function receiptKey(row: Beats[number], instance: string): string | null {
  try {
    const { keyId, until } = JSON.parse(open('agent-beat', row.receipt, JSON.stringify([row.member_id, instance])));
    return typeof keyId === 'string' && until > Date.now() ? keyId : null;
  } catch {
    return null;
  }
}

/** The host has already reported and passed instance arbitration. Only
 * individually authenticated, currently bound agents can ride its beat.
 * A missing acknowledgement tells that agent to resume individual reports. */
export async function acceptAgentBeats(service: SupabaseClient, host: string, instance: string, rows: Beats): Promise<string[]> {
  const requests = rows.flatMap((row) => {
    const keyId = receiptKey(row, instance);
    return keyId ? [{ row, keyId }] : [];
  });
  if (!requests.length) return [];
  const [bound, keys] = await Promise.all([
    hostAgentIds(service, host),
    service.from('api_keys').select('id, permissions, team_member_id, scopes, expires_at, disabled_at, paused_at')
      .in('id', requests.map((r) => r.keyId)).eq('created_by_key_id', host).is('revoked_at', null),
  ]);
  if (keys.error) return [];
  const accepted: string[] = [];
  const used: string[] = [];
  await withRequestMemo(async () => {
    // Bound fan-out just like individual runtime reports. Once verified, we
    // know these are AI-server keys and have the turn start with each beat,
    // so no previous-row, publisher or key ancestry read is needed.
    for (let i = 0; i < requests.length; i += 8) {
      await Promise.allSettled(requests.slice(i, i + 8).map(async ({ row, keyId }) => {
        const member = row.member_id;
        const key = keys.data?.find((k) => k.id === keyId && k.team_member_id === member);
        if (!key || !bound.includes(member) || key.permissions === 'read_only' || key.scopes?.includes('agents.host')) return;
        const access = await checkLiveKey(service, key);
        if (access.role !== 'agent' || !permissions.some((p) => key.scopes?.includes(p) && accessAllows(access, p, 'api'))) return;
        if (!(await passRequestGate(service, keyId, member)).allowed) return;
        // Preserve the same actor and principal as a direct heartbeat.
        const actor = getActorClient(member, 'api', keyId, access.principal_id ?? null);
        const { error } = await actor.from('agent_health').upsert({
          member_id: member, container: null, container_running: true, turn_running: row.working,
          turn_started_at: row.working ? row.turn_started_at : null, reported_at: new Date().toISOString(),
          status_note: row.status_note, expected_interval_seconds: row.expected_interval_seconds,
        }, { onConflict: 'member_id' });
        if (!error) {
          accepted.push(member);
          used.push(keyId);
        }
      }));
    }
  });
  if (used.length) afterResponse('heartbeat key usage', async () => {
    await service.from('api_keys').update({ last_used_at: new Date().toISOString() }).in('id', used);
  });
  return accepted;
}
