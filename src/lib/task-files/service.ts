import { comms } from '@/lib/communications/db';
import { filterAssistantMail, assertAssistantThread } from '@/lib/communications/assistant-mail';
import { actingForOf, readableInboxIdsFor } from '@/lib/communications/inbox-visibility';
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext, PermissionKey } from '@/lib/access-control';
import { accessAllows, accessAllowsProject } from '@/lib/api/access';
import { ApiError, badRequest, forbidden, notFound } from '@/lib/api/errors';
import { attachmentKind } from '@/lib/communications/attachments';
import { realLink, shortUrl } from '@/lib/communications/email/display';
import { INBOUND_EMAIL_BUCKET } from '@/lib/communications/email/ingest';
import { trashApiError } from '@/lib/api/trash';
import { moveToTrash } from '@/lib/supabase/trash';
import { pmStorage } from '@/lib/supabase/storage';
import { signStoredFileUrl, signStoredFileUrls } from '@/lib/storage/sign-stored-file';
import { BUCKETS } from '@/lib/supabase/schema';

/**
 * A task's files, for the app (session routes) and the API (v1, MCP). Each
 * is one of four kinds:
 *
 *   upload            the task's own copy, in the private task-files bucket at
 *                     {project_id}/{sha256}: the same bytes on several tasks of
 *                     a project are one object. The server computes the hash
 *                     from the bytes it stores; nobody names a path.
 *   email_attachment  a link to an email's stored attachment. Linking needs
 *                     the email's inbox to be readable by the person linking;
 *                     after that the task's readers open it with the task.
 *                     An email due for deletion within RETENTION_MARGIN_DAYS
 *                     is copied as an upload instead, and retention copies
 *                     the rest before it deletes (task-files/retention.ts).
 *   project_file      a link to a file on the task's own project.
 *   link              a web address: a Loom, a Claude artifact, a shared doc.
 *                     Only the address is kept; nothing fetches it.
 *
 * Only the server writes task_files (20261024074521): every check here is
 * one the database cannot make. Reads come back as TaskFileView, with links
 * to open them signed for a minute (download) or five (inline, only for the
 * kinds the browser shows safely: images, PDFs, text).
 */

export const TASK_FILES_BUCKET = BUCKETS.taskFiles;
/** The bucket's own limit (file_size_limit). */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** content_base64 uploads: the JSON body stays under Vercel's 4.5 MB request cap. */
export const MAX_INLINE_UPLOAD_BYTES = 3 * 1024 * 1024;
/** Storage's signed upload links last two hours, whatever is asked for. */
export const UPLOAD_LINK_SECONDS = 2 * 60 * 60;
const DOWNLOAD_SECONDS = 60;
const INLINE_SECONDS = 300;
/** Retention runs daily; an email this close to its retention date is copied, not linked. */
export const RETENTION_MARGIN_DAYS = 2;

export type TaskFileKind = 'upload' | 'email_attachment' | 'project_file' | 'link';
export type TaskFilePreview = 'image' | 'pdf' | 'text';

export interface TaskFileView {
  id: string;
  task_id: string;
  kind: TaskFileKind;
  name: string;
  mime_type: string;
  file_size: number;
  note: string | null;
  added_by: string | null;
  created_at: string;
  updated_at: string;
  /** What the browser can show inline; null means download only. */
  preview: TaskFilePreview | null;
  /** A link's address; null for every other kind. */
  url: string | null;
  /** False when the linked project file is in Trash or the attachment was never stored. */
  available: boolean;
  /** Where a link points. The email's ids and subject only when the reader can open its inbox. */
  source:
    | { type: 'email'; attachment_id: string; message_id: string | null; thread_id: string | null; subject: string | null }
    | { type: 'project_file'; entity_file_id: string }
    | null;
}

export type AddTaskFileInput =
  | { content_base64: string; name: string; mime_type?: string; note?: string | null }
  | { upload_id: string; name: string; mime_type?: string; note?: string | null }
  | { email_attachment_id: string; name?: string; note?: string | null }
  | { entity_file_id: string; name?: string; note?: string | null }
  | { url: string; name?: string; note?: string | null };

export interface TaskFilesContext {
  /** The service role, naming the member (getActorClient) so the activity log can. */
  db: SupabaseClient;
  access: AccessContext;
  memberId: string;
  channel: 'app' | 'api';
  /** API only: the key's scopes. A permission must be on both the key and the member. */
  scopes?: string[];
  assistantActions?: string[];
}

interface TaskRow { id: string; project_id: string }

interface FileRow {
  id: string;
  task_id: string;
  kind: TaskFileKind;
  storage_path: string | null;
  sha256: string | null;
  email_attachment_id: string | null;
  entity_file_id: string | null;
  url: string | null;
  name: string;
  mime_type: string;
  file_size: number | string;
  note: string | null;
  added_by: string | null;
  created_at: string;
  updated_at: string;
}

interface AttachmentRow {
  id: string;
  message_id: string;
  filename: string;
  content_type: string;
  size_bytes: number | string | null;
  sha256: string | null;
  storage_path: string | null;
  uploaded_at: string | null;
  skipped_reason: string | null;
}

interface EntityFileRow {
  id: string;
  entity_type: string;
  entity_id: string;
  name: string;
  file_url: string;
  file_size: number | string | null;
  mime_type: string | null;
  deleted_at: string | null;
}

const FILE_COLUMNS = 'id, task_id, kind, storage_path, sha256, email_attachment_id, entity_file_id, url, name, mime_type, file_size, note, added_by, created_at, updated_at';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;

function assertId(value: string, what: string): string {
  if (!UUID.test(value)) throw badRequest(`${what} must be a uuid`);
  return value.toLowerCase();
}

/** On the member and, for a key, on the key too; a broader permission counts. */
function can(ctx: TaskFilesContext, permission: PermissionKey): boolean {
  const options: PermissionKey[] = permission === 'files.read' ? ['files.read', 'files.manage'] : [permission];
  return options.some((option) => accessAllows(ctx.access, option, ctx.channel)
    && (ctx.channel === 'app' || (ctx.scopes ?? []).includes(option)));
}

function requirePermission(ctx: TaskFilesContext, permission: PermissionKey, message: string) {
  if (!can(ctx, permission)) throw forbidden(message, { reason: 'missing_permission', permission });
}

/** A file name as stored: no folders, no control characters, at most 255 characters. */
export function cleanFileName(name: string): string {
  const base = name.replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop()!.trim();
  if (!base) throw badRequest('name must not be empty');
  return base.slice(0, 255);
}

/** The database's limit on a link's address. */
const MAX_LINK_LENGTH = 2048;

/**
 * A link as stored: a web address at its real location, out of any redirect
 * wrapper and without tracking tags, so the same page is the same link. One
 * pasted without its https:// gets it. Never carries a login.
 */
export function cleanTaskLink(raw: string): string {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(realLink(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`));
  } catch {
    throw badRequest('That is not a web address');
  }
  if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) throw badRequest('That is not a web address');
  if (url.username || url.password) throw badRequest('A link cannot have a login in it');
  const clean = url.toString();
  if (clean.length > MAX_LINK_LENGTH) throw badRequest(`A link can be at most ${MAX_LINK_LENGTH} characters`);
  return clean;
}

/** A link's name: free text, slashes and all, or the site it points to. */
function linkName(name: string | undefined, url: string): string {
  return (name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255) || shortUrl(url).slice(0, 255);
}

const TYPE_BY_EXTENSION: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', md: 'text/markdown',
};

/** A file's type from what it says and its name: a known type, else a plain download. */
export function cleanMime(value: string | null | undefined, name: string): string {
  const type = (value ?? '').split(';')[0].trim().toLowerCase();
  if (MIME.test(type) && type !== 'application/octet-stream') return type;
  const extension = name.toLowerCase().match(/\.([a-z0-9]{1,5})$/)?.[1];
  return (extension && TYPE_BY_EXTENSION[extension]) || 'application/octet-stream';
}

/**
 * The type an object is stored (and so served) with: its own for what the
 * browser shows safely, otherwise a plain download. A file declared as HTML
 * or SVG is never served as one.
 */
function storedType(mimeType: string, name: string): string {
  return previewOf(mimeType, name) ? mimeType : 'application/octet-stream';
}

function cleanNote(note: string | null | undefined): string | null {
  const text = note?.trim();
  if (!text) return null;
  if (text.length > 500) throw badRequest('note must be 500 characters or fewer');
  return text;
}

function previewOf(mimeType: string, name: string): TaskFilePreview | null {
  const kind = attachmentKind(mimeType, name);
  return kind === 'other' ? null : kind;
}

const sha256Of = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function isDuplicateObject(error: unknown): boolean {
  const value = error as { statusCode?: string | number; status?: number; message?: string };
  return String(value.statusCode ?? '') === '409' || value.status === 409 || /already exists|duplicate/i.test(value.message ?? '');
}

function isMissingObject(error: unknown): boolean {
  const value = error as { statusCode?: string | number; status?: number; message?: string };
  return String(value.statusCode ?? '') === '404' || value.status === 404 || /not found/i.test(value.message ?? '');
}

/**
 * A download does not read the error body, so a missing object comes back as
 * the bare response: Storage answers one with 400 (or 404).
 */
function isMissingDownload(error: unknown): boolean {
  const status = (error as { originalError?: { status?: number } }).originalError?.status;
  return isMissingObject(error) || status === 400 || status === 404;
}

async function loadTask(ctx: TaskFilesContext, taskId: string): Promise<TaskRow> {
  const id = assertId(taskId, 'task id');
  const { data, error } = await ctx.db.from('tasks')
    .select('id, project_id, project:projects!inner(id)')
    .eq('id', id).is('deleted_at', null).is('project.deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!data || !accessAllowsProject(ctx.access, data.project_id, ctx.channel)) throw notFound('Task');
  return { id: data.id, project_id: data.project_id };
}

async function loadFile(ctx: TaskFilesContext, task: TaskRow, fileId: string): Promise<FileRow> {
  const id = assertId(fileId, 'file id');
  const { data, error } = await ctx.db.from('task_files').select(FILE_COLUMNS)
    .eq('id', id).eq('task_id', task.id).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Task file');
  return data as FileRow;
}

/**
 * The inboxes this reader opens, as the Inbox scopes them (inbox-visibility.ts):
 * shared inboxes by managing or a grant, personal ones by their owner and the
 * people they were shared with. Through a key, only with inbound_email.read
 * (or manage) on both sides, as the email API reads.
 */
async function readableInboxes(ctx: TaskFilesContext): Promise<Set<string>> {
  if (actingForOf(ctx.access) && !ctx.assistantActions?.includes('inbox.read')) return new Set();
  if (!can(ctx, 'inbound_email.read') && !can(ctx, 'inbound_email.manage') && !(ctx.channel === 'app' && can(ctx, 'inbound_email.personal'))) return new Set();
  return new Set(await readableInboxIdsFor(ctx.db, ctx.memberId, ctx.access, ctx.channel));
}

async function views(ctx: TaskFilesContext, rows: FileRow[]): Promise<TaskFileView[]> {
  const attachmentIds = rows.flatMap((row) => (row.email_attachment_id ? [row.email_attachment_id] : []));
  const entityFileIds = rows.flatMap((row) => (row.entity_file_id ? [row.entity_file_id] : []));
  const [attachments, entityFiles] = await Promise.all([
    attachmentIds.length
      ? comms(ctx.db).from('attachments').select('id, message_id, storage_path, uploaded_at, skipped_reason').in('id', attachmentIds)
      : Promise.resolve({ data: [], error: null }),
    entityFileIds.length
      ? ctx.db.from('entity_files').select('id, deleted_at').in('id', entityFileIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (attachments.error) throw attachments.error;
  if (entityFiles.error) throw entityFiles.error;
  const attachmentById = new Map((attachments.data as Pick<AttachmentRow, 'id' | 'message_id' | 'storage_path' | 'uploaded_at' | 'skipped_reason'>[]).map((row) => [row.id, row]));
  const liveEntityFiles = new Set((entityFiles.data as { id: string; deleted_at: string | null }[]).filter((row) => !row.deleted_at).map((row) => row.id));

  const messageIds = [...new Set([...attachmentById.values()].map((row) => row.message_id))];
  const messages = new Map<string, { id: string; inbox_id: string; thread_id: string; subject: string | null }>();
  const readable = messageIds.length ? await readableInboxes(ctx) : new Set<string>();
  if (messageIds.length && readable.size) {
    const { data, error } = await comms(ctx.db).from('messages').select('id, inbox_id, thread_id, subject').in('id', messageIds);
    if (error) throw error;
    const scoped = (data ?? []).filter(message => readable.has(message.inbox_id));
    const visible = await filterAssistantMail(ctx.db, ctx.access, scoped, message => message.thread_id);
    for (const message of visible) messages.set(message.id, message);
  }

  const visible = actingForOf(ctx.access) ? rows.filter(row => {
    if (row.kind !== 'email_attachment') return true;
    const attachment = row.email_attachment_id && attachmentById.get(row.email_attachment_id);
    return attachment && messages.has(attachment.message_id);
  }) : rows;
  return visible.map((row) => {
    let source: TaskFileView['source'] = null;
    let available = true;
    if (row.kind === 'email_attachment' && row.email_attachment_id) {
      const attachment = attachmentById.get(row.email_attachment_id);
      const message = attachment ? messages.get(attachment.message_id) : undefined;
      const open = !!message && readable.has(message.inbox_id);
      available = !!attachment?.storage_path && !!attachment.uploaded_at && !attachment.skipped_reason;
      source = {
        type: 'email',
        attachment_id: row.email_attachment_id,
        message_id: open ? message!.id : null,
        thread_id: open ? message!.thread_id : null,
        subject: open ? message!.subject : null,
      };
    } else if (row.kind === 'project_file' && row.entity_file_id) {
      available = liveEntityFiles.has(row.entity_file_id);
      source = { type: 'project_file', entity_file_id: row.entity_file_id };
    }
    return {
      id: row.id,
      task_id: row.task_id,
      kind: row.kind,
      name: row.name,
      mime_type: row.mime_type,
      file_size: Number(row.file_size ?? 0),
      note: row.note,
      added_by: row.added_by,
      created_at: row.created_at,
      updated_at: row.updated_at,
      preview: row.kind === 'link' ? null : previewOf(row.mime_type, row.name),
      url: row.url,
      available,
      source,
    };
  });
}

/** Every live file on the task, oldest first. */
export async function listTaskFiles(ctx: TaskFilesContext, taskId: string): Promise<TaskFileView[]> {
  requirePermission(ctx, 'files.read', 'Seeing task files needs permission to read files');
  const task = await loadTask(ctx, taskId);
  const { data, error } = await ctx.db.from('task_files').select(FILE_COLUMNS)
    .eq('task_id', task.id).is('deleted_at', null).order('created_at').order('id');
  if (error) throw error;
  return views(ctx, (data ?? []) as FileRow[]);
}

export async function getTaskFile(ctx: TaskFilesContext, taskId: string, fileId: string): Promise<TaskFileView> {
  requirePermission(ctx, 'files.read', 'Seeing task files needs permission to read files');
  const task = await loadTask(ctx, taskId);
  const [file] = await views(ctx, [await loadFile(ctx, task, fileId)]);
  if (!file) throw notFound('Task file');
  return file;
}

/**
 * Stores bytes as the project's object for their hash. The same bytes are
 * already there when another task of the project has them; that is not an error.
 */
async function storeBytes(ctx: TaskFilesContext, projectId: string, bytes: Buffer, mimeType: string, name: string): Promise<{ path: string; sha256: string }> {
  return storeTaskFileBytes(ctx.db, projectId, bytes, mimeType, name);
}

/**
 * Stores a task file's bytes in the project's place for their hash (kept once
 * per project), served with a safe type. Answers where it went. Also used by
 * Import from Asana, which adds the task_files row itself.
 */
export async function storeTaskFileBytes(db: SupabaseClient, projectId: string, bytes: Buffer, mimeType: string, name: string): Promise<{ path: string; sha256: string }> {
  const sha256 = sha256Of(bytes);
  const path = `${projectId}/${sha256}`;
  // trash-checked: a Storage bucket, not a table.
  const { error } = await pmStorage(db).from(TASK_FILES_BUCKET).upload(path, bytes, { contentType: storedType(mimeType, name), upsert: false });
  if (error && !isDuplicateObject(error)) throw new ApiError(502, 'STORAGE_ERROR', 'Could not store the file');
  return { path, sha256 };
}

/**
 * Copies one stored email attachment to the project's object for its hash,
 * server side when Storage can, by download and upload when it cannot.
 */
export async function copyAttachmentToProject(
  db: SupabaseClient,
  projectId: string,
  attachment: Pick<AttachmentRow, 'storage_path' | 'sha256' | 'content_type' | 'filename'>,
): Promise<{ path: string; sha256: string }> {
  if (!attachment.storage_path) throw new Error('the attachment was not stored');
  let sha256 = attachment.sha256;
  let bytes: Buffer | null = null;
  if (!sha256) {
    const { data, error } = await pmStorage(db).from(INBOUND_EMAIL_BUCKET).download(attachment.storage_path);
    if (error || !data) throw new Error(`could not read the attachment: ${error?.message ?? 'no data'}`);
    bytes = Buffer.from(await data.arrayBuffer());
    sha256 = sha256Of(bytes);
  }
  const path = `${projectId}/${sha256}`;
  if (!bytes) {
    const copied = await pmStorage(db).from(INBOUND_EMAIL_BUCKET).copy(attachment.storage_path, path, { destinationBucket: TASK_FILES_BUCKET });
    if (!copied.error || isDuplicateObject(copied.error)) return { path, sha256 };
    const { data, error } = await pmStorage(db).from(INBOUND_EMAIL_BUCKET).download(attachment.storage_path);
    if (error || !data) throw new Error(`could not read the attachment: ${error?.message ?? 'no data'}`);
    bytes = Buffer.from(await data.arrayBuffer());
  }
  const { error } = await pmStorage(db).from(TASK_FILES_BUCKET).upload(path, bytes, { contentType: storedType(attachment.content_type, attachment.filename), upsert: false });
  if (error && !isDuplicateObject(error)) throw new Error(`could not store the copy: ${error.message}`);
  return { path, sha256 };
}

/**
 * Tasks moved to another project keep their files (task-move.ts). Uploads
 * are stored per project ({project_id}/{sha256}) and only ever opened from
 * the task's own project, so a move is two steps:
 *
 *   copyTaskFilesToProject   before the task moves: each upload's object is
 *                            copied to the new project's object for its hash
 *                            (one copy however many tasks share it). Content
 *                            addressed, so a copy left behind by a move that
 *                            is then refused harms nothing. A failure throws,
 *                            and the move does not happen.
 *   carryTaskFilesToProject  once it has moved: the rows point at those
 *                            objects (no Storage call, so nothing here fails
 *                            on Storage after the move), and a linked project
 *                            file, the old project's, stays on the task as a
 *                            web link to the same file.
 *
 * The old objects stay for the tasks still there and for a restore. Rows in
 * Trash come along too, so a restore still opens them. Both are safe to run twice.
 */
async function uploadsToCarry(db: SupabaseClient, taskIds: string[], projectId: string) {
  if (taskIds.length === 0) return [];
  // includes-deleted: a file in Trash moves too, so a restore still opens it.
  const { data, error } = await db.from('task_files')
    .select('id, task_id, kind, storage_path, sha256, entity_file_id').in('task_id', taskIds).in('kind', ['upload', 'project_file']);
  if (error) throw error;
  return ((data ?? []) as Pick<FileRow, 'id' | 'task_id' | 'kind' | 'storage_path' | 'sha256' | 'entity_file_id'>[])
    .filter((row) => row.kind === 'project_file' || (!!row.storage_path && !!row.sha256 && !row.storage_path.startsWith(`${projectId}/`)));
}

/** Copies the tasks' uploads to the new project's objects. Throws (and nothing moves) when Storage fails. */
export async function copyTaskFilesToProject(db: SupabaseClient, taskIds: string[], projectId: string): Promise<number> {
  const rows = (await uploadsToCarry(db, taskIds, projectId)).filter((row) => row.kind === 'upload');
  const copied = new Set<string>();
  for (const row of rows) {
    const path = `${projectId}/${row.sha256}`;
    if (copied.has(path)) continue;
    // trash-checked: a Storage bucket, not a table.
    const { error } = await pmStorage(db).from(TASK_FILES_BUCKET).copy(row.storage_path!, path);
    // An object already gone stays gone: there is nothing to copy, and the move need not wait on it.
    if (error && !isDuplicateObject(error) && !isMissingObject(error)) {
      throw new ApiError(502, 'STORAGE_ERROR', 'Could not copy its files to the new project, so the task stayed where it was. Try again.');
    }
    copied.add(path);
  }
  return copied.size;
}

/** Points the moved tasks' files at the new project (copyTaskFilesToProject ran first). Returns how many rows changed. */
export async function carryTaskFilesToProject(db: SupabaseClient, taskIds: string[], projectId: string): Promise<number> {
  let changed = 0;
  for (const row of await uploadsToCarry(db, taskIds, projectId)) {
    if (row.kind === 'upload') {
      // includes-deleted: a file in Trash moves too, so a restore still opens it.
      const { error: updateError } = await db.from('task_files').update({ storage_path: `${projectId}/${row.sha256}` }).eq('id', row.id);
      if (updateError) throw updateError;
      changed++;
      continue;
    }
    // includes-deleted: a project file in Trash keeps its address, and the task keeps the link to it.
    const { data: file, error: fileError } = await db.from('entity_files').select('id, entity_id, file_url').eq('id', row.entity_file_id!).maybeSingle();
    if (fileError) throw fileError;
    const entity = file as { id: string; entity_id: string; file_url: string } | null;
    if (!entity || entity.entity_id === projectId || !/^https?:\/\//.test(entity.file_url ?? '')) continue;
    // includes-deleted: a file in Trash moves too, so a restore still opens it.
    const { error: linkError } = await db.from('task_files')
      .update({ kind: 'link', entity_file_id: null, url: entity.file_url.slice(0, 2048) }).eq('id', row.id);
    if (linkError) {
      // The task already links that address: the duplicate goes to Trash instead.
      if ((linkError as { code?: string }).code !== '23505') throw linkError;
      await moveToTrash(db, 'task_files', row.id, null);
    }
    changed++;
  }
  return changed;
}

/** A two-hour link to upload one file's bytes to; add it with its upload_id once the bytes are there. */
export async function createUploadLink(ctx: TaskFilesContext, taskId: string): Promise<{ upload_id: string; upload_url: string; token: string; expires_at: string; max_bytes: number }> {
  requirePermission(ctx, 'files.upload', 'Adding files to a task needs permission to upload files');
  const task = await loadTask(ctx, taskId);
  const uploadId = randomUUID();
  const { data, error } = await pmStorage(ctx.db).from(TASK_FILES_BUCKET).createSignedUploadUrl(`${task.project_id}/incoming/${uploadId}`);
  if (error || !data) throw new ApiError(502, 'STORAGE_ERROR', 'Could not create an upload link');
  return {
    upload_id: uploadId,
    upload_url: data.signedUrl,
    token: data.token,
    expires_at: new Date(Date.now() + UPLOAD_LINK_SECONDS * 1000).toISOString(),
    max_bytes: MAX_FILE_BYTES,
  };
}

/** The bytes uploaded to an upload link, read back so the server hashes them itself; the upload is removed once stored. */
async function claimUpload(ctx: TaskFilesContext, projectId: string, uploadId: string): Promise<{ bytes: Buffer; contentType: string | null; remove: () => Promise<void> }> {
  const incoming = `${projectId}/incoming/${assertId(uploadId, 'upload_id')}`;
  const bucket = pmStorage(ctx.db).from(TASK_FILES_BUCKET);
  const { data, error } = await bucket.download(incoming);
  if (error || !data) {
    if (!error || isMissingDownload(error)) {
      throw new ApiError(409, 'CONFLICT', 'Nothing was uploaded for this upload_id. Upload the file to its upload_url first.', { reason: 'upload_missing' });
    }
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not read the upload');
  }
  const bytes = Buffer.from(await data.arrayBuffer());
  const remove = async () => { await bucket.remove([incoming]); };
  if (bytes.length > MAX_FILE_BYTES) {
    await remove();
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Task files can be at most 50 MB');
  }
  if (bytes.length === 0) {
    await remove();
    throw badRequest('The uploaded file is empty');
  }
  return { bytes, contentType: data.type || null, remove };
}

type UniqueColumn = 'sha256' | 'email_attachment_id' | 'entity_file_id' | 'url';

async function existingLive(ctx: TaskFilesContext, taskId: string, column: UniqueColumn, kind: TaskFileKind, value: string): Promise<FileRow | null> {
  const { data, error } = await ctx.db.from('task_files').select(FILE_COLUMNS)
    .eq('task_id', taskId).eq('kind', kind).eq(column, value).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  return (data as FileRow | null) ?? null;
}

/** Inserts the row, or answers with the live one already there for the same file (one per file per task). */
async function insertOnce(ctx: TaskFilesContext, row: Omit<FileRow, 'id' | 'created_at' | 'updated_at'>, key: { column: UniqueColumn; value: string }): Promise<{ row: FileRow; created: boolean }> {
  const before = await existingLive(ctx, row.task_id, key.column, row.kind, key.value);
  if (before) return { row: before, created: false };
  const { data, error } = await ctx.db.from('task_files').insert(row).select(FILE_COLUMNS).single();
  if (error) {
    if ((error as { code?: string }).code !== '23505') throw error;
    const raced = await existingLive(ctx, row.task_id, key.column, row.kind, key.value);
    if (!raced) throw error;
    return { row: raced, created: false };
  }
  return { row: data as FileRow, created: true };
}

/**
 * Adds a file to the task: bytes (content_base64, or an upload_id from
 * createUploadLink), an email attachment, a project file, or a link. Adding
 * one the task already has answers with that entry and created: false.
 */
export async function addTaskFile(ctx: TaskFilesContext, taskId: string, input: AddTaskFileInput): Promise<{ file: TaskFileView; created: boolean }> {
  requirePermission(ctx, 'files.upload', 'Adding files to a task needs permission to upload files');
  const task = await loadTask(ctx, taskId);
  const note = cleanNote(input.note);
  const base = { task_id: task.id, note, added_by: ctx.memberId, storage_path: null, sha256: null, email_attachment_id: null, entity_file_id: null, url: null };
  let result: { row: FileRow; created: boolean };

  if ('content_base64' in input || 'upload_id' in input) {
    const name = cleanFileName(input.name);
    let bytes: Buffer;
    let mime: string;
    let removeUpload: (() => Promise<void>) | null = null;
    if ('content_base64' in input) {
      bytes = Buffer.from(input.content_base64, 'base64');
      if (bytes.length === 0) throw badRequest('content_base64 is empty or not base64');
      if (bytes.length > MAX_INLINE_UPLOAD_BYTES) {
        throw new ApiError(413, 'PAYLOAD_TOO_LARGE', 'content_base64 can carry at most 3 MB. For larger files, upload to an upload link and add it by upload_id.');
      }
      mime = cleanMime(input.mime_type, name);
    } else {
      const upload = await claimUpload(ctx, task.project_id, input.upload_id);
      bytes = upload.bytes;
      mime = cleanMime(input.mime_type ?? upload.contentType, name);
      removeUpload = upload.remove;
    }
    const stored = await storeBytes(ctx, task.project_id, bytes, mime, name);
    result = await insertOnce(ctx, {
      ...base,
      kind: 'upload',
      storage_path: stored.path,
      sha256: stored.sha256,
      name,
      mime_type: mime,
      file_size: bytes.length,
    }, { column: 'sha256', value: stored.sha256 });
    // Stored under its hash now; the upload link's copy is not needed.
    await removeUpload?.().catch(() => undefined);
  } else if ('url' in input) {
    const url = cleanTaskLink(input.url);
    result = await insertOnce(ctx, { ...base, kind: 'link', url, name: linkName(input.name, url), mime_type: 'text/uri-list', file_size: 0 }, { column: 'url', value: url });
  } else if ('email_attachment_id' in input) {
    result = await addEmailAttachment(ctx, task, assertId(input.email_attachment_id, 'email_attachment_id'), input.name, base);
  } else {
    result = await addProjectFile(ctx, task, assertId(input.entity_file_id, 'entity_file_id'), input.name, base);
  }
  return { file: (await views(ctx, [result.row]))[0], created: result.created };
}

type BaseRow = Pick<FileRow, 'task_id' | 'note' | 'added_by' | 'storage_path' | 'sha256' | 'email_attachment_id' | 'entity_file_id' | 'url'>;

async function addEmailAttachment(ctx: TaskFilesContext, task: TaskRow, attachmentId: string, name: string | undefined, base: BaseRow) {
  const { data: attachment, error } = await comms(ctx.db).from('attachments')
    .select('id, message_id, filename, content_type, size_bytes, sha256, storage_path, uploaded_at, skipped_reason')
    .eq('id', attachmentId).maybeSingle();
  if (error) throw error;
  const { data: message, error: messageError } = attachment
    ? await comms(ctx.db).from('messages').select('id, inbox_id, thread_id, status, received_at').eq('id', (attachment as AttachmentRow).message_id).maybeSingle()
    : { data: null, error: null };
  if (messageError) throw messageError;
  // An attachment the person cannot open reads as missing, as it does in the Inbox.
  if (!attachment || !message || message.status === 'receiving' || !(await readableInboxes(ctx)).has(message.inbox_id)) {
    throw notFound('Email attachment');
  }
  await assertAssistantThread(ctx.db, ctx.access, message.thread_id);
  const row = attachment as AttachmentRow;
  if (row.skipped_reason || !row.storage_path || !row.uploaded_at) {
    throw new ApiError(409, 'CONFLICT', 'This attachment was not stored (it was over the size limit), so there is nothing to add', { reason: row.skipped_reason ?? 'not_stored' });
  }
  const fileName = cleanFileName(name || row.filename || 'attachment');
  const mime = cleanMime(row.content_type, fileName);
  const size = Number(row.size_bytes ?? 0);

  const { data: inbox, error: inboxError } = await comms(ctx.db).from('inboxes').select('retention_days').eq('id', message.inbox_id).single();
  if (inboxError) throw inboxError;
  const deletesAt = new Date(message.received_at).getTime() + Number(inbox.retention_days) * 86_400_000;
  if (deletesAt - Date.now() < RETENTION_MARGIN_DAYS * 86_400_000) {
    // About to be deleted: the task gets its own copy now, not a link that retention would have to rescue.
    let stored: { path: string; sha256: string };
    try {
      stored = await copyAttachmentToProject(ctx.db, task.project_id, row);
    } catch {
      throw new ApiError(502, 'STORAGE_ERROR', 'Could not copy the attachment');
    }
    return insertOnce(ctx, { ...base, kind: 'upload', storage_path: stored.path, sha256: stored.sha256, name: fileName, mime_type: mime, file_size: size },
      { column: 'sha256', value: stored.sha256 });
  }
  return insertOnce(ctx, { ...base, kind: 'email_attachment', email_attachment_id: row.id, name: fileName, mime_type: mime, file_size: size },
    { column: 'email_attachment_id', value: row.id });
}

async function addProjectFile(ctx: TaskFilesContext, task: TaskRow, entityFileId: string, name: string | undefined, base: BaseRow) {
  const { data, error } = await ctx.db.from('entity_files')
    .select('id, entity_type, entity_id, name, file_url, file_size, mime_type, deleted_at')
    .eq('id', entityFileId).maybeSingle();
  if (error) throw error;
  const file = data as EntityFileRow | null;
  if (!file || file.deleted_at || file.entity_type !== 'project' || file.entity_id !== task.project_id) {
    throw notFound("File on this task's project");
  }
  if (!/^https?:\/\//.test(file.file_url)) throw new ApiError(409, 'CONFLICT', 'This project file has nothing stored to link to');
  const fileName = cleanFileName(name || file.name);
  return insertOnce(ctx, {
    ...base,
    kind: 'project_file',
    entity_file_id: file.id,
    name: fileName,
    mime_type: cleanMime(file.mime_type, fileName),
    file_size: Number(file.file_size ?? 0),
  }, { column: 'entity_file_id', value: file.id });
}

function assertMayChange(ctx: TaskFilesContext, file: FileRow) {
  if (file.added_by === ctx.memberId ? can(ctx, 'files.upload') || can(ctx, 'files.manage') : can(ctx, 'files.manage')) return;
  throw forbidden("Changing someone else's task file needs permission to manage files", { reason: 'not_yours' });
}

/** Renames a task file or changes its note: your own, or any with files.manage. */
export async function updateTaskFile(ctx: TaskFilesContext, taskId: string, fileId: string, changes: { name?: string; note?: string | null }): Promise<TaskFileView> {
  const task = await loadTask(ctx, taskId);
  const file = await loadFile(ctx, task, fileId);
  assertMayChange(ctx, file);
  const update: Record<string, unknown> = {};
  if (changes.name !== undefined) update.name = file.kind === 'link' ? linkName(changes.name, file.url!) : cleanFileName(changes.name);
  if (changes.note !== undefined) update.note = cleanNote(changes.note);
  if (Object.keys(update).length === 0) throw badRequest('Send name or note');
  const { data, error } = await ctx.db.from('task_files').update(update)
    .eq('id', file.id).is('deleted_at', null).select(FILE_COLUMNS).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Task file');
  return (await views(ctx, [data as FileRow]))[0];
}

/** Moves a task file to Trash: your own, or any with files.manage. Its bytes stay for a restore. */
export async function trashTaskFile(ctx: TaskFilesContext, taskId: string, fileId: string): Promise<void> {
  const task = await loadTask(ctx, taskId);
  const file = await loadFile(ctx, task, fileId);
  assertMayChange(ctx, file);
  let moved: boolean;
  try {
    moved = await moveToTrash(ctx.db, 'task_files', file.id, ctx.memberId);
  } catch (error) {
    throw trashApiError(error, 'Task file');
  }
  if (!moved) throw notFound('Task file');
}

/** How long the signed links in a task's file candidates last (an open picker, a preview). */
const CANDIDATE_LINK_SECONDS = 3600;

/**
 * A short link to open a task file: a one-minute download, or with `inline`
 * a five-minute link the browser shows (images, PDFs and text only, never a
 * file's own HTML or SVG). Through a key, a linked email attachment opens
 * only if its inbox lets agents read that kind, as the inbox's own
 * attachment link does. A link answers with its own address, which never
 * expires, and is never shown inline.
 */
export async function taskFileLink(ctx: TaskFilesContext, taskId: string, fileId: string, options: { inline?: boolean } = {}): Promise<{ url: string; name: string; mime_type: string; expires_in: number | null }> {
  requirePermission(ctx, 'files.read', 'Opening task files needs permission to read files');
  const task = await loadTask(ctx, taskId);
  const file = await loadFile(ctx, task, fileId);
  if (actingForOf(ctx.access) && file.kind === 'email_attachment' && !(await views(ctx, [file])).length) throw notFound('Task file');
  const preview = file.kind === 'link' ? null : previewOf(file.mime_type, file.name);
  if (options.inline && !preview) throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'This file cannot be opened in the browser. Download it instead.');
  if (file.kind === 'link') return { url: file.url!, name: file.name, mime_type: file.mime_type, expires_in: null };
  const expiresIn = options.inline ? INLINE_SECONDS : DOWNLOAD_SECONDS;
  const sign = async (bucket: string, path: string) => {
    // trash-checked: a Storage bucket, not a table.
    const { data, error } = await pmStorage(ctx.db).from(bucket)
      .createSignedUrl(path, expiresIn, options.inline ? undefined : { download: file.name || true });
    if (error && isMissingObject(error)) throw notFound('Stored file');
    if (error || !data?.signedUrl) throw new ApiError(502, 'STORAGE_ERROR', 'Could not create a link');
    return data.signedUrl;
  };

  let url: string;
  if (file.kind === 'upload') {
    // Only ever the task's own project's objects.
    if (!file.storage_path?.startsWith(`${task.project_id}/`)) throw notFound('Stored file');
    url = await sign(TASK_FILES_BUCKET, file.storage_path);
  } else if (file.kind === 'email_attachment') {
    const { data: attachment, error } = await comms(ctx.db).from('attachments')
      .select('id, message_id, filename, content_type, storage_path, uploaded_at, skipped_reason').eq('id', file.email_attachment_id!).maybeSingle();
    if (error) throw error;
    if (!attachment?.storage_path || !attachment.uploaded_at || attachment.skipped_reason) {
      throw new ApiError(409, 'CONFLICT', 'This attachment was not stored, so there is nothing to open');
    }
    if (ctx.channel === 'api') {
      const { data: message, error: messageError } = await comms(ctx.db).from('messages')
        .select('inbox:inboxes!inner(agent_readable_types)').eq('id', attachment.message_id).single();
      if (messageError) throw messageError;
      const readableTypes = ((message.inbox as unknown as { agent_readable_types: string[] | null }).agent_readable_types ?? []);
      const kind = attachmentKind(attachment.content_type, attachment.filename);
      if (!readableTypes.includes(kind)) {
        throw forbidden('Agents cannot open this kind of attachment from its inbox', { reason: 'not_agent_readable', kind, agent_readable_types: readableTypes });
      }
    }
    url = await sign(INBOUND_EMAIL_BUCKET, attachment.storage_path);
  } else {
    const { data, error } = await ctx.db.from('entity_files')
      .select('id, entity_type, entity_id, file_url, deleted_at').eq('id', file.entity_file_id!).maybeSingle();
    if (error) throw error;
    if (!data || data.deleted_at || data.entity_type !== 'project' || data.entity_id !== task.project_id) throw notFound('Project file');
    // Project files live in the private entity-files bucket (an outside link opens as it is).
    const signed = await signStoredFileUrl(ctx.db, data.file_url, expiresIn, options.inline ? {} : { download: file.name || true });
    if (!signed) throw notFound('Stored file');
    url = signed;
  }
  return { url, name: file.name, mime_type: file.mime_type, expires_in: expiresIn };
}

/** The context for a v1 route: its actor client, the key's member and scopes. */
export function apiContext(ctx: { supabase: SupabaseClient; access: AccessContext; teamMemberId: string; scopes: string[]; assistantActions?: string[] }): TaskFilesContext {
  return { db: ctx.supabase, access: ctx.access, memberId: ctx.teamMemberId, channel: 'api', scopes: ctx.scopes, assistantActions: ctx.assistantActions };
}

export interface TaskFileCandidates {
  /** Stored attachments of the emails linked to the task, from inboxes the reader opens; newest email first. */
  email_attachments: {
    id: string;
    name: string;
    mime_type: string;
    file_size: number;
    preview: TaskFilePreview | null;
    message_id: string;
    thread_id: string;
    subject: string;
    received_at: string;
    added: boolean;
    /** The task's file holding it when added, so the picker can take it off again. */
    task_file_id: string | null;
    sha256: string | null;
    /**
     * How many conversations carry these bytes. A reply quoting a pasted
     * screenshot repeats it in the same conversation and does not count; a
     * signature logo turns up in every conversation with its sender.
     */
    conversation_count: number;
  }[];
  /** The live files on the task's project, newest first, at their own (public) address. */
  project_files: { id: string; name: string; mime_type: string; file_size: number; preview: TaskFilePreview | null; url: string; created_at: string; added: boolean; task_file_id: string | null }[];
}

/**
 * What can be added to the task without uploading: attachments of its emails
 * (screenshots pasted into the body included) and its project's files. A file
 * several emails carry (a reply sending it again) is listed once, from the
 * newest email. `added` marks what the task already has, a copied attachment
 * included.
 */
export async function taskFileCandidates(ctx: TaskFilesContext, taskId: string): Promise<TaskFileCandidates> {
  requirePermission(ctx, 'files.upload', 'Adding files to a task needs permission to upload files');
  const task = await loadTask(ctx, taskId);
  const [links, entityFiles, current] = await Promise.all([
    comms(ctx.db).from('task_links').select('message_id').eq('task_id', task.id),
    ctx.db.from('entity_files').select('id, name, file_url, mime_type, file_size, created_at')
      .eq('entity_type', 'project').eq('entity_id', task.project_id).is('deleted_at', null)
      .order('created_at', { ascending: false }).limit(200),
    ctx.db.from('task_files').select('id, kind, sha256, email_attachment_id, entity_file_id').eq('task_id', task.id).is('deleted_at', null),
  ]);
  if (links.error) throw links.error;
  if (entityFiles.error) throw entityFiles.error;
  if (current.error) throw current.error;
  // What the task holds, by source, to the task file holding it.
  const have = (current.data ?? []) as Pick<FileRow, 'id' | 'kind' | 'sha256' | 'email_attachment_id' | 'entity_file_id'>[];
  const haveAttachments = new Map(have.flatMap((row) => (row.email_attachment_id ? [[row.email_attachment_id, row.id] as const] : [])));
  const haveHashes = new Map(have.flatMap((row) => (row.kind === 'upload' && row.sha256 ? [[row.sha256, row.id] as const] : [])));
  const haveEntityFiles = new Map(have.flatMap((row) => (row.entity_file_id ? [[row.entity_file_id, row.id] as const] : [])));

  const email_attachments: TaskFileCandidates['email_attachments'] = [];
  const messageIds = [...new Set((links.data ?? []).map((row: { message_id: string }) => row.message_id))];
  if (messageIds.length) {
    const readable = await readableInboxes(ctx);
    const { data: messages, error } = await comms(ctx.db).from('messages')
      .select('id, inbox_id, thread_id, subject, received_at, status').in('id', messageIds);
    if (error) throw error;
    const scoped = (messages ?? []).filter(message => message.status !== 'receiving' && readable.has(message.inbox_id));
    const visible = await filterAssistantMail(ctx.db, ctx.access, scoped, message => message.thread_id);
    const open = new Map(visible.map(message => [message.id, message]));
    if (open.size) {
      const { data: attachments, error: attachmentError } = await comms(ctx.db).from('attachments')
        .select('id, message_id, position, filename, content_type, size_bytes, sha256, storage_path, uploaded_at, skipped_reason')
        .in('message_id', [...open.keys()]).not('storage_path', 'is', null).not('uploaded_at', 'is', null).is('skipped_reason', null);
      if (attachmentError) throw attachmentError;
      for (const attachment of attachments ?? []) {
        const message = open.get(attachment.message_id)!;
        const name = attachment.filename || 'attachment';
        const mime = cleanMime(attachment.content_type, name);
        email_attachments.push({
          id: attachment.id,
          name,
          mime_type: mime,
          file_size: Number(attachment.size_bytes ?? 0),
          preview: previewOf(mime, name),
          message_id: message.id,
          thread_id: message.thread_id,
          subject: message.subject,
          received_at: message.received_at,
          added: false,
          task_file_id: haveAttachments.get(attachment.id) ?? (attachment.sha256 ? haveHashes.get(attachment.sha256) : undefined) ?? null,
          sha256: attachment.sha256 as string | null,
          conversation_count: 1,
        });
      }
      // The same bytes from several emails are one file, shown with the email
      // that first sent it (a later one only quoted or repeated it), added if
      // any copy is, counting the conversations that carry it.
      email_attachments.sort((a, b) => a.received_at.localeCompare(b.received_at) || a.name.localeCompare(b.name));
      const byKey = new Map<string, (typeof email_attachments)[number]>();
      const threadsOf = new Map<string, Set<string>>();
      for (const row of email_attachments) {
        const key = row.sha256 ?? row.id;
        const kept = byKey.get(key);
        if (kept) kept.task_file_id ??= row.task_file_id;
        else byKey.set(key, row);
        threadsOf.set(key, (threadsOf.get(key) ?? new Set()).add(row.thread_id));
      }
      for (const [key, row] of byKey) {
        row.conversation_count = threadsOf.get(key)!.size;
        row.added = row.task_file_id !== null;
      }
      const firstSent = [...byKey.values()].sort((a, b) => b.received_at.localeCompare(a.received_at) || a.name.localeCompare(b.name));
      email_attachments.splice(0, email_attachments.length, ...firstSent);
    }
  }

  const project_files = ((entityFiles.data ?? []) as (Pick<EntityFileRow, 'id' | 'name' | 'file_url' | 'mime_type' | 'file_size'> & { created_at: string })[])
    .filter((file) => /^https?:\/\//.test(file.file_url))
    .map((file) => {
      const mime = cleanMime(file.mime_type, file.name);
      return {
        id: file.id,
        name: file.name,
        mime_type: mime,
        file_size: Number(file.file_size ?? 0),
        preview: previewOf(mime, file.name),
        url: file.file_url,
        created_at: file.created_at,
        added: haveEntityFiles.has(file.id),
        task_file_id: haveEntityFiles.get(file.id) ?? null,
      };
    });
  // Project files are private: the list carries signed links (one batch), so
  // its thumbnails and previews open without a request each. Anything left
  // unsigned keeps its stored address, which the app opens through the
  // checked route.
  const signed = await signStoredFileUrls(ctx.db, project_files.map((file) => file.url), CANDIDATE_LINK_SECONDS);
  for (const file of project_files) file.url = signed.get(file.url) ?? file.url;
  return { email_attachments, project_files };
}
