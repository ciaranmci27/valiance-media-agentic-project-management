import { filterAssistantMail } from '@/lib/communications/assistant-mail';
/**
 * What a triage agent reads before planning a message, in one call: the
 * message as the agent API shows it, who is speaking and how it reached us,
 * what earlier plans on the conversation did, what still waits on it (its
 * suggestions, replies owed and question, with the ids a new plan names to
 * update them), who outside the team is on it and whether they are a contact,
 * each project in scope with its sections, its open tasks, what was finished
 * there lately and its recent plan items (from any conversation, so a request
 * sent twice becomes one task, and finished work is not suggested again), what
 * people lately approved, changed or left out on the conversation's projects,
 * who can be given work (team), and today's date in the workspace's time zone.
 *
 * In shadow mode the bundle leaves out what this message itself already
 * caused (the old triage ran first): its task links and the tasks they
 * created, the projects it filed, its reminders, its triage, the status it
 * set and the conversation summary it wrote. The scope
 * itself is still the database's, which may include a project the old
 * triage filed from this message.
 *
 * Also here: the queue a triage job works through, and the plan counts the
 * signal adds for the dispatcher.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { comms } from './db';
import { messageDetail } from './agent-read';
import { messageFacts } from './speaker';
import type { AccessibleMessage } from './agent-access';
import type { AccessContext } from '@/lib/access-control';
import { accessAllowsProject } from '@/lib/api/access';
import { PLAN_ITEM_KINDS } from './plan-item-kinds';
import { mayUseKind, planViewer, viewerById, withheldIds } from './plan-permissions';
import { ownAddresses } from './inbox-service';
import { actingForOf, isMissingColumn } from './inbox-visibility';
import { workspaceZone } from '@/lib/api/schedules';
import { dateInZone } from '@/lib/schedules';

type Row = Record<string, unknown>;

/** A conversation is planned once it has been quiet this long (bursts, corrections, edits). */
export const QUIET_MINUTES = 3;
/** A project's pinned notes an email's plan follows, and how much of each. */
const RULES_PER_PROJECT = 10;
const RULE_TEXT = 300;
/** Machine mail about these topics skips the wait. */
const URGENT_TOPICS = ['account_risk', 'security'];
const OPEN_TASKS_PER_PROJECT = 40;
const SUBTASKS_PER_TASK = 15;
const RECENT_DAYS = 14;
const RECENTLY_DONE_PER_PROJECT = 10;
/** The team list stays small: the people and agents work can go to, not everyone who ever joined. */
const TEAM_LIMIT = 100;
/** What waits on the conversation, the people on it and each project's sections: a plan rarely needs more. */
const WAITING_LIMIT = 40;
const WAITING_TEXT = 500;
/** Why the agent suggested it, which its new version says again for itself. */
const NOT_SHOWN_WAITING: ReadonlySet<string> = new Set(['evidence', 'addressee', 'addressee_member_id', 'confidence', 'replaces_item_id']);
const PEOPLE_LIMIT = 25;
const SECTIONS_PER_PROJECT = 40;
/** What people chose lately: enough to see a pattern, on the few projects the conversation is about. */
const CHOICES = 20;
const CHOICE_PROJECTS = 3;
const CHOICE_TEXT = 120;

/** A suggestion's own words, whatever its type calls them. */
const nameOf = (payload: Row) => payload.title ?? payload.name ?? payload.what ?? payload.question ?? null;

/** A suggestion a person settled: what the agent said, and what they made of it. */
function choiceOf(item: Row): Row {
  const payload = (item.payload ?? {}) as Row;
  // An update_task's own fields sit under changes.
  const chosen = { ...payload, ...((payload.changes ?? {}) as Row) };
  const suggested = (((item.result ?? {}) as Row).suggested ?? {}) as Row;
  const short = (value: unknown) => (typeof value === 'string' && value.length > CHOICE_TEXT ? `${value.slice(0, CHOICE_TEXT)}...` : value ?? null);
  const changed = Object.entries(suggested).map(([field, from]) => ({ field, suggested: short(from), chosen: short(chosen[field]) }));
  return {
    type: item.type,
    title: short(suggested.title ?? nameOf(payload)),
    choice: item.state === 'dismissed' ? 'left_out' : 'approved',
    ...(changed.length ? { changed } : {}),
  };
}

async function rows<T = Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

/**
 * access: the caller's. An agent acting for a person (a personal agent) gets
 * only projects that person can open: the message detail, earlier plan items,
 * what is owed, reminders and every project in scope with its tasks are
 * narrowed to them.
 */
export async function triageContext(supabase: SupabaseClient, message: AccessibleMessage, mode: 'live' | 'shadow', access?: AccessContext | null, memberId?: string | null): Promise<Row> {
  const [detail, facts] = await Promise.all([messageDetail(supabase, message, access, memberId), messageFacts(supabase, message.id)]);
  const narrow = !!access && !!actingForOf(access);
  const person = narrow ? await viewerById(supabase, actingForOf(access!)!) : null;
  // An agent plans the email, so it is told all that waits. A person's own key reads what the Inbox shows them.
  const viewer = access && memberId && access.role !== 'agent' ? await planViewer({ service: supabase, access, memberId, scopes: [] }) : null;
  // A row with no project stays; one in a project out of reach goes, when narrowing.
  const inReach = (row: Row) => !narrow || !row.project_id || accessAllowsProject(access!, row.project_id as string, 'api');
  const conversationId = message.thread_id;

  // What this message caused, left out in shadow mode.
  const ownLinks = mode === 'shadow'
    ? await rows<{ task_id: string; relation: string }>(comms(supabase).from('task_links').select('task_id, relation').eq('message_id', message.id))
    : [];
  const ownFiled = mode === 'shadow'
    ? new Set((await rows<{ project_id: string }>(comms(supabase).from('conversation_projects').select('project_id').eq('message_id', message.id))).map((r) => r.project_id))
    : new Set<string>();
  const ownCreated = new Set(ownLinks.filter((l) => l.relation === 'created').map((l) => l.task_id));

  // Every message of the conversation, not only those the bounded read kept.
  const conversationMessageIds = (await rows<{ id: string }>(comms(supabase).from('messages').select('id').eq('thread_id', conversationId)
    .order('received_at', { ascending: false }))).map((m) => m.id);
  const [conversation, plans, allPoints, allReminders, people] = await Promise.all([
    rows<Row>(comms(supabase).from('conversations').select('muted_at').eq('id', conversationId)),
    rows<Row>(comms(supabase).from('plans').select('id, message_id, mode, status, summary, created_at').eq('conversation_id', conversationId).eq('mode', 'live').order('created_at')),
    rows<Row>(comms(supabase).from('reply_points').select('id, who, what, kind, project_id, by_when, urgent, to_agent, created_at').eq('conversation_id', conversationId).eq('state', 'open').order('created_at')),
    rows<Row>(supabase.from('reminders').select('id, title, remind_on, status, task_id, project_id, source_message_id')
      .eq('status', 'open').is('deleted_at', null)
      .in('source_message_id', conversationMessageIds)),
    outsidePeople(supabase, conversationMessageIds),
  ]);
  const points = allPoints.filter(inReach);
  const reminders = allReminders.filter(inReach);
  const allItems = (plans.length
    ? await rows<Row>(comms(supabase).from('plan_items').select('id, plan_id, position, type, intent, project_id, task_id, decision, state, payload, resolved_by, result')
      .in('plan_id', plans.map((p) => p.id as string)).order('position'))
    : []).filter(inReach);
  const withheld = await withheldIds(supabase, viewer, allItems);
  const planItems = allItems.filter((item) => !withheld.has(item.id as string));
  /** Plans with a line they are not shown: their summary speaks of it. */
  const partial = new Set(allItems.filter((item) => withheld.has(item.id as string)).map((item) => item.plan_id));
  // A person sent this message back: it is New again after a live plan of
  // its own that finished applying, with no answer since (an answer re-queues
  // it too, to act on). A plan cut off mid-apply is not one: the agent retries
  // it with its own key, and a fresh plan would make its tasks twice.
  // Its earlier plans are superseded, and a task they made that is in Trash
  // since says so, so the agent plans it again instead of reading it as done.
  const ownPlans = mode === 'live' && message.status === 'new' ? plans.filter((p) => p.message_id === message.id && p.status !== 'applying') : [];
  const lastAnswer = ownPlans.length
    ? (await rows<{ created_at: string }>(comms(supabase).from('answers').select('created_at').eq('message_id', message.id).order('created_at', { ascending: false }).limit(1)))[0] ?? null
    : null;
  const sentBack = ownPlans.length > 0
    && (!lastAnswer || Date.parse(lastAnswer.created_at) < Math.max(...ownPlans.map((p) => Date.parse(p.created_at as string))));
  const waiting = plans.flatMap((plan) => planItems
    .filter((i) => i.plan_id === plan.id && i.type !== 'ask' && (i.state === 'pending' || i.state === 'accepting'))
    .map((item) => ({ item, plan }))).slice(-WAITING_LIMIT);
  const itemTaskIds = [...new Set(planItems.map((i) => i.task_id as string | null).filter((id): id is string => !!id))];
  const liveItemTasks = itemTaskIds.length
    ? new Set((await rows<{ id: string }>(supabase.from('tasks').select('id').in('id', itemTaskIds).is('deleted_at', null))).map((t) => t.id))
    : new Set<string>();

  // Projects in reach: the scope's, and the conversation's.
  const scope = (detail.project_scope ?? {}) as { projects?: { project_id: string }[] };
  const projectIds = [...new Set([
    ...(scope.projects ?? []).map((p) => p.project_id),
    ...((detail.projects ?? []) as { id: string }[]).map((p) => p.id),
  ])].filter((id) => !ownFiled.has(id) || (scope.projects ?? []).some((p) => p.project_id === id))
    .filter((id) => !narrow || accessAllowsProject(access!, id, 'api'));
  const recentSince = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
  // Each project's own reads, side by side, so one busy project cannot crowd the others out.
  const perProject = <T>(read: (projectId: string) => PromiseLike<{ data: unknown; error: unknown }>) =>
    Promise.all(projectIds.map((projectId) => rows<T>(read(projectId)))).then((lists) => lists.flat());
  // The projects the conversation is on, else the ones it could go on.
  const filedIds = ((detail.projects ?? []) as { id: string }[]).map((p) => p.id).filter((id) => projectIds.includes(id));
  const choiceProjects = (filedIds.length ? filedIds : projectIds).slice(0, CHOICE_PROJECTS);
  const chosenBy = () => {
    // Settled by a person: an agent settling its own says nothing about what people want.
    const query = comms(supabase).from('plan_items').select('type, project_id, state, payload, result, resolver:team_members!plan_items_resolved_by_fkey!inner(role)')
      .in('project_id', choiceProjects).eq('mode', 'live').in('state', ['accepted', 'dismissed']).neq('type', 'ask').neq('resolver.role', 'agent');
    // A personal agent learns from its own person's choices alone.
    return (narrow ? query.eq('resolved_by', actingForOf(access!)!) : query).order('resolved_at', { ascending: false }).limit(CHOICES);
  };
  const [projectRows, taskRows, doneRows, recentItems, team, zone, sectionRows, choiceRows, ruleRows] = await Promise.all([
    projectIds.length ? rows<Row>(supabase.from('projects').select('id, name, status, archived_at').in('id', projectIds).is('deleted_at', null)) : [],
    // Top-level tasks only: subtasks come under their parent, below, so a
    // task split into many cannot crowd the others out.
    perProject<Row>((projectId) => supabase.from('tasks').select('id, project_id, title, status, due_date, priority, updated_at, created_by')
      .eq('project_id', projectId).is('deleted_at', null).is('parent_task_id', null).neq('status', 'done')
      .order('updated_at', { ascending: false }).limit(OPEN_TASKS_PER_PROJECT)),
    // What was finished lately, so the agent does not suggest it again.
    perProject<Row>((projectId) => supabase.from('tasks').select('id, project_id, title, completed_at')
      .eq('project_id', projectId).is('deleted_at', null).eq('status', 'done').gte('completed_at', recentSince)
      .order('completed_at', { ascending: false }).limit(RECENTLY_DONE_PER_PROJECT)),
    projectIds.length ? rows<Row>(comms(supabase).from('plan_items').select('id, plan_id, position, type, intent, project_id, task_id, state, payload, conversation_id, created_at')
      .in('project_id', projectIds).eq('mode', 'live').in('state', ['done', 'accepted', 'pending'])
      .gte('created_at', recentSince).order('created_at', { ascending: false }).limit(100)) : [],
    // Who work can go to (suggested_assignee_id): active people and agents, never a guest.
    rows<{ id: string; name: string }>(supabase.from('team_members').select('id, name').eq('status', 'active').neq('role', 'guest')
      .order('name').limit(TEAM_LIMIT)),
    workspaceZone(supabase),
    perProject<Row>((projectId) => supabase.from('initiatives').select('id, project_id, name')
      .eq('project_id', projectId).is('deleted_at', null).neq('status', 'done').order('sort_order').order('created_at').limit(SECTIONS_PER_PROJECT)),
    choiceProjects.length ? rows<Row>(chosenBy()) : [],
    // What people pinned to the project, the habits they said yes to included: these are rules.
    perProject<{ project_id: string; content: string }>((projectId) => supabase.from('project_context').select('project_id, content')
      .eq('project_id', projectId).eq('is_active', true).eq('pinned', true).order('created_at', { ascending: false }).limit(RULES_PER_PROJECT)),
  ]);
  const unseen = await withheldIds(supabase, viewer, recentItems);
  // Each open task's open subtasks, in order.
  const parentIds = taskRows.filter((t) => !ownCreated.has(t.id as string)).map((t) => t.id as string);
  const subtaskRows = parentIds.length
    ? await rows<Row>(supabase.from('tasks').select('id, parent_task_id, title, status, due_date, sort_order, created_at')
      .in('parent_task_id', parentIds).is('deleted_at', null).neq('status', 'done')
      .order('sort_order').order('created_at').limit(SUBTASKS_PER_TASK * parentIds.length))
    : [];

  const brief = (item: Row) => ({
    // What a revert_item names.
    id: item.id,
    type: item.type,
    intent: item.intent,
    project_id: item.project_id,
    task_id: item.task_id,
    state: item.state,
    title: nameOf((item.payload ?? {}) as Row),
  });
  // Said only when true, so every other item reads as before.
  const earlier = (item: Row) => ({
    ...brief(item),
    ...(((item.result ?? {}) as Row).superseded ? { superseded: true } : {}),
    ...(item.task_id && !liveItemTasks.has(item.task_id as string) ? { task_in_trash: true } : {}),
  });
  const current = { ...detail } as Row;
  if (mode === 'shadow') {
    // The message as it arrived: new, with no links and no triage.
    const asArrived = (m: Row) => ({
      ...m,
      status: m.status === 'handled' || m.status === 'needs_human' ? 'new' : m.status,
      linked_tasks: [],
      latest_triage: null,
    });
    Object.assign(current, asArrived(current));
    const projects = ((detail.projects ?? []) as Row[]).filter((p) => !ownFiled.has(p.id as string));
    current.projects = projects;
    // The strongest project left, when the old triage filed the strongest.
    if (ownFiled.has(((detail.project ?? {}) as Row).id as string)) current.project = projects[0] ?? null;
    // Earlier messages keep their history; the summary is the old triage's.
    const thread = detail.thread as Row;
    current.thread = {
      ...thread,
      summary: null,
      messages: (thread.messages as Row[]).map((m) => (m.id === message.id ? asArrived(m) : m)),
    };
  }

  return {
    message: current,
    // Today in the workspace's time zone, for due dates and reminders the message words loosely ("Friday").
    today: dateInZone(new Date(), zone),
    timezone: zone,
    // Who is speaking and how it reached us, as the app worked it out.
    speaker: facts.speaker,
    trust: facts.trust,
    // Who the sender is to us (verified, known, unverified, suspicious); its signals are on message.auth.
    standing: facts.standing ?? 'unverified',
    delivery: facts.delivery,
    addressed_to_agent: facts.addressedToAgent,
    owner_forward_without_note: facts.ownerForwardWithoutNote ?? false,
    // A person sent it back to be planned again: plan it fresh against the projects as they are now.
    ...(sentBack ? { sent_back: true } : {}),
    conversation: {
      id: conversationId,
      muted: !!conversation[0]?.muted_at,
      // What earlier plans on it did, oldest first.
      plans: plans.filter((p) => p.message_id !== message.id || mode === 'live').map((p) => ({
        id: p.id,
        message_id: p.message_id,
        summary: partial.has(p.id) ? null : p.summary,
        created_at: p.created_at,
        items: planItems.filter((i) => i.plan_id === p.id).map(earlier),
        ...(sentBack && p.message_id === message.id && p.status !== 'applying' ? { superseded: true } : {}),
      })),
      // Waiting for a person's OK, from any of its messages, oldest first. A new plan names these ids: replaces_item_id on the
      // item that takes one's place, withdraw_item_ids for one that no longer holds. Never suggest one again.
      waiting: waiting.map(({ item, plan }) => {
        const { parent_item: parentItem, ...payload } = (item.payload ?? {}) as Row;
        const details: Row = Object.fromEntries(Object.entries(payload).filter(([key]) => !NOT_SHOWN_WAITING.has(key)));
        const parent = typeof parentItem === 'number' ? planItems.find((i) => i.plan_id === plan.id && i.position === parentItem) : null;
        const description = details.description as string | undefined;
        return {
          ...details,
          id: item.id, message_id: plan.message_id, type: item.type, intent: item.intent,
          // A piece of another suggestion: that one's id.
          ...(parent ? { under_item_id: parent.id } : {}),
          ...(description && description.length > WAITING_TEXT ? { description: `${description.slice(0, WAITING_TEXT)}...` } : {}),
        };
      }),
      // Replies a person owes, each with its id: settled_reply_ids closes one that no longer needs an answer.
      reply_owed: points,
      open_question: planItems.find((i) => i.type === 'ask' && i.state === 'pending') ? brief(planItems.find((i) => i.type === 'ask' && i.state === 'pending')!) : null,
      reminders: reminders.filter((r) => mode === 'live' || r.source_message_id !== message.id),
      // Everyone on it from outside the team; contact_id is null for somebody not in Contacts yet.
      people,
    },
    // A personal assistant's person, unless they may use every kind: the items they can approve. Guidance only.
    ...(person ? { person_can_approve: Object.keys(PLAN_ITEM_KINDS).filter((type) => mayUseKind(person, type)) } : {}),
    // Who a new task can be suggested for (suggested_assignee_id): a person adding it gives it to them.
    team: team.map((member) => ({ id: member.id, name: member.name })),
    projects: projectRows.map((project) => ({
      id: project.id,
      name: project.name,
      status: project.archived_at ? 'archived' : project.status,
      open_tasks: taskRows.filter((t) => t.project_id === project.id && !ownCreated.has(t.id as string)).slice(0, OPEN_TASKS_PER_PROJECT)
        .map((t) => ({
          id: t.id, title: t.title, status: t.status, due_date: t.due_date, priority: t.priority, updated_at: t.updated_at,
          // Its open subtasks: the pieces it is already split into.
          subtasks: subtaskRows.filter((s) => s.parent_task_id === t.id && !ownCreated.has(s.id as string)).slice(0, SUBTASKS_PER_TASK)
            .map((s) => ({ id: s.id, title: s.title, status: s.status, due_date: s.due_date })),
        })),
      // The sections a new task can go in (section_id).
      sections: sectionRows.filter((section) => section.project_id === project.id).map((section) => ({ id: section.id, name: section.name })),
      // Pinned to the project by its people: follow these.
      rules: ruleRows.filter((rule) => rule.project_id === project.id).map((rule) => (rule.content.length > RULE_TEXT ? `${rule.content.slice(0, RULE_TEXT)}...` : rule.content)),
      // Finished in the last RECENT_DAYS, newest first: not to be suggested again.
      recently_done: doneRows.filter((t) => t.project_id === project.id).map((t) => ({ id: t.id, title: t.title, completed_at: t.completed_at })),
      // What triage did on it lately, from any conversation and channel.
      recent: recentItems.filter((i) => !unseen.has(i.id as string) && (!narrow || i.conversation_id === conversationId) && i.project_id === project.id && (mode === 'live' || i.conversation_id !== conversationId || !ownCreated.has(i.task_id as string)))
        .slice(0, 20).map((i) => ({ ...brief(i), conversation_id: i.conversation_id, created_at: i.created_at })),
    })),
    // What people did with the latest suggestions on the conversation's projects, newest first.
    recent_choices: {
      note: 'One-offs, not rules: each was one person\'s choice on one suggestion. Quiet background, never something to mention or to ask about.',
      choices: choiceRows.map((item) => ({ project_id: item.project_id, ...choiceOf(item) })),
    },
  };
}

/** Everyone on these messages (newest first) from outside the team, and the contact they are, if any. */
async function outsidePeople(supabase: SupabaseClient, messageIds: string[]): Promise<Row[]> {
  if (!messageIds.length) return [];
  const [participants, originals, own] = await Promise.all([
    rows<{ message_id: string; address: string; name: string }>(comms(supabase).from('participants').select('message_id, address, name')
      .in('message_id', messageIds).in('kind', ['from', 'to', 'cc', 'attendee']).order('position').limit(1000)),
    // Whoever wrote what a teammate forwarded is on it too, never as a participant.
    rows<{ original_from_address: string; original_from_name: string | null }>(comms(supabase).from('messages').select('original_from_address, original_from_name')
      .in('id', messageIds).not('original_from_address', 'is', null).limit(PEOPLE_LIMIT)),
    ownAddresses(supabase),
  ]);
  const names = new Map<string, string>();
  for (const { address, name } of [...originals.map((row) => ({ address: row.original_from_address, name: row.original_from_name ?? '' })), ...participants.sort((a, b) => messageIds.indexOf(a.message_id) - messageIds.indexOf(b.message_id))]) {
    if (!own.has(address) && !names.get(address)) names.set(address, name);
  }
  const shown = [...names].slice(0, PEOPLE_LIMIT);
  if (!shown.length) return [];
  const contacts = await rows<{ contact_id: string; email: string }>(supabase.from('contact_emails').select('contact_id, email, contact:contacts!inner(id)')
    .in('email', shown.map(([address]) => address)).is('contact.deleted_at', null));
  const contactOf = new Map(contacts.map((row) => [row.email, row.contact_id]));
  return shown.map(([address, name]) => ({ address, name, contact_id: contactOf.get(address) ?? null }));
}

/** Inboxes by triage mode, among those given. */
export async function inboxModes(supabase: SupabaseClient, inboxIds: string[]): Promise<Map<string, string>> {
  if (!inboxIds.length) return new Map();
  const found = await rows<{ id: string; triage_mode: string }>(comms(supabase).from('inboxes').select('id, triage_mode').in('id', inboxIds));
  return new Map(found.map((row) => [row.id, row.triage_mode]));
}

/**
 * What a triage job works through, oldest first. plans: new messages in plan
 * inboxes whose conversation has been quiet for QUIET_MINUTES (at once: urgent
 * machine mail, meetings, and mail a person sent back or answered), in
 * conversations nobody muted. shadow: messages in shadow
 * inboxes the old triage already handled, with no shadow plan yet, from the
 * last 14 days.
 */
export async function triageQueue(supabase: SupabaseClient, inboxIds: string[], mode: 'plans' | 'shadow', limit = 50, access?: AccessContext): Promise<Row[]> {
  const modes = await inboxModes(supabase, inboxIds);
  const wanted = inboxIds.filter((id) => modes.get(id) === mode);
  if (mode === 'plans') {
    return (await readyToPlan(supabase, inboxIds, wanted, limit, access))
      .map((m) => ({ id: m.id, inbox_id: m.inbox_id, conversation_id: m.thread_id, subject: m.subject, received_at: m.received_at }));
  }
  if (!wanted.length) return [];
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  // What shadow already planned is left out in the query, so the window never fills with it.
  const planned = [...new Set((await rows<{ message_id: string }>(comms(supabase).from('plans').select('message_id')
    .eq('mode', 'shadow').gte('created_at', since))).map((p) => p.message_id))];
  let query = comms(supabase).from('messages').select('id, inbox_id, thread_id, subject, received_at')
    .in('inbox_id', wanted).eq('channel', 'email').in('status', ['handled', 'needs_human']).gte('received_at', since);
  if (planned.length) query = query.not('id', 'in', `(${planned.join(',')})`);
  const handled = await rows<Row>(query.order('received_at').limit(limit));
  return (await filterAssistantMail(supabase, access, handled, m => m.thread_id))
    .map((m) => ({ id: m.id, inbox_id: m.inbox_id, conversation_id: m.thread_id, subject: m.subject, received_at: m.received_at }));
}

/**
 * The new messages ready to plan, oldest first, as stored, with requeued_at
 * (when the message last went back to New for the agent; left out on a
 * database before 20261125000200_followups.sql). wanted: the plan inboxes
 * among inboxIds; a meeting is always planned, whatever its inbox's mode.
 */
async function readyToPlan(supabase: SupabaseClient, inboxIds: string[], wanted: string[], limit: number, access?: AccessContext): Promise<Row[]> {
  if (!inboxIds.length) return [];
  // Muted conversations are left out in the query, so they never fill the window.
  const muted = (await rows<{ id: string }>(comms(supabase).from('conversations').select('id').in('inbox_id', inboxIds).not('muted_at', 'is', null))).map((c) => c.id);
  const read = (columns: string) => {
    let query = comms(supabase).from('messages').select(columns)
      .in('inbox_id', inboxIds).eq('status', 'new')
      .or(wanted.length ? `channel.eq.meeting,inbox_id.in.(${wanted.join(',')})` : 'channel.eq.meeting');
    if (muted.length) query = query.not('thread_id', 'in', `(${muted.join(',')})`);
    return query.order('received_at').limit(limit * 3);
  };
  const columns = 'id, inbox_id, thread_id, subject, received_at, kind, topic, channel';
  const withStamp = await read(`${columns}, requeued_at`);
  if (withStamp.error && !isMissingColumn(withStamp.error)) throw withStamp.error;
  const candidates = withStamp.error ? await rows<Row>(read(columns)) : (withStamp.data ?? []) as unknown as Row[];
  if (!candidates.length) return [];
  const conversations = await rows<{ id: string; last_message_at: string | null; muted_at: string | null }>(comms(supabase).from('conversations')
    .select('id, last_message_at, muted_at').in('id', [...new Set(candidates.map((m) => m.thread_id as string))]));
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const quietBefore = Date.now() - QUIET_MINUTES * 60_000;
  const ready = candidates.filter((m) => {
    const conversation = byId.get(m.thread_id as string);
    if (!conversation || conversation.muted_at) return false;
    // A meeting arrives whole (one package), so it never waits for its conversation to go quiet. Nor does
    // one a person sent back or answered (requeued_at): they are waiting for the plan.
    const urgent = m.channel === 'meeting' || !!m.requeued_at || (m.kind === 'notification' && URGENT_TOPICS.includes(m.topic as string));
    return urgent || !conversation.last_message_at || Date.parse(conversation.last_message_at) <= quietBefore;
  });
  return (await filterAssistantMail(supabase, access, ready, m => m.thread_id)).slice(0, limit);
}

/** The latest of these times, or null. */
function latestOf(times: (string | null | undefined)[]): string | null {
  return times.reduce<string | null>((newest, at) => (at && (!newest || Date.parse(at) > Date.parse(newest)) ? at : newest), null);
}

/**
 * The plan counts the signal adds: ready new messages in plan inboxes, and
 * shadow work waiting. plans_newest_received_at is the newest ready message's
 * arrival; plans_newest_queued_at the newest time anything ready joined the
 * queue, by arriving or by going back to New (requeued_at: sent back,
 * answered), so a dispatcher that wakes on a newer time also wakes for an
 * old message sent back to it.
 */
export async function planSignal(supabase: SupabaseClient, inboxIds: string[], access?: AccessContext): Promise<{
  plans_new_count: number;
  plans_newest_received_at: string | null;
  plans_newest_queued_at: string | null;
  shadow_pending_count: number;
}> {
  const modes = await inboxModes(supabase, inboxIds);
  const [ready, shadow] = await Promise.all([
    readyToPlan(supabase, inboxIds, inboxIds.filter((id) => modes.get(id) === 'plans'), 200, access),
    triageQueue(supabase, inboxIds, 'shadow', 200, access),
  ]);
  // The newest ready message, so the dispatcher wakes for one that arrives as another is planned.
  const newest = latestOf(ready.map((m) => m.received_at as string | null));
  const queued = latestOf(ready.flatMap((m) => [m.received_at as string | null, m.requeued_at as string | null | undefined]));
  return { plans_new_count: ready.length, plans_newest_received_at: newest, plans_newest_queued_at: queued, shadow_pending_count: shadow.length };
}
