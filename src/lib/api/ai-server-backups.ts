import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { backupState, type AiServerBackup } from '@/lib/ai-server';
import { BUCKETS } from '@/lib/supabase/schema';
import { pmStorage } from '@/lib/supabase/storage';
import { afterResponse } from './after-response';
import { missingRuntimeSchema, requireAcceptedRuntime, requireAiServerKey, type AiServerCaller } from './ai-server';
import { requireAgentsEnabled } from './agents';
import { logAudit } from './audit';
import { ApiError, notFound } from './errors';

/**
 * The AI server's encrypted backups (20261206900000_ai_server_backups_and_watch.sql;
 * the contract is docs/agents/runtime.md, Backups).
 *
 * The runtime packs and encrypts its state with BACKUP_PASSPHRASE, which
 * the app never sees, then: POST /api/v1/ai-server/backups (a signed upload
 * link), PUT the file to it, POST /api/v1/ai-server/backups/{id}/complete.
 * The bytes go straight to the private bucket pm-ai-server-backups (no
 * storage policies: server only), so no request body here carries them.
 * Backups belong to the workspace, not to a key: replacing the AI server
 * key keeps them. The app keeps the newest of each of the 7 latest days and
 * the 4 latest weeks (keepSet) and deletes the rest.
 *
 * No MCP tool: these are runtime-contract routes that move an encrypted
 * binary for the runtime alone, on a key that never acts as a person (like
 * the heartbeat and key collect). People and agents see the backup state
 * through GET /api/v1/ai-server/status (MCP get_ai_server_status).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 50 MB a backup: the bucket's limit, which matches Supabase's free-plan upload cap. */
export const BACKUP_MAX_BYTES = 52_428_800;
/** Upload links at once: a runtime makes one a day. */
export const BACKUP_OPEN_UPLOADS_MAX = 3;
/** An upload not completed in this long is stuck: it no longer counts and is deleted. */
export const BACKUP_STUCK_HOURS = 6;
/** How long the upload link lasts (Supabase's signed upload links last 2 hours). */
const UPLOAD_LINK_SECONDS = 2 * 60 * 60;
/** How long a download link lasts. */
export const BACKUP_DOWNLOAD_SECONDS = 5 * 60;
export const BACKUP_KEEP_DAILY = 7;
export const BACKUP_KEEP_WEEKLY = 4;

const BUCKET = BUCKETS.aiServerBackups;
const COLUMNS = 'id, api_key_id, instance_id, path, size_bytes, format, runtime_version, status, created_at, completed_at';

const backupsPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'AI server backups work once the database update 20261206900000_ai_server_backups_and_watch.sql is applied', {
  reason: 'migration_pending', migration: '20261206900000_ai_server_backups_and_watch.sql',
});

function fail(error: { code?: string; message?: string } | null | undefined): never {
  if (missingRuntimeSchema(error)) throw backupsPending();
  throw error;
}

export interface AiServerBackupRow {
  id: string;
  created_at: string;
  completed_at: string | null;
  size_bytes: number;
  format: number;
  runtime_version: string | null;
  status: 'uploading' | 'ready';
}

const present = (row: Row): AiServerBackupRow => ({
  id: row.id,
  created_at: row.created_at,
  completed_at: row.completed_at ?? null,
  size_bytes: Number(row.size_bytes),
  format: Number(row.format ?? 1),
  runtime_version: row.runtime_version ?? null,
  status: row.status === 'ready' ? 'ready' : 'uploading',
});

/** Only the accepted runtime writes a backup: the call must name itself (X-Runtime-Instance). */
async function requireWriter(service: SupabaseClient, caller: AiServerCaller, instanceId: string | null): Promise<string> {
  requireAgentsEnabled(caller.access);
  await requireAiServerKey(service, caller.apiKeyId);
  const instance = instanceId?.trim() ?? '';
  if (!instance) {
    throw new ApiError(409, 'CONFLICT', 'Send X-Runtime-Instance: only the runtime running on this key uploads a backup', { reason: 'instance_required' });
  }
  await requireAcceptedRuntime(service, caller.apiKeyId, instance);
  return instance;
}

// ── Starting and completing an upload ────────────────────────────────────

export const startBackupSchema = z.object({
  /** The encrypted file's exact size in bytes. */
  size_bytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  /** The file format (1: PMRB1). */
  format: z.number().int().min(1).max(100).optional(),
  runtime_version: z.string().trim().max(50).optional(),
}).strict();
export type StartBackupInput = z.infer<typeof startBackupSchema>;

export interface BackupUploadLink {
  backup_id: string;
  upload_url: string;
  token: string;
  expires_at: string;
  max_bytes: number;
}

/**
 * POST /api/v1/ai-server/backups: a two-hour link to upload one encrypted
 * backup of size_bytes to. 413 backup_too_large over 50 MB, 429
 * too_many_uploads with 3 links not yet completed, 409 instance_required
 * without X-Runtime-Instance, 409 runtime_already_connected from another runtime.
 */
export async function startBackup(service: SupabaseClient, caller: AiServerCaller, instanceId: string | null, input: StartBackupInput): Promise<BackupUploadLink> {
  const instance = await requireWriter(service, caller, instanceId);
  if (input.size_bytes > BACKUP_MAX_BYTES) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Backup is ${Math.ceil(input.size_bytes / (1024 * 1024))} MB, over the ${BACKUP_MAX_BYTES / (1024 * 1024)} MB limit`, {
      reason: 'backup_too_large', max_bytes: BACKUP_MAX_BYTES,
    });
  }
  const now = new Date();
  const { count, error: countError } = await service.from('ai_server_backups').select('id', { count: 'exact', head: true })
    .eq('status', 'uploading').gt('created_at', new Date(now.getTime() - BACKUP_STUCK_HOURS * 3600_000).toISOString());
  if (countError) fail(countError);
  if ((count ?? 0) >= BACKUP_OPEN_UPLOADS_MAX) {
    throw new ApiError(429, 'RATE_LIMITED', `${BACKUP_OPEN_UPLOADS_MAX} backups are still uploading. Complete them, or try again in a few hours.`, {
      reason: 'too_many_uploads', max: BACKUP_OPEN_UPLOADS_MAX,
    });
  }
  const id = randomUUID();
  const path = `${id}.pmrb`;
  const { error } = await service.from('ai_server_backups').insert({
    id, api_key_id: caller.apiKeyId, instance_id: instance, path, size_bytes: input.size_bytes, format: input.format ?? 1,
    runtime_version: input.runtime_version ?? null, status: 'uploading',
  });
  if (error) fail(error);
  const { data, error: linkError } = await pmStorage(service).from(BUCKET).createSignedUploadUrl(path);
  if (linkError || !data) {
    await service.from('ai_server_backups').delete().eq('id', id);
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not create an upload link');
  }
  return { backup_id: id, upload_url: data.signedUrl, token: data.token, expires_at: new Date(now.getTime() + UPLOAD_LINK_SECONDS * 1000).toISOString(), max_bytes: BACKUP_MAX_BYTES };
}

const isMissing = (error: unknown) => {
  const e = error as { originalError?: { status?: number }; statusCode?: string | number; status?: number; message?: string } | null;
  return !!e && (e.originalError?.status === 400 || e.originalError?.status === 404 || String(e.statusCode) === '404' || e.status === 400 || e.status === 404
    || /not.?found/i.test(e.message ?? ''));
};

/** The stored object's size, or null when it is not there. */
async function objectSize(service: SupabaseClient, path: string): Promise<number | null> {
  const { data, error } = await pmStorage(service).from(BUCKET).info(path);
  if (error) {
    if (isMissing(error)) return null;
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not read the uploaded backup');
  }
  const info = data as unknown as Row | null;
  const size = Number(info?.size ?? info?.metadata?.size);
  return Number.isFinite(size) ? size : null;
}

/**
 * POST /api/v1/ai-server/backups/{id}/complete: the object must be there
 * with exactly the size the upload was started with; otherwise 422
 * upload_missing or size_mismatch, and the upload is dropped (start again).
 * Marks it ready, then prunes older backups after the answer. Completing a
 * ready backup again answers it as it is.
 */
export async function completeBackup(service: SupabaseClient, caller: AiServerCaller, instanceId: string | null, backupId: string): Promise<AiServerBackupRow> {
  await requireWriter(service, caller, instanceId);
  if (!UUID.test(backupId)) throw notFound('Backup');
  const { data, error } = await service.from('ai_server_backups').select(COLUMNS).eq('id', backupId).maybeSingle();
  if (error) fail(error);
  const row = data as Row | null;
  if (!row || row.api_key_id !== caller.apiKeyId) throw notFound('Backup');
  if (row.status === 'ready') return present(row);
  const size = await objectSize(service, row.path);
  if (size === null || size !== Number(row.size_bytes)) {
    await pmStorage(service).from(BUCKET).remove([row.path]).catch(() => undefined);
    await service.from('ai_server_backups').delete().eq('id', backupId).eq('status', 'uploading');
    throw size === null
      ? new ApiError(422, 'VALIDATION_ERROR', 'Nothing was uploaded for this backup. Start a new one.', { reason: 'upload_missing' })
      : new ApiError(422, 'VALIDATION_ERROR', `The upload is ${size} bytes, not the ${row.size_bytes} it was started with. Start a new one.`, {
        reason: 'size_mismatch', expected_bytes: Number(row.size_bytes), got_bytes: size,
      });
  }
  const { data: updated, error: updateError } = await service.from('ai_server_backups').update({ status: 'ready', completed_at: new Date().toISOString() })
    .eq('id', backupId).eq('status', 'uploading').select(COLUMNS).maybeSingle();
  if (updateError) fail(updateError);
  const done = present((updated as Row | null) ?? row);
  afterResponse('ai server backup prune', () => pruneBackups(service));
  logAudit(service, {
    method: 'POST', endpoint: `/api/v1/ai-server/backups/${backupId}/complete`, entityType: 'ai_server_backup', entityId: backupId,
    apiKeyId: caller.apiKeyId, teamMemberId: caller.memberId, requestBody: { size_bytes: done.size_bytes }, afterSnapshot: done, statusCode: 200,
  });
  return done;
}

// ── Listing and downloading (no instance check: a fresh server restores before it runs) ──

/** GET /api/v1/ai-server/backups: the ready backups, newest first. */
export async function listBackups(service: SupabaseClient, caller: AiServerCaller): Promise<Pick<AiServerBackupRow, 'id' | 'created_at' | 'size_bytes' | 'format' | 'runtime_version'>[]> {
  requireAgentsEnabled(caller.access);
  await requireAiServerKey(service, caller.apiKeyId);
  const { data, error } = await service.from('ai_server_backups').select(COLUMNS).eq('status', 'ready')
    .order('created_at', { ascending: false }).order('id', { ascending: false });
  if (error) fail(error);
  return ((data ?? []) as Row[]).map(present).map(({ id, created_at, size_bytes, format, runtime_version }) => ({ id, created_at, size_bytes, format, runtime_version }));
}

/** GET /api/v1/ai-server/backups/{id}/download: a link to the encrypted file, valid for 5 minutes. */
export async function backupDownload(service: SupabaseClient, caller: AiServerCaller, backupId: string): Promise<{ url: string; expires_at: string }> {
  requireAgentsEnabled(caller.access);
  await requireAiServerKey(service, caller.apiKeyId);
  if (!UUID.test(backupId)) throw notFound('Backup');
  const { data, error } = await service.from('ai_server_backups').select('id, path, status').eq('id', backupId).maybeSingle();
  if (error) fail(error);
  const row = data as Row | null;
  if (!row || row.status !== 'ready') throw notFound('Backup');
  const { data: link, error: linkError } = await pmStorage(service).from(BUCKET).createSignedUrl(row.path, BACKUP_DOWNLOAD_SECONDS);
  if (linkError || !link) {
    if (isMissing(linkError)) throw notFound('Backup');
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not create a download link');
  }
  return { url: link.signedUrl, expires_at: new Date(Date.now() + BACKUP_DOWNLOAD_SECONDS * 1000).toISOString() };
}

// ── Keeping 7 daily and 4 weekly ─────────────────────────────────────────

export interface KeepRow {
  id: string;
  status: 'uploading' | 'ready' | string;
  created_at: string;
  completed_at: string | null;
}

/** The Monday (UTC) that starts a time's ISO week: one key per ISO week. */
function isoWeekKey(at: Date): string {
  const monday = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() - ((at.getUTCDay() + 6) % 7)));
  return monday.toISOString().slice(0, 10);
}

/**
 * Which backups to keep: the newest ready backup of each of the 7 most
 * recent UTC days that have one, and the newest of each of the 4 most
 * recent ISO weeks that have one (at most 11), plus uploads started in the
 * last 6 hours. Everything else goes.
 */
export function keepSet(rows: readonly KeepRow[], now: Date = new Date()): Set<string> {
  const keep = new Set<string>();
  const ready = rows.filter((row) => row.status === 'ready')
    .map((row) => ({ id: row.id, at: new Date(row.completed_at ?? row.created_at) }))
    .sort((a, b) => b.at.getTime() - a.at.getTime() || b.id.localeCompare(a.id));
  const newestOf = (key: (at: Date) => string, count: number) => {
    const seen = new Set<string>();
    for (const row of ready) {
      const k = key(row.at);
      if (seen.has(k)) continue;
      if (seen.size >= count) break;
      seen.add(k);
      keep.add(row.id);
    }
  };
  newestOf((at) => at.toISOString().slice(0, 10), BACKUP_KEEP_DAILY);
  newestOf(isoWeekKey, BACKUP_KEEP_WEEKLY);
  for (const row of rows) {
    if (row.status !== 'ready' && now.getTime() - new Date(row.created_at).getTime() <= BACKUP_STUCK_HOURS * 3600_000) keep.add(row.id);
  }
  return keep;
}

/**
 * Deletes every backup keepSet does not keep, from storage first and then
 * its row; a row whose object could not be removed stays for the next run.
 * Safe to run again at any time. Answers how many it deleted.
 */
export async function pruneBackups(service: SupabaseClient, now: Date = new Date()): Promise<{ removed: number }> {
  const { data, error } = await service.from('ai_server_backups').select('id, path, status, created_at, completed_at');
  if (error) {
    if (missingRuntimeSchema(error)) return { removed: 0 };
    throw error;
  }
  const rows = (data ?? []) as Row[];
  const keep = keepSet(rows as KeepRow[], now);
  const drop = rows.filter((row) => !keep.has(row.id));
  let removed = 0;
  for (let i = 0; i < drop.length; i += 100) {
    const chunk = drop.slice(i, i + 100);
    const { error: removeError } = await pmStorage(service).from(BUCKET).remove(chunk.map((row) => row.path as string));
    if (removeError) {
      console.error('[ai-server] backup removal failed', removeError);
      continue;
    }
    const { error: deleteError } = await service.from('ai_server_backups').delete().in('id', chunk.map((row) => row.id as string));
    if (deleteError) throw deleteError;
    removed += chunk.length;
  }
  return { removed };
}

// ── The card ─────────────────────────────────────────────────────────────

/**
 * The backup line for the AI server's status (aiServerView): the newest
 * ready backup, how many are kept, and the state. Before the migration: no
 * backups, state from what the runtime says.
 */
export async function readBackupSummary(service: SupabaseClient, enabled: boolean | null | undefined, onSince: string | null, now: Date = new Date()): Promise<AiServerBackup> {
  const { data, error } = await service.from('ai_server_backups').select('completed_at, created_at, size_bytes').eq('status', 'ready')
    .order('completed_at', { ascending: false });
  if (error && !missingRuntimeSchema(error)) throw error;
  const rows = (error ? [] : data ?? []) as Row[];
  const newest = rows[0] ?? null;
  const lastAt = newest ? (newest.completed_at ?? newest.created_at) as string : null;
  return {
    state: backupState(lastAt, enabled, now, onSince),
    last_at: lastAt,
    size_bytes: newest ? Number(newest.size_bytes) : null,
    kept: rows.length,
  };
}
