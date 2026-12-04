import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError, badRequest, notFound } from '@/lib/api/errors';
import { pmStorage } from '@/lib/supabase/storage';
import { BUCKETS } from '@/lib/supabase/schema';
import type { AppChatPerson } from './app';
import { assertAppPerson } from './app';
import { streamChatAttachment } from './attachments';
import {
  APP_CHAT_FILE_MAX_BYTES, APP_CHAT_FILES_GONE, APP_CHAT_FILES_MAX, APP_CHAT_OPEN_UPLOADS_MAX,
  type AppChatFileInput, type AppChatFileView, type AppChatUploadLink,
} from './app-files-shared';
import type { ChatAttachmentKind } from './types';

/**
 * Files in in-app chat, the server side (shared words in app-files-shared.ts).
 *
 * - Upload: POST /api/workspace/app-chat/uploads (and /api/v1/chat/app/uploads)
 *   gives a two-hour signed upload link at {member_id}/incoming/{upload_id}
 *   in the private pm-chat-files bucket; the browser PUTs the bytes there
 *   (with progress). The incoming path is queued for deletion a day ahead,
 *   so an upload never sent is removed by the daily drain.
 * - Send: the message names files [{ upload_id, name }]. Each is claimed
 *   here before the message is recorded: read back, at most 20 MB, its type
 *   taken from its own bytes (never the browser's word or the name), and
 *   stored at {member_id}/{upload_id} with a type that is safe to serve.
 *   The message's attachments then hold { kind, ref: 'app:<path>', name,
 *   mime_type, size }, the same shape as a provider's file, so agents read
 *   it as any chat file (attachments[], has_attachments, the download route)
 *   and the app streams it from the bucket. No signed link ever goes into a
 *   message, an event or a webhook.
 * - Read: the person's own timeline signs its files for an hour, in one call
 *   per page; a provider file opens through the person's own route.
 * - Delete: pm.chat_file_deletions, filled by a trigger when retention, a
 *   deletion or a person's removal lets go of a file, drained daily.
 *
 * Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export const CHAT_FILES_BUCKET = BUCKETS.chatFiles;
/** The ref prefix of a file the app stores itself. */
export const APP_FILE_REF = 'app:';
/** Storage's signed upload links last two hours, whatever is asked for. */
const UPLOAD_LINK_SECONDS = 2 * 60 * 60;
/** An upload not sent within a day is removed. */
const UNSENT_AFTER_MS = 24 * 3600_000;
/** How long a signed link in a timeline lasts. */
export const APP_FILE_URL_SECONDS = 3600;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const incomingPath = (memberId: string, uploadId: string) => `${memberId}/incoming/${uploadId}`;
const storedPath = (memberId: string, uploadId: string) => `${memberId}/${uploadId}`;

/** The stored path of an app file ref, or null for a provider's. */
export const appFilePath = (ref: unknown): string | null =>
  (typeof ref === 'string' && ref.startsWith(APP_FILE_REF) ? ref.slice(APP_FILE_REF.length) : null);

// ── What a file is, from its bytes ───────────────────────────────────────

const OFFICE_ZIP: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
};
const OFFICE_OLE: Record<string, string> = { doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint' };
const TEXT_BY_EXTENSION: Record<string, string> = { csv: 'text/csv', md: 'text/markdown', markdown: 'text/markdown', json: 'application/json' };

const ascii = (bytes: Uint8Array, start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
const startsWith = (bytes: Uint8Array, signature: number[], at = 0) => signature.every((byte, i) => bytes[at + i] === byte);

/**
 * The file's type and kind from its own bytes. The name only tells apart
 * formats that share a container (a .docx and a .zip are both zip files);
 * it never makes bytes into something they are not, so a program renamed
 * photo.png stays a document (application/octet-stream). Markup (HTML, SVG,
 * XML) is named as such so it is only ever downloaded.
 */
export function sniffFile(bytes: Uint8Array, name: string): { mime_type: string; kind: ChatAttachmentKind } {
  const mime = sniffMime(bytes, name);
  const kind: ChatAttachmentKind = mime.startsWith('image/') && mime !== 'image/svg+xml' ? 'photo'
    : mime.startsWith('video/') ? 'video'
      : mime.startsWith('audio/') ? 'audio'
        : 'document';
  return { mime_type: mime, kind };
}

function sniffMime(bytes: Uint8Array, name: string): string {
  const extension = name.toLowerCase().match(/\.([a-z0-9]{1,8})$/)?.[1] ?? '';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF') {
    const format = ascii(bytes, 8, 4);
    if (format === 'WEBP') return 'image/webp';
    if (format === 'WAVE') return 'audio/wav';
    if (format === 'AVI ') return 'video/x-msvideo';
  }
  if (ascii(bytes, 4, 4) === 'ftyp') {
    const brand = ascii(bytes, 8, 4);
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1'].includes(brand)) return 'image/heif';
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand === 'qt  ') return 'video/quicktime';
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4';
    return 'video/mp4';
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm';
  if (ascii(bytes, 0, 4) === 'OggS') return 'audio/ogg';
  if (ascii(bytes, 0, 4) === 'fLaC') return 'audio/flac';
  if (ascii(bytes, 0, 3) === 'ID3' || (bytes[0] === 0xff && bytes.length > 1 && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (ascii(bytes, 0, 5) === '%PDF-') return 'application/pdf';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) return OFFICE_ZIP[extension] ?? 'application/zip';
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return OFFICE_OLE[extension] ?? 'application/octet-stream';
  if (ascii(bytes, 0, 5) === '{\\rtf') return 'application/rtf';
  if (startsWith(bytes, [0x1f, 0x8b])) return 'application/gzip';
  if (ascii(bytes, 0, 6) === '7z\xbc\xaf\x27\x1c') return 'application/x-7z-compressed';
  return sniffText(bytes, extension) ?? 'application/octet-stream';
}

/** Text: UTF-8 with no NUL bytes in its first 8 KB. Markup in it makes it markup. */
function sniffText(bytes: Uint8Array, extension: string): string | null {
  const head = bytes.subarray(0, 8192);
  if (head.length === 0 || head.includes(0)) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
  } catch {
    return null;
  }
  const lower = text.replace(/^﻿/, '').trimStart().toLowerCase();
  if (/<svg[\s>]/.test(lower)) return 'image/svg+xml';
  if (lower.startsWith('<!doctype html') || /<(html|head|body|script|iframe|object|embed)[\s>]/.test(lower)) return 'text/html';
  if (lower.startsWith('<?xml')) return 'application/xml';
  return TEXT_BY_EXTENSION[extension] ?? 'text/plain';
}

/** The type the object is stored (and so served) with: its own only for what a browser shows safely; the rest is a download of bytes. */
function storedType(mime: string): string {
  return /^(image\/(png|jpeg|gif|webp)|application\/pdf|video\/(mp4|webm|quicktime)|audio\/(mpeg|mp4|ogg|wav|flac)|text\/(plain|csv|markdown))$/.test(mime)
    ? mime : 'application/octet-stream';
}

/** A name as shown and sent in a header: no control characters or folders, at most 255 characters. */
export function cleanChatFileName(name: string): string {
  const base = name.replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop()!.trim().slice(0, 255);
  if (!base) throw badRequest('Each file needs a name');
  return base;
}

// ── Upload links ─────────────────────────────────────────────────────────

const missingQueue = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (error.code === '42P01' || error.code === 'PGRST205' || /chat_file_deletions/.test(error.message ?? ''));
const pendingMigration = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Files in chat work once the database update 20261205500000_chat_files.sql is applied', {
  reason: 'migration_pending', migration: '20261205500000_chat_files.sql',
});

/** A two-hour link to upload one file of up to 20 MB to; send it with the message as files [{ upload_id, name }]. */
export async function createAppChatUpload(service: SupabaseClient, person: AppChatPerson): Promise<AppChatUploadLink> {
  assertAppPerson(person);
  const now = new Date();
  const { count, error: countError } = await service.from('chat_file_deletions').select('path', { count: 'exact', head: true })
    // An open upload is a link not yet sent, until the drain removes it a day later.
    .like('path', `${person.id}/incoming/%`).is('claimed_at', null);
  if (countError) {
    if (missingQueue(countError)) throw pendingMigration();
    throw countError;
  }
  if ((count ?? 0) >= APP_CHAT_OPEN_UPLOADS_MAX) {
    throw new ApiError(429, 'RATE_LIMITED', `You have ${APP_CHAT_OPEN_UPLOADS_MAX} uploads waiting to be sent. Send or remove some, then try again.`, { reason: 'too_many_uploads', max: APP_CHAT_OPEN_UPLOADS_MAX });
  }
  const uploadId = randomUUID();
  const path = incomingPath(person.id, uploadId);
  // Queued a day ahead: sent, it is removed at once; never sent, the drain removes it.
  const { error: queueError } = await service.from('chat_file_deletions').insert({ path, queued_at: new Date(now.getTime() + UNSENT_AFTER_MS).toISOString() });
  if (queueError) {
    if (missingQueue(queueError)) throw pendingMigration();
    throw queueError;
  }
  const { data, error } = await pmStorage(service).from(CHAT_FILES_BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new ApiError(502, 'STORAGE_ERROR', 'Could not create an upload link');
  return {
    upload_id: uploadId,
    upload_url: data.signedUrl,
    token: data.token,
    expires_at: new Date(now.getTime() + UPLOAD_LINK_SECONDS * 1000).toISOString(),
    max_bytes: APP_CHAT_FILE_MAX_BYTES,
  };
}

// ── Claiming on send ─────────────────────────────────────────────────────

/** A file as a message stores it (the same shape as a provider's). */
export interface StoredChatFile {
  kind: ChatAttachmentKind;
  ref: string;
  name: string;
  mime_type: string;
  size: number;
}

const isMissing = (error: unknown) => {
  const status = (error as { originalError?: { status?: number }; statusCode?: string | number; status?: number } | null);
  return !!status && (status.originalError?.status === 400 || status.originalError?.status === 404
    || String(status.statusCode) === '404' || status.status === 400 || status.status === 404
    || /not.?found/i.test((error as { message?: string }).message ?? ''));
};

const tooLarge = (name: string) => new ApiError(413, 'PAYLOAD_TOO_LARGE', `${name} is larger than ${APP_CHAT_FILE_MAX_BYTES / (1024 * 1024)} MB`, {
  reason: 'file_too_large', max_bytes: APP_CHAT_FILE_MAX_BYTES, name,
});

const alreadyExists = (error: unknown) => {
  const e = error as { statusCode?: string | number; message?: string; originalError?: { status?: number } } | null;
  return !!e && (String(e.statusCode) === '409' || e.originalError?.status === 409 || /already exists|duplicate/i.test(e.message ?? ''));
};

/** A message of this person's that holds this file. */
async function heldBy(service: SupabaseClient, personId: string, ref: string): Promise<boolean> {
  const { data, error } = await service.from('chat_messages').select('id').eq('member_id', personId)
    .contains('attachments', JSON.stringify([{ ref }])).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/**
 * Removes what was put to an upload link. Its queue row stays, moved to when
 * the link runs out (UPLOAD_LINK_SECONDS), so bytes put to the link again
 * meanwhile are still removed; claimed_at says it no longer counts as an open upload.
 */
async function dropIncoming(service: SupabaseClient, incoming: string): Promise<void> {
  await pmStorage(service).from(CHAT_FILES_BUCKET).remove([incoming]).catch(() => undefined);
  const now = Date.now();
  await service.from('chat_file_deletions').update({ claimed_at: new Date(now).toISOString(), queued_at: new Date(now + UPLOAD_LINK_SECONDS * 1000).toISOString() }).eq('path', incoming);
}

/**
 * Takes the files a message names into the person's own folder, one at a
 * time (at most 20 MB held at once), before the message is recorded. A file
 * already taken by an earlier try of the same message, which then failed
 * before it was recorded, is taken as it is; one another message holds is
 * refused (409 upload_used).
 */
export async function claimAppChatFiles(service: SupabaseClient, personId: string, files: readonly AppChatFileInput[] | undefined): Promise<StoredChatFile[]> {
  if (!files || files.length === 0) return [];
  if (files.length > APP_CHAT_FILES_MAX) throw badRequest(`At most ${APP_CHAT_FILES_MAX} files per message`);
  const ids = files.map((file) => file.upload_id.toLowerCase());
  if (ids.some((id) => !UUID.test(id))) throw badRequest('upload_id is the id an upload link gave');
  if (new Set(ids).size !== ids.length) throw badRequest('The same file is named twice');
  const bucket = pmStorage(service).from(CHAT_FILES_BUCKET);
  const out: StoredChatFile[] = [];
  for (const [i, file] of files.entries()) {
    const uploadId = ids[i];
    const name = cleanChatFileName(file.name);
    const incoming = incomingPath(personId, uploadId);
    const stored = storedPath(personId, uploadId);
    const ref = `${APP_FILE_REF}${stored}`;
    // Already sent (a reused upload link): never taken again, and the bytes put to the link are dropped.
    if (await heldBy(service, personId, ref)) {
      await dropIncoming(service, incoming);
      throw new ApiError(409, 'CONFLICT', `${name} was already sent. Attach it again to send it again.`, { reason: 'upload_used', upload_id: uploadId });
    }
    const first = await bucket.download(incoming);
    if (first.error && !isMissing(first.error)) throw new ApiError(502, 'STORAGE_ERROR', 'Could not read an uploaded file');
    let bytes = first.data ? new Uint8Array(await first.data.arrayBuffer()) : null;
    if (bytes && bytes.length > APP_CHAT_FILE_MAX_BYTES) {
      await dropIncoming(service, incoming);
      throw tooLarge(name);
    }
    if (bytes && bytes.length === 0) throw badRequest(`${name} is empty`);
    if (bytes) {
      // Never over a stored file: one already there is an earlier try of this send that failed before it was recorded.
      const { error } = await bucket.upload(stored, bytes, { contentType: storedType(sniffFile(bytes, name).mime_type), upsert: false });
      if (error && !alreadyExists(error)) throw new ApiError(502, 'STORAGE_ERROR', 'Could not store an uploaded file');
      if (error) bytes = null;
      // Queued a day ahead: the drain keeps it once a message holds it, and removes it if the send never lands.
      else await service.from('chat_file_deletions').upsert({ path: stored, queued_at: new Date(Date.now() + UNSENT_AFTER_MS).toISOString() }, { onConflict: 'path' });
      await dropIncoming(service, incoming);
    }
    if (!bytes) {
      const again = await bucket.download(stored);
      if (!again.data) {
        if (again.error && !isMissing(again.error)) throw new ApiError(502, 'STORAGE_ERROR', 'Could not read an uploaded file');
        throw new ApiError(409, 'CONFLICT', `Nothing was uploaded for ${name}. Upload it again.`, { reason: 'upload_missing', upload_id: uploadId });
      }
      bytes = new Uint8Array(await again.data.arrayBuffer());
      if (bytes.length > APP_CHAT_FILE_MAX_BYTES) throw tooLarge(name);
    }
    const { mime_type, kind } = sniffFile(bytes, name);
    out.push({ kind, ref, name, mime_type, size: bytes.length });
  }
  return out;
}

/**
 * Try again on a message with files: the new request holds the same stored
 * files as the person's earlier message to the same agent, when every one
 * is still there. Otherwise 409 files_gone: attach them again.
 */
export async function reuseAppChatFiles(service: SupabaseClient, personId: string, agentId: string, messageId: string): Promise<StoredChatFile[]> {
  const gone = () => new ApiError(409, 'CONFLICT', APP_CHAT_FILES_GONE, { reason: 'files_gone' });
  if (!UUID.test(messageId)) throw notFound('Message');
  const { data, error } = await service.from('chat_messages').select('id, member_id, agent_id, direction, attachments').eq('id', messageId).maybeSingle();
  if (error) throw error;
  const row = data as Row | null;
  if (!row || row.member_id !== personId || row.agent_id !== agentId || row.direction !== 'inbound') throw notFound('Message');
  const stored = Array.isArray(row.attachments) ? row.attachments as Row[] : [];
  // retry_of is only sent for a message with files: none left means retention forgot them.
  if (stored.length === 0) throw gone();
  const bucket = pmStorage(service).from(CHAT_FILES_BUCKET);
  const out: StoredChatFile[] = [];
  for (const item of stored) {
    const path = appFilePath(item?.ref);
    // Only the app's own files can be sent again; a file from Telegram, Slack or Discord stays with its channel.
    if (path === null || !path.startsWith(`${personId}/`)) throw gone();
    const { data: there } = await bucket.exists(path);
    if (!there) throw gone();
    out.push({ kind: item.kind, ref: item.ref, name: String(item.name ?? 'File'), mime_type: String(item.mime_type ?? 'application/octet-stream'), size: Number(item.size ?? 0) });
  }
  return out;
}

// ── Reading: the person's own timeline ───────────────────────────────────

/** A message's files as its person reads them, without links yet (signAppChatFiles adds them). */
export function appChatFileViews(row: Row): AppChatFileView[] {
  const stored = Array.isArray(row.attachments) ? row.attachments as Row[] : [];
  return stored.map((item, index) => ({
    index,
    kind: typeof item?.kind === 'string' ? item.kind : 'document',
    name: typeof item?.name === 'string' ? item.name : null,
    mime_type: typeof item?.mime_type === 'string' ? item.mime_type : null,
    size: typeof item?.size === 'number' ? item.size : null,
    url: null,
  }));
}

/** The person's own route to one file of a message (provider files, and downloads with their name). */
export const personFileRoute = (channel: AppChatPerson['channel'], messageId: string, index: number) =>
  (channel === 'app' ? `/api/workspace/app-chat/messages/${messageId}/files/${index}` : `/api/v1/chat/app/messages/${messageId}/files/${index}`);

/**
 * Fills in each file's url on a page of the person's timeline: the app's
 * own files signed for an hour in one storage call, a provider's through
 * the person's route. rows are the page's chat_messages rows (with
 * attachments); views the same messages as presented, matched by id.
 */
export async function signAppChatFiles(
  service: SupabaseClient,
  person: Pick<AppChatPerson, 'id' | 'channel'>,
  rows: readonly Row[],
  views: readonly { id: string; attachments: AppChatFileView[] }[],
): Promise<void> {
  const byId = new Map(rows.map((row) => [row.id as string, row]));
  const wanted = new Map<string, AppChatFileView[]>();
  for (const view of views) {
    const row = byId.get(view.id);
    if (!row || row.member_id !== person.id) continue;
    const stored = Array.isArray(row.attachments) ? row.attachments as Row[] : [];
    for (const file of view.attachments) {
      const path = appFilePath(stored[file.index]?.ref);
      if (path === null) {
        file.url = personFileRoute(person.channel, view.id, file.index);
      } else if (path.startsWith(`${person.id}/`)) {
        wanted.set(path, [...(wanted.get(path) ?? []), file]);
      }
    }
  }
  if (wanted.size === 0) return;
  try {
    const { data, error } = await pmStorage(service).from(CHAT_FILES_BUCKET).createSignedUrls([...wanted.keys()], APP_FILE_URL_SECONDS);
    if (error || !data) return;
    for (const item of data) {
      if (item.error || !item.signedUrl || !item.path) continue;
      for (const file of wanted.get(item.path) ?? []) file.url = item.signedUrl;
    }
  } catch {
    // Left without a link: the thread still lists the file, and the route opens it.
  }
}

/**
 * GET /api/workspace/app-chat/messages/{id}/files/{n} (and the v1 route):
 * one file of the person's own message, streamed with its name and a safe
 * type, from the app's bucket or fetched from the provider now. Anyone
 * else's message reads as missing.
 */
export async function fetchPersonChatFile(service: SupabaseClient, person: AppChatPerson, messageId: string, n: string): Promise<Response> {
  assertAppPerson(person);
  if (!UUID.test(messageId) || !/^\d{1,2}$/.test(n)) throw notFound('File');
  const { data, error } = await service.from('chat_messages').select('id, connection_id, member_id, attachments').eq('id', messageId).maybeSingle();
  if (error) throw error;
  const row = data as Row | null;
  if (!row || row.member_id !== person.id) throw notFound('File');
  return streamChatAttachment(service, row, Number(n));
}

// ── Deleting ─────────────────────────────────────────────────────────────

export interface ChatFileDrainSummary {
  removed: number;
  more_pending: boolean;
  outcome: 'complete' | 'partial' | 'failed';
  last_error: string | null;
}

const CHUNK = 100;

/**
 * Removes the files due in pm.chat_file_deletions from storage, then their
 * queue rows; a path a message still holds leaves the queue untouched in
 * storage (pm.take_chat_file_deletions). Run by the daily retention cron.
 */
export async function drainChatFileDeletions(service: SupabaseClient, options: { budgetMs?: number; now?: () => number } = {}): Promise<ChatFileDrainSummary> {
  const now = options.now ?? Date.now;
  const started = now();
  const budget = options.budgetMs ?? 20_000;
  const summary: ChatFileDrainSummary = { removed: 0, more_pending: false, outcome: 'complete', last_error: null };
  const bucket = pmStorage(service).from(CHAT_FILES_BUCKET);
  try {
    for (;;) {
      if (now() - started >= budget) { summary.more_pending = true; break; }
      const { data, error } = await service.rpc('take_chat_file_deletions', { p_limit: 500 });
      if (error) {
        if (missingQueue(error) || error.code === '42883' || error.code === 'PGRST202') break;
        throw new Error(`reading the queue failed: ${error.message}`);
      }
      const paths = ((data ?? []) as unknown[]).map((item) => (typeof item === 'string' ? item : (item as Row)?.take_chat_file_deletions)).filter((p): p is string => typeof p === 'string');
      if (paths.length === 0) break;
      for (let i = 0; i < paths.length; i += CHUNK) {
        const chunk = paths.slice(i, i + CHUNK);
        const { error: removeError } = await bucket.remove(chunk);
        if (removeError) throw new Error(`removing chat files failed: ${removeError.message}`);
        const { error: deleteError } = await service.from('chat_file_deletions').delete().in('path', chunk);
        if (deleteError) throw new Error(`clearing the queue failed: ${deleteError.message}`);
        summary.removed += chunk.length;
      }
      if (paths.length < 500) break;
    }
  } catch (error) {
    summary.outcome = 'failed';
    summary.last_error = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  }
  if (summary.outcome !== 'failed' && summary.more_pending) summary.outcome = 'partial';
  return summary;
}
