/**
 * Habits, asked about once. When a person made the same choice on the
 * agent's suggestions three times in a row on a project (gave its new tasks
 * to somebody else, or left one kind out), the Inbox asks whether to do it
 * every time, showing the three. The choices are read from the suggestions
 * themselves; pm.inbox_habits keeps only what was asked and the answer. Yes
 * writes a rule in the project's context, which every agent on it reads. No
 * is never asked again. Changed dates never count: they say nothing about
 * next time.
 */
import type { PostgrestError } from '@supabase/supabase-js';
import { z } from 'zod';
import { accessAllowsProject, resolveMemberAccess } from '@/lib/api/access';
import { comms } from './db';
import { assertId, inboxAllows, InboxError, inboxReaches, loadTriageableThread, many, one, type InboxContext } from './inbox-service';
import type { InboxHabitQuestion } from './inbox-types';

type Row = Record<string, unknown>;

/** How many times in a row makes a habit, how far back it is looked for, and how often anyone is asked. */
const IN_A_ROW = 3;
const EVIDENCE_DAYS = 60;
const ASK_EVERY_HOURS = 24;

/** The kinds of suggestion somebody can tire of, and what they are called. */
const LEFT_OUT: Record<string, { many: string; rule: string }> = {
  create_contact: { many: 'contacts', rule: 'Do not suggest saving contacts from this project\'s emails and meetings.' },
  create_lead: { many: 'leads', rule: 'Do not suggest adding leads from this project\'s emails and meetings.' },
  add_reminder: { many: 'reminders', rule: 'Do not suggest reminders from this project\'s emails and meetings.' },
  comment: { many: 'comments', rule: 'Do not suggest comments on tasks from this project\'s emails and meetings.' },
};

interface HabitRow { id: string; project_id: string; member_id: string; kind: 'assignee' | 'leave_out'; value: string; conversation_id: string | null; evidence: string[]; answer: 'yes' | 'no' | null; context_id: string | null; asked_at: string }
const COLUMNS = 'id, project_id, member_id, kind, value, conversation_id, evidence, answer, context_id, asked_at';

interface SettledItem extends Row { id: string; type: string; state: string; project_id: string | null; conversation_id: string; payload: Row; result: Row | null; resolved_at: string }
interface Habit { kind: HabitRow['kind']; value: string; evidence: SettledItem[] }

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
/** Asked after this, nobody is asked again yet. */
const aDayAgo = () => new Date(Date.now() - ASK_EVERY_HOURS * 3_600_000).toISOString();
const titleOf = (item: SettledItem) => String(item.payload.title ?? item.payload.name ?? item.payload.text ?? '').slice(0, 200);
const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/** What this person settled on the project's suggestions lately, the newest first. */
async function settledByPerson(ctx: InboxContext, projectId: string): Promise<SettledItem[]> {
  const db = comms(ctx.service);
  const rows = await many<SettledItem>(db.from('plan_items').select('id, type, state, project_id, conversation_id, payload, result, resolved_at')
    .eq('resolved_by', ctx.memberId).eq('mode', 'live').in('state', ['accepted', 'dismissed']).in('type', ['create_task', ...Object.keys(LEFT_OUT)])
    .gte('resolved_at', daysAgo(EVIDENCE_DAYS)).order('resolved_at', { ascending: false }).order('id').limit(500));
  // A lead or a contact may name no project: then it is its conversation's.
  const unnamed = [...new Set(rows.filter((row) => !row.project_id).map((row) => row.conversation_id))];
  const filed = unnamed.length
    ? new Set((await many<{ conversation_id: string }>(db.from('conversation_projects').select('conversation_id').eq('project_id', projectId).in('conversation_id', unnamed))).map((row) => row.conversation_id))
    : new Set<string>();
  return rows.filter((row) => (row.project_id ? row.project_id === projectId : filed.has(row.conversation_id)));
}

/** The habits these choices show, the likeliest first. */
function habitsIn(settled: SettledItem[]): Habit[] {
  const habits: Habit[] = [];
  // A task's steps follow their task, so they say nothing of their own.
  const tasks = settled.filter((item) => item.type === 'create_task' && item.state === 'accepted' && typeof item.payload.parent_item !== 'number').slice(0, IN_A_ROW);
  const givenTo = tasks.map((item) => (((item.result?.suggested ?? {}) as Row).suggested_assignee_id !== undefined ? item.payload.suggested_assignee_id : null));
  if (tasks.length === IN_A_ROW && typeof givenTo[0] === 'string' && givenTo.every((id) => id === givenTo[0])) {
    habits.push({ kind: 'assignee', value: givenTo[0], evidence: tasks });
  }
  for (const kind of Object.keys(LEFT_OUT)) {
    const last = settled.filter((item) => item.type === kind).slice(0, IN_A_ROW);
    if (last.length === IN_A_ROW && last.every((item) => item.state === 'dismissed' && item.result?.left_out === true)) habits.push({ kind: 'leave_out', value: kind, evidence: last });
  }
  return habits;
}

/** The member new tasks go to, when they still can. */
async function memberFor(ctx: InboxContext, id: string, projectId: string): Promise<{ id: string; name: string } | null> {
  const [member, access] = await Promise.all([
    one<{ id: string; name: string }>(ctx.service.from('team_members').select('id, name').eq('id', id).maybeSingle()),
    resolveMemberAccess(ctx.service, id),
  ]);
  return member && access?.status === 'active' && (accessAllowsProject(access, projectId, 'app') || accessAllowsProject(access, projectId, 'api')) ? member : null;
}

/** The question as the card asks it. */
async function present(ctx: InboxContext, row: HabitRow, projectName: string): Promise<InboxHabitQuestion | null> {
  const items = await many<SettledItem>(comms(ctx.service).from('plan_items').select('id, type, state, project_id, conversation_id, payload, result, resolved_at').in('id', row.evidence));
  const evidence = row.evidence.flatMap((id) => items.filter((item) => item.id === id)).map(titleOf);
  if (row.kind === 'leave_out') {
    return { id: row.id, text: `You've left out the last ${IN_A_ROW} ${LEFT_OUT[row.value]?.many ?? 'suggestions'} from ${projectName}. Stop suggesting them?`, evidence };
  }
  const member = await memberFor(ctx, row.value, row.project_id);
  if (!member) return null;
  const who = member.id === ctx.memberId ? 'yourself' : firstName(member.name);
  return { id: row.id, text: `You've given ${who} the last ${IN_A_ROW} ${projectName} tasks. Do this every time?`, evidence };
}

/**
 * The habit question a conversation shows its reader, or null. Asking is
 * recorded, so it is the same question however often it is shown, in any
 * number of windows, and nobody is asked more than one a day.
 */
export async function habitQuestion(ctx: InboxContext, threadId: string, projectId: string): Promise<InboxHabitQuestion | null> {
  // Yes writes a rule for every agent on the project: only who may write one is asked.
  if (ctx.access.role === 'agent' || !inboxReaches(ctx, projectId) || !inboxAllows(ctx, 'project_context.manage')) return null;
  const db = comms(ctx.service);
  const [asked, project] = await Promise.all([
    many<HabitRow & Row>(db.from('inbox_habits').select(COLUMNS).eq('member_id', ctx.memberId).order('asked_at', { ascending: false }).limit(500)),
    one<{ name: string }>(ctx.service.from('projects').select('name').eq('id', projectId).is('deleted_at', null).maybeSingle()),
  ]);
  if (!project) return null;
  const open = asked.find((row) => !row.answer && row.project_id === projectId && row.conversation_id === threadId);
  if (open) return present(ctx, open, project.name);
  if (asked.some((row) => Date.parse(row.asked_at) >= Date.parse(aDayAgo()))) return null;

  for (const habit of habitsIn(await settledByPerson(ctx, projectId))) {
    const evidence = habit.evidence.map((item) => item.id);
    const before = asked.find((row) => row.project_id === projectId && row.kind === habit.kind && row.value === habit.value);
    if (before?.answer) continue;
    // Choices that already made one question do not make another.
    if (asked.some((row) => row !== before && row.evidence.some((id) => evidence.includes(id)))) continue;
    if (habit.kind === 'assignee' && !await memberFor(ctx, habit.value, projectId)) continue;
    const row = before ? await askAgain(ctx, before, threadId, evidence) : await askFirst(ctx, { project_id: projectId, member_id: ctx.memberId, kind: habit.kind, value: habit.value, conversation_id: threadId, evidence });
    return row ? present(ctx, row, project.name) : null;
  }
  return null;
}

/** Never answered, and still so: the same question on another conversation of the project. */
async function askAgain(ctx: InboxContext, before: HabitRow, threadId: string, evidence: string[]): Promise<HabitRow | null> {
  return one<HabitRow & Row>(comms(ctx.service).from('inbox_habits').update({ conversation_id: threadId, evidence, asked_at: new Date().toISOString() })
    .eq('id', before.id).lt('asked_at', aDayAgo()).is('answer', null).select(COLUMNS).maybeSingle());
}

/** Records the question. Two windows at once ask one: the other shows it, or another habit's gives way. */
async function askFirst(ctx: InboxContext, fields: Omit<HabitRow, 'id' | 'answer' | 'context_id' | 'asked_at'>): Promise<HabitRow | null> {
  const db = comms(ctx.service);
  const { data, error } = await db.from('inbox_habits').insert(fields).select(COLUMNS).single();
  if (error) {
    if ((error as PostgrestError).code !== '23505') throw error;
    const winner = await one<HabitRow & Row>(db.from('inbox_habits').select(COLUMNS).eq('project_id', fields.project_id).eq('member_id', fields.member_id)
      .eq('kind', fields.kind).eq('value', fields.value).maybeSingle());
    return winner && !winner.answer ? winner : null;
  }
  const mine = data as unknown as HabitRow;
  const today = await many<HabitRow & Row>(db.from('inbox_habits').select(COLUMNS).eq('member_id', ctx.memberId)
    .gte('asked_at', aDayAgo()).order('asked_at').order('id'));
  if (today[0]?.id === mine.id || !today.length) return mine;
  const { error: withdrawError } = await db.from('inbox_habits').delete().eq('id', mine.id).is('answer', null);
  if (withdrawError) throw withdrawError;
  return null;
}

export const answerHabitSchema = z.object({ answer: z.enum(['yes', 'no']).nullable() }).strict();

/** The rule a yes leaves in the project's context. */
async function ruleOf(ctx: InboxContext, row: HabitRow): Promise<string> {
  if (row.kind === 'leave_out') return LEFT_OUT[row.value]?.rule ?? 'Do not suggest this from the project\'s emails and meetings.';
  const member = await memberFor(ctx, row.value, row.project_id);
  if (!member) throw new InboxError(409, 'That person can no longer take tasks on this project', 'assignee_gone');
  return `New tasks from this project's emails and meetings go to ${member.name}, unless the message names someone else.`;
}

/**
 * The person's answer: yes writes the rule (or switches it back on), no
 * closes the question for good, null takes the answer back and the rule with it.
 */
export async function answerHabit(ctx: InboxContext, habitId: string, answer: 'yes' | 'no' | null): Promise<{ id: string; answer: 'yes' | 'no' | null }> {
  const id = assertId(habitId, 'question id');
  const db = comms(ctx.service);
  const row = await one<HabitRow & Row>(db.from('inbox_habits').select(COLUMNS).eq('id', id).eq('member_id', ctx.memberId).maybeSingle());
  if (!row) throw new InboxError(404, 'Question not found');
  if (row.conversation_id) await loadTriageableThread(ctx, row.conversation_id);
  if (!inboxReaches(ctx, row.project_id)) throw new InboxError(403, 'You cannot open that project');
  if (!inboxAllows(ctx, 'project_context.manage')) throw new InboxError(403, 'Making this a rule needs permission to manage project context');

  let contextId: string | null = row.context_id;
  if (answer === 'yes') contextId = await switchOn(ctx, row);
  else if (contextId) await setNote(ctx, contextId, false);
  const { error } = await db.from('inbox_habits')
    .update({ answer, answered_at: answer ? new Date().toISOString() : null, context_id: contextId }).eq('id', id);
  if (error) throw error;
  return { id, answer };
}

async function setNote(ctx: InboxContext, contextId: string, active: boolean): Promise<boolean> {
  const { data, error } = await ctx.service.from('project_context').update({ is_active: active }).eq('id', contextId).select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}

/**
 * Puts the rule in force: the one an earlier yes wrote, or a new one. Pinned,
 * so agents read it without looking. Null when the same rule stood before
 * the question: it is not this answer's, so taking the answer back leaves it.
 */
async function switchOn(ctx: InboxContext, row: HabitRow): Promise<string | null> {
  if (row.context_id && await setNote(ctx, row.context_id, true)) return row.context_id;
  const content = await ruleOf(ctx, row);
  const same = await many<{ id: string; created_at: string }>(ctx.service.from('project_context').select('id, created_at').eq('project_id', row.project_id).eq('content', content).eq('is_active', true).limit(1));
  if (same[0]) return Date.parse(same[0].created_at) >= Date.parse(row.asked_at) ? same[0].id : null;
  const { data, error } = await ctx.service.from('project_context')
    .insert({ project_id: row.project_id, category: 'constraint', content, source: 'human', is_active: true, pinned: true }).select('id').single();
  if (error) throw error;
  return (data as { id: string }).id;
}
