import 'server-only';
import type { PermissionKey } from '@/lib/access-control';
import { comms } from '@/lib/communications/db';
import { readableInboxIdsFor } from '@/lib/communications/inbox-visibility';
import { TRASH_PERMISSIONS, TRASH_TABLES, type TrashTable } from '@/lib/supabase/trash';
import { formatInZone } from '@/lib/time-format';
import { accessAllowsProject } from './access';
import { callerHolds } from './agent-owners';
import type { QuestionsContext } from './questions';
import { listTemplateGroups } from './template-groups';
import { listTrashForApi } from './trash-api';

export type EverydayRef = 'message' | 'conversation' | 'emailFile' | 'sorted' | 'planItem' | 'planChange' | 'replyPoint' | 'replyDraft' | 'senderRule' | 'chatMessage'
  | 'activity' | 'communication' | 'suggestion' | 'templateDraft' | 'templateRun' | 'templateRunChange' | 'delay' | 'delayReason' | 'templateGroup' | 'importJob' | 'trash' | 'dateChange';

type Label = { name: string; parent?: string };
type Row = Record<string, unknown> & { id: string };

const at = (value: unknown) => `${formatInZone(value as string, undefined, 'UTC')} UTC`;
const text = (value: unknown) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

/** Names for the records only an internal or outward write names: mail, chat,
 * suggestions, template runs, imports and Trash. Each kind takes the same
 * permission as its screen, and an unreadable record stays unnamed. */
export async function everydayNames(ctx: QuestionsContext, kind: EverydayRef, ids: string[]): Promise<Map<string, Label>> {
  const names = new Map<string, Label>();
  const { access, channel, db, memberId } = ctx;
  if (!ids.length || access.status !== 'active' || access.role === 'guest') return names;
  const caller = { access, memberId, scopes: channel === 'api' ? ctx.scopes ?? [] : null };
  const has = (...permissions: PermissionKey[]) => permissions.some(permission => callerHolds(caller, permission));
  const rows = async (query: PromiseLike<{ data: unknown; error: unknown }>) => {
    const { data, error } = await query;
    return error || !Array.isArray(data) ? [] : data as Row[];
  };
  /** Rows of a project the reader can open, outside Trash. */
  const inProjects = async (found: Row[]) => {
    const wanted = [...new Set(found.map(row => row.project_id as string).filter(id => id && accessAllowsProject(access, id, channel)))];
    const live = new Set(wanted.length ? (await rows(db.from('projects').select('id').in('id', wanted).is('deleted_at', null))).map(row => row.id) : []);
    return found.filter(row => live.has(row.project_id as string));
  };
  /** Emails in an inbox the reader may open, by subject and sender. */
  const emails = async (messageIds: string[]) => {
    const out = new Map<string, string>();
    if (!messageIds.length || !has('inbound_email.read', 'inbound_email.manage')) return out;
    const allowed = new Set(await readableInboxIdsFor(db, memberId, access, channel));
    const found = (await rows(comms(db).from('messages').select('id, inbox_id, subject, received_at').in('id', messageIds)))
      .filter(row => allowed.has(row.inbox_id as string));
    if (!found.length) return out;
    const senders = new Map((await rows(comms(db).from('participants').select('id, message_id, name, address').eq('kind', 'from').in('message_id', found.map(row => row.id))))
      .map(row => [row.message_id as string, text(row.name) || text(row.address)]));
    for (const row of found) out.set(row.id, [text(row.subject) || 'No subject', senders.get(row.id), at(row.received_at)].filter(Boolean).join(' · '));
    return out;
  };

  switch (kind) {
    case 'message':
      for (const [id, name] of await emails(ids)) names.set(id, { name });
      break;
    case 'conversation': {
      if (!has('inbound_email.read', 'inbound_email.manage')) break;
      const allowed = new Set(await readableInboxIdsFor(db, memberId, access, channel));
      for (const row of await rows(comms(db).from('conversations').select('id, inbox_id, subject_normalized').in('id', ids))) {
        if (allowed.has(row.inbox_id as string)) names.set(row.id, { name: text(row.subject_normalized) || 'No subject' });
      }
      break;
    }
    case 'emailFile':
    case 'sorted':
    case 'replyDraft': {
      const table = kind === 'emailFile' ? 'attachments' : kind === 'sorted' ? 'triage' : 'reply_drafts';
      // trash-checked: files, sorting and drafts of an email have no Trash.
      const found = await rows(comms(db).from(table).select(kind === 'emailFile' ? 'id, message_id, filename' : 'id, message_id').in('id', ids));
      const read = await emails([...new Set(found.map(row => row.message_id as string))]);
      for (const row of found) {
        const email = read.get(row.message_id as string);
        if (email) names.set(row.id, { name: kind === 'emailFile' ? text(row.filename) || 'Unnamed file' : email, parent: row.message_id as string });
      }
      break;
    }
    case 'planItem':
    case 'planChange':
    case 'replyPoint': {
      if (!has('inbound_email.read', 'inbound_email.manage')) break;
      const [table, columns] = kind === 'planItem' ? ['plan_items', 'id, conversation_id, type, created_at']
        : kind === 'planChange' ? ['plan_changes', 'id, conversation_id, created_at'] : ['reply_points', 'id, conversation_id, who, what'];
      // trash-checked: an inbox plan's parts have no Trash.
      const found = await rows(comms(db).from(table).select(columns).in('id', ids));
      if (!found.length) break;
      const allowed = new Set(await readableInboxIdsFor(db, memberId, access, channel));
      const open = new Set((await rows(comms(db).from('conversations').select('id, inbox_id').in('id', found.map(row => row.conversation_id as string))))
        .filter(row => allowed.has(row.inbox_id as string)).map(row => row.id));
      for (const row of found) {
        if (!open.has(row.conversation_id as string)) continue;
        names.set(row.id, { name: kind === 'planItem' ? `${text(row.type).replaceAll('_', ' ')} · ${at(row.created_at)}` : kind === 'planChange' ? `Asked for in the chat · ${at(row.created_at)}` : `${text(row.who)}: ${text(row.what)}` });
      }
      break;
    }
    case 'senderRule':
      if (!has('inbound_email.read', 'inbound_email.manage')) break;
      for (const row of await rows(comms(db).from('sender_rules').select('id, match_value, topic, action').in('id', ids))) {
        names.set(row.id, { name: [row.match_value, row.topic, row.action].map(text).filter(Boolean).join(' · ') });
      }
      break;
    case 'chatMessage': {
      // A private chat stays private: who wrote and when, never the words.
      if (!has('team.read', 'team.manage')) break;
      const found = await rows(db.from('chat_messages').select('id, member_id, created_at').in('id', ids));
      const people = [...new Set(found.map(row => row.member_id as string).filter(Boolean))];
      const byId = new Map(people.length ? (await rows(db.from('team_members').select('id, name').in('id', people))).map(row => [row.id, text(row.name)]) : []);
      for (const row of found) names.set(row.id, { name: `From ${byId.get(row.member_id as string) || 'someone not on the team'} · ${at(row.created_at)}` });
      break;
    }
    case 'activity':
      if (!has('audit.read', 'agents.manage')) break;
      for (const row of await rows(db.from('agent_activities').select('id, title, created_at, project_id').in('id', ids))) {
        if (!row.project_id || accessAllowsProject(access, row.project_id as string, channel)) names.set(row.id, { name: `${text(row.title)} · ${at(row.created_at)}` });
      }
      break;
    case 'communication':
      if (!has('communications.read')) break;
      for (const row of await inProjects(await rows(db.from('client_communications').select('id, project_id, notification_type, subject, created_at').in('id', ids)))) {
        names.set(row.id, { name: `${text(row.subject) || text(row.notification_type).replaceAll('_', ' ')} · ${at(row.created_at)}`, parent: row.project_id as string });
      }
      break;
    case 'suggestion':
      if (!has('suggestions.manage', 'suggestions.create')) break;
      for (const row of await inProjects(await rows(db.from('task_suggestions').select('id, project_id, title').in('id', ids)))) names.set(row.id, { name: text(row.title) });
      break;
    case 'templateDraft':
    case 'templateRun': {
      if (!has('tasks.create', 'templates.manage')) break;
      const query = db.from(kind === 'templateDraft' ? 'task_template_run_drafts' : 'task_template_runs').select('id, project_id, snapshot, created_at').in('id', ids);
      for (const row of await inProjects(await rows(kind === 'templateDraft' ? query.is('deleted_at', null) : query))) {
        const name = text((row.snapshot as { name?: unknown } | null)?.name);
        if (name) names.set(row.id, { name: `${name} · ${at(row.created_at)}` });
      }
      break;
    }
    case 'templateRunChange': {
      if (!has('tasks.read', 'tasks.manage_all')) break;
      const changes = await rows(db.from('task_template_run_changes').select('id, summary, created_at, run:task_template_runs(project_id)').in('id', ids));
      for (const row of await inProjects(changes.map((row) => ({ ...row, project_id: (row.run as { project_id?: string } | null)?.project_id })))) {
        names.set(row.id, { name: `${text(row.summary)} · ${at(row.created_at)}` });
      }
      break;
    }
    case 'delayReason':
      if (!has('tasks.manage_assigned', 'tasks.manage_all', 'delays.view', 'templates.manage')) break;
      for (const row of await rows(db.from('delay_reasons').select('id, name').in('id', ids))) names.set(row.id, { name: text(row.name) });
      break;
    case 'templateGroup':
      if (!has('tasks.create', 'templates.manage')) break;
      // A deleted one is named too for whoever may bring it back.
      for (const group of has('templates.manage') ? await rows(db.from('template_groups').select('id, name').in('id', ids)) : await listTemplateGroups(db, caller)) {
        if (ids.includes(group.id)) names.set(group.id, { name: text(group.name) });
      }
      break;
    case 'delay':
      // Why something was late takes View delays; without it the reviewer sees when it was said.
      for (const row of await inProjects(await rows(db.from('task_delays').select('id, project_id, created_at, reason:delay_reasons(name)').in('id', ids)))) {
        const reason = has('delays.view') ? text((row.reason as { name?: unknown } | null)?.name) : '';
        names.set(row.id, { name: `${reason || 'Said'} · ${at(row.created_at)}` });
      }
      break;
    case 'importJob':
      if (!has('data.import')) break;
      for (const row of await rows(db.from('import_jobs').select('id, workspace_name, started_at').in('id', ids))) {
        names.set(row.id, { name: `${text(row.workspace_name) || 'Asana'} · started ${at(row.started_at)}` });
      }
      break;
    case 'dateChange':
      if (!has('tasks.read', 'tasks.manage_all')) break;
      for (const row of await inProjects(await rows(db.from('schedule_batches').select('id, project_id, created_at').in('id', ids)))) {
        names.set(row.id, { name: `Date change made ${at(row.created_at)}` });
      }
      break;
    case 'trash': {
      const wanted = new Set(ids);
      const types = [...new Set(ids.map(id => id.split('/')[0]))].filter((type): type is TrashTable => (TRASH_TABLES as readonly string[]).includes(type));
      if (!types.length) break;
      const items = await listTrashForApi({ service: db, access, memberId, scopes: channel === 'api' ? ctx.scopes ?? [] : TRASH_PERMISSIONS }, types, 2000);
      for (const item of items) {
        const id = `${item.record_type}/${item.id}`;
        if (wanted.has(id)) names.set(id, { name: [item.record_type.replace(/^project_/, '').replaceAll('_', ' '), text(item.label), text(item.context)].filter(Boolean).join(' · ') });
      }
      break;
    }
  }
  return names;
}
