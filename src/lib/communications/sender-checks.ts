import { z } from 'zod';
import { insertAuditRows } from '@/lib/api/audit';
import { comms } from './db';
import { assertId, InboxError, loadTriageableThread, many, type InboxContext } from './inbox-service';
import { senderCheckOf, standingOf, type SenderCheck, type SenderSignal, type SenderStanding } from './sender-standing';

/**
 * A person's word on who sent an email (sender-standing.ts):
 * - "This is really them" (real): the email, and the others in its
 *   conversation from the same address that are unverified or suspicious,
 *   become known, and their trust trusted, so everything that reads trust
 *   agrees with the person. Later email from the address reads as known too
 *   (its history carries the word, standing-facts.ts), even when its
 *   signature or DMARC check fails, until someone reports one as fake: the
 *   newest word wins.
 * - "Report as fake" (fake): the email becomes suspicious, so the agent
 *   proposes everything it plans for it and nothing applies on its own.
 * Each keeps the standing and trust it replaced (sender_check.previous), so
 * Undo puts them back. A report after a confirmation puts the check's own
 * trust back. People who may act on the conversation only (triage or manage,
 * or their own inbox); over the API a person's own key, never an agent: an
 * agent vouching for a sender would let a fake email vouch for itself.
 * Every change is audited by ids, never the mail.
 */

export const senderCheckSchema = z.object({ message_id: z.string().uuid().nullable().optional() }).strict();

export interface SenderCheckResult {
  message_ids: string[];
  standing: SenderStanding;
  verdict: 'real' | 'fake' | null;
}

interface MessageRow {
  id: string;
  channel: string | null;
  received_at: string;
  auth: unknown;
  from_participant: { address: string }[] | null;
}

async function threadMessages(ctx: InboxContext, threadId: string): Promise<MessageRow[]> {
  return many<MessageRow & Record<string, unknown>>(comms(ctx.service).from('messages')
    .select('id, channel, received_at, auth, from_participant:participants(address)')
    .eq('thread_id', threadId).eq('from_participant.kind', 'from').neq('status', 'receiving')
    .order('received_at', { ascending: true }));
}

function target(messages: MessageRow[], messageId: string | null | undefined): MessageRow {
  const id = messageId ? assertId(messageId, 'message_id') : null;
  const found = id ? messages.find((row) => row.id === id) : [...messages].reverse().find((row) => row.channel !== 'meeting');
  if (!found) throw new InboxError(404, 'Message not found');
  if (found.channel === 'meeting') throw new InboxError(409, 'A meeting has no sender to check.', 'meeting');
  return found;
}

const fromOf = (row: MessageRow) => row.from_participant?.[0]?.address ?? null;

async function memberName(ctx: InboxContext): Promise<string> {
  const { data } = await ctx.service.from('team_members').select('name').eq('id', ctx.memberId).maybeSingle();
  return ((data as { name?: string } | null)?.name ?? '').trim() || 'Someone on your team';
}

async function audit(ctx: InboxContext, endpoint: string, threadId: string, after: Record<string, unknown>) {
  // Over the API the route writes its own line (auditInboxDecision).
  if (ctx.scopes) return;
  const { error } = await insertAuditRows(ctx.service, {
    method: 'POST', endpoint, entity_type: 'email_thread', entity_id: threadId,
    api_key_id: null, team_member_id: ctx.memberId, after_snapshot: after, status_code: 200, via: 'app',
  });
  if (error) console.error('[inbox] sender check audit write failed', error);
}

async function writeAuth(ctx: InboxContext, id: string, auth: Record<string, unknown>) {
  const { error } = await comms(ctx.service).from('messages').update({ auth }).eq('id', id);
  if (error) throw error;
}

/** "This is really them" (real) or "Report as fake" (fake) on one email of a conversation (the newest when message_id is left out). */
export async function setSenderCheck(ctx: InboxContext, threadId: string, messageId: string | null | undefined, verdict: 'real' | 'fake'): Promise<SenderCheckResult> {
  const thread = await loadTriageableThread(ctx, threadId);
  const messages = await threadMessages(ctx, thread.id);
  const chosen = target(messages, messageId);
  const address = fromOf(chosen);
  const name = await memberName(ctx);
  const at = new Date().toISOString();
  // Real: the address's other unconfirmed emails here too. Fake: this email only.
  const touched = verdict === 'real'
    ? messages.filter((row) => row.id === chosen.id || (address && fromOf(row) === address && row.channel !== 'meeting'
      && ['unverified', 'suspicious'].includes(standingOf(row.auth).standing) && senderCheckOf(row.auth)?.verdict !== 'fake'))
    : [chosen];
  for (const row of touched) {
    const auth = (row.auth && typeof row.auth === 'object' ? row.auth : {}) as Record<string, unknown>;
    const existing = senderCheckOf(auth);
    if (existing?.verdict === verdict) continue;
    // Undo returns to what the email check said, however many words came since.
    const previous = existing?.previous ?? standingOf(auth);
    // A word from before trust was kept did not change it: the email's trust is still the check's.
    const previousTrust = existing?.previous.trust !== undefined ? existing.previous.trust : typeof auth.trust === 'string' ? auth.trust : null;
    const signals: SenderSignal[] = verdict === 'real'
      ? [{ code: 'confirmed_by_person', text: `${name} confirmed this is really them.` }]
      : [{ code: 'reported_fake', text: `${name} reported this email as fake.` }, ...previous.signals.filter((s) => s.code !== 'reported_fake')];
    const check: SenderCheck = { verdict, by: ctx.memberId, at, previous: { standing: previous.standing, signals: previous.signals, trust: previousTrust } };
    const trust = verdict === 'real' ? 'trusted' : previousTrust;
    const { trust: _trust, ...rest } = auth;
    await writeAuth(ctx, row.id, { ...rest, ...(trust ? { trust } : {}), standing: verdict === 'real' ? 'known' : 'suspicious', signals, sender_check: check });
  }
  await audit(ctx, `/api/workspace/inbox/threads/${thread.id}/${verdict === 'real' ? 'confirm-sender' : 'report-fake'}`, thread.id, {
    message_ids: touched.map((row) => row.id), verdict,
  });
  return { message_ids: touched.map((row) => row.id), standing: verdict === 'real' ? 'known' : 'suspicious', verdict };
}

/** Undo: the email, and the others the same word changed, go back to the standing they had before it. */
export async function undoSenderCheck(ctx: InboxContext, threadId: string, messageId: string | null | undefined): Promise<SenderCheckResult> {
  const thread = await loadTriageableThread(ctx, threadId);
  const messages = await threadMessages(ctx, thread.id);
  const chosen = target(messages, messageId);
  const check = senderCheckOf(chosen.auth);
  if (!check) return { message_ids: [], standing: standingOf(chosen.auth).standing, verdict: null };
  const touched = messages.filter((row) => senderCheckOf(row.auth)?.at === check.at && senderCheckOf(row.auth)?.by === check.by);
  for (const row of touched) {
    const { sender_check: _check, ...auth } = row.auth as Record<string, unknown>;
    const previous = senderCheckOf(row.auth)!.previous;
    // The trust it had before, when the word kept it (a word from before then left trust alone).
    if (previous.trust !== undefined) {
      delete auth.trust;
      if (previous.trust) auth.trust = previous.trust;
    }
    await writeAuth(ctx, row.id, { ...auth, standing: previous.standing, signals: previous.signals });
  }
  await audit(ctx, `/api/workspace/inbox/threads/${thread.id}/sender-check/undo`, thread.id, { message_ids: touched.map((row) => row.id), undone: check.verdict });
  return { message_ids: touched.map((row) => row.id), standing: check.previous.standing, verdict: null };
}
