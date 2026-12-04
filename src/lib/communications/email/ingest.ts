import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { trustedAuthservIds } from './auth-results';
import { ATTACHED_HEAD_BYTES, fromRfc822Head, inlineForwardedSender, isAttachedMessage, type ForwardedSender } from './forwarded';
import { threadProjectDecision } from '../mapping';
import { mapAddresses } from '../map-addresses';
import type { InboundEmail, InboundFile } from './normalized';
import { prepareEmail, readableBody, type PreparedEmail } from './prepare';
import { canRepeatAlert, filterRepeatAlert, REPEAT_ALERT_HOURS, repeatAlertKey, sameAlertText, sortEmail, type MailTopic, type SenderRule } from '../sorting';
import { UNSUBSCRIBE_FOOTER_REASON } from './auto-mail';
import { readRules, ruleAppliesTo } from '../sender-rules';
import { chooseThread, referencedIds, THREAD_SUBJECT_WINDOW_DAYS, type SubjectThread } from './threading';
import { trashedProjectIds } from '@/lib/supabase/trash';
import { comms } from '@/lib/communications/db';
import { INBOUND_EMAIL_BUCKET, MAX_OBJECT_BYTES } from './storage-limits';
import { verifiedTeamSender, type TeamMemberRow } from './team-sender';
import { ingestMeetingPackage } from '../meeting/ingest';
import { meetingEmailOf, meetingPackageFromEmail, memberCanReadInbox, type MeetingEmail } from '../meeting/email';
import { pmStorage } from '@/lib/supabase/storage';
import { senderStandingFor } from './standing-facts';

/**
 * The provider-agnostic ingestion core. A transport hands it one received
 * email (InboundEmail); for each inbox the email was delivered to it:
 * 1. creates the message, recipient and attachment rows (status receiving),
 *    idempotent on the provider id and on (inbox, Message-ID);
 * 2. while the inbox is not verified yet, if the subject carries its
 *    verification code, marks the inbox verified and deletes the message
 *    (files first, then the row): it never reaches an agent. Once verified,
 *    such an email is ordinary mail;
 * 3. copies the raw .eml and each attachment within the size cap into the
 *    private bucket, server-side, hashing as it reads, and records size and
 *    SHA-256 per file (a retry resumes with the files not yet stored). An
 *    attachment is stored once per inbox: it points at the inbox's copy of
 *    its bytes (email_files), uploaded only when there is none yet, so a
 *    signature logo or a screenshot a reply quotes again adds nothing;
 * 4. threads, maps and files the message as new or ignored. The visible
 *    sender decides the project, unless it is a verified teammate: then a
 *    forward maps by its original sender, and a teammate's own email
 *    copied to the inbox maps by the client addresses in To and Cc.
 * Any failure throws, so the transport answers non-2xx and the provider
 * retries; rows exist before their files, so nothing is ever orphaned, and
 * a message left in receiving is cleaned up by retention, files first.
 * A file that keeps failing does not hold its message back for long: from
 * the FILE_GIVE_UP_FAILURES-th failed run, or once the message is
 * FILE_GIVE_UP_AGE_MINUTES old, it is skipped (download_failed) and the
 * email arrives without it (email_files_failed).
 * Nothing here sends email.
 */

export { INBOUND_EMAIL_BUCKET, MAX_OBJECT_BYTES } from './storage-limits';
const MIB = 1024 * 1024;
/**
 * Failed runs, or the age, after which a file that will not download or
 * store is given up on. Resend retries a failed webhook for about a day
 * (5 s, 5 min, 30 min, 2 h, 5 h, 10 h), so the fifth run is about 2.5 hours
 * in; retention deletes a message still receiving after 24 hours.
 */
export const FILE_GIVE_UP_FAILURES = 5;
export const FILE_GIVE_UP_AGE_MINUTES = 6 * 60;

export type InboxOutcome =
  | { inbox_id: string; email_id: string; outcome: 'completed'; status: string; thread_id: string }
  | { inbox_id: string; email_id: string; outcome: 'already_complete'; status: string }
  | { inbox_id: string; outcome: 'verified' };

export type IngestResult =
  | { kind: 'no_inbox'; delivered_to: string[] }
  | { kind: 'ingested'; inboxes: InboxOutcome[] };

interface InboxRow {
  id: string;
  address: string;
  routing_address: string;
  enabled: boolean;
  max_attachment_mb: number;
  verification_code: string;
  verified_at: string | null;
  filter_auto_mail: boolean;
}

interface StartRpcResult {
  created: boolean;
  message: { id: string; inbox_id: string; status: string; raw_storage_path: string | null; raw_uploaded_at: string | null };
  attachments: {
    id: string; position: number; filename: string; content_type: string; size_bytes: number | null;
    provider_attachment_id: string | null; storage_path: string | null; skipped_reason: string | null; uploaded_at: string | null;
    /** The shared copy it points at (email_files); null for a file stored the old way or not stored. */
    file_id: string | null;
  }[];
}

/** Records the newest ingestion failure on the inbox, for the settings status. Best effort. */
export async function recordInboxError(supabase: SupabaseClient, inboxId: string, message: string): Promise<void> {
  const { error } = await comms(supabase)
    .from('inboxes')
    .update({ last_error: message.slice(0, 1000), last_error_at: new Date().toISOString() })
    .eq('id', inboxId);
  if (error) console.error('[inbound-email] could not record inbox error', error);
}

/** A project's own address: its mail goes to inbox_id, filed on project_id. */
interface ProjectAddressRow {
  id: string;
  project_id: string;
  inbox_id: string;
  routing_address: string;
  public_address: string | null;
}

/**
 * One inbox the email goes to, the project address that sends it there, if
 * any, and every project address of that inbox it matched (the scope's
 * endpoint basis: mail to two project addresses may touch both projects).
 */
interface InboxTarget {
  inbox: InboxRow;
  projectAddress: ProjectAddressRow | null;
  viaAddressIds: string[];
}

const INBOX_COLUMNS = 'id, address, routing_address, enabled, max_attachment_mb, verification_code, verified_at, filter_auto_mail';

/**
 * Where an email goes. Every address it was delivered to (the provider's to,
 * cc, bcc and received_for, then the To and Cc headers, in that order) is
 * looked up, case-insensitively, against inbox routing addresses and enabled
 * project addresses. A forwarded message usually names only the public
 * address in its headers; the routing address then arrives in received_for
 * (the `for` clause of the receiving server's Received header). Public
 * addresses never match: mail for an unknown routing address, a disabled
 * project address, or a disabled inbox is not stored.
 *
 * Each matched inbox takes the email once. When project addresses match, the
 * one that comes first in that recipient order files the project on a new
 * conversation; every matched one is recorded on the message, so its scope
 * reaches each of their projects. An inbox's own routing address never
 * outranks a project address (it names no project). Project addresses on
 * different inboxes each deliver a copy with their own project.
 */
async function matchInboxes(supabase: SupabaseClient, prepared: PreparedEmail): Promise<InboxTarget[]> {
  const headerAddresses = prepared.recipients.filter((r) => r.kind === 'to' || r.kind === 'cc').map((r) => r.address);
  const lookup = [...new Set([...prepared.deliveredTo, ...headerAddresses])];
  if (lookup.length === 0) return [];
  const [direct, addressed] = await Promise.all([
    comms(supabase).from('inboxes').select(INBOX_COLUMNS).in('routing_address', lookup),
    comms(supabase).from('endpoints').select('id, project_id, inbox_id, routing_address, public_address')
      .in('routing_address', lookup).eq('enabled', true),
  ]);
  if (direct.error) throw direct.error;
  if (addressed.error) throw addressed.error;
  const rank = (address: string) => lookup.indexOf(address);
  const projectAddresses = ((addressed.data ?? []) as ProjectAddressRow[]).sort((a, b) => rank(a.routing_address) - rank(b.routing_address));

  const inboxes = new Map(((direct.data ?? []) as InboxRow[]).map((inbox) => [inbox.id, inbox]));
  const missing = [...new Set(projectAddresses.map((row) => row.inbox_id))].filter((id) => !inboxes.has(id));
  if (missing.length) {
    const { data, error } = await comms(supabase).from('inboxes').select(INBOX_COLUMNS).in('id', missing);
    if (error) throw error;
    for (const inbox of (data ?? []) as InboxRow[]) inboxes.set(inbox.id, inbox);
  }

  // Each inbox in the order its first matching address appears.
  const targets = new Map<string, { target: InboxTarget; position: number }>();
  const reach = (inbox: InboxRow | undefined, position: number, projectAddress: ProjectAddressRow | null) => {
    if (!inbox?.enabled) return;
    const existing = targets.get(inbox.id);
    if (!existing) {
      targets.set(inbox.id, { target: { inbox, projectAddress, viaAddressIds: projectAddress ? [projectAddress.id] : [] }, position });
      return;
    }
    existing.position = Math.min(existing.position, position);
    if (!existing.target.projectAddress && projectAddress) existing.target.projectAddress = projectAddress;
    if (projectAddress && !existing.target.viaAddressIds.includes(projectAddress.id)) existing.target.viaAddressIds.push(projectAddress.id);
  };
  // Mail to the address of a project in Trash still lands in the inbox (never
  // lost), just not filed to that project.
  const trashed = projectAddresses.length ? new Set(await trashedProjectIds(supabase)) : new Set<string>();
  for (const row of projectAddresses) {
    reach(inboxes.get(row.inbox_id), rank(row.routing_address), trashed.has(row.project_id) ? null : row);
  }
  for (const inbox of (direct.data ?? []) as InboxRow[]) reach(inbox, rank(inbox.routing_address), null);
  return [...targets.values()].sort((a, b) => a.position - b.position).map((entry) => entry.target);
}

export async function ingestInbound(supabase: SupabaseClient, email: InboundEmail): Promise<IngestResult> {
  // Our own domains, so mail forwarded through them keeps the original's verdict.
  const { data: domainRows, error: domainError } = await comms(supabase).from('own_domains').select('domain');
  if (domainError) throw domainError;
  const ownDomains = ((domainRows ?? []) as { domain: string }[]).map((row) => row.domain);
  const prepared = prepareEmail(email, { trustedAuthservIds: trustedAuthservIds(), ownDomains });
  const targets = await matchInboxes(supabase, prepared);
  if (targets.length === 0) {
    // Logged only: there is no inbox to record it on, and nothing is stored.
    console.warn(`[inbound-email] no enabled inbox or project address for ${prepared.deliveredTo.join(', ') || 'no recipients'}`);
    return { kind: 'no_inbox', delivered_to: prepared.deliveredTo };
  }
  // The meeting script's email: a meeting in each inbox its teammate can read, an email elsewhere.
  const meeting = await meetingEmailOf(supabase, email, prepared);
  let meetingBytes: Promise<Buffer | null> | null = null;
  const outcomes: InboxOutcome[] = [];
  for (const { inbox, projectAddress, viaAddressIds } of targets) {
    try {
      const asMeeting = meeting && await memberCanReadInbox(supabase, meeting.member.id, inbox.id)
        ? await ingestMeetingEmail(supabase, inbox, meeting, prepared, () => (meetingBytes ??= readMeetingFile(meeting)))
        : null;
      outcomes.push(asMeeting ?? await ingestIntoInbox(supabase, inbox, projectAddress, viaAddressIds, email, prepared));
    } catch (error) {
      await recordInboxError(supabase, inbox.id, `Could not take in ${email.provider} email ${email.provider_email_id}: ${(error as Error).message}`);
      throw error;
    }
  }
  return { kind: 'ingested', inboxes: outcomes };
}

/** The meeting file's bytes, once per email; null when larger than any inbox stores. */
async function readMeetingFile(meeting: MeetingEmail): Promise<Buffer | null> {
  const read = await readCapped(await fetchFile(meeting.file.source, `meeting file ${meeting.data.file}`), MAX_OBJECT_BYTES);
  return read?.bytes ?? null;
}

/**
 * The meeting script's email recorded as the meeting package it carries.
 * Null, so it is taken in as an ordinary email instead, when its file is
 * larger than this inbox stores or its words do not make a valid package.
 */
async function ingestMeetingEmail(
  supabase: SupabaseClient,
  inbox: InboxRow,
  meeting: MeetingEmail,
  prepared: PreparedEmail,
  bytes: () => Promise<Buffer | null>,
): Promise<InboxOutcome | null> {
  const file = await bytes();
  if (!file || file.byteLength > Math.min(inbox.max_attachment_mb * MIB, MAX_OBJECT_BYTES)) return null;
  const meetingPackage = meetingPackageFromEmail(meeting.data, inbox.id, file.toString('utf8'));
  if (!meetingPackage) return null;
  const outcome = await ingestMeetingPackage(supabase, meetingPackage, meeting.member.id, {
    ...prepared.message.auth,
    trust: 'trusted',
    delivered_as: 'meeting_email',
  });
  return outcome.already_complete
    ? { inbox_id: inbox.id, email_id: outcome.message_id, outcome: 'already_complete', status: outcome.status }
    : { inbox_id: inbox.id, email_id: outcome.message_id, outcome: 'completed', status: outcome.status, thread_id: outcome.conversation_id };
}

/**
 * Reads a response body up to `cap` bytes, hashing as it goes; null when
 * larger. A body shorter or longer than its Content-Length is an error (a
 * cut-off download must never be stored as the file). Downloads ask for
 * identity encoding; if a server compresses anyway, fetch decodes the body
 * and Content-Length counts the compressed bytes, so it is not compared.
 */
export async function readCapped(response: Response, cap: number): Promise<{ bytes: Buffer; sha256: string } | null> {
  const header = response.headers.get('content-length');
  const encoding = (response.headers.get('content-encoding') ?? '').trim().toLowerCase();
  const declared = header === null || (encoding !== '' && encoding !== 'identity') ? null : Number(header);
  if (declared !== null && Number.isFinite(declared) && declared > cap) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  const hash = createHash('sha256');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) return { bytes: Buffer.alloc(0), sha256: hash.digest('hex') };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > cap) return null;
      hash.update(value);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (declared !== null && Number.isFinite(declared) && declared !== size) {
    throw new Error(`download was ${size} bytes, Content-Length said ${declared}`);
  }
  return { bytes: Buffer.concat(chunks), sha256: hash.digest('hex') };
}

async function fetchFile(file: InboundFile, label: string): Promise<Response> {
  const response = await file.fetch();
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${label} download answered ${response.status}`);
  }
  return response;
}

async function upload(supabase: SupabaseClient, path: string, bytes: Buffer, contentType: string): Promise<void> {
  const { error } = await pmStorage(supabase).from(INBOUND_EMAIL_BUCKET).upload(path, bytes, {
    contentType: contentType || 'application/octet-stream',
    // A row owns this path: a retry after a partial run, or two emails
    // storing the same new copy at once, write the same bytes.
    upsert: true,
  });
  if (error) throw new Error(`storing ${path} failed: ${error.message}`);
}

/**
 * Stores every file not stored yet. Each file is tried on its own, so one
 * that fails does not stop the others. When any failed, the run is counted
 * (email_files_failed): early on it throws so the provider retries; once
 * the files are given up on, they are skipped and the message completes.
 */
async function storeFiles(supabase: SupabaseClient, inbox: InboxRow, email: InboundEmail, started: StartRpcResult): Promise<void> {
  const message = started.message;
  // Each message names its file (fetchFile, upload).
  const failed: string[] = [];
  const failedAttachmentIds: string[] = [];
  let rawFailed = false;

  if (message.raw_storage_path && !message.raw_uploaded_at && email.raw) {
    let read: { bytes: Buffer; sha256: string } | null = null;
    try {
      read = await readCapped(await fetchFile(email.raw, 'raw message'), MAX_OBJECT_BYTES);
      if (read) await upload(supabase, message.raw_storage_path, read.bytes, 'message/rfc822');
    } catch (error) {
      rawFailed = true;
      failed.push((error as Error).message);
    }
    if (!rawFailed) {
      // Too large for the bucket (read null): the parsed bodies and attachments still stand.
      const { error } = await comms(supabase).from('messages').update(read
        ? { raw_size_bytes: read.bytes.byteLength, raw_sha256: read.sha256, raw_uploaded_at: new Date().toISOString() }
        : { raw_storage_path: null }).eq('id', message.id);
      if (error) throw error;
    }
  } else if (message.raw_storage_path && !message.raw_uploaded_at && !email.raw) {
    const { error } = await comms(supabase).from('messages').update({ raw_storage_path: null }).eq('id', message.id);
    if (error) throw error;
  }

  const cap = Math.min(inbox.max_attachment_mb * MIB, MAX_OBJECT_BYTES);
  for (const row of started.attachments) {
    // Pending: not stored and not skipped.
    if (row.uploaded_at || row.skipped_reason) continue;
    let read: { bytes: Buffer; sha256: string } | null;
    try {
      // By the provider's id; for the same message delivered again under other
      // ids, by position when the filename agrees.
      const byPosition = email.attachments[row.position];
      const source = email.attachments.find((a) => a.provider_attachment_id && a.provider_attachment_id === row.provider_attachment_id)
        ?? (byPosition && (byPosition.filename ?? '') === row.filename ? byPosition : undefined);
      if (!source) throw new Error(`attachment ${row.position} is no longer offered by the provider`);
      read = await readCapped(await fetchFile(source.source, `attachment ${row.position}`), cap);
      if (read) {
        // The inbox's copy of these bytes, uploaded only when it is new.
        const { data: claimed, error: claimError } = await comms(supabase).rpc('claim_file', {
          p_attachment_id: row.id,
          p_sha256: read.sha256,
          p_size_bytes: read.bytes.byteLength,
        });
        if (claimError) throw new Error(`attachment ${row.position} could not be recorded: ${claimError.message}`);
        const copy = claimed as { storage_path: string; stored: boolean };
        if (!copy.stored) await upload(supabase, copy.storage_path, read.bytes, row.content_type);
      }
    } catch (error) {
      failedAttachmentIds.push(row.id);
      failed.push((error as Error).message);
      continue;
    }
    if (!read) {
      const { error } = await comms(supabase).from('attachments')
        .update({ storage_path: null, file_id: null, skipped_reason: 'over_size_cap' }).eq('id', row.id);
      if (error) throw error;
      continue;
    }
    if (row.size_bytes != null && Number(row.size_bytes) !== read.bytes.byteLength) {
      // The stored size is the real one; the listing's figure is informational.
      console.warn(`[inbound-email] attachment ${row.id} is ${read.bytes.byteLength} bytes; the provider listed ${row.size_bytes}`);
    }
    // The attachment is stored at its copy's path, with the copy's hash and size.
    const { error } = await comms(supabase).rpc('file_stored', { p_attachment_id: row.id });
    if (error) throw error;
  }

  if (failed.length === 0) return;
  const summary = failed.join('; ');
  const { data, error } = await comms(supabase).rpc('files_failed', {
    p_message_id: message.id,
    p_attachment_ids: failedAttachmentIds,
    p_raw: rawFailed,
    p_max_failures: FILE_GIVE_UP_FAILURES,
    p_max_age_minutes: FILE_GIVE_UP_AGE_MINUTES,
  });
  if (error) throw error;
  const outcome = data as { receiving: boolean; gave_up: boolean; failures: number };
  if (!outcome.gave_up) throw new Error(summary);
  // Delivered without those files: the thread shows them as not stored, and
  // the inbox status says why.
  const what = failedAttachmentIds.length === 0 ? 'its original .eml' : failedAttachmentIds.length === 1 ? '1 attachment' : `${failedAttachmentIds.length} attachments`;
  await recordInboxError(supabase, inbox.id, `An email arrived without ${what} after ${outcome.failures} failed tries (${summary})`);
}

async function ingestIntoInbox(
  supabase: SupabaseClient,
  inbox: InboxRow,
  projectAddress: ProjectAddressRow | null,
  viaAddressIds: string[],
  email: InboundEmail,
  prepared: PreparedEmail,
): Promise<InboxOutcome> {
  const { data, error } = await comms(supabase).rpc('email_start_message', {
    p_inbox_id: inbox.id,
    p_message: prepared.message,
    p_recipients: prepared.recipients,
    p_attachments: email.attachments.map((attachment) => ({
      filename: attachment.filename ?? '',
      content_type: attachment.content_type ?? '',
      size_bytes: attachment.size,
      disposition: attachment.disposition,
      content_id: attachment.content_id,
      provider_attachment_id: attachment.provider_attachment_id,
    })),
    p_max_attachment_bytes: Math.min(inbox.max_attachment_mb * MIB, MAX_OBJECT_BYTES),
  });
  if (error) throw error;
  const started = data as StartRpcResult;
  const messageId = started.message.id;
  if (started.message.status !== 'receiving') {
    return { inbox_id: inbox.id, email_id: messageId, outcome: 'already_complete', status: started.message.status };
  }

  // While the inbox is not verified, a verification email proves the route
  // works and is then deleted, files first (a retried run may have stored
  // some), then the row. Once verified, the code is ordinary text.
  if (!inbox.verified_at && prepared.message.subject.toUpperCase().includes(inbox.verification_code.toUpperCase())) {
    const now = new Date().toISOString();
    const { error: verifyError } = await comms(supabase).from('inboxes').update({ verified_at: now, last_received_at: now }).eq('id', inbox.id);
    if (verifyError) throw verifyError;
    if (projectAddress) {
      // It came through a project address, which is connected too.
      const { error: addressError } = await comms(supabase).from('endpoints').update({ last_received_at: now }).eq('id', projectAddress.id);
      if (addressError) throw addressError;
    }
    // Its own files only: a shared copy may be another email's too, and is
    // released by retention once nothing points at it.
    const paths = [started.message.raw_storage_path, ...started.attachments.filter((a) => !a.file_id).map((a) => a.storage_path)]
      .filter((p): p is string => !!p);
    if (paths.length) {
      const { error: removeError } = await pmStorage(supabase).from(INBOUND_EMAIL_BUCKET).remove(paths);
      if (removeError) throw new Error(`could not delete the verification email's files: ${removeError.message}`);
    }
    const { error: deleteError } = await comms(supabase).from('messages').delete().eq('id', messageId);
    if (deleteError) throw deleteError;
    return { inbox_id: inbox.id, outcome: 'verified' };
  }

  await storeFiles(supabase, inbox, email, started);
  return finalize(supabase, inbox, projectAddress, viaAddressIds, messageId, prepared, email);
}

/** A response body's first `limit` bytes; the rest is never read. */
async function readHead(response: Response, limit: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).subarray(0, limit);
}

/**
 * The original sender of a forward attached whole (the first message/rfc822
 * or .eml attachment): its From header, read from the stored copy, else
 * from the provider. Null when there is none or it cannot be read; the
 * email then routes as a teammate's own.
 */
async function attachedForwardSender(supabase: SupabaseClient, messageId: string, email: InboundEmail): Promise<ForwardedSender | null> {
  const { data, error } = await comms(supabase).from('attachments')
    .select('position, filename, content_type, provider_attachment_id, storage_path, uploaded_at')
    .eq('message_id', messageId).order('position');
  if (error) throw error;
  const row = ((data ?? []) as { position: number; filename: string; content_type: string; provider_attachment_id: string | null; storage_path: string | null; uploaded_at: string | null }[])
    .find((attachment) => isAttachedMessage(attachment.content_type, attachment.filename));
  if (!row) return null;
  try {
    if (row.storage_path && row.uploaded_at) {
      const stored = await pmStorage(supabase).from(INBOUND_EMAIL_BUCKET).download(row.storage_path);
      if (stored.error) throw stored.error;
      return fromRfc822Head(new Uint8Array(await stored.data.slice(0, ATTACHED_HEAD_BYTES).arrayBuffer()));
    }
    const source = email.attachments.find((a) => a.provider_attachment_id && a.provider_attachment_id === row.provider_attachment_id)
      ?? email.attachments[row.position];
    if (!source) return null;
    return fromRfc822Head(await readHead(await fetchFile(source.source, `attachment ${row.position}`), ATTACHED_HEAD_BYTES));
  } catch (readError) {
    console.warn(`[inbound-email] could not read the forwarded message attached to ${messageId}`, readError);
    return null;
  }
}

type RoutingBasis = 'sender' | 'forwarded_original' | 'team_recipients';

async function finalize(
  supabase: SupabaseClient,
  inbox: InboxRow,
  projectAddress: ProjectAddressRow | null,
  viaAddressIds: string[],
  messageId: string,
  prepared: PreparedEmail,
  email: InboundEmail,
): Promise<InboxOutcome> {
  const [{ data: message, error: messageError }, inboxRows, projectAddressRows, memberRows, ruleRows, domainRows] = await Promise.all([
    comms(supabase).from('messages')
      .select('id, subject_normalized, in_reply_to, reference_ids, received_at, auto_mail_reason')
      .eq('id', messageId)
      .single(),
    comms(supabase).from('inboxes').select('address, routing_address'),
    comms(supabase).from('endpoints').select('id, routing_address, public_address, owner_member_id'),
    supabase.from('team_members').select('id, email, role, status'),
    readRules<SenderRule>((columns) => comms(supabase).from('sender_rules').select(columns).is('disabled_at', null), 'id, match_kind, match_value, topic, action, recipient, source')
      .then((data) => ({ data, error: null }), (error: unknown) => ({ data: null, error })),
    comms(supabase).from('own_domains').select('domain'),
  ]);
  if (messageError) throw messageError;
  if (inboxRows.error) throw inboxRows.error;
  if (projectAddressRows.error) throw projectAddressRows.error;
  if (memberRows.error) throw memberRows.error;
  if (ruleRows.error) throw ruleRows.error;
  if (domainRows.error) throw domainRows.error;

  // Ours, never clients: every inbox's addresses, and every one of your addresses.
  const yourAddresses = (projectAddressRows.data ?? []) as { id: string; routing_address: string | null; public_address: string | null; owner_member_id: string | null }[];
  const inboxAddresses = new Set([
    inbox.address,
    inbox.routing_address,
    ...((inboxRows.data ?? []) as { address: string; routing_address: string }[])
      .flatMap((row) => [row.address, row.routing_address]),
    ...yourAddresses.flatMap((row) => [row.routing_address ?? '', row.public_address ?? '']),
  ].filter(Boolean).map((address) => address.toLowerCase()));
  // And the team's: never shared participants, never the client a teammate wrote to.
  const members = (memberRows.data ?? []) as TeamMemberRow[];
  const teamAddresses = new Set(members.map((member) => (member.email ?? '').trim().toLowerCase()).filter(Boolean));
  const fromAddress = prepared.fromAddress;
  // An address on one of your domains is yours too, listed or not.
  const ownDomains = new Set(((domainRows.data ?? []) as { domain: string }[]).map((row) => row.domain));
  // A +tag of one of ours is still ours (name+demo@ is name@), as delivery_of reads it.
  const untagged = (address: string) => address.toLowerCase().replace(/\+[^@]*@/, '@');
  const isOurs = (address: string) => inboxAddresses.has(address) || inboxAddresses.has(untagged(address))
    || ownDomains.has(address.slice(address.lastIndexOf('@') + 1));
  const isClient = (address: string) => !isOurs(address) && !teamAddresses.has(address);
  // A person's own addresses are theirs as a sender, like their team email.
  const ownerOf = (address: string) => yourAddresses.find((row) => row.public_address === address)?.owner_member_id ?? null;
  // An address with no relay of its own arrives through the inbox: its last email is mail written to it.
  const writtenTo = new Set(prepared.recipients.filter((row) => row.kind === 'to' || row.kind === 'cc').map((row) => row.address));
  const reached = yourAddresses.filter((row) => !row.routing_address && row.public_address && writtenTo.has(row.public_address)).map((row) => row.id);
  if (reached.length) {
    const { error: reachedError } = await comms(supabase).from('endpoints').update({ last_received_at: new Date().toISOString() }).in('id', reached);
    if (reachedError) throw reachedError;
  }

  // Routing. The visible sender decides, unless it is a verified teammate (an
  // active person, not an agent, with trusted sender auth): then a forward
  // routes by its original sender (one layer deep), and anything else, a
  // teammate's own email copied to the inbox, by the client addresses it went to.
  const teamSender = verifiedTeamSender(members, fromAddress, prepared.message.auth.trust, ownerOf);
  let basis: RoutingBasis = 'sender';
  let original: ForwardedSender | null = null;
  let mappingAddresses: string[] = fromAddress && !isOurs(fromAddress) ? [fromAddress] : [];
  if (teamSender) {
    original = inlineForwardedSender(prepared.message.subject, readableBody(prepared.message.text_body, prepared.message.html_body))
      ?? await attachedForwardSender(supabase, messageId, email);
    if (original) {
      basis = 'forwarded_original';
      mappingAddresses = isOurs(original.address) ? [] : [original.address];
    } else {
      basis = 'team_recipients';
      mappingAddresses = [...new Set(prepared.recipients.filter((row) => (row.kind === 'to' || row.kind === 'cc') && isClient(row.address)).map((row) => row.address))];
    }
  }
  const people = [...new Set([
    ...prepared.recipients.map((row) => row.address).filter((address) => !isOurs(address)),
    ...mappingAddresses,
  ])];

  // Mapping: every contact that has a mapping address, its domain, and the exact address on a project.
  const { mapping, recipientContacts, senderContactIds, senderProjectIds } = await mapAddresses(supabase, mappingAddresses, people);

  // Threading, inside this inbox only.
  const ids = referencedIds((message.in_reply_to ?? []) as string[], (message.reference_ids ?? []) as string[]);
  const { data: referenced, error: referencedError } = ids.length
    ? await comms(supabase).from('messages').select('thread_id, received_at')
        .eq('inbox_id', inbox.id).in('internet_message_id', ids).not('thread_id', 'is', null)
    : { data: [], error: null };
  if (referencedError) throw referencedError;

  let subjectThreads: SubjectThread[] = [];
  if (message.subject_normalized && !(referenced ?? []).length) {
    const since = new Date(Date.parse(message.received_at) - THREAD_SUBJECT_WINDOW_DAYS * 86_400_000).toISOString();
    const { data: threads, error: threadError } = await comms(supabase).from('conversations')
      .select('id, subject_normalized, last_message_at')
      .eq('inbox_id', inbox.id)
      .eq('subject_normalized', message.subject_normalized)
      .gte('last_message_at', since)
      .order('last_message_at', { ascending: false })
      .limit(20);
    if (threadError) throw threadError;
    const threadIds = ((threads ?? []) as { id: string }[]).map((thread) => thread.id);
    // A teammate's forward has the client only as its original sender, never as a participant.
    const [{ data: participants, error: participantError }, { data: forwards, error: forwardError }] = threadIds.length
      ? await Promise.all([
          comms(supabase).from('conversation_participants').select('thread_id, address').in('thread_id', threadIds),
          comms(supabase).from('messages').select('thread_id, original_from_address')
            .in('thread_id', threadIds).eq('routing_basis', 'forwarded_original').not('original_from_address', 'is', null),
        ])
      : [{ data: [], error: null }, { data: [], error: null }];
    if (participantError) throw participantError;
    if (forwardError) throw forwardError;
    subjectThreads = ((threads ?? []) as { id: string; subject_normalized: string; last_message_at: string }[]).map((thread) => ({
      thread_id: thread.id,
      subject_normalized: thread.subject_normalized,
      last_message_at: thread.last_message_at,
      participants: ((participants ?? []) as { thread_id: string; address: string }[])
        .filter((row) => row.thread_id === thread.id && isClient(row.address))
        .map((row) => row.address),
      forwarded_from: ((forwards ?? []) as { thread_id: string; original_from_address: string }[])
        .filter((row) => row.thread_id === thread.id && isClient(row.original_from_address.toLowerCase()))
        .map((row) => row.original_from_address),
    }));
  }
  // Who this email is from, as people read it: a teammate's forward by its original sender.
  const shownFrom = basis === 'forwarded_original' ? original?.address ?? null : fromAddress;
  // Inbox and team addresses are on nearly every thread, so they never count as shared.
  const choice = chooseThread({
    referenced: (referenced ?? []) as { thread_id: string; received_at: string }[],
    subjectNormalized: message.subject_normalized,
    subjectThreads,
    participants: people.filter(isClient),
    sender: shownFrom && isClient(shownFrom) ? shownFrom : null,
    receivedAt: message.received_at,
  });

  let joinedThread: { project_id: string | null } | null = null;
  if (choice.kind === 'existing') {
    const { data: thread, error } = await comms(supabase).from('conversations').select('project_id').eq('id', choice.thread_id).single();
    if (error) throw error;
    joinedThread = thread;
  }

  // Sorting: what this is and whether anyone needs to read it. A teammate's
  // forward is sorted by the person it came from.
  const sortedAddress = shownFrom;
  const firstSort = sortEmail({
    fromAddress: sortedAddress,
    subject: prepared.message.subject,
    text: readableBody(prepared.message.text_body, prepared.message.html_body),
    autoMailReason: message.auto_mail_reason as string | null,
    fromTeam: basis === 'team_recipients',
    knownPerson: senderContactIds.length > 0 || senderProjectIds.length > 0,
    filterAutoMail: inbox.filter_auto_mail,
    // The workspace's rules and this inbox's own.
    rules: (ruleRows.data ?? []).filter((rule) => ruleAppliesTo(rule, inbox.id)),
    recipients: [...writtenTo],
  });
  // The same alert again (an hourly "run failed"), already triaged today: filtered, not triaged again.
  const triagedRepeat = canRepeatAlert(firstSort) && firstSort.action !== 'ignore' && sortedAddress
    ? (await sameAlerts(supabase, inbox.id, messageId, sortedAddress, firstSort.topic!, prepared.message.subject, prepared.message.new_text, message.received_at as string, {
      statuses: ['handled', 'needs_human'], hours: REPEAT_ALERT_HOURS, triaged: true,
    })).length > 0
    : false;
  const sorted = filterRepeatAlert(firstSort, triagedRepeat);
  const status = sorted.action === 'ignore' ? 'ignored' : 'new';
  // A footer-only bulk guess on a known person's or a teammate's mail was wrong:
  // drop it, so delivery is not recorded as broadcast (bulk) for their work.
  if (message.auto_mail_reason === UNSUBSCRIBE_FOOTER_REASON && (sorted.kind === 'person' || sorted.kind === 'team')) {
    const { error: reasonError } = await comms(supabase).from('messages').update({ auto_mail_reason: null }).eq('id', messageId);
    if (reasonError) throw reasonError;
  }
  // The sender's standing (verified, known, unverified, suspicious) beside the
  // check, before the message is filed, so its first reader and the agent see
  // it. A failure here leaves it to be read from the check (standingOf).
  try {
    const standing = await senderStandingFor(supabase, {
      messageId,
      receivedAt: message.received_at as string,
      prepared,
      headers: email.headers,
      ownDomains: [...ownDomains],
      verifiedTeammate: !!teamSender,
      mapped: basis === 'sender' && (senderContactIds.length > 0 || senderProjectIds.length > 0),
      machine: !!message.auto_mail_reason || sorted.kind === 'notification' || sorted.kind === 'marketing',
    });
    const { error: standingError } = await comms(supabase).from('messages')
      .update({ auth: { ...prepared.message.auth, standing: standing.standing, signals: standing.signals } }).eq('id', messageId);
    if (standingError) throw standingError;
  } catch (standingError) {
    console.warn(`[inbound-email] could not work out the sender's standing for ${messageId}`, standingError);
  }
  // How it reached us, recorded before the message is filed so its first
  // reader already sees it.
  const { error: deliveryError } = await comms(supabase).rpc('set_message_delivery', {
    p_message_id: messageId, p_forwarded: basis === 'forwarded_original',
  });
  if (deliveryError) throw deliveryError;
  const { data: completed, error: completeError } = await comms(supabase).rpc('email_complete_message', {
    p_message_id: messageId,
    p_decision: {
      status,
      thread_id: choice.kind === 'existing' ? choice.thread_id : null,
      ...threadProjectDecision(joinedThread, mapping, projectAddress),
      received_via_address_id: projectAddress?.id ?? null,
      received_via_address_ids: viaAddressIds,
      routing_basis: basis,
      forwarded_by_member_id: teamSender?.id ?? null,
      original_from_address: original?.address ?? null,
      original_from_name: original?.name ?? null,
      candidates: mapping.candidates,
      recipient_contacts: recipientContacts,
      kind: sorted.kind,
      topic: sorted.topic,
      sort_action: sorted.action,
      sort_reason: sorted.reason,
      sender_rule_id: sorted.rule_id,
    },
  });
  if (completeError) throw completeError;
  const result = completed as { already_complete: boolean; status: string; thread_id: string };
  if (result.already_complete) return { inbox_id: inbox.id, email_id: messageId, outcome: 'already_complete', status: result.status };
  // A newer alert replaces the open ones of its series (repeatAlertKey).
  if (status === 'new' && canRepeatAlert(sorted) && sortedAddress) {
    try {
      await supersedeAlerts(supabase, inbox.id, messageId, sortedAddress, sorted.topic!, prepared.message.subject, prepared.message.new_text, message.received_at as string);
    } catch (supersedeError) {
      // The new alert is in; an older one left open is only noise.
      console.warn(`[inbound-email] could not supersede older alerts for ${messageId}`, supersedeError);
    }
  }
  return { inbox_id: inbox.id, email_id: messageId, outcome: 'completed', status: result.status, thread_id: result.thread_id };
}

const ALERT_SERIES_DAYS = 60;

/**
 * Earlier alerts in this alert's series: same sender (the original sender of
 * a teammate's forward), same topic, the same repeatAlertKey and the same
 * own text (sameAlertText), in the given
 * statuses, received within the window before it. `triaged` leaves out what
 * a newer alert replaced (never triaged). It reads the candidates first
 * (few), then their senders.
 */
async function sameAlerts(
  supabase: SupabaseClient, inboxId: string, messageId: string, fromAddress: string, topic: MailTopic, subject: string, text: string, receivedAt: string,
  options: { statuses: string[]; hours: number; triaged?: boolean },
): Promise<string[]> {
  const since = new Date(Date.parse(receivedAt) - options.hours * 3_600_000).toISOString();
  const key = repeatAlertKey(topic, subject);
  let query = comms(supabase).from('messages')
    .select('id, subject, new_text, routing_basis, original_from_address')
    .eq('inbox_id', inboxId).eq('kind', 'notification').eq('topic', topic)
    .in('status', options.statuses).neq('id', messageId)
    .gte('received_at', since).lt('received_at', receivedAt);
  if (options.triaged) query = query.is('superseded_by', null);
  const { data: rows, error: rowsError } = await query.limit(200);
  if (rowsError) throw rowsError;
  const series = ((rows ?? []) as { id: string; subject: string; new_text: string | null; routing_basis: string; original_from_address: string | null }[])
    .filter((row) => repeatAlertKey(topic, row.subject) === key && sameAlertText(topic, row.new_text, text));
  if (series.length === 0) return [];
  const { data: senderRows, error: senderError } = await comms(supabase).from('participants')
    .select('message_id, address').eq('kind', 'from').in('message_id', series.map((row) => row.id));
  if (senderError) throw senderError;
  const senderOf = new Map(((senderRows ?? []) as { message_id: string; address: string }[]).map((row) => [row.message_id, row.address]));
  return series
    .filter((row) => (row.routing_basis === 'forwarded_original' ? row.original_from_address : senderOf.get(row.id)) === fromAddress)
    .map((row) => row.id);
}

/**
 * A newer alert closes the open ones it replaces (sameAlerts within
 * ALERT_SERIES_DAYS): a usage alert "at 75%" by one "at 90%", any other alert
 * by the same one again. They become handled and point at the new one.
 */
async function supersedeAlerts(
  supabase: SupabaseClient, inboxId: string, messageId: string, fromAddress: string, topic: MailTopic, subject: string, text: string, receivedAt: string,
): Promise<void> {
  const replaced = await sameAlerts(supabase, inboxId, messageId, fromAddress, topic, subject, text, receivedAt, { statuses: ['new', 'needs_human'], hours: ALERT_SERIES_DAYS * 24 });
  if (replaced.length === 0) return;
  const { error } = await comms(supabase).from('messages')
    .update({ status: 'handled', superseded_by: messageId }).in('id', replaced).in('status', ['new', 'needs_human']);
  if (error) throw error;
}
