import 'server-only';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { sniffFile } from '@/lib/chat/app-files';
import { assertUuid, loadAccessibleMessage } from '@/lib/communications/agent-access';
import { attachmentKind } from '@/lib/communications/attachments';
import { comms } from '@/lib/communications/db';
import { parseStoredFileUrl } from '@/lib/storage/stored-file-url';
import { BUCKETS, LEGACY_BUCKET } from '@/lib/supabase/schema';
import { cleanMime } from '@/lib/task-files/service';
import { accessAllowsProject } from './access';
import { assistantJobCaller } from './assistant-access';
import { requirePrivateRequest } from './assistant-chat-source';
import { ApiError, forbidden, notFound } from './errors';
import type { ApiContext } from './middleware';
import { apiRequestContext } from './request-context';
import { withRequestMemo } from './request-memo';
import { liveTaskIds } from './task-guards';

type Target = { taskId: string; fileId: string } | { messageId: string; attachmentId: string };
type Reader = Pick<ApiContext, 'supabase' | 'access' | 'teamMemberId' | 'assistantActions'>;
type Source = {
  id: string;
  bucket: typeof BUCKETS.taskFiles | typeof BUCKETS.entityFiles | typeof BUCKETS.inboundEmail;
  path: string;
  sha256: string | null;
  size: number;
  type: string;
};

const MAX_BYTES = 8 * 1024 * 1024;
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf',
  'text/plain', 'text/csv', 'text/markdown', 'text/tab-separated-values']);
const unsupported = () => new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Only JPEG, PNG, WebP, PDF or UTF-8 text can be read.');
const tooLarge = () => new ApiError(413, 'PAYLOAD_TOO_LARGE', 'This file exceeds 8 MiB.', { max_bytes: MAX_BYTES });
const changed = () => new ApiError(409, 'CONFLICT', 'The original file could not be verified.');

async function mailSource(ctx: Reader, attachmentId: string, messageId?: string): Promise<Source> {
  if (!ctx.assistantActions?.includes('inbox.read')) throw forbidden('Reading inbox attachments is unavailable.');
  const db = comms(ctx.supabase);
  let query = db.from('attachments').select('id,message_id,file_id,filename,content_type,size_bytes,sha256,storage_path,uploaded_at,skipped_reason')
    .eq('id', assertUuid(attachmentId, 'attachment id'));
  if (messageId !== undefined) query = query.eq('message_id', assertUuid(messageId, 'message id'));
  const { data: file, error } = await query.maybeSingle();
  if (error) throw error;
  if (!file || !file.uploaded_at || file.skipped_reason) throw notFound('Attachment');
  // A task's link never substitutes for the current share, selection and thread checks.
  const message = await loadAccessibleMessage(ctx.supabase, ctx.teamMemberId, ctx.access, file.message_id);
  const { data: inbox, error: inboxError } = await db.from('inboxes').select('agent_readable_types')
    .eq('id', message.inbox_id).maybeSingle();
  if (inboxError) throw inboxError;
  if (!inbox) throw notFound('Attachment');
  if (!inbox.agent_readable_types?.includes(attachmentKind(file.content_type, file.filename))) {
    throw forbidden('Agents cannot open this kind of attachment in this inbox.');
  }
  // Old attachments have their own object. New ones refer to a live copy in this inbox.
  const path = file.file_id ? `${message.inbox_id}/files/${file.file_id}` : `${message.inbox_id}/${message.id}/${file.id}`;
  if (file.storage_path !== path || !file.sha256) throw notFound('Attachment');
  if (file.file_id) {
    const { data: copy, error: copyError } = await db.from('files').select('id')
      .eq('id', file.file_id).eq('inbox_id', message.inbox_id).eq('storage_path', path)
      .eq('sha256', file.sha256).eq('size_bytes', file.size_bytes)
      .not('stored_at', 'is', null).is('deleting_at', null).maybeSingle();
    if (copyError) throw copyError;
    if (!copy) throw notFound('Attachment');
  }
  return { id: message.id + '/' + file.id, bucket: BUCKETS.inboundEmail, path, sha256: file.sha256,
    size: Number(file.size_bytes), type: cleanMime(file.content_type, file.filename) };
}

async function source(ctx: Reader, target: Target): Promise<Source> {
  if (!ctx.assistantActions?.includes('files.read')) throw forbidden('File reading is unavailable.');
  if ('messageId' in target) return mailSource(ctx, target.attachmentId, target.messageId);
  if (!ctx.assistantActions.includes('tasks.read')) throw forbidden('Task reading is unavailable.');
  const taskId = assertUuid(target.taskId, 'task id');
  const fileId = assertUuid(target.fileId, 'file id');
  const [task, result] = await Promise.all([
    ctx.supabase.from('tasks').select('id,project_id,parent_task_id,project:projects!inner(id)')
      .eq('id', taskId).is('deleted_at', null).is('project.deleted_at', null).maybeSingle(),
    ctx.supabase.from('task_files').select('id,kind,storage_path,sha256,name,mime_type,file_size,entity_file_id,email_attachment_id')
      .eq('id', fileId).eq('task_id', taskId).is('deleted_at', null).maybeSingle(),
  ]);
  if (task.error) throw task.error;
  if (result.error) throw result.error;
  const project = task.data?.project_id;
  const file = result.data;
  if (!file || !project || !accessAllowsProject(ctx.access, project, 'api')
    || (task.data?.parent_task_id && !(await liveTaskIds(ctx.supabase, [taskId])).has(taskId))) throw notFound('Task file');

  if (file.kind === 'email_attachment') return mailSource(ctx, file.email_attachment_id);
  if (file.kind === 'upload') {
    if (!file.sha256 || !/^[a-f0-9]{64}$/.test(file.sha256) || file.storage_path !== `${project}/${file.sha256}`) throw notFound('Task file');
    return { id: file.id, bucket: BUCKETS.taskFiles, path: file.storage_path, sha256: file.sha256,
      size: Number(file.file_size), type: cleanMime(file.mime_type, file.name) };
  }
  if (file.kind !== 'project_file') throw notFound('Task file');
  const { data: entity, error } = await ctx.supabase.from('entity_files').select('id,file_url,name,mime_type,file_size')
    .eq('id', file.entity_file_id).eq('entity_type', 'project').eq('entity_id', project).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  const stored = process.env.NEXT_PUBLIC_SUPABASE_URL && parseStoredFileUrl(entity?.file_url);
  if (!entity || !stored || stored.bucket !== BUCKETS.entityFiles) throw notFound('Project file');
  // These URLs can also be supplied through the entity files API. Accept
  // only a PM upload in this exact project, never a caller-provided URL.
  const url = new URL(entity.file_url);
  const [kind, owner, name, extra] = stored.path.split('/');
  if (url.search || url.hash || url.username || url.password || kind !== 'project' || owner !== project
    || extra !== undefined || !/^\d+-[^%?#]+$/.test(name)) throw notFound('Project file');
  return { id: entity.id, bucket: BUCKETS.entityFiles, path: `project/${project}/${encodeURIComponent(name)}`, sha256: null,
    size: Number(entity.file_size), type: cleanMime(entity.mime_type, entity.name) };
}

function missingObject(error: unknown): boolean {
  // Supabase's stream builder keeps the HTTP response on originalError.
  const status = (error as { originalError?: { status: number } } | null)?.originalError?.status;
  return status === 400 || status === 404;
}

async function download(ctx: ApiContext, file: Source) {
  if (!TYPES.has(file.type)) throw unsupported();
  if (!Number.isSafeInteger(file.size) || file.size < 1) throw changed();
  if (file.size > MAX_BYTES) throw tooLarge();
  const options = { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(15_000)]), cache: 'no-store', redirect: 'error' } as const;
  // pmStorage's compatibility wrapper buffers whole blobs. Stream with a hard
  // bound and allow the old bucket only for a missing, hash-verified object.
  const bytes = new Uint8Array(file.size);
  const get = (bucket: string) => ctx.supabase.storage.from(bucket).download(file.path, {}, options).asStream();
  try {
    let result = await get(file.bucket);
    if (file.sha256 && missingObject(result.error)) result = await get(LEGACY_BUCKET[file.bucket]);
    if (missingObject(result.error)) throw notFound('Stored file');
    if (result.error || !result.data) throw new Error();
    const reader = result.data.getReader();
    let offset = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (offset + value.byteLength > file.size) throw changed();
        bytes.set(value, offset);
        offset += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    if (offset !== file.size) throw changed();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'STORAGE_ERROR', 'Could not read the stored file.');
  }
  if (file.sha256 && createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw changed();
  const actual = sniffFile(bytes, '').mime_type;
  if (file.type.startsWith('text/')) {
    if (actual !== 'text/plain' || bytes.includes(0)) throw unsupported();
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw unsupported();
    }
    if (/<(?:!doctype|\?xml|svg|html|script|iframe|object|embed)\b/i.test(text)) throw unsupported();
  } else if (actual !== file.type) throw unsupported();
  return bytes;
}

/** No URL leaves PM. Repeat the current request, grant and source checks
 * after the storage read, before the first byte can leave the server. */
export async function privateFileContent(ctx: ApiContext, target: Target): Promise<Response> {
  const { supabase, teamMemberId, principalId, apiKeyId } = ctx;
  if (!ctx.principalPersonal || !principalId || ctx.access.role !== 'agent' || ctx.access.principal_id !== principalId
    || ctx.headers.has('X-Act-For') || apiRequestContext.getStore()?.actFor != null) throw forbidden('A direct personal assistant request is required.');
  const request = assertUuid(ctx.headers.get('X-PM-Chat-Message-Id'), 'X-PM-Chat-Message-Id');
  await requirePrivateRequest(supabase, teamMemberId, principalId, request);
  const file = await source(ctx, target);
  const bytes = await download(ctx, file);
  const actions = ['files.read'];
  if ('taskId' in target) actions.push('tasks.read');
  if (file.bucket === BUCKETS.inboundEmail) actions.push('inbox.read');
  await withRequestMemo(async () => {
    const actor = await assistantJobCaller(supabase, teamMemberId, actions, apiKeyId, principalId);
    if (!actor) throw forbidden();
    const current = await source({ ...ctx, access: actor.access, assistantActions: actions }, target);
    if (!isDeepStrictEqual(current, file)) throw changed();
    await requirePrivateRequest(supabase, teamMemberId, principalId, request);
  });
  return new Response(bytes, { headers: {
    'Cache-Control': 'private, no-store',
    'Content-Disposition': 'attachment',
    'Content-Type': file.type,
    'Content-Length': String(bytes.byteLength),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  } });
}
