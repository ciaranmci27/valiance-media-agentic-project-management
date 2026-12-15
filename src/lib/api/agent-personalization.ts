import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { profileDraftOf, writingStyleOf, type ProfileSave, type ProfileView } from '@/lib/agent-personalization';
import { sniffImage } from '@/lib/brand/validate';
import { avatarUrlSchema } from '@/lib/schemas/profile';
import { pmStorage } from '@/lib/supabase/storage';
import { BUCKETS } from '@/lib/supabase/schema';
import { insertAuditRows } from './audit';
import { auditDoorFields, type AuditDoor } from './audit-door';
import { profilePreviewAvailability } from './profile-previews';
import type { SupabaseClient } from '@supabase/supabase-js';
import { callerChannel, type AgentCaller } from './agent-owners';
import { profileTarget } from './agent-profile-access';
import { ApiError, conflict, forbidden } from './errors';

const stale = () => conflict('This profile changed. Reload it before saving.');
const unavailable = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Could not confirm the save. Refresh this profile before trying again.');
const invalid = (message: string) => new ApiError(422, 'VALIDATION_ERROR', message);

async function snapshot(service: SupabaseClient, caller: AgentCaller, id: string, write: boolean) {
  const { member, access, personalAccess } = await profileTarget(service, caller, id, write);
  const readStyle = access.canEditStyle || personalAccess;
  const [{ data: prefs, error }, person] = await Promise.all([
    readStyle ? service.from('assistant_preferences').select('*').eq('agent_id', member.id).maybeSingle() : { data: null, error: null },
    personalAccess ? service.from('team_members').select('timezone').eq('id', access.delegateId).maybeSingle() : null,
  ]);
  if (error || person?.error) throw unavailable();
  // A handoff can replace all preferences between the first and second read.
  if (readStyle) {
    const { data, error: changed } = await service.from('team_members').select('delegate_of')
      .eq('id', member.id).eq('role', 'agent').maybeSingle();
    if (changed || !data || data.delegate_of !== access.delegateId) throw stale();
  }
  const { name, avatar, title, description, agent_role, timezone } = member;
  const before = {
    member: { name, avatar, title, description, agent_role, timezone },
    preferences: {
      tone: prefs?.tone ?? null, personality: prefs?.personality ?? null,
      avatar_tone: prefs?.avatar_tone ?? null, writing_style: prefs?.writing_style ?? null,
    },
  };
  const draft = profileDraftOf({
    ...member, timezone: person?.data?.timezone ?? timezone, description: access.personal && !readStyle ? null : description,
  }, prefs, access.personal);
  const revision = createHash('sha256').update(JSON.stringify([member.id, access, before, draft.timezone])).digest('hex');
  return { before, revision, draft, access, agentId: member.id as string };
}

export async function readAgentProfile(service: SupabaseClient, caller: AgentCaller, id: string): Promise<ProfileView> {
  const { before, revision, draft, access, agentId } = await snapshot(service, caller, id, false);
  return {
    agent_id: agentId, personal: access.personal, avatar_url: before.member.avatar || null, revision, draft,
    can_edit: access.canEdit, can_edit_style: access.canEditStyle, can_edit_timezone: access.canEditTimezone,
    preview: access.canEditStyle ? await profilePreviewAvailability(service, agentId)
      : { available: false, reason: 'Only the person editing the writing style can try a sample.', delivery: '' },
  };
}

/** A new file per save keeps a rejected edit from replacing the live photo. */
async function upload(service: SupabaseClient, agentId: string, picture: string) {
  const bytes = Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64');
  const image = sniffImage(bytes, 'light');
  // Allow room for the PNG headers on a 256 by 256 RGBA crop.
  if (!image || !['jpg', 'png'].includes(image.ext) || bytes.length > 270 * 1024
    || !picture.startsWith(`data:${image.contentType};base64,`)) throw invalid('Choose a JPEG or PNG up to 270 KB.');
  const bucket = pmStorage(service).from(BUCKETS.avatars);
  const path = `team/${agentId}/${randomUUID()}.${image.ext}`;
  const url = bucket.getPublicUrl(path).data.publicUrl;
  if (!avatarUrlSchema.safeParse(url).success) throw invalid('Check the public address for pictures.');
  const { error } = await bucket.upload(path, bytes, { upsert: false, contentType: image.contentType });
  if (error) throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'The picture did not upload. Please try again.');
  return url;
}

export function ownedPhoto(service: SupabaseClient, id: string, url: string): string | null {
  if (!url) return null;
  const clean = url.split('?')[0];
  const file = clean.split('/').at(-1) ?? '';
  const path = file === `${id}.jpg` ? `team/${id}.jpg` : `team/${id}/${file}`;
  if (file !== `${id}.jpg` && !/^[a-f0-9-]{36}\.(?:jpg|png)$/.test(file)) return null;
  const expected = pmStorage(service).from(BUCKETS.avatars).getPublicUrl(path).data.publicUrl;
  return clean === expected || clean === expected.replace('/public/pm-avatars/', '/public/avatars/') ? path : null;
}

async function removePhoto(service: SupabaseClient, id: string, avatar: string) {
  const path = ownedPhoto(service, id, avatar);
  if (!path) return;
  const { error } = await pmStorage(service).from(BUCKETS.avatars).remove([path]);
  if (error) console.error('[agent profile] previous photo cleanup failed', id);
}

export async function saveAgentProfile(service: SupabaseClient, caller: AgentCaller, id: string, input: ProfileSave, door?: AuditDoor) {
  const { before, revision, draft: old, access, agentId } = await snapshot(service, caller, id, true);
  if (revision !== input.revision) throw stale();
  const { draft, picture } = input;
  if (access.personal && draft.name.length > 60) throw invalid('Keep the name within 60 characters.');
  if (access.personal && draft.role !== old.role) throw forbidden('A personal assistant has no company role.');
  if (!access.canEditTimezone && draft.timezone !== old.timezone) throw forbidden('You cannot change this time zone.');
  if (!access.canEditStyle && Object.keys(old).some((field) =>
    field !== 'name' && field !== 'title' && draft[field as keyof typeof draft] !== old[field as keyof typeof old])) {
    throw forbidden('Only the person this assistant works for can change those preferences.');
  }
  // Appearance alone must not opt an existing assistant into new instructions.
  // Initials color lives with the preferences, so preserve the old voice there.
  let style = null;
  if (access.canEditStyle) {
    const writing = writingStyleOf(draft, access.personal);
    if (draft.note !== old.note || draft.purpose !== old.purpose || !isDeepStrictEqual(writing, writingStyleOf(old, access.personal))) {
      style = {
        writing_style: writing, personality: draft.note || null,
        tone: draft.tone === 'formal' ? 'formal' : draft.length === 'short' ? 'brief' : 'warm', avatar_tone: draft.color,
      };
    } else if (draft.color !== old.color) {
      style = {
        writing_style: before.preferences.writing_style ?? undefined, personality: before.preferences.personality,
        tone: before.preferences.tone ?? 'warm', avatar_tone: draft.color,
      };
    }
  }
  const avatar = picture === undefined ? before.member.avatar : picture ? await upload(service, agentId, picture) : '';
  const identity = {
    name: draft.name, title: draft.title || null, avatar,
    ...(access.personal ? {} : { description: draft.purpose || null, agent_role: draft.role || null }),
    ...(access.canEditTimezone ? { timezone: draft.timezone } : {}),
  };
  const { data, error } = await service.rpc('save_agent_profile', {
    p_agent: agentId, p_actor: caller.memberId, p_channel: callerChannel(caller), p_delegate: access.delegateId,
    p_before: before, p_identity: identity, p_style: style,
  });
  // Losing the response does not prove the transaction failed. Never delete
  // a potentially live picture or return database errors containing user text.
  if (error || !['ok', 'stale', 'denied'].includes(data)) throw unavailable();
  if (data !== 'ok') {
    if (picture) await removePhoto(service, agentId, avatar);
    if (data === 'denied') throw forbidden('You no longer manage this profile.');
    throw stale();
  }
  if (picture !== undefined && avatar !== before.member.avatar) await removePhoto(service, agentId, before.member.avatar);
  const { error: auditError } = await insertAuditRows(service, {
    method: 'PATCH', ...auditDoorFields(door, `/api/workspace/agents/${agentId}/profile`),
    entity_type: 'team_member', entity_id: agentId, team_member_id: caller.memberId, status_code: 200,
    request_body: { profile: true, picture_changed: picture !== undefined },
  });
  if (auditError) console.error('[agent profile] audit failed', agentId);
  return readAgentProfile(service, caller, agentId);
}
