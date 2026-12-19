import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { WriteReview } from '@/lib/agent-write-preview';
import { BUCKETS } from '@/lib/supabase/schema';
import { pmStorage } from '@/lib/supabase/storage';
import { accessAllowsProject, resolveMemberAccess } from './access';
import { assistantJobCaller } from './assistant-access';
import { requirePrivateSource } from './assistant-chat-source';
import { approvedDelivery } from './assistant-delivery';
import { digest, readPhoto, storePhoto } from './assistant-photo-storage';
import { assistantRouteActions } from './assistant-routes';
import { ApiError, badRequest, conflict, forbidden, notFound } from './errors';
import { withRequestMemo } from './request-memo';
import { liveTaskIds } from './task-guards';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
// Computed by PM, never supplied by a caller. Contains no provider reference,
// document name, original file content or private chat text.
const proof = z.object({ project: z.uuid(), binding: hash, original: hash, sha: hash }).strict();
export const sharePhotoSchema = z.object({
  request_id: z.uuid(), task_id: z.uuid().optional(), project_id: z.uuid().optional(), proof: proof.optional(),
}).strict().refine(body => Boolean(body.task_id) !== Boolean(body.project_id), 'Choose exactly one task or project.');
export const sharePhotoPath = /^\/api\/v1\/chat\/messages\/([a-f0-9-]{36})\/attachments\/(0|[1-9]\d?)\/share\/?$/i;
type Share = z.infer<typeof sharePhotoSchema>;
type Caller = { agent: string; person: string; key: string };
const changed = () => conflict('The photo or destination changed. Ask for a new request in your private chat.');

async function destination(db: SupabaseClient, caller: Caller, path: string, body: Share) {
  const { agent, person, key } = caller;
  const actions = assistantRouteActions('POST', path, body);
  if (!actions?.includes('files.upload')) throw forbidden();
  const [personAccess, agentAccess] = await Promise.all([
    resolveMemberAccess(db, person), assistantJobCaller(db, agent, actions, key, person, 'share-photo'),
  ]);
  const task = body.task_id
    ? await db.from('tasks').select('id,title,project_id,parent_task_id').eq('id', body.task_id).is('deleted_at', null).maybeSingle()
    : null;
  if (task?.error) throw task.error;
  const project = task?.data?.project_id ?? body.project_id;
  if (!project || !personAccess || !agentAccess || !accessAllowsProject(personAccess, project, 'app')
    || !accessAllowsProject(agentAccess.access, project, 'api')
    || (task?.data?.parent_task_id && !(await liveTaskIds(db, [task.data.id])).has(task.data.id))) throw notFound('Destination');
  const [record, paused] = await Promise.all([
    db.from('projects').select('id,name,status,is_home').eq('id', project).is('deleted_at', null).maybeSingle(),
    db.from('project_agents').select('agent_id').eq('project_id', project).eq('agent_id', agent).eq('status', 'paused').maybeSingle(),
  ]);
  if (record.error) throw record.error;
  if (paused.error) throw paused.error;
  if (!record.data || record.data.is_home || record.data.status === 'archived' || paused.data) throw notFound('Destination');
  return { project: record.data.id as string, name: record.data.name as string, task: task?.data?.title as string | undefined };
}

async function resolvePhoto(db: SupabaseClient, caller: Caller, path: string, body: Share, mode: 'current' | 'recent' | 'receipt') {
  const match = sharePhotoPath.exec(path);
  if (!match) throw notFound('Photo');
  const [, message, slot] = match;
  const index = Number(slot);
  const [{ source, request }, target] = await withRequestMemo(() => Promise.all([
    requirePrivateSource(db, caller.agent, caller.person, body.request_id, message, mode),
    destination(db, caller, path, body),
  ]));
  const attachment = source.attachments?.[index];
  if (!attachment?.ref || !['photo', 'document'].includes(attachment.kind)) throw notFound('Chat photo');
  const binding = digest(JSON.stringify([request.id, source.id, source.provider, source.identity_id, source.connection_id,
    source.conversation_id, source.thread_id, source.created_at, slot, attachment.ref, body.task_id, target.project, target.name, target.task]));
  // Names must still match at approval and publication. A later rename does
  // not change where the file was saved. Receipts verify its record and hash.
  if (body.proof && (target.project !== body.proof.project || (mode !== 'receipt' && binding !== body.proof.binding))) throw changed();
  return { source, target, binding, index };
}

export async function preparePhoto(db: SupabaseClient, caller: Caller, path: string, raw: unknown, requestId: string | null) {
  const body = sharePhotoSchema.parse(raw);
  if (body.proof) throw badRequest('Only the app can bind an approval to a photo.');
  if (path.endsWith('/') || [path, body.request_id, body.task_id, body.project_id].some(id => id && id !== id.toLowerCase())) {
    throw badRequest('Use lowercase photo and destination IDs and omit the trailing slash.');
  }
  if (requestId !== body.request_id) throw forbidden('Use the current private message.');
  const available = await db.from('agent_pending_writes').select('shared_photo_id,shared_photo_sha').limit(0);
  if (available.error) {
    if (['42703', 'PGRST204'].includes(available.error.code)) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Photo sharing needs the latest database update.', { reason: 'migration_pending' });
    }
    throw available.error;
  }
  const { source, target, binding, index } = await resolvePhoto(db, caller, path, body, 'current');
  const { original, sha } = await readPhoto(db, source, index);
  const bound = { ...body, proof: { project: target.project, binding, original, sha } };
  await resolvePhoto(db, caller, path, bound, 'current');
  return bound;
}

export async function reviewPhoto(db: SupabaseClient, caller: Caller, path: string, raw: unknown): Promise<WriteReview> {
  const body = sharePhotoSchema.parse(raw);
  if (!body.proof) throw changed();
  const { source, target, index } = await resolvePhoto(db, caller, path, body, 'recent');
  const provider = source.provider === 'app' ? 'PM' : source.provider === 'telegram' ? 'Telegram'
    : source.provider === 'slack' ? 'Slack' : 'Discord';
  return {
    action: 'share a private chat photo', hidden: [], photo: { message: source.id, index },
    rows: [
      { label: 'Private photo', value: provider + ' · Attachment ' + (index + 1) + ' · ' + new Date(source.created_at).toUTCString() },
      ...(target.task ? [{ label: 'Task', value: target.task }] : []),
      { label: 'Project', value: target.name },
      { label: 'Who can see it', value: 'People and agents with file access to this project, now or later. The photo stays off the client portal.' },
    ],
  };
}

export async function sharePhoto(db: SupabaseClient, caller: Caller, path: string, body: Share, write: string) {
  if (!body.proof) throw changed();
  const { agent, person, key } = caller;
  await approvedDelivery(db, agent, person, write);
  const { source, index } = await resolvePhoto(db, caller, path, body, 'recent');
  const image = await readPhoto(db, source, index);
  if (image.original !== body.proof.original || image.sha !== body.proof.sha) throw changed();
  // Recheck after each slow boundary. The final transaction locks the
  // original request, exact target and approval before publishing the row.
  const { target } = await resolvePhoto(db, caller, path, body, 'recent');
  const stored = await storePhoto(db, target.project, !!body.task_id, image);
  await resolvePhoto(db, caller, path, body, 'recent');
  const { data, error } = await db.rpc('save_assistant_photo', {
    p_write: write, p_agent: agent, p_person: person, p_key: key, p_body: body, p_path: path,
    p_message: source.id, p_index: index, p_ref_sha: digest(source.attachments[index].ref),
    p_project_name: target.name, p_title: target.task ?? null, p_bytes: image.bytes.length,
    p_mime: image.mime, p_name: image.name, p_object: stored.path, p_url: stored.url,
  });
  if (error?.message === 'PHOTO_CHANGED') throw changed();
  if (error) throw error;
  if (!z.uuid().safeParse(data).success) throw new ApiError(500, 'INTERNAL_ERROR', 'Could not verify the saved photo.');
  return { id: data as string, status: 'attached' as const, project_id: target.project, ...(body.task_id ? { task_id: body.task_id } : {}) };
}

export async function checkAssistantPhotoReceipt(db: SupabaseClient, agent: string, person: string, write: string, requestId: string) {
  const { data: row, error } = await db.from('agent_pending_writes').select('path,body,api_key_id,shared_photo_id,shared_photo_sha')
    .eq('id', write).eq('principal_id', person).eq('agent_id', agent).maybeSingle();
  if (error) throw error;
  if (!row?.shared_photo_id) return null;
  const body = sharePhotoSchema.parse(row.body);
  if (!body.proof || body.proof.sha !== row.shared_photo_sha || body.request_id !== requestId) throw changed();
  const { target } = await resolvePhoto(db, { agent, person, key: row.api_key_id }, row.path, body, 'receipt');
  const file = body.task_id
    ? await db.from('task_files').select('id').eq('id', row.shared_photo_id).eq('task_id', body.task_id)
      .eq('kind', 'upload').eq('sha256', body.proof.sha).eq('storage_path', target.project + '/' + body.proof.sha).is('deleted_at', null).maybeSingle()
    : await db.from('entity_files').select('id,file_url').eq('id', row.shared_photo_id).eq('entity_type', 'project')
      .eq('entity_id', target.project).eq('visibility', 'internal').is('deleted_at', null).maybeSingle();
  if (file.error) throw file.error;
  if (!file.data) throw changed();
  if ('file_url' in file.data) {
    const path = 'project/' + target.project + '/0-' + body.proof.sha + '.';
    const bucket = pmStorage(db).from(BUCKETS.entityFiles);
    const url = file.data.file_url;
    if (!['jpg', 'png', 'webp'].some(ext => url === bucket.getPublicUrl(path + ext).data.publicUrl)) throw changed();
  }
  return { id: file.data.id as string, status: 'attached' as const, project_id: target.project, ...(body.task_id ? { task_id: body.task_id } : {}) };
}
