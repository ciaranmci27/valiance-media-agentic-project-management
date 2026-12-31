import { insertAuditRows } from './audit';
import { requireManagedConnection } from './assistant-connections';
import type { SupabaseClient } from '@supabase/supabase-js';
import { API_KEY_COLUMNS } from '@/lib/supabase/queries';
import type { ApiKey } from '@/lib/types';
import { callerHolds, type AgentCaller } from './agent-owners';
import { checkKeyGrant, type Granter } from './agent-setup';
import { generateApiKey, hashApiKey } from './crypto';
import { ApiError, forbidden, notFound } from './errors';
import { rotatedKeyExpiry } from './key-lifetime';
import { setupKeyFixed } from './key-manage';

/**
 * Rotating a key with overlap (POST /api/v1/api-keys/{id}/rotate, and the
 * session route for Settings and a person's own personal agent):
 *
 * - The successor gets the old key's member, scopes, permissions and name,
 *   and its secret is in that answer only. It keeps the old key's place in
 *   the lineage (created_by_key_id), so revoking the key that made the old
 *   one still revokes it, and records rotated_from.
 * - The old key keeps working for the overlap (default 24 hours, 0 to 168;
 *   an agent replacing its own key: default 1 hour, at most 1, so a leaked
 *   key the agent swaps out stops soon), then ends: refused as expired at once, revoked by
 *   pm.revoke_rotated_api_keys (hourly, and on every rotation). A key is
 *   replaced once; rotate the successor next time.
 * - The rules are minting's (checkKeyGrant): an Owner's key or session for
 *   an agent's key, your own key, or a person for their own personal
 *   agent's key; every scope still held by the key's member and grantable
 *   by the caller. A harness key with assistants.provision rotates personal
 *   agents' keys only.
 * - The successor's lifetime: the workspace's agent key lifetime for an
 *   agent's key. A person's lasts as long as the old key was made to last,
 *   held to the workspace's personal key lifetime for anyone but an Owner
 *   (rotatedKeyLifetimeDays), so a rotation never lifts the cap.
 */

export const ROTATION_OVERLAP_DEFAULT_HOURS = 24;
export const ROTATION_OVERLAP_MAX_HOURS = 168;
/** An agent replacing its own key: the old one works this long at most (and by default). */
export const SELF_ROTATION_OVERLAP_MAX_HOURS = 1;

export interface RotateActor {
  caller: AgentCaller;
  granter: Granter;
  /** The key making the request; null from a signed-in session. */
  apiKeyId: string | null;
  endpoint: string;
  via: 'rest' | 'mcp' | 'app';
}

export interface RotatedKey {
  key: ApiKey & { rotated_from: string };
  secret: string;
  /** The key it replaced, and when it stops working. */
  previous: { id: string; expires_at: string };
}

const missingFunction = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message ?? ''));

const migrationPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Keys rotate once the database update 20261124001300_personal_agents_secrets.sql is applied', {
  reason: 'migration_pending',
});

/** Revokes replaced keys whose overlap has ended; answers how many. Quiet on an older database. */
export async function revokeRotatedKeys(service: SupabaseClient): Promise<number> {
  const { data, error } = await service.rpc('revoke_rotated_api_keys');
  if (missingFunction(error)) return 0;
  if (error) throw error;
  return typeof data === 'number' ? data : 0;
}

interface ReplaceableKey { id: string; team_member_id: string; scopes: string[] | null; expires_at: string | null; created_at: string }

/**
 * The key a caller may put a new secret on, by rotation or in place
 * (key-replace.ts), or the refusal: whose key it is, minting's rules for the
 * same member and scopes, and the keys that never get one. settle: only ending
 * a replacement already made, so what the key may do is not looked at again.
 */
export async function requireReplaceableKey(
  service: SupabaseClient,
  actor: Pick<RotateActor, 'caller' | 'granter'>,
  keyId: string,
  options: { aiServerAgent?: boolean; settle?: boolean } = {},
): Promise<{ old: ReplaceableKey; selfAgent: boolean }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(keyId)) throw notFound('API key');
  const { data, error } = await service.from('api_keys').select('id, key_prefix, team_member_id, scopes, revoked_at, expires_at, permissions, created_at').eq('id', keyId).maybeSingle();
  if (error) throw error;
  const old = data as { id: string; key_prefix: string; team_member_id: string | null; scopes: string[] | null; revoked_at: string | null; expires_at: string | null; permissions: string; created_at: string } | null;
  // A connected app's key is never rotated (that would hand out a secret for it).
  if (!old || !old.team_member_id || old.permissions === 'connection') throw notFound('API key');
  // The AI server key is replaced, never rotated: a successor would quietly keep every key it collected.
  const { data: server, error: serverError } = await service.from('api_keys').select('ai_server').eq('id', keyId).maybeSingle();
  if (!serverError && (server as { ai_server?: boolean } | null)?.ai_server === true) {
    throw new ApiError(409, 'CONFLICT', 'The AI server key is not rotated. Make a new one in AI > Setup > AI server (Replace key).', { reason: 'ai_server_key_rotate' });
  }

  const { caller } = actor;
  const own = old.team_member_id === caller.memberId;
  const selfAgent = own && caller.access.role === 'agent';
  const { data: target, error: targetError } = await service.from('team_members').select('role, delegate_of').eq('id', old.team_member_id).maybeSingle();
  const delegate = (target as { delegate_of?: string | null } | null)?.delegate_of ?? null;
  if (targetError) throw targetError;
  if (delegate && options.aiServerAgent) await requireManagedConnection(service, old.team_member_id);
  // A harness key for personal agents rotates theirs (checkKeyGrant lets nobody else but the person).
  const harness = (caller.scopes !== null && callerHolds(caller, 'assistants.provision') && !!delegate) || options.aiServerAgent === true;
  if (!own && !callerHolds(caller, 'api_keys.manage_all')) {
    // Without api_keys.manage_all: a person's own personal agent (checked by
    // checkKeyGrant), or a harness key for personal agents.
    if (delegate !== caller.memberId && !harness) {
      throw forbidden('Rotating someone else\'s key needs api_keys.manage_all', { reason: 'missing_key_scope', needs: 'api_keys.manage_all' });
    }
  }
  if (old.revoked_at) throw new ApiError(409, 'CONFLICT', 'This key is revoked: make a new one instead', { reason: 'key_revoked' });
  // A replacement still waiting can be dropped after that: its first use would bring the key back.
  if (!options.settle && old.expires_at && new Date(old.expires_at).getTime() <= Date.now()) {
    throw new ApiError(409, 'CONFLICT', 'This key has expired: make a new one instead', { reason: 'key_expired' });
  }
  // A setup key's limit rests on its secret's prefix: a successor would lose it.
  const fixed = setupKeyFixed(old);
  if (fixed) throw fixed;
  // Never copy an obsolete label to an agent's successor or change it
  // implicitly. The existing key keeps its scope, lifetime and issuer.
  if (target?.role === 'agent' && old.permissions === 'full') {
    throw new ApiError(409, 'CONFLICT', 'This agent uses an older key. Ask an Owner to review its access and set up a scoped key before replacing it.', { reason: 'legacy_key' });
  }
  if (options.settle) return { old: { ...old, team_member_id: old.team_member_id }, selfAgent };
  // Minting's rules, for the same member and scopes.
  await checkKeyGrant(service, actor.granter, { memberId: old.team_member_id, scopes: old.scopes ?? [], harness });
  return { old: { ...old, team_member_id: old.team_member_id }, selfAgent };
}

export async function rotateApiKey(
  service: SupabaseClient,
  actor: RotateActor,
  keyId: string,
  input: { overlap_hours?: number },
  /** aiServerAgent: the AI server key rotating the key of an agent it serves, company or assistant (lib/api/ai-server.ts checked both). */
  options: { aiServerAgent?: boolean } = {},
): Promise<RotatedKey> {
  const { caller } = actor;
  const { old, selfAgent } = await requireReplaceableKey(service, actor, keyId, options);
  // An agent swapping its own key (often because it may have leaked) keeps
  // the old one an hour at most; a longer ask is held to that, never refused.
  const overlapHours = selfAgent
    ? Math.min(input.overlap_hours ?? SELF_ROTATION_OVERLAP_MAX_HOURS, SELF_ROTATION_OVERLAP_MAX_HOURS)
    : input.overlap_hours ?? ROTATION_OVERLAP_DEFAULT_HOURS;

  await revokeRotatedKeys(service);
  const secret = generateApiKey();
  const expiresAt = await rotatedKeyExpiry(service, { team_member_id: old.team_member_id, created_at: old.created_at, expires_at: old.expires_at }, actor.granter.access);
  // Preserve server lineage on renewal. Only company agents can be moved from a manual host.
  const { data: newId, error: rotateError } = await service.rpc(options.aiServerAgent ? 'rotate_api_key_with_lineage' : 'rotate_api_key', {
    p_key_id: keyId,
    p_key_prefix: secret.slice(0, 15),
    p_key_hash: await hashApiKey(secret),
    p_created_by: caller.memberId,
    p_expires_at: expiresAt,
    p_overlap_seconds: Math.round(overlapHours * 3600),
    ...(options.aiServerAgent ? { p_created_by_key_id: actor.apiKeyId } : {}),
  });
  if (missingFunction(rotateError)) throw migrationPending();
  if (rotateError) {
    // A paused key: a working successor would quietly undo the pause, so
    // pm.rotate_api_key refuses it under its row lock (20261127000600), with
    // no window between a check and the rotation.
    if (rotateError.code === '55000' && (rotateError.hint === 'key_paused' || /is paused/.test(rotateError.message ?? ''))) {
      throw new ApiError(409, 'CONFLICT', 'This key is paused: resume it before rotating it', { reason: 'key_paused' });
    }
    if (rotateError.code === '55000' || rotateError.code === '23505') {
      throw new ApiError(409, 'CONFLICT', 'This key was already replaced, or is revoked or expired: rotate its newest key', { reason: 'not_rotatable' });
    }
    if (rotateError.code === 'P0002') throw notFound('API key');
    throw rotateError;
  }

  const [{ data: made, error: madeError }, { data: before, error: beforeError }] = await Promise.all([
    service.from('api_keys').select(API_KEY_COLUMNS).eq('id', newId as string).single(),
    service.from('api_keys').select('id, expires_at').eq('id', keyId).single(),
  ]);
  if (madeError || beforeError) throw madeError ?? beforeError;
  // Only the listed columns leave: never the hash.
  const row = made as unknown as Record<string, unknown>;
  const key = { ...Object.fromEntries(API_KEY_COLUMNS.split(',').map((column) => column.trim()).map((column) => [column, row[column] ?? null])), rotated_from: keyId } as unknown as RotatedKey['key'];
  const previous = { id: keyId, expires_at: (before as { expires_at: string }).expires_at };

  const { error: auditError } = await insertAuditRows(service, {
    method: 'POST',
    endpoint: actor.endpoint,
    entity_type: 'api_key',
    entity_id: key.id,
    api_key_id: actor.apiKeyId,
    team_member_id: caller.memberId,
    request_body: { rotated_from: keyId, overlap_hours: overlapHours },
    // new_key, not key: the redactor keeps its name, prefix, scopes and expiry (a field named key is a secret).
    after_snapshot: { new_key: key, previous },
    status_code: 201,
    ...(actor.via !== 'rest' ? { via: actor.via } : {}),
  });
  if (auditError) console.error('[API] key rotation audit write failed', auditError);
  return { key, secret, previous };
}
