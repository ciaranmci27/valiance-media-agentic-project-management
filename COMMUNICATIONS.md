# Communications

Everything people send your team (today email, next SMS, later Slack or
Telegram) is data brought into the database for the agent to act on. It lives
in the app's Postgres schema, `pm`, with the rest of the app, built so a new
channel adds an adapter and reuses everything else.

```
channel webhook -> adapter (one per channel) -> communications core -> agent API + Inbox
```

- **Adapter**: receives a provider's webhook, verifies it, and turns it into
  core rows. Email's adapter is `src/lib/communications/email/`; nothing
  outside that folder knows about MIME, Message-IDs or DKIM.
- **Core**: conversations, messages, the projects a conversation is on, the
  sender's scope, triage, task links. The same for every channel.
- **Consumers**: the triage agent through `/api/v1/inbox/*`, and people
  through the Inbox (`/api/workspace/inbox/*`). Neither cares which channel a
  message came from.

## Reaching the schema

Since 2.0 the Inbox's tables, views and functions live in the app's own
schema, `pm`, with everything else (2.0 moved them there from
`communications`, in `20261123000000_move_to_pm.sql`). Every Supabase client the app makes reads `pm` by default; Inbox code
still goes through one accessor (`src/lib/communications/db.ts`), so it reads
the same:

```ts
comms(client).from('messages')
comms(client).rpc('message_scope', { p_message_id })
```

Grants:

- `service_role` (the app's server, the agent API) has every table, view and
  function.
- `authenticated` can only `SELECT`, under RLS (`can_read_inbox`,
  `can_read_message`), for live sync and the task-link counts.
- `anon` has nothing.
- Every write goes through the server, and the functions that write check
  `auth.role() = 'service_role'` themselves.

Live sync: `store.tsx` subscribes to `postgres_changes` on `pm` and labels
the Inbox's tables `communications.<name>` (`INBOX_TABLE_NAMES` in
`communications/db.ts`), so cached Inbox reads and core reads never share a
key. `INBOX_TABLES` in `inbox-types.ts` lists those labels.

**Exposing it.** Supabase's API must serve `pm` and `pm_custom`
(Dashboard > Data API > Exposed schemas). The 1.11 migration adds them to the
database role's own copy of that list, keeping every schema already on it:

```sql
ALTER ROLE authenticator SET pgrst.db_schemas = '<the existing list>, pm, pm_custom';
NOTIFY pgrst, 'reload config';
```

## Tables

| Table | What it holds |
| --- | --- |
| `inboxes`, `inbox_access` | An agent's inbox (e.g. the triage agent's relay address) and who may read it. |
| `endpoints` | An address of its own that mail can arrive at. It never decides a project (`project_id` is no longer set). `channel` says which kind. |
| `client_domains`, `client_addresses` | Senders mapped to a project by domain or exact address. Contacts map through `contact_emails`. |
| `conversations` | A thread. `channel`, subject, summary. |
| `conversation_projects` | Every project a conversation is on, with its `source` (below). |
| `messages` | One received message: sender, body, `kind` (person, team, meeting_notes, notification, marketing), `status`, `channel`, `external_id`, `sender_member_id`, `sender_verified`. Still keyed to its conversation by `thread_id`. |
| `message_endpoints` | Every endpoint a message arrived through (mail to `acme@` and `globex@` at once keeps both). |
| `message_candidates` | The projects its sender maps to, and why (contact, domain, sender). |
| `participants` | From, To, Cc. View `conversation_participants` rolls them up. |
| `attachments`, `files` | Attachments; `files` stores each byte-identical file once per inbox. |
| `triage` | The agent's read of a message: outcome, summary, question, `project_ids` it filed on. |
| `task_links` | Message to task: created, updated or related. |
| `answers` | A person's answer to the agent's question on a conversation. |
| `meetings` | A meeting conversation's details: title, times, organizer, Doc, and the script's key that joins a late transcript to it. |
| `reply_drafts`, `sender_rules`, `maintenance_runs` | Drafts on request, a person's sorting rules, retention bookkeeping. |

## Projects: one conversation, several projects

A meeting or a teammate's email can cover several projects, so a conversation
links to any number of them (`conversation_projects`), and each item (a task,
a reminder) is filed on its own project.

Each link records how it got there. A stronger source replaces a weaker one,
never the other way:

| Source | Meaning |
| --- | --- |
| `person` | Someone set or confirmed it, or answered the agent's question. |
| `address` | Older mail only: it came through an address that belonged to one project. Nothing new is filed this way. |
| `mapped` | The sender maps to exactly this one project. |
| `inferred` | The sender maps to several; the agent picked this one. |
| `guessed` | Nothing mapped; the agent chose from the content. Shown as "(guessed)". |

## Scope: what a message may touch

The safety rule is about the sender: a client's email must never file work on
another client's project. It lives in SQL only, in
`pm.scope_source(message, project)` and
`pm.message_scope(message)`.

A message may touch:

- **conversation**: the conversation's projects. A `guessed` one only counts
  for a teammate's message, so a client's reply can't ride on a guess.
- **mapped**: its sender's candidate projects.
- **team**: any open project, when `sender_member_id` is set (a verified
  teammate wrote or forwarded it).
- **meeting_notes**: any open project, when it is sorted `meeting_notes`
  and `sender_verified`.
- **answered**: any open project, but only for the email a person answered
  the agent's question on. Other emails in the conversation don't inherit it.
- **home**: the workspace's home project (`projects.is_home`, Settings >
  Workspace > Projects), filed as `guessed`, only as the fallback and only
  for a **shared** inbox: mail in a personal inbox (`inboxes.owner_member_id`
  set) never falls back to it, since its work would become visible to the
  whole team; there the only default project is one the person set. For a
  shared inbox: while the setting uses it (not `projects_only`) and nothing maps the message to
  another project (no other project on its conversation, no mapping candidate). `pm.home_project_fallback(message)`
  decides; `message_scope` answers it as `home_project_id`. A client's email
  that maps to a client project never reaches the home project.
  Who may file on it: the home project is the company's shared catch-all.
  Every active person but a guest can open it, and so can every agent that
  handles a shared inbox (as its handler or through a handler group), by
  project membership the database keeps in step
  (`pm.sync_home_project_members`, rows marked `project_members.home_rule`).
  Anyone else is added by hand, as on any project.

"Open" is `project_accepts_messages`: not trashed, not archived, status
`active`.

Every write a message causes is checked against this in the database:
`record_triage` (each named project and each linked task's project),
`link_message_task`, `file_message_project`, and reminders created from a
message. An out-of-scope project raises `EMAIL_PROJECT_OUT_OF_SCOPE`
and nothing is written; the API answers 422 with `reason:
project_out_of_scope` and the message's `project_scope`.

A person (Inbox) adds a project with `add_conversation_project` (recorded as
`person`) and removes one with `remove_conversation_project`. Removal is
refused while a linked task sits in that project. Nothing replaces a
conversation's projects wholesale: `set_conversation_project` only adds.

Writes that file a project lock the conversation row first, so two links on
one conversation run in turn.

Migrations are applied in order and each is safe to re-run on its own, but
never re-run `20261026091944_communications_schema.sql` after the migrations
that follow it: it would put back its own versions of functions they replaced.

## Making a shared inbox personal

A personal agent (one bound to a person, `team_members.delegate_of`) reads
only its person's personal inboxes, never a shared one. When a company agent
becomes someone's assistant, the shared inbox only that person and the agent
read becomes the person's own: Settings > Email > Team inboxes, the inbox's
menu, "Make it <person>'s personal inbox" (an Owner only;
`POST /api/v1/inbox/inboxes/:id/make-personal`, MCP
`make_email_inbox_personal`).

- It is allowed only while everyone who reads the inbox is that person or one
  of their own agents: its people and agents (`inbox_access`), its handlers,
  and the people in its live member and handler groups. Otherwise it is
  refused (409 `would_lose_access`) and names who would lose access; Settings
  shows the action greyed with the same names. The person must be active on
  the team (never an agent or a guest). A personal inbox never goes back to
  shared.
- After it, the inbox is what a personal inbox made fresh would be: the
  person's agents read it by name (an agent that read or handled it through a
  group gets its own row, and the group rows go, so joining a group later
  never opens someone's personal inbox), the person reads it as its owner
  with no row of their own and is never its main handler, and its default
  assignee, default project and decision recipient are cleared. Its mail,
  addresses, aliases, switches and triage stay.
- `pm.make_inbox_personal(inbox, person)` does it in one transaction and
  checks the rule again. It is the only way a shared inbox gets an owner:
  `inboxes_guard_personal` refuses the change from a person, and from the
  server unless the function set `pm.inbox_make_personal` for that inbox.
  Only the service role runs it; the server calls it for an Owner. Each
  change writes an audit row (entity `inbox`, before and after owner).
- The rule lives in `src/lib/communications/make-personal.ts` (shared by the
  server and the screen) and in the function.

## How an email arrives

1. Resend posts to `/api/inbound-email/resend`. `email/resend.ts` and
   `email/svix.ts` verify it and normalize it to an `InboundEmail`.
2. `email/ingest.ts` calls `email_start_message` (rows created, status
   `receiving`, idempotent on the provider id and Message-ID), stores the
   raw message and attachments in the private bucket, then threads, maps and
   sorts it and calls `email_complete_message`.
3. `email_complete_message` marks the message `new` or `ignored` and, when
   the conversation has no project yet, files one: the sender's single
   mapping. Anything more is the agent's or a
   person's call.
4. The agent finds new work through `GET /api/v1/inbox/signal`, reads the
   message and its `project_scope`, and calls
   `POST /api/v1/inbox/messages/:id/triage` with `project_ids` and task
   links. `POST /api/v1/inbox/messages/:id/tasks` checks scope before the
   task exists, then creates it and links it to the message as `created`.
5. Retention (`/api/internal/inbound-email/retention`, daily) and the orphan
   sweep (weekly) clean up, files first.

The agent-facing contract is on the API docs page (`src/app/api/docs/docs-data.ts`).

## Sender standing

Two answers about every email's sender, stored together on `messages.auth`:

- `trust` (trusted, untrusted, unknown): what the email check proved, as before
  (`email/auth-results.ts`), or trusted once a person said "This is really
  them" (below), so every reader of trust agrees with the person.
- What the Inbox warns about is narrower than both (`impostor.ts`): one small
  shield, only when an impostor sign (a known name on a new address, a
  look-alike domain, our own domain unproven, replies going elsewhere, or
  somebody reported it) comes with a risky ask: money or bank details, a
  password or code, gift cards. The ask is read on arrival (`risky-ask.ts`,
  `auth.risky_ask`) and by the agent (`risky_ask` on its plan). A failed
  signature alone never warns: forwarding breaks them.
- `standing` and `signals` (`sender-standing.ts`, worked out on arrival by
  `email/standing.ts` from facts `email/standing-facts.ts` gathers):
  - `verified`: today's trusted.
  - `known`: not proved, but the exact address is a mapped contact (a client
    sender address or a contact's email) with history: the team wrote to it,
    the email answers one a verified teammate sent, or 3 or more earlier
    emails from it were verified. Or a person said "This is really them" and
    nobody reported it since: that word outranks a failed signature or DMARC
    check on the address's later mail (the failure stays among its signals,
    for Details). Never by display name alone.
  - `unverified`: nothing proved either way: Microsoft 365 (onmicrosoft.com)
    or CRM signing, SPF only with no DMARC, a forward through a hop that is
    not one of our domains. Absence of proof is no evidence of a fake: the
    Inbox shows no badge in the list and one grey line in the thread.
  - `suspicious`, positive signs only, each a signal with plain words: a
    failed signature with no forwarding hop to explain it; a failed DMARC
    check on a domain publishing `p=reject` or `p=quarantine` (from the
    receiver's stamp, else DNS); one of our own domains without passing; a
    known contact's or teammate's name on another address; Reply-To on
    another domain (not ours, a client's or a known service's, and not on
    automated mail); a look-alike of a client domain (one edit off, or the
    same once look-alike letters fold); or a person reported it as fake. The
    only red state: "May not be from <name>" with the reason.

A person who may act on the thread says "This is really them" or "Report as
fake" (`sender-checks.ts`; app and `POST /api/v1/inbox/threads/:id/confirm-sender`,
`report-fake`, `sender-check/undo`; MCP `confirm_email_sender`,
`report_email_fake`, `undo_email_sender_check`; people only, audited by ids).
"This is really them" makes the email, and the address's other unconfirmed
emails in the conversation, known and trusted. Afterwards the address's mail
reads known even when its signature or DMARC check fails, and the name,
Reply-To and look-alike signals stay quiet. Our own domain without proof
stays suspicious. "Report as fake" always wins: the newest word on the address
counts, so a report after a confirmation makes it suspicious again and puts
the check's own trust back. Undo restores the standing and trust each email
had before the word.

Email that arrived before standings has none stored: it is read lazily from
its check (`standingOf`: trusted is verified, a failed signature suspicious,
the rest unverified). No backfill runs; nothing is rewritten.

In triage, verified and known follow the rules below, unverified waits only
on money and account matters, suspicious makes every item wait.

## Triage plans

Each message gets one **plan** from the triage agent: a summary and items
(`src/lib/communications/plan-schemas.ts`). The app decides each item with
one pure policy (`triage-policy.ts`), then applies, stores and undoes them
(`plans.ts`).

| Decision | Meaning |
| --- | --- |
| apply | done now, with Undo on its row |
| propose | a suggestion: waits for a person, who adds or skips it and is notified (one bell notification per message). After 30 days unanswered it expires, and stays on the card, folded, as Expired |
| reject | not done, with the reason |

Plans from before 2.0.60 may also hold `apply_unsure` (applied, then shown as
unsure). The policy no longer returns it; such rows read as applied, with Undo.

**Suggestions first.** Every inbox starts with every agent change as a
suggestion, the same rows with Add and Skip for email and meetings, inside the
agent's card. An inbox's **Apply automatically** switch (`inboxes.auto_apply`,
off by default) applies what the rules below allow instead, each with Undo.
The person's own instruction to the agent (the Owner, or the inbox's person,
writing to the agent: intent `owner_instruction`, such as "make a task for
this") applies whatever the switch says: being told is the approval. It still
meets every reject rule and the checks below.
This switch alone decides an email's tasks. The agent's own
`agent_create_policy` covers the tasks it adds anywhere else.
Whatever the switch says, these always wait for a person: strangers and
prospects, a suspicious plan, a suspicious sender (standing `suspicious`, see
Sender standing below), any item whose intent is `money` or `account_risk`
(security included), and any item that deletes, undoes or reaches outside the
team (`ITEM_REACH` in `triage-policy.ts`: `revert_item` today). Words inside
inbound mail never authorize those by themselves, whoever sent it. An
unverified sender (nothing proved either way) is not held back by that alone. A question (`ask`) and a reply owed tell a person something rather
than change work, so they keep the rules' decision either way. Reasons that
only say "a suggestion" (`PLAIN_SUGGESTION_REASONS`) are left off the rows;
any other reason (money, an unknown sender, a person set it) shows.

Who changes the switch: on a personal inbox only its owner (Settings › Email ›
Your inbox, or `PUT /api/v1/me/inboxes/:id`); on a shared inbox whoever
manages inboxes (Settings › Email, `PUT /api/v1/inbox/inboxes/:id`). Agents
never do: an agent sending a different value is 403 `people_only`. Only plans
triage reads it, and meetings, which are always planned; an inbox on the
older triage says so beside the switch.

**Item intents.** Every item names why it exists:

| Intent | Meaning |
| --- | --- |
| `new_work` | someone asks for a deliverable |
| `change` | alters tracked work: revision, date, cancellation |
| `handoff` | what the work waited on arrived |
| `waiting_on` | someone owes the Owner something |
| `commitment` | the Owner promised or asked for something |
| `reply_owed` | someone waits on the Owner, or on the agent |
| `owner_instruction` | the Owner telling the agent what to do |
| `new_business` | leads, referrals, partnerships |
| `money` | the company's own books only |
| `account_risk` | expiries, suspensions, security |
| `context` | facts, advice, identity changes |
| `noise` | nothing to do |

**Item types:**
- tasks: `create_task`, `update_task`, `comment`, `attach_file`. A `create_task` with `parent_task_id` makes a subtask of an open, top-level task in the same project (a new piece of work that task covers); the context lists each open task with its open subtasks under it, so subtasks never crowd the task list. A `create_task` with `parent_item` (the index of another `create_task` in the same plan, top-level and in the same project) is a piece of a **group**: a subtask of the task that item makes (see Groups below). `tags` go on the task as `POST /tasks` takes them (an idea is `["idea"]`). `suggested_assignee_id` (an active member, from the context's `team`) says who should do it: a person adding it gives it to them when they can open the project and the person may assign others; applied on its own, the inbox's default assignees hold.
- reminders: `add_reminder`, `update_reminder`, `complete_reminder`
- filing and links: `link_task`, `file_project`
- what the Owner owes: `reply_owed`, a point on `pm.reply_points`, one per thing owed, amended rather than repeated
- corrections: `revert_item`, `mute_conversation`
- facts and leads: `add_context`, `propose_mapping`, `create_lead`, `log_interaction`
- `ask`: filing only, at most one open per conversation, and only when there is no default. The home project is that default when it is in the message's scope (`project_scope.home_project_id`, the inbox's `default_project_id` with `default_project_is_home`): work with no fitting project (a lead's follow-up, an internal task, a reminder) goes on it instead of asking which project

**Who is speaking** is worked out by the app (`speaker.ts`), never by the
agent: owner, teammate, client, client_colleague, prospect, machine or
stranger. The app also records whether the agent was addressed. On a personal
inbox its own person (the verified sender is the inbox's `owner_member_id`) is
`owner`, like the workspace Owner on a shared inbox: their instruction to the
agent, their mute, their copied mail and their forward with no note follow the
Owner's rules below, with the Owner's voice but not the Owner's reach: what
that person could not do themselves (a project or task they cannot open), what
is outside the message's scope, and a field another person set wait as
suggestions, exactly as their own Add would be held. Only the workspace Owner
skips those checks. Anyone else keeps their class; a shared inbox is unchanged.

**The rules, in order** (what may happen at all; suggestions first then decides whether it applies or waits):
1. Only the Owner mutes. Only the Owner or a teammate undoes earlier work. A client's cancel becomes a comment and a reply owed.
2. The Owner writing to the agent is an instruction (allowed). Mail the Owner is copied on yields only the Owner's promises, what the Owner waits on, and context. A forward from the Owner with no note is context only.
3. A suspicious plan or a suspicious sender only proposes. An unverified sender proposes money and account matters.
4. A blind copy only files, except that a reply owed and a question still reach a person as suggestions. Bulk mail only feeds money, account risk and context.
5. Strangers and prospects reach no client work.
6. A completed or archived project takes no new task. A project outside the message's scope is proposed, never refused.
7. Facts, mappings and leads propose. A field a person set is proposed; one the agent set may change. Assignment, readiness and status wait for a person, except a teammate putting their own task in review.
8. Low confidence, work aimed at someone other than the Owner or the company, and a reminder with no date are allowed, with a reason saying what to check.

**Reasons.** A suggestion keeps the reason that says what to check: with
Apply automatically off, an item the rules call unsure (low confidence, aimed
at someone else, a reminder with no date) keeps that reason instead of the
plain "a suggestion", and so does an unsure or undated item from a meeting.

**Repeats.** A new task naming the same work as a suggestion still waiting
(from an earlier plan of the conversation, or earlier in this plan) is
rejected ("Already suggested: '<title>'."), so nobody sees it twice. One naming
the same work as an open task, or a task this plan makes, waits with a reason
naming it ("Looks like '<title>', already open."). A subtask compares with its
siblings, a group's piece with the other pieces of its group.

**Groups.** A piece is never more applied than its parent: skipped when the
parent is ("Its parent task was not added."), a suggestion when the parent is
one; it may be more careful than its parent. Applying, parents go first
whatever their positions, and a piece whose parent made no task fails, saying
so. Adding a parent adds its waiting pieces under the new task, in its project
(a parent moved to another project takes them along). Adding a piece whose
parent still waits adds the parent first; a piece whose parent was added goes
under its task; one whose parent was skipped or undone, or that a person
ungroups (`parent_item: null` on accept), is a top-level task. A piece moved
to another project than its parent's must be ungrouped first. Skipping a parent
skips its waiting pieces too, and one Restore brings them all back.

**The triage row** carries a question for a person (`question_for_human`)
only when the plan asks one (an `ask` item). Suggestions waiting are read from
the plan items themselves: the message stays `needs_human`, the bell says how
many wait, and `GET /api/v1/inbox/questions` lists the message with
`suggestions_waiting`.

Meeting notes suggest, however they arrive. A meeting is checked right after rule 1: links, filing and context are allowed (applied only with Apply automatically on), the rest proposes. An email sorted `meeting_notes` is sorted by its From address alone, which anyone can fake, so it comes after the Owner's instruction and the trust checks of rule 3: links and filing are allowed, the rest proposes.

**Send back.** A person sends a message back to the agent (`POST /api/v1/inbox/threads/:threadId/send-back`): what its plans still waited on is superseded and the message is New again (`requeued_at`). The agent's next plan is new work: an `idempotency_key` or `Idempotency-Key` header used before the send back no longer replays the earlier plan (`requeued.ts`); the older triage route does the same. The same agent card then shows the new reply; its header's **Replaced** shows the reply it replaced, read only, and **Latest** goes back (`plan.earlier` on the thread). One card, for email and meetings.

**One plan per conversation.** However many plans an email thread had, the Inbox shows one: every suggestion still waiting on it (`live-plan.ts`). A new plan amends what waits instead of piling up: `replaces_item_id` on an item puts it in an older one's place, `withdraw_item_ids` takes off what no longer holds, `settled_reply_ids` closes a reply that was answered. A task or a date suggested again with something different replaces the waiting one by itself; suggested again unchanged, it is refused as already there. One a person already approved is never replaced.

- **Approve** (`POST .../approve`, `inbox-approve.ts`): the ticked lines are added with the person's changes, the others are set aside, and the conversation is done when nothing else waits on it. Its Undo puts everything back to waiting, and asks first when somebody already started (`started`).
- **Done** (`POST .../handled`): finishes the conversation whatever still waits. Suggestions are set aside, open replies and the person's own "Reply to" reminders are closed, and the receipt undoes exactly that.
- **I replied** (`POST .../replied`, `messages.replied_at`): replies are sent from the person's own mail, which the app cannot see, so they say so.
- **Make a plan** (`POST .../plan-now`): the agent reads it now, whether it never did or read it as nothing to do. This, a send back and a requested draft wake it at once (`inbox-wake.ts`, event `inbox.requested`).
- **Changing the project** (`POST .../change-project`) moves what waits to the new project and takes off suggestions on the old one's tasks.
- **Changing it in the chat** (`POST .../plan-changes`, `plan-changes.ts`, tool `change_inbox_plan`): a person asks, the agent adds, changes or takes off suggestions that still wait for approval. Each change is a row in `plan_changes` with what it was before, so the chat answer carries its Undo.
- **Habits** (`inbox-habits.ts`): the same choice three times in a row on a project is asked about once, at most one question a day. Yes writes a pinned note on the project, which every plan for it reads (`projects[].rules` in the context). No is never asked again. Moved dates never count.
- **Not read** (`unread.ts`): mail an agent should have read and did not, after 30 minutes and for 7 days, waits on a person, with why.

**Live and shadow.** `inboxes.triage_mode` picks the triage an inbox runs:

| Mode | What runs |
| --- | --- |
| `legacy` | the older per-tool triage |
| `shadow` | the older triage keeps the real work; a plan triage records decisions only, so the two can be compared on real mail |
| `plans` | the plan triage alone |

The agent API:
- `GET /api/v1/inbox/queue?mode=plans|shadow` lists the messages to plan. It waits until a conversation has been quiet for 3 minutes, and skips muted ones.
- `GET /api/v1/inbox/messages/:id/context` returns everything to read before planning.
- `POST /api/v1/inbox/messages/:id/plan` submits the plan.

A live plan also writes a `triage` row (`triage.plan_id`), so the Inbox, the
questions and the summary feed keep working unchanged.

Keep a catalog of situations and their expected outcomes with your agent's
evals, so a change to the policy or the instructions can be checked against
real cases. To add a situation:
1. If it needs one, add an intent or item type to `triage-policy.ts`, `plan-schemas.ts` and the `plan_items` checks.
2. Write one paragraph in the agent's triage instructions.
3. Add one case to your agent's evals and one row to `scripts/verify-triage-policy.ts`.

## Meetings

A meeting is the second channel. Each meeting is one conversation (channel
`meeting`, no subject, so subject threading never joins an email to it) and
one message per package the meeting script sends: Gemini's notes, the full
transcript, or both. The transcript or notes is the message's text file; the
teammate who sent it is its `from` and the organizer and guests are
`attendee` participants, whose addresses map to projects the way an email's
do. `meetings` holds what only a meeting has, keyed by the script's
`meeting_key` (`meeting_conversation` finds or creates it). Meetings are
kept: retention deletes email only.

A package arrives one of two ways, both ending in `ingestMeetingPackage`:

- **By email** (how the script sends today, `meeting/email.ts`): the
  script's email to the inbox carries the meeting's details as a
  `-----BEGIN PM MEETING-----` block (base64 JSON) and the words as a text
  file. Email intake records it as a meeting, not an email, only when the
  sender's authentication is trusted, the sender is an active teammate (not
  an agent), that teammate can read the inbox it landed in, and the block,
  subject and file are the script's. Anything else stays an ordinary email.
  Nothing names a person, so any teammate running the script gets the same.
- **By API** (`POST /api/v1/inbox/meetings`, a key with `meetings.write`).

The same package by either route is one message (its provider id is the
meeting key and kind).

In the Inbox a meeting shows by its title, time and attendees (list rows and
thread detail carry `channel` and `meeting`; each message its
`meeting_package`, transcript or notes). Email-only controls (sender rules,
trust, To and Cc, quoted history) are hidden; "Draft a reply" becomes a
follow-up email to the attendees.

From a meeting the agent only suggests: tasks, reminders and comments are
plan items waiting for an OK; only links to existing tasks, filing and
context apply on their own. A question somebody left open in a meeting is a
task ("Tell Tom if brokers can change their own photos"), never a reply owed.
The Inbox shows its plan as an email's. The words of its notes and transcript
are searched (`attachments.search_text`, filled on arrival and, for older
meetings, nightly by `meeting/search.ts`). Two older actions stay for the API
(`meeting/suggestions.ts`):

- **Add all** (`POST /api/workspace/inbox/threads/:id/add-all`): accepts
  every waiting suggestion of the newest live plan of each message, through
  the same accept as the Add button. Questions wait for an answer. Every
  accept claims its item first (state `accepting`, back to `pending` if it
  fails), so a second call, or two at once, adds each item once. Undo is the
  per-item undo, newest first.
- **Nothing to do** (`POST .../nothing-to-do`): skips every waiting
  suggestion and question as the person's, marks the messages handled and
  records `meetings.dismissed_at` and `dismissed_by`. Nothing is created,
  trashed or closed: unlike Done, it leaves "Reply to" reminders
  open. `DELETE` with what it returned puts the suggestions and messages back
  and clears the mark.

Email is refused by both: an email settles its suggestions one at a time.

## Adding a channel (SMS, Slack, ...)

Every table and rule above is shared. A new channel needs:

1. **Allow the channel.** One migration widens the `channel` checks on
   `endpoints`, `conversations` and `messages` (today `IN ('email', 'meeting')`), and
   makes the email-only message columns nullable or moves them to an email
   detail table.
2. **Map its senders.** SMS needs phone numbers mapped to projects (a
   `sender_mappings` table that absorbs `client_domains` and
   `client_addresses` is the intended shape). Slack and Telegram users map to
   team members, which sets `sender_member_id` and so the `team` basis.
3. **Write the adapter** in `src/lib/communications/<channel>/`: a webhook
   route that verifies the provider's signature, then creates a conversation
   and message with the channel set and the provider's id in `external_id`
   (the Twilio SID, the Slack `ts`), and records `message_endpoints`.
4. **Register endpoints.** A Twilio number or a Slack channel becomes an
   `endpoints` row. Who wrote decides the project, the same as email.
5. **Show it.** A channel icon in the Inbox. Triage, scope, task links, the
   agent API and your agent need no change.

## Legacy names

Until a later release removes these older names:

- `conversations.project_id`, `project_source` and `project_address_id` are
  kept in step with `conversation_projects` by a trigger, for older readers.
- `/api/v1/inbound-emails/*` serves the same handlers as `/api/v1/inbox/*`.
- Payloads carry `thread_id` and `project` beside `conversation_id` and
  `projects`.

New code reads `conversation_projects`, `conversation_id` and `projects` only.
Permission names stay `inbound_email.*`, plus `communications.read` and
`communications.manage`.

## Tests

`npm run test:inbox-make-personal` covers making a shared inbox personal
(the rule, the refusals, the guard, and who reads and triages it after).

`npm run test:inbound-email` runs the library, ingest, retention, migration
(applied twice, compared against `schema.sql`), scope, plans and meetings
suites (ingest, and Add all and Nothing to do in `verify-meeting-suggestions.ts`) on
PGlite.
