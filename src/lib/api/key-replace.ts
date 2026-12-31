import type { SupabaseClient } from '@supabase/supabase-js';
import type { KeyReplacement } from '@/lib/key-replacement';
import { insertAuditRows } from './audit';
import { afterResponse } from './after-response';
import { generateApiKey, hashApiKey } from './crypto';
import { ApiError, notFound } from './errors';
import { rotatedKeyExpiry } from './key-lifetime';
import { requireReplaceableKey, type RotateActor } from './key-rotate';

/**
 * Replacing a key without breaking what uses it (POST /api-keys/{id}/replace,
 * pm.api_key_secrets):
 *
 * - The key stays the same key: its id, name, access, pause and what it made.
 *   Only its secret changes, and the new one is in that answer only.
 * - The secret in use keeps working until the new one is first used, however
 *   long that takes (never past the key's own expiry). Then it is old: it
 *   still works until nothing used it for 8 days, at most 30 days.
 * - It leaked: stop_old_now ends the old one at once, and so does finishing
 *   with keep new. Keep old drops the new one before it is used.
 * - The rules are a rotation's (requireReplaceableKey). A key never replaces
 *   itself this way, and an agent never its own: a leaked one could make
 *   itself a second secret. rotate_api_key does that, with an hour's overlap.
 */

export interface ReplacedKey {
  /** The new secret, only here. */
  secret: string;
  prefix: string;
  /** When the new secret ends; null: it does not. */
  expires_at: string | null;
  /** Whether the old secret stopped at once, instead of when the new one is in use. */
  old_stopped: boolean;
}

type Row = { key_id: string; waiting_prefix: string | null; waiting_since: string | null; old_prefix: string | null; old_last_used_at: string | null; old_ends_at: string | null };

const missingFunction = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message ?? ''));

const migrationPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Keys are replaced once the database update 20261231204031_safe_key_replace.sql is applied', { reason: 'migration_pending' });

/** Which of these keys are being replaced, and how far. Empty on an older database. */
export async function keyReplacements(service: SupabaseClient, keyIds: string[]): Promise<Map<string, KeyReplacement>> {
  if (keyIds.length === 0) return new Map();
  const { data, error } = await service.rpc('api_key_replacements', { p_key_ids: keyIds });
  if (missingFunction(error)) return new Map();
  if (error) throw error;
  return new Map(((data ?? []) as Row[]).map((row) => [row.key_id, {
    waiting: row.waiting_prefix && row.waiting_since ? { prefix: row.waiting_prefix, since: row.waiting_since } : null,
    old: row.old_prefix && row.old_ends_at ? { prefix: row.old_prefix, last_used_at: row.old_last_used_at, ends_at: row.old_ends_at } : null,
  }]));
}

function requireOther(actor: RotateActor, keyId: string, selfAgent: boolean): void {
  if (actor.apiKeyId !== keyId && !selfAgent) return;
  throw new ApiError(409, 'CONFLICT', 'A key is not replaced with itself: rotate it instead (POST /api/v1/api-keys/{id}/rotate)', { reason: 'own_key' });
}

async function audit(service: SupabaseClient, actor: RotateActor, keyId: string, body: Record<string, unknown>, after: Record<string, unknown>, status: number): Promise<void> {
  const { error } = await insertAuditRows(service, {
    method: 'POST',
    endpoint: actor.endpoint,
    entity_type: 'api_key',
    entity_id: keyId,
    api_key_id: actor.apiKeyId,
    team_member_id: actor.caller.memberId,
    request_body: body,
    after_snapshot: after,
    status_code: status,
    ...(actor.via !== 'rest' ? { via: actor.via } : {}),
  });
  if (error) console.error('[API] key replace audit write failed', error);
}

export async function replaceApiKey(service: SupabaseClient, actor: RotateActor, keyId: string, input: { stop_old_now?: boolean }): Promise<ReplacedKey> {
  const { old, selfAgent } = await requireReplaceableKey(service, actor, keyId);
  requireOther(actor, keyId, selfAgent);
  // The AI server renews the keys it collected by itself, and nobody holds their secret.
  const { data: made, error: madeError } = await service.from('api_keys').select('created_by_key_id').eq('id', keyId).single();
  if (madeError) throw madeError;
  const issuer = (made as { created_by_key_id: string | null }).created_by_key_id;
  if (issuer) {
    const { data: server, error } = await service.from('api_keys').select('ai_server').eq('id', issuer).maybeSingle();
    if (error) throw error;
    if ((server as { ai_server?: boolean } | null)?.ai_server) {
      throw new ApiError(409, 'CONFLICT', 'The AI server keeps this key and renews it by itself', { reason: 'ai_server_renews' });
    }
  }

  const secret = generateApiKey();
  const prefix = secret.slice(0, 15);
  const expiresAt = await rotatedKeyExpiry(service, old, actor.granter.access);
  const stop = input.stop_old_now === true;
  const { error } = await service.rpc('start_api_key_replace', {
    p_key_id: keyId, p_secret_prefix: prefix, p_secret_hash: await hashApiKey(secret), p_created_by: actor.caller.memberId, p_expires_at: expiresAt, p_stop_old_now: stop,
  });
  if (missingFunction(error)) throw migrationPending();
  if (error) {
    if (error.code === '55000' && (error.hint === 'key_paused' || /is paused/.test(error.message ?? ''))) throw new ApiError(409, 'CONFLICT', 'This key is paused: resume it before replacing it', { reason: 'key_paused' });
    if (error.code === '55000') throw new ApiError(409, 'CONFLICT', 'This key ended or was rotated already: use its newest key, or make a new one', { reason: 'not_replaceable' });
    if (error.code === 'P0002') throw notFound('API key');
    throw error;
  }
  await audit(service, actor, keyId, { stop_old_now: stop }, { new_key: { key_prefix: prefix, expires_at: expiresAt }, old_stopped: stop }, 201);
  return { secret, prefix, expires_at: expiresAt, old_stopped: stop };
}

/** Settles a replacement: keep new stops the old secret now, keep old drops the new one before it is used. */
export async function finishKeyReplace(service: SupabaseClient, actor: RotateActor, keyId: string, input: { keep: 'new' | 'old' }): Promise<{ id: string; kept: 'new' | 'old' }> {
  const { selfAgent } = await requireReplaceableKey(service, actor, keyId, { settle: true });
  requireOther(actor, keyId, selfAgent);
  const { data, error } = await service.rpc('finish_api_key_replace', { p_key_id: keyId, p_keep: input.keep });
  if (missingFunction(error)) throw migrationPending();
  if (error) throw error;
  if (data !== true) {
    throw new ApiError(409, 'CONFLICT', input.keep === 'new' ? 'No old secret of this key works any more' : 'The new secret is in use already: replace the key again instead', { reason: 'nothing_to_finish' });
  }
  await audit(service, actor, keyId, { keep: input.keep }, { kept: input.keep }, 200);
  return { id: keyId, kept: input.keep };
}

/** A secret that is no live key's own: whose key it is, and when that secret ends. Null when nobody knows it. */
export async function resolveKeySecret(service: SupabaseClient, keyHash: string): Promise<{ keyId: string; endsAt: string | null } | null> {
  const { data, error } = await service.rpc('resolve_api_key_secret', { p_secret_hash: keyHash });
  if (missingFunction(error)) return null;
  if (error) throw error;
  const row = ((data ?? []) as { key_id: string; ends_at: string | null }[])[0];
  return row ? { keyId: row.key_id, endsAt: row.ends_at } : null;
}

const NOTE_EVERY_MS = 60_000;
const NOTED_MAX = 2_000;
const noted = new Map<string, number>();

/**
 * A request came with a secret that no longer works. If it was an agent's and
 * nothing else of that agent's gets in, its people hear once
 * (pm.note_refused_api_key). After the response, and at most once a minute
 * per secret on each server.
 */
export function noteRefusedKey(service: SupabaseClient, keyHash: string, now = Date.now()): void {
  if (now - (noted.get(keyHash) ?? -Infinity) < NOTE_EVERY_MS) return;
  noted.delete(keyHash);
  noted.set(keyHash, now);
  if (noted.size > NOTED_MAX) noted.delete(noted.keys().next().value!);
  afterResponse('refused key notice', async () => {
    const { error } = await service.rpc('note_refused_api_key', { p_secret_hash: keyHash });
    if (error && !missingFunction(error)) throw error;
  });
}
