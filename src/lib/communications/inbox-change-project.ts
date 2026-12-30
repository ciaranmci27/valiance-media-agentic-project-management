/**
 * Another project for a conversation, picked from its subject line. The new
 * one takes the place of the one shown first (the others stay), and the plan
 * still waiting follows: what would be made on the old project is made on the
 * new one, and suggestions about the old project's own tasks come off, since
 * the new one has no task like that (project-change.ts). Approved work stays
 * where it is.
 *
 * What each suggestion was before is kept with the suggestion itself
 * (result.project_change), so Undo never takes a payload from a request.
 */
import { z } from 'zod';
import { comms } from './db';
import { assertId, InboxError, inboxReaches, loadTriageableThread, many, type InboxContext } from './inbox-service';
import { hiddenLines } from './inbox-plans';
import type { ProjectSource, ThreadProjectChange } from './inbox-types';
import { conversationItems, inboxAgentName, messagesOfPlans, settleMessages, supersede, type StoredItem } from './plans';
import { PROJECT_ITEM_TYPES, TASK_ITEM_TYPES } from './project-change';

type Row = Record<string, unknown>;

export const changeProjectSchema = z.object({ project_id: z.uuid() }).strict();

/** The change's receipt, sent back to undo it. Only which projects and suggestions: what they were is read from what is stored. */
export const changeProjectUndoSchema = z.object({
  projects: z.array(z.object({ id: z.uuid(), source: z.enum(['person', 'address', 'mapped', 'inferred', 'guessed']) })).max(100),
  items: z.array(z.object({ id: z.uuid() })).max(500),
  taken_off: z.array(z.uuid()).max(500),
  /** The project it changed to: a receipt from before a later change then changes nothing. */
  project_id: z.uuid().optional(),
});
export type ChangeProjectUndo = z.infer<typeof changeProjectUndoSchema>;

interface FiledProject extends Row { project_id: string; source: ProjectSource; added_by: string | null; created_at: string }

/** What a moved suggestion remembers of where it was. */
interface MovedFrom { payload: Row; project_id: string | null; to: string; by: string; unseen?: true }

const RANK: readonly ProjectSource[] = ['person', 'address', 'mapped', 'inferred', 'guessed'];

/** The projects a conversation is filed on, the one shown first leading (as pm.conversation_projects_sync picks it). */
async function filedProjects(ctx: InboxContext, conversationId: string): Promise<FiledProject[]> {
  const rows = await many<FiledProject>(comms(ctx.service).from('conversation_projects').select('project_id, source, added_by, created_at').eq('conversation_id', conversationId));
  return rows.sort((a, b) => RANK.indexOf(a.source) - RANK.indexOf(b.source) || Date.parse(a.created_at) - Date.parse(b.created_at) || a.project_id.localeCompare(b.project_id));
}

/** Projects of one source show in the order they were added: a time that puts one between these two. */
function between(before: FiledProject | undefined, after: FiledProject | undefined): { created_at?: string } {
  if (before) return { created_at: new Date(Date.parse(before.created_at) + 1).toISOString() };
  return after ? { created_at: new Date(Date.parse(after.created_at) - 1).toISOString() } : {};
}

async function updateFiled(ctx: InboxContext, conversationId: string, projectId: string, fields: Row): Promise<void> {
  const { error } = await comms(ctx.service).from('conversation_projects').update(fields).eq('conversation_id', conversationId).eq('project_id', projectId);
  if (error) throw error;
}

/** Takes a project off, unless work on it is linked to the conversation (false). */
async function takeOffProject(ctx: InboxContext, conversationId: string, projectId: string): Promise<boolean> {
  const { error } = await comms(ctx.service).rpc('remove_conversation_project', { p_conversation_id: conversationId, p_project_id: projectId });
  if (!error) return true;
  if ((error.message ?? '').includes('EMAIL_PROJECT_HAS_TASKS')) return false;
  throw error;
}

/** A suggestion that was taken off, as its line read: “Move Beta launch”. */
function lineWords(item: StoredItem, titles: Map<string, string>): string {
  const task = (item.task_id && titles.get(item.task_id)) || 'a task';
  const changes = (item.payload.changes ?? {}) as Row;
  const words = item.type === 'comment' ? `Comment on ${task}`
    : item.type === 'attach_file' ? `Files on ${task}`
    : item.type === 'link_task' ? `Link ${task}`
    : `${changes.due_date !== undefined ? 'Move' : 'Change'} ${task}`;
  return `“${words}”`;
}

const listed = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

/** What a waiting suggestion reads on the new project: a section, a parent task and a task it hung on belong to the old one. */
function movedPayload(payload: Row, projectId: string): Row {
  const { section_id: _section, parent_task_id: _parent, task_id: _task, ...rest } = payload;
  return { ...rest, project_id: projectId };
}

export async function changeProject(ctx: InboxContext, threadId: string, projectId: string): Promise<ThreadProjectChange & { undo: { project_id: string } }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const to = assertId(projectId, 'project_id');
  if (!inboxReaches(ctx, to)) throw new InboxError(403, 'You cannot assign email to that project');
  const [filed, [project]] = await Promise.all([
    filedProjects(ctx, thread.id),
    many<{ id: string; name: string }>(ctx.service.from('projects').select('id, name').eq('id', to).is('deleted_at', null)),
  ]);
  if (!project) throw new InboxError(404, 'Project not found');
  const old = filed[0] as FiledProject | undefined;
  if (old && !inboxReaches(ctx, old.project_id)) throw new InboxError(403, 'You cannot change email on that project');

  const { error } = await comms(ctx.service).rpc('add_conversation_project', { p_conversation_id: thread.id, p_project_id: to, p_member_id: ctx.memberId });
  if (error) throw error;
  // What this person is not shown moves along unsaid: the note and the receipt do not name it, so it is marked for Undo to find.
  const hidden = await hiddenLines(ctx, thread.id);
  const answer = (note: string, items: ThreadProjectChange['undo']['items'] = [], takenOff: string[] = []) => ({
    project: { id: to, name: project.name, source: 'person' as const },
    note,
    undo: { projects: filed.map((row) => ({ id: row.project_id, source: row.source })), items, taken_off: takenOff, project_id: to },
  });
  if (!old || old.project_id === to) return answer(`Filed under ${project.name}.`);

  // Work already on the old project keeps it on the conversation, behind the new one.
  await takeOffProject(ctx, thread.id, old.project_id);
  const ahead = (await filedProjects(ctx, thread.id))[0];
  if (ahead && ahead.project_id !== to) await updateFiled(ctx, thread.id, to, between(undefined, ahead));

  const waiting = (await conversationItems(ctx.service, thread.id)).filter((item) => item.state === 'pending' && item.project_id === old.project_id);
  const at = new Date().toISOString();
  const unseen = (item: StoredItem): Pick<MovedFrom, 'unseen'> => (hidden.has(item.id) ? { unseen: true } : {});
  const moved = await Promise.all(waiting.filter((item) => (PROJECT_ITEM_TYPES as readonly string[]).includes(item.type)).map(async (item) => {
    const from: MovedFrom = { payload: item.payload, project_id: item.project_id, to, by: ctx.memberId, ...unseen(item) };
    const rows = await many<{ id: string }>(comms(ctx.service).from('plan_items')
      .update({ project_id: to, payload: movedPayload(item.payload, to), result: { ...item.result, project_change: { ...from, at } } })
      .eq('id', item.id).eq('state', 'pending').select('id'));
    return rows.length ? [{ id: item.id, project_id: item.project_id, payload: item.payload }] : [];
  }));
  const lost = (await Promise.all(waiting.filter((item) => item.type === 'file_project' || (TASK_ITEM_TYPES as readonly string[]).includes(item.type))
    .map(async (item) => (await supersede(ctx.service, item, 'project_changed', { by: ctx.memberId, ...unseen(item) }) ? [item] : [])))).flat();
  // As the plans list them: the older plan first, each in its own order.
  const lines = lost.filter((item) => item.type !== 'file_project' && !hidden.has(item.id)).reverse().sort((a, b) => (a.plan_id === b.plan_id ? a.position - b.position : 0));
  const taskIds = [...new Set(lines.map((item) => item.task_id).filter((id): id is string => !!id))];
  const [titles, held] = await Promise.all([
    // includes-deleted: only names a task the suggestion was about.
    taskIds.length ? many<{ id: string; title: string }>(ctx.service.from('tasks').select('id, title').in('id', taskIds)) : [],
    messagesOfPlans(ctx.service, [...new Set(lost.map((item) => item.plan_id))]),
  ]);
  // An email that only waited for what came off waits for nobody any more.
  await settleMessages(ctx.service, thread.id, { messages: held }, await inboxAgentName(ctx.service, thread.inbox_id));
  const names = new Map(titles.map((row) => [row.id, row.title]));
  const off = lines.length ? ` I took off ${listed(lines.map((item) => lineWords(item, names)))}, because ${project.name} has no task like that.` : '';
  return answer(`Moved it to ${project.name}.${off}`, moved.flat().filter((item) => !hidden.has(item.id)), lost.filter((item) => !hidden.has(item.id)).map((item) => item.id));
}

/**
 * Takes the change back with its receipt: the project shown first before is
 * again, the suggestions go back to it as they were written, and those taken
 * off wait again. Only what still is as this person's change left it. Refused
 * (409) once work on the new project is linked to the conversation.
 */
export async function undoChangeProject(ctx: InboxContext, threadId: string, undo: ChangeProjectUndo): Promise<{ undone: boolean }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const [filed, stored] = await Promise.all([filedProjects(ctx, thread.id), conversationItems(ctx.service, thread.id)]);
  const byId = new Map(stored.map((item) => [item.id, item]));
  const named = [...undo.items.map((item) => item.id), ...undo.taken_off].map((id) => id.toLowerCase());
  if (named.some((id) => !byId.has(id))) throw new InboxError(422, 'Those suggestions are not in this conversation');
  const now = filed[0] as FiledProject | undefined;
  if (now?.source !== 'person' || now.added_by !== ctx.memberId || (undo.project_id && undo.project_id !== now.project_id)) return { undone: false };

  const [old] = undo.projects;
  const was = undo.projects.findIndex((row) => row.id === now.project_id);
  if (old && !inboxReaches(ctx, old.id)) throw new InboxError(403, 'You cannot change email on that project');
  const row = (id: string | undefined) => filed.find((one) => one.project_id === id);
  /** Where a project stood among those of its own source, from its neighbours still there. */
  const placeOf = (index: number) => {
    const same = (list: typeof undo.projects) => list.filter((one) => one.source === undo.projects[index].source && row(one.id)?.source === one.source);
    return between(row(same(undo.projects.slice(0, index)).at(-1)?.id), row(same(undo.projects.slice(index + 1))[0]?.id));
  };
  if (was < 0) {
    if (!await takeOffProject(ctx, thread.id, now.project_id)) {
      throw new InboxError(409, 'A task on the new project is linked to this conversation. Unlink the task, or move it, first.');
    }
  } else await updateFiled(ctx, thread.id, now.project_id, { source: undo.projects[was].source, ...(undo.projects[was].source === 'person' ? placeOf(was) : { added_by: null }) });
  if (old && !row(old.id)) {
    const { error } = await comms(ctx.service).from('conversation_projects').insert({
      conversation_id: thread.id, project_id: old.id, source: old.source, added_by: old.source === 'person' ? ctx.memberId : null, ...placeOf(0),
    });
    if (error && error.code !== '23505') throw error;
  }

  // With what the receipt names go the lines it could not name: they moved with this person's change too.
  const unnamed = (key: 'project_change' | 'superseded') => stored.filter((item) => (item.result[key] as Row | undefined)?.unseen === true);
  const moved = [...undo.items.map((item) => byId.get(item.id.toLowerCase())!), ...unnamed('project_change')].filter((item) => {
    const from = item.result.project_change as MovedFrom | undefined;
    return item.state === 'pending' && from?.by === ctx.memberId && from.to === now.project_id && item.project_id === from.to;
  });
  const off = [...undo.taken_off.map((id) => byId.get(id.toLowerCase())!), ...unnamed('superseded')].filter((item) => {
    const superseded = item.result.superseded as Row | undefined;
    return item.state === 'expired' && superseded?.reason === 'project_changed' && superseded.by === ctx.memberId;
  });
  await Promise.all([
    ...moved.map(async (item) => {
      const { project_change: from, ...result } = item.result as Row & { project_change: MovedFrom };
      // Changed since (somebody asked in the chat): those changes stay, on the project it goes back to.
      const since = Object.entries(item.payload).filter(([key, value]) => key !== 'project_id' && JSON.stringify(value) !== JSON.stringify(from.payload[key]));
      const { error } = await comms(ctx.service).from('plan_items').update({ project_id: from.project_id, payload: { ...from.payload, ...Object.fromEntries(since) }, result }).eq('id', item.id).eq('state', 'pending');
      if (error) throw error;
    }),
    ...off.map(async (item) => {
      const { superseded: _off, ...result } = item.result;
      const { error } = await comms(ctx.service).from('plan_items').update({ state: 'pending', resolved_by: null, resolved_at: null, result }).eq('id', item.id).eq('state', 'expired');
      if (error) throw error;
    }),
  ]);
  const held = await messagesOfPlans(ctx.service, [...new Set(off.map((item) => item.plan_id))]);
  await settleMessages(ctx.service, thread.id, { reopen: held }, await inboxAgentName(ctx.service, thread.inbox_id));
  return { undone: true };
}
