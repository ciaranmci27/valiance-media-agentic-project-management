import { type PermissionKey } from '@/lib/access-control';
import { needsWriteReview, reviewWrite, type InvoiceSnapshot, type WriteReview } from '@/lib/agent-write-preview';
import { everydayText } from '@/lib/agent-write-fields';
import { reviewRoute, type ReviewReference } from '@/lib/agent-write-targets';
import { invoiceDraftTarget } from '@/lib/invoice-draft-path';
import { readableInboxIdsFor } from '@/lib/communications/inbox-visibility';
import type { ApprovalAction } from '@/lib/questions';
import { callerHolds } from './agent-owners';
import { reviewPhoto, sharePhotoPath } from './assistant-photo';
import { writeApproverRefusal } from './autonomy';
import type { QuestionsContext } from './questions';
import { connectionNames } from './review-connections';
import { everydayNames } from './review-everyday';
import { projectNames } from './review-projects';
import { workNames } from './review-work';

type ReviewRequest = { id: string; asked_by: string; action?: ApprovalAction | null };
type Pending = {
  id: string; question_id: string; agent_id: string; method: string; path: string; query: string; risk_class: number; body: unknown;
};

type RecordName = { name: string; parent?: string | string[]; everydayOnly?: boolean };

/** A recipient, an account or a record named in a route is never selected by
 * a user-supplied table name. Check access for the viewer in this channel. */
async function lookup(ctx: QuestionsContext, kind: ReviewReference, ids: string[]): Promise<Map<string, RecordName>> {
  const names = new Map<string, RecordName>();
  const { access, channel, memberId, db } = ctx;
  const caller = { access, memberId, scopes: channel === 'api' ? ctx.scopes ?? [] : null };
  const has = (permission: PermissionKey) => callerHolds(caller, permission);
  switch (kind) {
    case 'identity': case 'address': case 'domain': case 'connection': case 'channel': case 'webhook': case 'delivery':
      return connectionNames(ctx, kind, ids);
    case 'project': case 'projectContact': case 'projectNote': case 'credential': case 'goal': case 'rate':
    case 'initiative': case 'entry': case 'invoice': case 'payment': case 'update': case 'attachment': case 'time': case 'retainer':
      return projectNames(ctx, kind, ids);
    case 'task': case 'criterion': case 'comment': case 'file': case 'subtask': case 'taskTemplate': case 'templateVersion': case 'contact':
    case 'entityFile': case 'lead': case 'leadContact': case 'leadField': case 'interaction': case 'proposal':
    case 'reminder': case 'schedule': case 'asanaPerson':
      return workNames(ctx, kind, ids);
    case 'message': case 'conversation': case 'emailFile': case 'sorted': case 'planItem': case 'planChange': case 'replyPoint': case 'replyDraft': case 'senderRule': case 'chatMessage':
    case 'activity': case 'communication': case 'suggestion': case 'templateDraft': case 'templateRun': case 'templateRunChange': case 'delay': case 'delayReason': case 'templateGroup': case 'importJob': case 'trash': case 'dateChange':
      return everydayNames(ctx, kind, ids);
    case 'member': case 'agent': case 'inboxMember': case 'group': {
      if (access.role === 'guest' || !(has('team.read') || has('team.manage'))) break;
      if (kind !== 'group') {
        const { data, error } = await db.from('team_members').select('id, name, role').in('id', ids);
        if (error) break;
        for (const row of data ?? []) {
          if (kind !== 'agent' || row.role === 'agent') names.set(row.id, { name: row.name });
        }
      }
      // removeInboxMemberById checks team members first, then groups.
      if (kind === 'group' || kind === 'inboxMember') {
        const groups = ids.filter(id => !names.has(id));
        if (!groups.length) break;
        const { data } = await db.from('groups').select('id, name').in('id', groups).is('deleted_at', null);
        for (const row of data ?? []) names.set(row.id, { name: kind === 'group' ? row.name : 'Group · ' + row.name });
      }
      break;
    }
    case 'key': {
      if (!has('api_keys.manage_all')) break;
      const { data } = await db.from('api_keys').select('id, name').in('id', ids);
      for (const row of data ?? []) names.set(row.id, { name: row.name });
      break;
    }
    case 'inbox': {
      if (!has('inbound_email.read') && !has('inbound_email.manage')) break;
      const allowed = new Set(await readableInboxIdsFor(db, memberId, access, channel));
      const inboxes = ids.filter(id => allowed.has(id));
      if (!inboxes.length) break;
      const { data } = await db.from('inboxes').select('id, name, address').in('id', inboxes);
      for (const row of data ?? []) names.set(row.id, { name: [row.name, row.address].filter(Boolean).join(' · ') });
      break;
    }
    case 'profile': case 'agentTemplate': {
      if (!has('team.manage')) break;
      if (kind === 'profile') {
        const { data } = await db.from('mcp_profile_rows').select('value, label').in('value', ids);
        for (const row of data ?? []) names.set(row.value, { name: row.label });
      } else {
        const { data } = await db.from('agent_template_rows').select('key, label').in('key', ids);
        for (const row of data ?? []) names.set(row.key, { name: row.label });
      }
      break;
    }
    case 'plan': {
      if (access.role !== 'owner' || !has('settings.manage')) break;
      const { data } = await db.from('provider_plans').select('id, provider').in('id', ids);
      for (const row of data ?? []) names.set(row.id, { name: row.provider });
      break;
    }
    case 'setup': {
      if (access.role !== 'owner' || !has('assistants.provision')) break;
      const { listAssistantSetups } = await import('./personal-agents');
      for (const row of await listAssistantSetups(db, caller)) {
        const match = row.match_group_name || row.match_role;
        if (ids.includes(row.id) && match && row.template_label) names.set(row.id, { name: row.template_label + ' · ' + match });
      }
      break;
    }
  }
  return names;
}

async function namesFor(ctx: QuestionsContext, kind: ReviewReference, requested: Set<string>) {
  const names = new Map<string, RecordName>();
  const ids = [...requested];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = await lookup(ctx, kind, ids.slice(i, i + 100));
    for (const [id, row] of batch) {
      const name = row.name?.trim();
      if (!name) continue;
      if (!/[\r\n]|:\/\/|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|\b(?:pk_live_|sk_live_|Bearer )/i.test(name)) {
        names.set(id, row);
        continue;
      }
      // A task or subject may hold a link. An everyday change still names it,
      // without the scheme, unless it carries a credential. Access, money and
      // deletion keep refusing such a name.
      const said = everydayText(name.replace(/\s+/g, ' '));
      if (said) names.set(id, { ...row, name: said.replace(/\b[a-z][a-z\d+.-]*:\/\//gi, ''), everydayOnly: true });
    }
  }
  return names;
}

/** The drafts these corrections would change, as they are now. Shown only
 * where the viewer may also read the invoice itself. */
async function currentDrafts(ctx: QuestionsContext, writes: Pending[]) {
  const ids = writes.flatMap(write => invoiceDraftTarget(write.path)?.invoice ?? []);
  if (!ids.length) return new Map<string, InvoiceSnapshot>();
  const { data, error } = await ctx.db.from('project_invoices')
    .select('id, status, date, due_date, amount, currency, updated_at, line_items').in('id', [...new Set(ids)]).is('deleted_at', null);
  return new Map((error ? [] : data ?? []).map(row => [row.id as string, row as InvoiceSnapshot]));
}

/** The caller checks the decision and action permissions. Check management
 * again here, just as at execution. Return no detail for an unmatched write. */
export async function pendingReviews(ctx: QuestionsContext, questions: ReviewRequest[]): Promise<Map<string, WriteReview>> {
  const reviews = new Map<string, WriteReview>();
  const allowed = new Map<string, boolean>();
  for (let i = 0; i < questions.length; i += 40) {
    const batch = questions.slice(i, i + 40).filter(q => needsWriteReview(q.action));
    if (!batch.length) continue;
    const { data, error } = await ctx.db.from('agent_pending_writes')
      .select('id, question_id, agent_id, method, path, query, risk_class, body, principal_id, api_key_id, origin_personal')
      .eq('status', 'pending').in('question_id', batch.map(q => q.id));
    if (error) continue;
    const matched: Pending[] = [];
    const refs = new Map<ReviewReference, Set<string>>();
    for (const question of batch) {
      const details = question.action?.details;
      if (!details) continue;
      const write = data?.find(w => w.question_id === question.id && w.id === details.pending_write_id
        && w.agent_id === question.asked_by && w.agent_id === details.agent_id
        && w.method === details.method && w.path === details.path && w.risk_class === details.risk_class);
      if (!write) continue;
      const agent = write.agent_id;
      if (!allowed.has(agent)) allowed.set(agent, !(await writeApproverRefusal(ctx.db, agent, ctx.memberId, ctx.access)));
      if (!allowed.get(agent)) continue;
      if (sharePhotoPath.test(write.path)) {
        if (ctx.channel !== 'app' || !write.origin_personal || write.principal_id !== ctx.memberId
          || !details.personal_delivery || write.method !== 'POST' || write.risk_class !== 3) continue;
        const photo = await reviewPhoto(ctx.db, { agent, person: ctx.memberId, key: write.api_key_id }, write.path, write.body)
          .catch(() => null);
        if (photo) reviews.set(question.id, photo);
        continue;
      }
      matched.push(write);
      // Collect references through the same field rules as the final display.
      reviewWrite(write.body, { method: write.method, path: write.path, query: write.query, resolve(kind, id) {
        if (!refs.has(kind)) refs.set(kind, new Set());
        const ids = refs.get(kind)!;
        if (ids.size < 1000) ids.add(id);
        return null;
      } });
    }
    const [resolved, drafts] = await Promise.all([
      Promise.all([...refs].map(async ([kind, ids]) => [kind, await namesFor(ctx, kind, ids)] as const)),
      currentDrafts(ctx, matched),
    ]);
    const names = new Map(resolved);
    for (const write of matched) {
      reviews.set(write.question_id, reviewWrite(write.body, {
        method: write.method, path: write.path, query: write.query,
        invoice: names.get('invoice')?.has(invoiceDraftTarget(write.path)?.invoice ?? '')
          ? drafts.get(invoiceDraftTarget(write.path)?.invoice ?? '') : undefined,
        resolve(kind, id, parent) {
          const row = names.get(kind)?.get(id);
          if (row?.everydayOnly && !reviewRoute(write.method, write.path)?.everyday) return null;
          // Membership routes name two independent records. Every other
          // nested record must actually belong to its immediate parent.
          if (parent && !['agent', 'member', 'inboxMember'].includes(kind) && ![row?.parent].flat().includes(parent)) return null;
          return row?.name;
        },
      }));
    }
  }
  return reviews;
}
