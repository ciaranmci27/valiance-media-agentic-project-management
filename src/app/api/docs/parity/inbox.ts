import type { EndpointDoc } from '../docs-data';

const GROUP = 'Inbound Email';
const READ = ['inbound_email.read'];
/** A person's own decision (owner decision 2026-11-27): refused for agents, company or personal (403 people_only). */
const PERSON = ['inbound_email.triage (a person\'s own key or connected AI tool; agents are refused, 403 people_only)'];
const PERSON_NOTE = ' A person\'s own decision: their own key or connected AI tool acting as them; any agent, company or personal, is refused (403 people_only). Acting on a conversation needs it to be in an inbox the key\'s member triages (a shared one with inbound_email.triage, their own personal inbox, or one shared with them while they hold triage): 404 when unreadable, 403 when read only.';
const threadParam = { name: 'threadId', type: 'uuid', required: true, description: 'The conversation (thread), from GET /api/v1/inbox/threads' };
const itemParam = { name: 'id', type: 'uuid', required: true, description: 'The plan item, from GET /api/v1/inbox/threads/:threadId' };

/** What a plan shows and to whom (lib/communications/plan-permissions.ts). */
const THEIRS_NOTE = ' Accepting needs the key\'s member to be allowed to do the thing itself, as they are now: the permission its own screen and route need (adding a task tasks.create, changing somebody else\'s tasks.manage_all, a contact contacts.manage, a lead leads.manage, and so on), and a key with chosen scopes needs that scope (403 missing_permission). A suggestion the member may not use is not shown to them anywhere, and is 404 here.';

/** Inbox setup, rules and a person's decisions. */
export const INBOX_ENDPOINTS: EndpointDoc[] = [
  // Sender rules
  {
    method: 'PATCH', path: '/api/v1/inbox/sender-rules/:id', group: GROUP, scopes: ['inbound_email.triage', 'a person also needs to manage inboxes (inbound_email.manage on the member)'],
    description: 'Change what a sender rule does, or switch it off or back on. Rules are never deleted. The app\'s rule (Inbox > Rules): a person needs to manage inboxes, and changing a rule\'s action makes it theirs (source person). An agent changes only agents\' rules, never a person\'s or one a person switched off (409 person_rule); a rule for one inbox only where it acts on that inbox, and a personal agent never the workspace\'s. Switching one back on while another rule covers the same sender, topic and scope is 409. Answers { rule }. MCP: update_sender_rule.',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'The rule, from GET /api/v1/inbox/sender-rules' }],
    body: [
      { name: 'action', type: 'string', required: false, description: 'ignore (Filtered), fyi (kept as an update) or always (always triaged)' },
      { name: 'enabled', type: 'boolean', required: false, description: 'false switches it off, true back on' },
    ],
  },

  // Conversations
  {
    method: 'GET', path: '/api/v1/inbox/threads', group: GROUP, scopes: READ,
    description: 'Conversations (threads), as the Inbox lists them: those waiting on the key\'s member first, then the rest, each newest activity first, from the inboxes the key\'s member reads (the same rule as the app, on the api channel). A thread waits on you while a decision, a reply or a written draft waits on a person, or no agent read it in time (unread), or, while it is in the Inbox view and until it is marked handled, suggestions wait or the agent\'s choice of project waits for you to confirm (the same rule as GET /api/v1/inbox/count). Each thread carries waits_on_you, confirm_project, reviewed (a person marked it handled since its newest email) and place (the view it lives in: all, fyi, updates, codes or ignored), and: asked ({ who, what }: the newest thing they asked that nobody answered), question (the agent waits for an answer), unread ({ since, reason }), quiet_reason (why filtered or quiet mail needs nothing) and impostor (the sender shows an impostor sign and asks for something risky: the one warning shown); each null when there is none. Answers { inboxes, threads, total, counts (per tab), waiting (how many listed threads wait on you), latest_code, owners_read_personal }. Suggestions count only when the member may use them (see GET /api/v1/inbox/threads/:threadId): the same conversation can wait on a teammate and not on them. The messages routes (/api/v1/inbox/messages) stay: these add the app\'s unit, a conversation with its state, flags and projects. MCP: list_inbox_threads.',
    queryParams: [
      { name: 'status', type: 'string', description: 'The tab: all (default), fyi, updates, codes, ignored, everything, needs_you, needs_reply, new, handled (Done), unassigned, meetings, attachments' },
      { name: 'state', type: 'string', description: 'Within the tab, one state: needs_you, needs_reply, new, handled, unassigned, meetings or attachments' },
      { name: 'inbox_id', type: 'uuid', description: 'One inbox the key reads' },
      { name: 'project_id', type: 'uuid', description: 'Conversations filed on this project' },
      { name: 'task_id', type: 'uuid', description: 'Conversations linked to this task' },
      { name: 'q', type: 'string', description: 'Search, up to 200 characters: every word in the subject, sender, project, inbox, attachment file names or the agent\'s summary, or (three letters or more, as a word start) in the emails\' text' },
      { name: 'limit', type: 'number', description: '1-200, default 50' },
      { name: 'offset', type: 'number', description: 'From 0' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/inbox/threads/:threadId', group: GROUP, scopes: READ,
    description: 'One conversation, as the Inbox shows it: every email oldest first with its triage, attachments and linked tasks, the projects it is filed on, its plans (items with ids; each email\'s newest live plan, with summary, risky_ask and, when it was planned again, earlier: the plan it replaced, and so on back while one still holds a waiting suggestion; an item a newer plan took the place of is marked replaced), replies owed, can_triage (whether the key\'s member may act on it) reply_draft (its newest), reply_drafter (who writes a draft asked for here, or null) and mail_host (where the inbox\'s own mail lives: gmail, google-workspace, microsoft, icloud, other, or null when not known). Also place, impostor, unread and quiet_reason as in the list, ask_agent (whose chat Ask opens for this member, or null) and, in the app only, habit. Each email carries replied_at (a person said they answered it) and internet_message_id (its Message-ID header, without angle brackets; null when it arrived without one), how a mailbox finds it. A waiting suggestion the member may not use (they lack the permission it needs, or cannot open its project or task) is left out, and the conversation reads as if it were not there; what was already added stays. Owners and company agents see every one. 404 for a conversation in an inbox the key cannot read. MCP: get_inbox_thread (bounded text).',
    params: [threadParam],
  },
  {
    method: 'GET', path: '/api/v1/inbox/count', group: GROUP, scopes: READ,
    description: 'The Inbox badge: conversations waiting on the key\'s member across every inbox they read, by the same rule that puts them first in GET /api/v1/inbox/threads (waits_on_you). Answers { needs_attention, total, urgent, decide, reply }. MCP: get_inbox_count.',
  },

  // A person's decisions on a conversation
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/handled', group: GROUP, scopes: PERSON,
    description: `Done (Mark handled): what waited on the agent or on a person becomes handled, every email counts as reviewed, every suggestion shown to them that still waits and the open question are set aside without approving them (one they are not shown goes on waiting for the teammates who may use it), replies owed settle, the "needs you" notification clears for everyone, and the person's own open "Reply to" reminders from it close. Nothing is sent. Answers { handled, reviewed, closed_reminders, suggestions_left, undo } (undo is the receipt POST .../handled/undo takes).${PERSON_NOTE} MCP: mark_inbox_thread_handled.`,
    params: [threadParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/handled/undo', group: GROUP, scopes: PERSON,
    description: `Undo Done with its receipt: each email goes back to how it was (its status, and unreviewed when it had not been reviewed), the suggestions, question and replies owed it set aside wait again, and the person's own "Reply to" reminders it closed open again. Only what is still as Done left it changes. A receipt without suggestions and reply_points still works. (The app sends DELETE .../handled with it.) Answers { reopened, reminders, suggestions }.${PERSON_NOTE} MCP: undo_inbox_thread_handled.`,
    params: [threadParam],
    body: [
      { name: 'messages', type: 'object[]', required: true, description: 'From the receipt: id, status, unreviewed' },
      { name: 'reminders', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'suggestions', type: 'uuid[]', required: false, description: 'From the receipt' },
      { name: 'reply_points', type: 'uuid[]', required: false, description: 'From the receipt' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/reopen', group: GROUP, scopes: PERSON,
    description: `Reopen a conversation that is done without Done's receipt (one done earlier, or by someone else): its newest handled email waits on a person again, unreviewed, so the conversation needs you, with the suggestions, question and replies owed the last Done set aside. Reminders that closed stay closed. 409 while something in it already waits, or when nothing in it is handled. Answers { message_id, suggestions (the ids that wait again) }.${PERSON_NOTE} MCP: reopen_inbox_thread.`,
    params: [threadParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/replied', group: GROUP, scopes: PERSON,
    description: `"I replied", from the person's own mail: nobody waits for a reply any more. Replies owed settle, the person's own open "Reply to" reminders from it close, a written draft counts as used, and when nothing else waits (no suggestion, no question) the conversation is done. Nothing is sent. Answers { finished, undo } (undo is the receipt POST .../replied/undo takes).${PERSON_NOTE} MCP: mark_inbox_thread_replied.`,
    params: [threadParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/replied/undo', group: GROUP, scopes: PERSON,
    description: `Undo "I replied" with its receipt, as it came: the emails wait for a reply again, and what it settled or finished is as it was. Only what is still as this person's "I replied" left it changes. (The app sends DELETE .../replied with it.) Answers { undone }.${PERSON_NOTE} MCP: undo_inbox_thread_replied.`,
    params: [threadParam],
    body: [
      { name: 'messages', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'reply_points', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'handled', type: 'object|null', required: true, description: 'From the receipt: what finishing the conversation changed, as POST .../handled/undo takes it' },
      { name: 'reminders', type: 'uuid[]', required: false, description: 'From the receipt' },
      { name: 'draft_id', type: 'uuid|null', required: false, description: 'From the receipt' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/plan-now', group: GROUP, scopes: PERSON,
    description: `Make a plan: the agent reads the newest email at once, whether it never did, read it as nothing to do, or the conversation is done. One already waiting for it goes to the front and answers the same. A muted conversation is not muted any more. 409 with the reason when no agent can read this inbox. Answers { message_id }.${PERSON_NOTE} MCP: plan_inbox_thread_now.`,
    params: [threadParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/send-back', group: GROUP, scopes: PERSON,
    description: `Back to the agent: the email (the newest by default) is New again and the agent plans it again; what its earlier plans still waited on settles as superseded. The agent's next plan for it is new work: an idempotency_key (or Idempotency-Key header) used before the send back no longer replays the earlier plan. The thread then shows the new plan, with the one it replaced as plan.earlier. 409 when it already waits. Answers { message_id, superseded }.${PERSON_NOTE} MCP: send_inbox_thread_to_agent.`,
    params: [threadParam],
    body: [{ name: 'message_id', type: 'uuid', required: false, description: 'The email; the newest by default' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/move-to-inbox', group: GROUP, scopes: PERSON,
    description: `Move to Inbox: a filtered email is New and read in full, and for a member who manages inboxes its sender is always read in full from now on (a rule for that exact address). 409 when it is not filtered. Answers { message_id, rule }.${PERSON_NOTE} MCP: move_email_to_inbox.`,
    params: [threadParam],
    body: [{ name: 'message_id', type: 'uuid', required: true, description: 'The filtered email' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/answer', group: GROUP, scopes: PERSON,
    description: `Answer the agent's question (a decision card): the answer is kept with the email, which goes back to the agent. 404 when nothing asks; 409 when it already waits for the agent. Answers { message_id }.${PERSON_NOTE} MCP: answer_inbox_question.`,
    params: [threadParam],
    body: [
      { name: 'answer', type: 'string', required: true, description: 'Up to 2000 characters' },
      { name: 'message_id', type: 'uuid', required: false, description: 'The email asking; the newest one asking by default' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/draft', group: GROUP, scopes: PERSON,
    description: `Ask the inbox's agent for a reply draft to the newest email; on a personal inbox with no agent of its own, its person's assistant writes it. One request waits per conversation: asking again while one waits answers that one. 409 when nobody can write it (no agent and no assistant, assistants off, or the assistant cannot read the inbox until Sort my inbox is on), or the writer has Draft replies off. Nothing is sent. Answers the draft (201).${PERSON_NOTE} MCP: request_reply_draft.`,
    params: [threadParam],
    body: [{ name: 'instructions', type: 'string', required: false, description: 'What to say, up to 2000 characters' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/draft/copied', group: GROUP, scopes: PERSON,
    description: `The person copied a written draft into their own mail (409 for one not written); the first copy is kept. Nothing is sent. Answers the draft.${PERSON_NOTE} MCP: mark_reply_draft_copied.`,
    params: [threadParam],
    body: [{ name: 'draft_id', type: 'uuid', required: true, description: 'The draft' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/agent-work', group: GROUP, scopes: PERSON,
    description: `Undo all: everything the agent did with these emails (or the whole conversation), or only its links to one task, taken back. Answers the receipt { plan_items, tasks, reminders, links, kept } that POST .../agent-work/restore takes.${PERSON_NOTE} MCP: undo_agent_work.`,
    params: [threadParam],
    body: [
      { name: 'message_ids', type: 'uuid[]', required: false, description: 'Up to 200; every email of the conversation when left out' },
      { name: 'task_id', type: 'uuid', required: false, description: 'Only the agent\'s links to this task' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/agent-work/restore', group: GROUP, scopes: PERSON,
    description: `Restore all: send the receipt Undo all answered; what belongs to this conversation comes back. (The app sends DELETE .../agent-work with it; over the API it is a POST, since a DELETE here carries no body.) Answers { restored, kept }.${PERSON_NOTE} MCP: restore_agent_work.`,
    params: [threadParam],
    body: [
      { name: 'plan_items', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'tasks', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'reminders', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'links', type: 'object[]', required: true, description: 'From the receipt: message_id, task_id, relation, triage_id, linked_by' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/add-all', group: GROUP, scopes: PERSON,
    description: `Add all: every waiting suggestion of a meeting, accepted as the person's through the usual accept (questions are left, and so is what they may not use, unsaid). A second call adds nothing twice; undo is per item. Meetings only. Answers what was added.${PERSON_NOTE} MCP: add_all_meeting_suggestions.`,
    params: [threadParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/confirm-sender', group: GROUP, scopes: PERSON,
    description: `"This is really them": the email and the address's other unconfirmed emails in the conversation become known (auth.standing), not unverified or suspicious, and trusted (auth.trust), with sender_check recording who said so; later email from the address reads as known until someone reports one as fake, even when its signature or DMARC check fails (the failure stays among auth.signals). Meetings have no sender to check (409). Answers { message_ids, standing, verdict }, which POST .../sender-check/undo takes back.${PERSON_NOTE} MCP: confirm_email_sender.`,
    params: [threadParam],
    body: [{ name: 'message_id', type: 'uuid', required: false, description: 'One email of the conversation; the newest when left out' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/report-fake', group: GROUP, scopes: PERSON,
    description: `"Report as fake": the email becomes suspicious (auth.standing, a reported_fake signal first), so every item an agent plans for it is proposed and nothing applies on its own. Answers { message_ids, standing, verdict }, which POST .../sender-check/undo takes back.${PERSON_NOTE} MCP: report_email_fake.`,
    params: [threadParam],
    body: [{ name: 'message_id', type: 'uuid', required: false, description: 'One email of the conversation; the newest when left out' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/sender-check/undo', group: GROUP, scopes: PERSON,
    description: `Undo "This is really them" or "Report as fake": the emails it changed go back to the standing and trust they had before. Answers { message_ids, standing, verdict: null }.${PERSON_NOTE} MCP: undo_email_sender_check.`,
    params: [threadParam],
    body: [{ name: 'message_id', type: 'uuid', required: false, description: 'One email of the conversation; the newest when left out' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/nothing-to-do', group: GROUP, scopes: PERSON,
    description: `Nothing to do: a meeting's waiting suggestions are skipped, its messages handled, and the dismissal recorded. Meetings only. Answers the dismissal and its undo receipt, which POST .../nothing-to-do/undo takes.${PERSON_NOTE} MCP: mark_meeting_nothing_to_do.`,
    params: [threadParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/nothing-to-do/undo', group: GROUP, scopes: PERSON,
    description: `Undo Nothing to do with its receipt: the suggestions wait again, the messages go back as they were, the mark clears. (The app sends DELETE .../nothing-to-do with it; over the API it is a POST, since a DELETE here carries no body.) Answers { cleared }.${PERSON_NOTE} MCP: undo_meeting_nothing_to_do.`,
    params: [threadParam],
    body: [
      { name: 'skipped', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'handled', type: 'object[]', required: true, description: 'From the receipt: id, status, unreviewed' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/move-tasks', group: GROUP, scopes: ['inbound_email.triage (a person\'s own API key; agents are refused, 403 people_only)'],
    description: `After the conversation moved to another project: the top-level tasks its agent made from it follow, each by the rules of moving a task (PATCH /api/v1/tasks/:id with project_id). dry_run true answers { dry_run, project, tasks (each with refused: null, or why it cannot move), losing (who would lose access, and on which tasks), can_unassign, can_add_members } and changes nothing; without it, answers what moved. 404 when a named task is not one the agent made from this conversation or is already on that project. A person\'s own decision, with their own API key (a connected AI tool never carries inbound_email.triage); any agent, company or personal, is refused (403 people_only). The conversation must be in an inbox the key\'s member triages: 404 when unreadable, 403 when read only. MCP: move_inbox_thread_tasks.`,
    params: [threadParam],
    body: [
      { name: 'project_id', type: 'uuid', required: true, description: 'Where the tasks go: a project the key reaches' },
      { name: 'task_ids', type: 'uuid[]', required: false, description: 'Only these (up to 100); every one when left out' },
      { name: 'lost_access', type: 'refuse|unassign|add_to_project', required: false, description: 'For whoever cannot open the new project: refuse (default), take them off, or add them to it (needs project_members.manage)' },
      { name: 'dry_run', type: 'boolean', required: false, description: 'true: list what would move and who would lose it, change nothing' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/projects', group: GROUP, scopes: PERSON,
    description: `File the conversation on a project beside its others (or confirm one the agent guessed), as the person's (source person), optionally remembering the sender (needs contacts.manage) or domain for future mail. Agents file through POST /api/v1/inbox/messages/:id/plan. Answers { project, remembered_sender, remembered_domain } (201).${PERSON_NOTE} MCP: add_inbox_thread_project.`,
    params: [threadParam],
    body: [
      { name: 'project_id', type: 'uuid', required: true, description: 'A project the key reaches' },
      { name: 'remember_sender', type: 'object', required: false, description: '{ address, project_ids }: an address that wrote in this conversation' },
      { name: 'remember_domain', type: 'object', required: false, description: '{ domain, project_ids }' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/change-project', group: GROUP, scopes: PERSON,
    description: `Another project in place of the one shown first (the others stay). The plan still waiting follows it: new tasks, reminders and contacts move, without the old project's section and parent task, suggestions about the old project's tasks come off (expired, superseded reason project_changed), and approved work stays where it is. While a task on the old project is linked, that project stays on the conversation behind the new one. Answers { project, note (what happened, in a sentence or two), undo } (undo is the receipt POST .../change-project/undo takes). 403 for a project the member cannot open.${PERSON_NOTE} MCP: change_inbox_thread_project.`,
    params: [threadParam],
    body: [{ name: 'project_id', type: 'uuid', required: true, description: 'A project the key reaches' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/change-project/undo', group: GROUP, scopes: PERSON,
    description: `Undo a change of project with its receipt, as it came: the project before is back, and the suggestions with it as they were written (read from what is stored, never from the receipt). Only what is still as this person's change left it. 409 once a task on the new project is linked to the conversation. (The app sends DELETE .../change-project with it.) Answers { undone }.${PERSON_NOTE} MCP: undo_inbox_thread_project_change.`,
    params: [threadParam],
    body: [
      { name: 'projects', type: 'object[]', required: true, description: 'From the receipt: id, source' },
      { name: 'items', type: 'object[]', required: true, description: 'From the receipt: only each id counts' },
      { name: 'taken_off', type: 'uuid[]', required: true, description: 'From the receipt' },
      { name: 'project_id', type: 'uuid', required: false, description: 'From the receipt' },
    ],
  },
  {
    method: 'DELETE', path: '/api/v1/inbox/threads/:threadId/projects/:projectId', group: GROUP, scopes: PERSON,
    description: `Take a project off the conversation; 409 while one of its emails is linked to a task on that project. Answers { removed }.${PERSON_NOTE} MCP: remove_inbox_thread_project.`,
    params: [threadParam, { name: 'projectId', type: 'uuid', required: true, description: 'The project' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/links', group: GROUP, scopes: PERSON,
    description: `Link the conversation (its newest email, or message_id) to a task on a project the key reaches, as the person's; the conversation is filed on that project too. Agents link through their plans. Answers { task_id, message_id, relation, project_set } (201).${PERSON_NOTE} MCP: link_inbox_thread_task.`,
    params: [threadParam],
    body: [
      { name: 'task_id', type: 'uuid', required: true, description: 'The task' },
      { name: 'relation', type: 'string', required: false, description: 'related (default), updated or created' },
      { name: 'message_id', type: 'uuid', required: false, description: 'The email; the newest by default' },
    ],
  },
  {
    method: 'DELETE', path: '/api/v1/inbox/threads/:threadId/links', group: GROUP, scopes: PERSON,
    description: `Unlink the conversation from a task: every link between its emails and the task goes, whoever made it. The task stays. Answers { removed }.${PERSON_NOTE} MCP: unlink_inbox_thread_task.`,
    params: [threadParam],
    queryParams: [{ name: 'task_id', type: 'uuid', description: 'Required: the task' }],
  },

  // The agent's plans
  {
    method: 'POST', path: '/api/v1/inbox/plan-items/:id/accept', group: GROUP, scopes: PERSON,
    description: `Accept the agent's proposal, applied as the person's, optionally changing it as listed below. A new task the agent suggested for someone (suggested_assignee_id) goes to them when they can open the project and the person may assign others; otherwise to the inbox's default assignees. Groups (create_task items with parent_item): accepting a parent also accepts its waiting pieces, each as a subtask of the new task and in its project, and answers children: [{ id, state, task_id, error? }] (one that cannot be added keeps waiting, with error). Accepting a piece whose parent still waits accepts the parent first and answers parent: { id, state, task_id }; a piece whose parent was added goes under its task; one whose parent was skipped or undone is a top-level task. A piece moved to another project than its parent's is 422 project_does_not_match_parent_item: ungroup it (parent_item null) first. 409 when it no longer waits.${THEIRS_NOTE}${PERSON_NOTE} MCP: accept_plan_item.`,
    params: [itemParam],
    body: [
      { name: 'project_id', type: 'uuid', required: false, description: 'Another project. A group\'s parent takes its waiting pieces with it' },
      { name: 'task_id', type: 'uuid', required: false, description: 'Another task' },
      { name: 'title', type: 'string', required: false, description: 'Up to 500 characters' },
      { name: 'due_date', type: 'string', required: false, description: 'YYYY-MM-DD, or null' },
      { name: 'parent_item', type: 'null', required: false, description: 'A new task only. null ungroups it: a top-level task in its project' },
      { name: 'parent_task_id', type: 'uuid|null', required: false, description: 'A new task only. Under this open, top-level task of the same project (422 as on the plan otherwise); null: a top-level task' },
      { name: 'suggested_assignee_id', type: 'uuid|null', required: false, description: 'A new task only. Who it goes to (an active member, 422 suggested_assignee_not_found otherwise); null: the inbox\'s default assignees' },
      { name: 'remind_on', type: 'string|null', required: false, description: 'A reminder only. YYYY-MM-DD, or null (no day, and no time)' },
      { name: 'remind_at', type: 'string|null', required: false, description: 'A reminder only. HH:MM (24-hour), or null' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/plan-items/:id/dismiss', group: GROUP, scopes: PERSON,
    description: `Turn down the agent's proposal. A group's parent takes its waiting pieces with it, and restore brings them back together. Answers { dismissed: true }, with children: [{ id, state, task_id }] for a group's parent. 404 for one the member may not use, as when reading the conversation.${PERSON_NOTE} MCP: dismiss_plan_item.`,
    params: [itemParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/plan-items/:id/undo', group: GROUP, scopes: PERSON,
    description: `Undo one thing the agent did (Not a task, for a task it made: to Trash); a task changed since is left alone and reported (changed_since).${PERSON_NOTE} MCP: undo_plan_item.`,
    params: [itemParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/plan-items/:id/restore', group: GROUP, scopes: PERSON,
    description: `Take back an undo (the item's work comes back) or a skip (the suggestion waits again; a group's parent brings back the pieces skipped with it, listed in children).${PERSON_NOTE} MCP: restore_plan_item.`,
    params: [itemParam],
  },
  {
    method: 'POST', path: '/api/v1/inbox/plans/:id/undo', group: GROUP, scopes: PERSON,
    description: `Undo everything the agent did with one email (its live plan). Answers { items }.${PERSON_NOTE} MCP: undo_triage_plan.`,
    params: [{ name: 'id', type: 'uuid', required: true, description: 'The live plan, from GET /api/v1/inbox/threads/:threadId' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/approve', group: GROUP, scopes: PERSON,
    description: `Approve the conversation's plan in one go: the suggestions kept are added as the person's, each with its edits (tasks before their steps), and those left out are set aside (result.left_out). Each needs what accepting it alone needs. One the member is not shown is passed over without a word, and one that fails is listed in failed ({ id, error }) while the rest go through. A waiting step that is in neither list goes on waiting; a kept step of a task left out becomes a task of its own. When nothing else on the conversation waits (a suggestion, a question, a reply owed, an email the agent has still to read) it is marked handled: finished true. reply_needed: they still wait for an answer, so it reads as Needs reply. What the agent suggested stays on each item a person changed (result.suggested). Sent again by the same person it answers the same and adds nothing twice. 422 not_on_this_conversation or approved_and_left_out, nothing changed. Answers { items, failed, finished, reply_needed, undo } (undo is the receipt POST .../approve/undo takes).${PERSON_NOTE} MCP: approve_inbox_plan.`,
    params: [threadParam],
    body: [
      { name: 'items', type: 'object[]', required: true, description: 'At least one of { id, edits: { due_date, remind_on, remind_at, suggested_assignee_id (each null to clear), project_id } }; edits optional' },
      { name: 'left_out', type: 'uuid[]', required: false, description: 'The suggestions not wanted' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/approve/undo', group: GROUP, scopes: PERSON,
    description: `Undo an approval with its receipt: what it added goes to Trash (or back to how it was), every suggestion waits again as the agent wrote it, left out ones too, and the conversation is no longer handled. Only what is still as this person's approval left it. When somebody else started on one of its tasks since (changed its status, commented, logged time, ticked a step or added a file) and started is not sent, nothing changes: 409 work_started with details.started ({ item_id, title, by } each). (The app sends DELETE .../approve with it, which answers those in started instead of the 409.) Answers { undone, started }.${PERSON_NOTE} MCP: undo_approve_inbox_plan.`,
    params: [threadParam],
    body: [
      { name: 'undo', type: 'object', required: true, description: 'The receipt: { approved, left_out, handled }' },
      { name: 'started', type: 'string', required: false, description: 'keep (leave the tasks somebody works on, undo the rest) or undo (everything)' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/threads/:threadId/plan-changes', group: GROUP, scopes: ['inbound_email.triage'],
    description: 'Change the plan waiting on a conversation because a person asked in the chat. Agents may call it: everything it leaves waits for a person\'s OK, whoever asked (result.from_chat). Items are checked as POST /api/v1/inbox/messages/:id/plan checks them (422 invalid_items; edit_not_for_this_item, not_on_this_conversation or invalid_change for a change), all before anything is written. What already waits is not added: already has its id; a new task already open on the project puts that task\'s id there. A second change to a task joins the one that waits. A suggestion a person settled is left alone. A task taken off or moved takes its waiting steps along. A conversation already handled needs a person again. With chat_message_id, the person who wrote it must be able to triage this inbox (403 asker_cannot_triage) and it must be a message to the caller (422 chat_message_not_yours). With an idempotency_key already used on the conversation the same body answers the same and another is 409 idempotency_conflict. Answers { receipt: { id, thread_id, added, changed, removed, already, undone }, items, notes } (notes: plain sentences to say; the receipt, items and notes leave out what the person who asked may not use, and such a suggestion cannot be named: 422 not_on_this_conversation). MCP: change_inbox_plan.',
    params: [threadParam],
    body: [
      { name: 'add', type: 'PlanItem[]', required: false, description: 'Up to 10, as in a plan (POST /api/v1/inbox/messages/:id/plan), without ask. parent_item is the index in this list' },
      { name: 'change', type: 'object[]', required: false, description: 'Up to 30 of { item_id, title, description, due_date, remind_on, remind_at, priority, project_id, section_id, suggested_assignee_id, text }: only what changes, and only what that kind of suggestion has' },
      { name: 'remove', type: 'uuid[]', required: false, description: 'Up to 30 suggestions to take off (expired, superseded reason removed_in_chat)' },
      { name: 'summary', type: 'string', required: false, description: 'The plan\'s summary, when the change makes the old one wrong' },
      { name: 'chat_message_id', type: 'uuid', required: false, description: 'The chat message that asked: its answer shows what changed, with Undo' },
      { name: 'idempotency_key', type: 'string', required: false, description: 'Retries with the same key and body answer the same' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/inbox/plan-changes/:id/undo', group: GROUP, scopes: ['inbound_email.triage'],
    description: 'Undo a change made to a plan from the chat: what it added comes off, what it changed or took off is back as it was, and a conversation it reopened is handled again. What a person settled since stays. Twice is once. Answers the receipt, undone true. MCP: undo_plan_change.',
    params: [{ name: 'id', type: 'uuid', required: true, description: 'The change, receipt.id from POST /api/v1/inbox/threads/:threadId/plan-changes' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/habits/:id', group: GROUP, scopes: PERSON,
    description: `Answer the question the Inbox asks when a person made the same choice three times in a row on a project (new tasks given to the same person, or one kind of suggestion left out). yes writes a pinned rule in the project's context, no is never asked again, null takes the answer back and the rule with it. Only the person asked (404 otherwise), who may manage project context. Answers { id, answer }.${PERSON_NOTE} MCP: answer_inbox_habit.`,
    params: [{ name: 'id', type: 'uuid', required: true, description: 'The question' }],
    body: [{ name: 'answer', type: 'string|null', required: true, description: 'yes, no or null' }],
  },
  {
    method: 'POST', path: '/api/v1/inbox/reply-points/:id/resolve', group: GROUP, scopes: PERSON,
    description: `Mark a reply owed as done. Answers { resolved: true }.${PERSON_NOTE} MCP: resolve_reply_owed.`,
    params: [{ name: 'id', type: 'uuid', required: true, description: 'The reply owed, from GET /api/v1/inbox/threads/:threadId' }],
  },
];
