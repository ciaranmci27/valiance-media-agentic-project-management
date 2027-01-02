# Changelog

Every release has a section here, newest first. The release workflow publishes a version's section as its GitHub release notes, and the app shows it to owners before they update.

Each section starts with `## X.Y.Z (YYYY-MM-DD)` and uses these headings, leaving out any that are empty:

- `### Added`: new things an install can use.
- `### Changed`: existing behaviour that works differently.
- `### Database`: the core migration files in the release, one per line. `npm run db:migrate` applies them.
- `### Breaking`: what an install must do when it takes this release.

## 2.0.157 (2027-01-01)

### Changed

- **Security update for email.** The mail library nodemailer goes from 8 to 11.4.1, which closes its published security holes. Email looks the same, but a malformed address is now refused instead of guessed at. Quotes, brackets or `mailto:` typed around a client's address come off by themselves.

## 2.0.156 (2027-01-01)

### Changed

- **Security updates.** Next.js goes from 16.1.6 to 16.5.2 and the image library sharp from 0.34.5 to 0.35.6, which closes the critical and high security holes published for both. They matter most on an install that runs on its own server rather than on Vercel: update soon.
- `next dev` no longer writes its own notes for AI tools into `AGENTS.md` and never stops to suggest an upgrade (`agentRules` and `experimental.agentUpgrade` in `next.config.ts`).

## 2.0.155 (2026-12-31)

### Added

- **Replace a key without stopping anything.** The old key keeps working until the new one is first used, then while something still uses it, for 30 days at most. The key's row shows where that stands, with a way to cancel or to stop the old one now. Choose Stop the old key now when it may have leaked. API: `POST /api-keys/{id}/replace` and `/api-keys/{id}/replace/finish`, MCP `replace_api_key` and `finish_api_key_replacement`.
- **Settings > Connect.** One page for using Claude, ChatGPT, Cursor, Claude Code, Codex or any other MCP tool with your own work: the address, the steps for each tool, and what is connected now. Everyone whose tool could do something has it, whether or not AI agents are on. It was under AI Agents, in your assistant's Connections; old links go to the new page.
- **A connected AI tool can do what you can.** It had projects, tasks, sections and reminders only. Now it also has time, files, contacts, leads, the Inbox, client emails, invoices and the rest of your everyday work, each only if your role has it on the API (Team > Roles & permissions). Never people, agents, settings, keys, saved passwords, pay or approvals. Tools connected before keep what they had: disconnect and connect again to give one more. MCP: a connection lists the everyday tools and finds the rest with `find_tools`, `use_read_tool` and `use_write_tool`.
- **You hear about it when an agent's key stops working or its jobs fail.** The people who answer for the agent are told once, and its page says what to do. An agent that runs daily or weekly counts from its first failed job, one that runs often from the third in a row.

### Changed

- **Where it runs, explained.** An agent's Settings show what changes when your AI server runs it instead of a program on another computer. Move to AI server replaces the switch.
- Everyone who can make API keys sees the API and MCP addresses in Settings > Developers.
- Your own API keys are listed in Settings > Developers only. Your assistant's Connections is for its chat accounts.
- On an agent's Settings, Connect a host and What it reads sit side by side.
- Replace key takes the place of Rotate in the app. `POST /api-keys/{id}/rotate` works as before.
- An agent may say it reports up to 31 days apart (`expected_interval_seconds`, one day before). It reads as offline at most 6 hours after a report it missed.

### Database

- `20261231204031_safe_key_replace.sql`

## 2.0.154 (2026-12-31)

### Added

- **People can chat with this agent.** One switch on a company agent's page and in the New agent steps decides whether people can write to it in the app and in chat apps. It works on behalf of whoever asks, and never does more than that person may. Only an Owner changes it. API: `chat` on `POST /agents/hire` and `PATCH /agents/{id}`, answered by `GET /agents/{id}`; the same on MCP `hire_agent` and `update_agent`.

### Changed

- **New agents on the AI server can be chatted with right away**, unless you turn it off while creating them. Agents you already have are not switched on for you: turn chat on from their page. Hiring over the API leaves chat off unless you send `chat: true`.
- **An agent nothing answers for says so**, on its page and while creating it, and says what to connect first.
- **An agent whose key cannot answer chat is no longer offered in chat**, so nobody writes to an agent that stays silent. That includes agents you gave Act for a person but not their key. Turning the switch on fixes its key too. In a chat app, an agent with chat off says so.
- An agent created on the AI server gets every power you chose for it. Powers the AI server's own key lacked were left out before.

## 2.0.153 (2026-12-30)

### Added

- **Settings > Preferences.** Choose the page projects open on, the task view, your tasks or everyone's, and whether finished tasks are folded. Time zone and light or dark moved here from Account. API: `/project-experience` takes the scope `member`, MCP `set_project_experience`.
- **A project opens as you left it.** Change the view inside a project and it stays that way for you, on every device. Your own choice wins over the project's, and the project's over the workspace's. An Owner can still turn this off with Allow personal choices.

- **See what a delay moves, before it moves.** When a new date pushes other tasks later, one window shows each task's old and new date and asks why. Changes that push nothing never ask. Finishing late always saves; the later dates wait until someone says why, and whoever answers for the work is told.
- **Delays write themselves into a section's Log**: who said why, how many days, and what moved. API: `include_delays=true` on `GET /projects/{id}/initiatives/{initiativeId}/entries`, and the same on MCP `list_initiative_entries`.

### Changed

- **One list for a project and its sections.** Each section's row shows its status, owner, progress, target date and next task. The separate Section progress page is gone; old links open the list. Sections a template started look and work like any other, start folded, and stay as you leave them.
- **A launch reads as one list.** Tasks run by due date with the finished ones folded. The Plan card shows its dates and what needs attention, and the steps are under its menu. A section always opens with everyone's tasks.
- **An agent or API call must say why it pushes other tasks later.** `PATCH /tasks/{id}` and MCP `update_task` take `delay` (`reason`, `waiting_on`, `details`). A date that moves other template tasks later without it answers `422` and saves nothing. Moving a launch's own dates follows the same rule.
- A due date can be picked by mouse in the menu for several selected tasks.
- Board columns keep a comfortable height when they hold little.
- "Allow personal pins" is now "Allow personal choices".

### Database

- `20261230080930_member_preferences.sql`

## 2.0.152 (2026-12-30)

### Added

- **A chat bot that stops receiving messages says so.** The app checks each connected Telegram, Slack and Discord bot every 15 minutes. When one stops, the people it concerns get one notice, the banner on top, and the reason with its fix on the bot's row and its agents' pages. It all clears by itself once the bot works again.
- MCP: `update_portal_settings` takes the budget email settings (`alert_mode`, `notification_thresholds`, `dollar_interval`, `require_alert_approval`, `rearm_thresholds_on_budget_change`).

### Changed

- **A plan shows each person only what they may use.** A suggestion that needs a permission you don't have is not shown to you, not counted and not found in search. It waits for a teammate who may use it. API and MCP: such a suggestion answers `404`.
- A project's Overview says which section each task is in, under Risks and reviews, In progress and Follow-ups.
- Deleting a time entry asks first, naming its hours and day. You can still undo it.
- A double tap on Stop no longer stops the next timer, and a double click on Start no longer stops the one it started.
- Saving a project with a billing or agent setting you may not change is refused and says which one. Before, that part was left out without a word.
- Upcoming invoices include one due exactly on the last day shown.
- The API refuses a billing plan whose limit is under its smallest draft, as the app does.
- API and MCP: `occurrence_note` is kept on a new task too. `POST /projects/setup` names project fields that don't exist, `contact` together with `contact_id` is refused, and an unknown `timezone` on a time entry answers `400`.

### Database

- `20261229202855_chat_bot_health.sql`

## 2.0.151 (2026-12-29)

### Added

- **One plan for each email and meeting.** Your assistant keeps one list per conversation. Untick what you don't want, change a date or a person on the line, and approve the rest in one go. A newer email updates the list instead of adding a second one. API: `POST /inbox/threads/{threadId}/approve` and `.../approve/undo`, MCP `approve_inbox_plan` and `undo_approve_inbox_plan`.
- **Approve from the list.** The "5 to approve" pill opens the plan without opening the email.
- **Ask about an email.** Ask opens the chat with that email as its subject. Pick any words in an email, notes or a transcript to ask about just those. Ask for a change and the plan changes beside the chat, with Undo. API: `POST /inbox/threads/{threadId}/plan-changes` and `POST /inbox/plan-changes/{id}/undo`, MCP `change_inbox_plan` and `undo_plan_change`.
- **Make a plan** on an email your assistant hasn't read or thought needed nothing. API: `POST /inbox/threads/{threadId}/plan-now`.
- **I replied**, for a reply you sent from your own mail. API: `POST /inbox/threads/{threadId}/replied`.
- Email your assistant should have read and didn't moves to Needs you, and says why.
- A plan can save somebody as a contact, and put a task in a section of its project.
- Change an email's project beside its subject and the plan follows, with Undo. API: `POST /inbox/threads/{threadId}/change-project`.
- Make the same choice three times in a row for a project and your assistant asks once whether to always do it.
- Undo says when somebody already started on a task, and lets you keep those.
- Search finds words said in a meeting, and file names. Filter by meetings or attachments.
- Files show under the email they came with, and open in the app.
- Give an agent its own Telegram bot: connect as many company bots as you like. The app asks who answers as soon as one connects.

### Changed

- **Mark handled is now Done.** It sets aside what you didn't approve, stays on the email, and can be undone.
- An email reads as the page itself, with your assistant's card at the end.
- Warnings about a sender are one small shield, shown only when the sender looks like somebody else and asks for money, bank details, a password or a code.
- The reply button that opened your mail app is gone: it could not tell which of your accounts to use. Copy the reply your assistant wrote instead.
- Make a plan and Draft reach a hosted agent at once instead of at its next check.
- The sign-in, password and invite pages share one simpler card.
- A task shown outside its project says which section it is in, before the project: My Tasks, Team work, the dashboard, a person's page, search, reminders, agent questions, and the lists you pick a task from. Steps by the same name from one template can be told apart, and a section's name finds its tasks in Team work.
- Notices about a task name its section, and the one asking for a new date says which piece of work the late step is in.
- Work started with `notify: false` no longer shows its steps as new. What changes on them afterwards still does.
- API and MCP: tasks carry `initiative_name`, and `search_tasks` answers with `initiative_id` too.
- On a phone, the menu is the whole screen in your theme, with larger rows, so it blends into the browser's bars.
- On a phone, a project's running timer is a smaller card: the clock with Pause and Stop beside it, when it started and Billable under it, then what you are working on and its tasks. Tap when it started to see its times, and one of them to correct it.
- The dot for a running timer sits right after the project's name in the sidebar.
- On a phone, the timer line at the top always has a timer with its Pause and Stop, and is the same on every page. With several, a count beside them opens the others, and turns amber when one has run over 8 hours.
- On a phone, a project's tabs keep their buttons beside the search, and Received and Sent, the file types and the time periods share one full-width row. The line under the project's name is shorter, so less of the screen is empty.
- An agent more than one chat connection reaches writes first from the bot the person uses, or from the one where it answers. API: `POST /chat/messages` answers `409 choose_connection` only when that leaves no single one.
- Approving your own assistant's suggestion no longer fails when its key was replaced or the plan is older.
- Connecting a Telegram bot that is already connected no longer cuts it off.

### Database

- `20261228074326_quiet_starts_and_step_places.sql`
- `20261228204500_inbox_assistant.sql`

## 2.0.150 (2026-12-27)

### Added

- **Templates** has its own place in the sidebar, with every template you can use, a Use button on each, and the schedules that start them.
- A template opens as a page: where it was used, its steps, and its settings. Set each step's date in words ("2 weeks after Approve the proof") and see it on example dates as you type. Drag steps, or move them with the arrow keys.
- A template saves as you edit it, with nothing to press. A step you have not named yet waits without holding up the rest, and Use lets your last edit save first.
- New templates start from a blank page, a ready-made plan or a section you already finished. A section's menu has **Save as template** too. API: `GET /projects/{id}/initiatives/{initiativeId}/template`, MCP `get_initiative_template`.
- **Settings > Workspace > Working days**: the days you work, your holidays, and what happens to a date that lands on a day off. Projects follow it until they set their own. API: `GET` and `PUT /workspace/working-days`, MCP `get_working_days` and `set_working_days`, and `use_workspace_days` and `day_off` in a project's `schedule_calendar`.
- Every version of a template is kept, with when and who, and any of them can be brought back. What one person changes on its page within half an hour is one version. API: `GET /task-templates/{id}/versions`, `GET .../versions/{version}` and `POST .../versions/{version}/restore`, and their MCP tools.
- Template steps can be dated from each other: "one week after Approve the proof", with weeks, working days, calendar days, a lead time each run fills in, and limits ("not before the venue is confirmed plus a week"). The dates follow the project's working days and holidays. API and MCP: `date_rule` on a step, `inputs` and `day_off` on a template, `inputs` on a run, preview, draft and schedule. Templates without them are dated as before.
- A run's preview says when a key date falls on a day off, a lead time is blank, or a step has no date yet (`date_notes`).
- Work started from a template stays connected to it. Its section has a **Plan** card: when it finishes and how far that is from the first plan, what is next, and every step with what dates it. Change a date, a lead time or who does what, skip a step, or bring one back, and see what moves before you save. Each change is kept with who made it and why, and the last one can be undone. API: `GET /task-templates/runs/{runId}`, `POST .../change` (with `dry_run`), `GET .../changes` and `POST .../changes/{changeId}/undo`, webhook `template.run_changed`, and MCP `get_template_run`, `change_template_run`, `list_template_run_changes` and `undo_template_run_change`.
- Finish a step late and the steps after it move at once, wherever you finish it. Finish early and the earlier dates wait for whoever owns the work to accept them. A date you set yourself stays.
- A finished task says the day it was finished, and you can correct it. API and MCP: `finished_on` on tasks.
- A task in started work shows what dates it. A task you add beside it can be dated from one of its steps.
- A task shows what it is blocking, beside what blocks it.
- Using a template can start partway: say which steps are done, and when, or not needed. **Must finish by** shows the last day you can start. API and MCP: `steps` on a run, `finish_by`, `finish` and `latest_start` on a preview.
- A template's role can own the work it starts.
- When a date moves later, say why: a reason from your list, who it waits on, and what happened. Each reason stays with the task and with the change it explains, and putting one right keeps what it said before. **Templates > Template options > Delay reasons** has the list, and whether a reason is asked for each time. API: `/delay-reasons`, `/tasks/{id}/delays`, `/delays/{id}`, `PUT /task-templates/runs/{runId}/changes/{changeId}/delay`, and `delay` on a run's change, with their MCP tools and the webhook `task.delay_recorded`.
- A late step of started work asks for a new date in My Tasks, and shows what moves before you save. Its people get one reminder a day at most. After two working days without an answer, whoever owns the work is told.
- A late task without a new date says **Delayed** in lists, on boards and in My Tasks.
- A permission, **View delays**, for who may read why work is late. Admins and members have it.
- A template's **In use** tab shows where everything started from it stands: how many are on time, late, waiting for a date or paused, and for each one the next step, who has it, and when it finishes against the first plan. Change its dates or its people from there. API: `GET /task-templates/runs`, MCP `list_all_template_runs`.
- **Groups** keep templates for the same kind of work together. A group's page shows everything started from any of them in one list. Make one from **Templates > Template options**, or from **Change group** in a template's menu. API: `/template-groups` and `PUT /task-templates/{id}/group`, with their MCP tools.
- **Delays**, on a template and on a group: how many working days work finishes later than first planned, by reason or by who it waited on. An undone change costs nothing, and days nobody explained are shown as such, so the parts add up to the total. API: `GET /delays` and `GET /delays/report`, MCP `list_delays` and `get_delay_report`.
- Using a template tells each person once which steps are theirs, however many there are, instead of one notice for each task.

### Changed

- Templates moved from Settings to the sidebar. A project keeps its own list behind Templates on its Tasks toolbar.
- Changing a template says which schedules can no longer run, and what each one needs.
- A page with unsaved edits asks before the browser's Back leaves it, as its links do. One that saves by itself finishes saving first.
- A template's use count covers only the projects you can open, and guests are not shown it.
- Creating from a template that changed after you previewed it shows you the steps again first.
- Using a template makes everything or nothing, and pressing the button again after a lost connection finds the run it made. The API takes an `Idempotency-Key` for it.
- Changing a run's dates moves start dates too, so each task keeps its length. A date conflict the plan already had no longer blocks a change.
- Changing a run's dates can always be taken back, and moving a run earlier takes its section along.
- Changing a run's dates is refused when it would move tasks you may not edit, and says who can do it. API and MCP callers that want only their own tasks moved send `allow_partial: true`.
- When someone else changes a template while you are editing it, you are asked which version to keep. API: send `expected_version` to be refused instead of overwriting.
- Moving a template to one project says which schedules elsewhere it stops, stops them at once and tells whoever set them up.
- A step whose role nobody fills goes to whoever owns the work, instead of nobody.
- A question on a template stays when no task uses its answer yet, and so does the person behind a role.
- Templates of a project in Trash leave the library until the project is restored.
- Why a task is late is no longer kept on the task, where anyone who opens it could read it. Guests stop seeing it, and API keys and agents need `delays.view` to read `delay_note`. Without it the field is null, and `delayed_since` still says the task is late. Writing `delay_note` works as before.
- Moving dates on a project's schedule, by email or with a repeat moves the steps that follow in started work too, and Undo takes them back.
- A new due date you picked but did not save is asked about before its task closes.
- A guest hears when a step of theirs can start, as everyone else does.
- A template whose project is in Trash no longer opens or saves by its address either.
- Demo mode opens without any Supabase settings, as the README says.
- On a phone, a page's tabs sit in one row you swipe, in the same order as on a computer. The More button is gone. The open tab moves to the middle, and the last tab in sight is cut and faded to show there are more.
- The sidebar shows no timer by your profile. A green dot marks a project there while your timer runs on it, and the project's Time tab starts, pauses and stops it.
- **Project billing** shows how the client pays on one side, and what bills next with the invoice details on the other. The rate schedule moved into **More options**, a fee's Pause and Move to Trash into its menu, and a fee lists the months that need you first.
- **Track time** and **Budget** moved from a project's Settings into Project billing, for projects that bill nobody too. The home project, and people who cannot change billing, keep them in Settings.
- **A project's Settings** fit on one screen: the basics on one side, people and dates on the other.
- **What bills next**, there and on Finances > Billing, follows the same rules as the drafts: limits, the minimum, the last day, and a backlog that makes several drafts at once. A draft too small to make says so.
- **Finances** shows its totals in one row, on every screen. When they do not all fit, the faded edge moves the row, or a swipe on a phone or tablet.
- Time is **Billable** or **Non-billable** where it said Client or Internal. The API still says `client` and `internal`.
- **New time starts as**, beside the rate in a project's billing setup, decides which of the two new time is. It can still change on each session, and time already logged stays as it is. API and MCP: `default_work_type` on projects.
- You can run timers on several projects at once again. On a phone, one line at the top counts them and opens the list, each with its own Pause and Stop. To hold someone to one timer, set **Run several timers** to Deny for them in Team > Roles & permissions: starting one then pauses the other, over the API too. Owners, Admins and Members have it. A Guest who tracks time does not, until you allow it.

### Database

- `20261226120000_live_templates.sql`

## 2.0.149 (2026-12-26)

### Added

- **How this project bills**, one card at the top of a project's Billing tab: by the hour, a regular fee, a fixed price, a mix, or not billed. It says in plain words what bills next.
- **Finances > Invoices** lists every client's invoices in one place, with search, filters and every action.
- Your running timer is on every page, with Pause and Stop. After 8 hours without a pause it asks when you really stopped.
- A project's Time tab lists each session on one line, by day, and opens it for the parts, tasks and money. Totals sit on the toolbar, client and internal apart.
- Linking tasks to time takes one tap for the ones you work on or just finished, and a search for the rest, completed ones included. Linked tasks show in full and can change on any session.
- A project's Overview names the agents working there. Each opens its settings and instructions for that project on its own page.
- API: `bills_client` and `fixed_price` on projects, and `unpaid`, `overdue` and `not_invoiced` with a project's unbilled hours.

### Changed

- **Send** emails the invoice and marks the draft sent. An invoice turns overdue by itself once its due date passes.
- "Invoiced, unpaid" and "Not invoiced yet" are the same two figures on every screen, in the client portal and over the API. An invoice keeps the tax rate it was sent with.
- You have one running timer. Starting another pauses the first, over the API too (`paused_timers` in the answer). Agents keep a timer for each project and copy.
- New time is client work on a project that bills a client, and internal on one that does not. One tap changes it. Time already logged stays as it is.
- People can correct their own hours until they are on an invoice or paid out. Approved hours go back for approval.
- A project's tabs are Overview, Tasks, Inbox, Time, Billing, Files, Keys and Settings. Inbox was Communication, and the Brief is now Context, under Settings. The Agents tab is gone: set an agent up for a project on its page, under Connections. Old links still open. A custom tab grouped under Agents now shows under Settings.
- **Keys**, once Credentials, has its own tab: one list you can sort and search. Each key opens in the side panel to show, copy, edit or share. The permissions and the feature switch are called Project keys; the API and the client portal still say credentials.
- The client portal no longer sends hours, rates, cancelled invoices or internal notes that its page leaves out.

### Database

- `20261225200000_project_billing.sql`

## 2.0.148 (2026-12-25)

### Added

- When an agent can't answer because the AI account is out of usage, signed out or out of credit, its status, its page, chat, AI Agents > Setup and the top banner all say why and when it clears, with a button to fix it. Three failed jobs in a row alert the people who manage the agent, once.
- Two full-screen setups, one for company AI and one for a personal assistant. Every step opens at once, picks up where you left off and always shows a way forward. Saying hello at the end is optional.
- Email tasks and an agent's other tasks have their own approval switches.
- `GET /api/v1/ai-server/status` and the server's heartbeat carry the AI account's state (`account`).

### Changed

- Agents use one set of statuses everywhere: Working, Online, Needs you, Offline and Paused, with Starting for a new assistant.
- Every agent and assistant has the same tabs, each a single page: Overview, Abilities, Profile, Connections, and Settings for people who manage it. Pause is in the menu. Old links still open the right place.
- An inbox's own switch alone decides whether tasks found in its email are added at once. An agent set to ask first no longer holds them, so turn on **Ask before adding tasks from email** for its inbox if you want to approve them. Its other tasks still wait.
- Mail setup says Working once mail has arrived, instead of asking you to check delivery.
- Reminders ring by their owner's own time zone when they have set one. Before, everyone's rang in the workspace's.
- A message sent while an agent is starting is kept and delivered once it is ready. Update the AI server for clearer replies when an agent can't answer.
- Setup no longer says an assistant works when its reply failed.
- Fields are one height on every screen.
- The loading screen fits the visible screen on phones, so it no longer scrolls.
- Projects no longer have their own email addresses. See Breaking.

### Database

- `20261224200000_agent_ux.sql`

### Breaking

- An email address that belonged to a project keeps receiving mail in its inbox, but new mail is no longer filed on that project because of the address. It is filed by who wrote it, like any other email. Mail already filed keeps its project. Nothing to do unless people still write to a project's address: file those from the inbox.
- The API routes under `/api/v1/projects/:id/email-addresses` and the MCP tools `list_project_email_addresses`, `add_project_email_address`, `update_project_email_address` and `remove_project_email_address` are gone with it. Remove them from any script or agent instructions that call them. Creating or changing an inbox address refuses `project_id`, even as `null`.

## 2.0.147 (2026-12-23)

### Added

- A personal assistant can put reimbursement lines on an invoice draft, and correct or withdraw its own invoice requests. Photos sent together in Telegram reach it as one message.
- Agents can read the hours a project has not billed yet, with the same figure the invoice form offers.
- Agents see the text you quote in Telegram or Discord, and can read a long email to the end.

### Changed

- Settings that save themselves respond at once, and one switch no longer locks the others. Each assistant feature is a single switch, with no separate Enable button.
- Assistant pages load with about half as many database trips. A section that fails to load retries on its own.
- Client email features are hidden in workspaces without Contacts.
- A reminder your assistant adds belongs to you, so you get the alert. The assistant can also keep your private reminders.
- Approving an agent’s change shows every record and value it would change. A change with something it cannot show can only be declined. A new portal PIN is mentioned but never shown.
- After an approval, the agent is told whether the change was made. An expired question wakes the agent that asked. Update the AI server for this and for clearer messages about files it cannot read.
- Archiving a project means the same on every screen and over the API. Unarchiving gives back its earlier status.
- Changing a project’s primary client either works completely or changes nothing.
- Time edited over the API keeps its breaks. A personal assistant’s time is its person’s. Sending `start_time` without `end_time` is refused instead of starting a timer: leave out both to start one.
- Approving rejected time over the API works, and the answer lists what was skipped.
- Inbox suggestions name the reminder or lead they would change. A task suggested by an agent keeps its dates, section, status and assignees when you approve it on its own.
- New projects and portal settings saved over the API keep every setting sent. A lead’s new name, email, phone or company also reaches its linked contact while that contact still had the old value.

### Database

- `20261222230000_assistant_invoice_lines.sql`
- `20261222234500_primary_client_and_archive.sql`

## 2.0.146 (2026-12-22)

### Changed

- In a project’s Tasks tab, the menu beside Search brings together layouts, grouping and saved views. Filter shows the active count. Choose **Filter > Assignee > Me** to see your tasks.
- Board subtasks take up less space. Use the **More** menu to add or change a due date. Overdue dates have a warning icon. In the task panel, you can still edit dates directly.
- On wide screens, **Ask AI** keeps the task panel in place until the full task opens beside the chat.
- Agent profiles show activity and runs together. Settings groups routines, permissions and rules on one page. Projects lists each project with its setup status.
- Routine edits to account, workspace and agent settings save automatically. Increasing an agent’s autonomy now requires confirmation.
- In **Settings > Workspace > Project experience**, choose the opening tab, task layout, grouping and starting filter directly. You can apply defaults to new projects or include existing projects that follow those defaults.

## 2.0.145 (2026-12-22)

### Added

- Settings > Updates shows each AI server’s version and update status. On a standard Linux installation, you can link the server once. It follows the PM release you put live and waits for work to finish before switching. Existing installations keep their current update method until you link them.

### Changed

- Settings > Updates separates **Prepare update**, which checks a copy, from **Apply update**, which puts it live.
- Personal assistants and company agents share a profile layout. You see the sections you can use. Connections shows chat accounts, AI tools and your own keys. Managers can open Advanced for agent keys and permissions.
- AI Agents > Setup shows the server connection, workload and team assignments. Returning teams can manage an existing setup without repeating the getting started guide.

## 2.0.144 (2026-12-20)

### Changed

- Update the AI server to give morning summaries more time to read a large Inbox. Sorting and summaries can retry an interrupted read once before starting work. This retry cannot repeat an AI turn, a mail change or a delivery.

## 2.0.143 (2026-12-20)

### Added

- Owners can see how many jobs are running or waiting, the longest wait and interruptions under AI Agents > Setup > Server health. Update the runtime to report these figures.

### Changed

- The AI server shares one work limit across assistants, gives chats priority and slows down under pressure. New setup downloads include CPU, memory and process limits. Existing installs can copy the limits into their Compose file without replacing their keys or data.
- After a restart on the same volume, the runtime recovers pending work and checks saved replies. If it cannot tell whether a chat action finished, it tells you to check the result before trying again.

### Database

- `20261220212655_runtime_capacity.sql`

## 2.0.142 (2026-12-18)

### Added

- A personal assistant can ask to attach a photo from your private chat to a task or project. Open the request in My Tasks to check the image, destination and who can see it. Only your approval shares it. The original stays private.
- The standard assistant can read supported files in tasks and shared inboxes during your private request, create projects, find teammates and manage inbox rules when you allow it. Team lookup starts off. Each action still needs your own access.
- Check requested reply drafts without turning on inbox sorting. A runtime can report its existing schedules so you can pause or change them in PM. Update your runtime to use the new tools and draft checks.
- Assistants can check what happened to an approved photo or invoice draft without repeating the request. Preparing a draft never sends an invoice.

### Changed

- Edit each company connection in Access. Editing one connection preserves the others. An AI server renews its own connection within its saved permissions. Moving a company agent requires an explicit handover of an eligible connection.

### Database

- `20261218203354_native_assistant.sql`

### Breaking

- New and renewed agent connections must use scoped access. Review older connections marked full before updating. PM leaves their current permissions intact and refuses to renew them in that format. Review hand-managed keys before expiry. A server cannot silently take them over.

## 2.0.141 (2026-12-18)

### Added

- Owners can start assistant setup in Welcome or return to AI Agents → Setup. Connect a server, check costs, try a private task lookup and preview team assignments. Someone else can help prepare the server without receiving a credential.
- People can start in PM, choose inboxes, request features and schedule or pause routines. Each installation reports what it supports. A private PM message can deliver a scheduled report without a linked chat account.
- A teammate can ask an owner to set up incoming email. PM notifies them when the receiving domain is saved. Forwarding and mailbox sharing remain separate choices.
- Owners can preview the defaults for a member or someone with task read access only. An owner can allow self-service, require review or stop extra access per feature. Existing connections retain their permissions. Each added feature needs the person's choice and a current permission check. Preparing an invoice still needs an explicit request and approval for that unsent draft.

### Changed

- Generated server settings use automatic model selection for Codex and require a valid model for other providers. Regenerate an older setup file with an empty model before starting the server.
- Update the standard runtime after updating PM to get the trial, new tools and schedules. The trial requires a recent standard installation report and an eligible task lookup. Existing manual connections keep their own renewal process. Personal inbox sharing stays as configured until you choose specific inboxes.

### Database

- `20261218172748_assistant_onboarding.sql`

## 2.0.140 (2026-12-18)

### Added

- Personal assistants can report the tools they have installed. Settings show the controls available to you in this workspace. Your assistant checks access again before acting on queued work.
- With the right permissions and tools, you can request an unsent invoice draft in private chat. Review the project, lines and amount in My Tasks before anything is saved. To opt in for an existing assistant, open Settings, then Permissions and keys. Allow Prepare invoice drafts for that assistant and its active key. Enable it in assistant settings after the runtime reports support.

### Changed

- Turning off a workspace feature removes it from personal assistant settings, prompts and tools. If you only request replies, your assistant can read the requested message while automatic sorting stays off.
- Sending a client project summary or publishing a portal update through a personal assistant requires approval in the app.
- The company agent view and filter buttons now share a height. Switching views keeps the toolbar in place.
- Existing Inbox sorting can still use approved defaults and eligible mail actions. Direct comments, uploads and time tracking have separate switches.

### Breaking

- Older personal assistant repeats and template schedules without a verified key and person pause at the next run. Recreate those schedules and any older pending assistant template drafts or Inbox proposals. Check for prior results first.
- Ask a company agent to request any pending delegated approval again if PM cannot verify who submitted it.
- Unregistered runtimes, including plain MCP clients, keep only the original supported actions. Enable the relevant personal settings and register installed tools to use new actions.

### Database

- `20261217230055_assistant_workspace_access.sql`

## 2.0.139 (2026-12-17)

### Changed

- AI Agents opens on one page with your personal assistant and the company agents you can use. Open Manage for your private settings. The company roster keeps its canvas and list views.
- My Tasks is the one place to check what needs you. Its badge counts blockers, urgent or due tasks and due reminders. Other requests and finished work go to Ready for review without adding to the badge.
- Review ideas under Suggestions. Agent updates, runs and past decisions are in Activity, according to your access. Email drafts stay with their threads and in your assistant’s Activity. In Inbox, the first group is now called Review first.
- Approval cards explain changes in plain language and show both choices. Recording that an invoice reminder was passed on is an internal action. Agents set to ask first still ask. Existing decisions and approvals for real billing changes stay in force.
- Review agent requests that affect money, access or deletion in My Tasks. Slack and Telegram link there for the full details. Earlier chat buttons can no longer approve those requests.

## 2.0.138 (2026-12-17)

### Changed

- On phones, the background fades into the status bar. Opening and closing the side menu keeps the same color at the top of the page.

## 2.0.137 (2026-12-17)

### Added

- On supported browsers, tap the microphone in chat to dictate a message or edit a queued reply. Words appear as you speak. You decide when to send. Your browser may use its own speech service.

### Changed

- In chat, the agent's avatar lines up with the top of the reply. Their name stays in the header. While they work, Queue appears to the left of the microphone.
- On a phone, tap the three dots under a message or press and hold for Copy, Quote and Quote part. Select individual words in Quote part.
- The mobile menu and page now blend into the top edge. The chat background extends behind the keyboard toolbar to keep the page underneath out of view.

## 2.0.136 (2026-12-16)

### Added

- In chat, follow-ups wait above the message box on this browser. One appears directly. Tap the count to see two or more. You have five seconds to undo a removal. Edit a queued message in the main input. Save or Cancel brings back your unsent draft with its files, mentions and quotes. Each answer sends the next one. Stop pauses the queue until you choose Resume.
- While the agent works, Enter queues your next message. Press Ctrl+Enter (Command+Enter on Mac) on your draft, or choose the return arrow (Send now) on a queued message, to interrupt the current reply and get one answer to both messages. This does not undo actions the agent already took. Other queued messages keep their order. The hint below the input changes as you hold a shortcut key. Hover over or tap the question mark to see the controls.

### Changed

- Alerts sent with a personal API key now appear in Notifications and the bell. Agent alerts stay in AI Agents > Updates, including when the agent acts for you.
- One activity indicator shows progress from the moment you send. Stop takes the place of Send. Open the timing below a reply to see the steps.
- Clicking a chat message no longer leaves its controls visible after the mouse moves away. On phones, press and hold a message for Copy and Quote.
- On phones, the page background and menu extend around the camera cutout. Chat keeps its controls clear of the keyboard and the home indicator.

### Database

- `20261216184000_chat_turn_guard.sql`

## 2.0.135 (2026-12-15)

### Changed

- In a long chat, the message box stays in place as you scroll. With chat docked, the page scrollbar sits just to the left of chat. Opening and closing chat keeps your place on the page.

## 2.0.134 (2026-12-15)

### Added

- Open Profile on your assistant or a company agent to upload, replace or remove a photo, choose a preset and set the tone and length for chat and email separately. You can also set a greeting, sign-off, phrases to avoid and a writing example. Choose Show guidance to read the instructions before saving.
- On AI server 0.2.0 or newer, try a sample reply without tools, memory or chat history. Each live preview counts toward AI usage. Older servers receive the preferences as context until updated.
- Personal inbox drafts flag wording from your assistant’s list of phrases to avoid. You decide what to copy.
- The API and MCP tools support reading profiles, saving a revision and requesting and reading a sample.

### Changed

- Your assistant has a separate Memory tab. Settings keeps approvals, inbox sorting and other permissions. Company agents have Profile alongside Overview, with runs under Activity and permissions under Rules and Access. Earlier links still work.
- Only the person an assistant works for can edit its writing style. Workspace Owners can still read preferences in the assistant context. A manager can change shared appearance without editing personal preferences.

### Database

- `20261215060600_agent_profiles.sql`

## 2.0.133 (2026-12-15)

### Changed

- Your assistant opens on chat, inbox sorting and work waiting for you. Find recent actions in Activity, preferences and memory in Settings, and chat accounts, AI tools and keys in Connections.
- Company AI opens on your agents. Switch between a canvas with reporting lines and a list with access and status. Drag agents to arrange your own view. This browser remembers your choice.
- Open Needs you beside Agents to review team decisions. Updates and Analytics have their own tabs in AI Agents. Existing links still work.
- Reply drafts show the subject and open the original message. The assistant activity API and MCP tool include drafts only for readable inboxes when the key has `inbound_email.read`.

## 2.0.132 (2026-12-15)

### Changed

- In a project list grouped by section, find Show completed in View options beside the grouping choices. The first section now starts directly below the column headings.

## 2.0.131 (2026-12-14)

### Added

- Owners can choose how projects open in Settings > Workspace > Project experience. Preview Board, List, Calendar or Timeline, choose whose work appears, and publish to new or inheriting projects. Existing installs keep Overview, Board and remembered people preferences until changed.
- Project managers can set a shared starting view. Members can save private filters, open shared views and pin a starting view when allowed. Links open once. The project experience API and MCP tools use the same permissions.
- Group List by section, including empty sections and No section. Add a task with its section, assignees and date, open section details, or use View options to reach Section overview and template approvals. Existing section links still work.
- Assign a project lead and reviewers, share a brief and internal health note, and find delayed, blocked or unassigned work across projects in My Tasks. Reuse a task template when starting a project.
- Set a start date, due date or both. Mark milestones, log delays, check dependencies and preview schedule changes against working days, holidays, buffers and fixed commitments. Undo an applied change while the affected schedule is unchanged.
- Inbox owners can replace an old example address with the configured relay. Inbox and assistant settings now distinguish automatic sorting, access and handler assignment from mail delivery.

### Changed

- Set up receiving before copying a forwarding destination. Google sign-in checks are separate from any forwarding confirmation. New mail alone no longer displays an agent activity spinner.
- List bulk edits target visible editable rows only. Project search reveals matching subtasks. Calendar and My Tasks use the matching task’s date. Calendar hides backlog and undated subtasks until you narrow the results. Subtask rows put completion, due date and assignees first.
- Project totals include backlog, overdue dates follow one rule and upcoming work covers seven dates. Check project dates on save. Setup skips steps that are unavailable.
- Client portals distinguish elapsed time from task progress. Failed update saves keep the draft. A failed attachment can be retried on the same post.
- New Asana imports keep named sections and explicit completion. Existing imports retain their section rules and ambiguous Done statuses. Review heading conversions before import. Template date previews flag conflicts with steps held in place.

### Database

- `20261214030435_project_experience.sql` stores versioned workspace defaults, project overrides and personal views. It adds project and task scheduling fields, history, dependency checks and schedule change functions. Apply it before using the new project features.

## 2.0.130 (2026-12-12)

### Changed

- Initiatives are now called Sections in projects, tasks, templates, chat, permissions and agent instructions. Existing links, saved work, API fields, tools and webhooks keep working.

## 2.0.129 (2026-12-12)

### Changed

- Save a client portal's accent color and welcome message together when edited in quick succession. A settings edit no longer reloads every update and attachment.
- Load chat links and attachments alongside agent status. Sending or stopping a message skips immediate checks for unrelated listeners.
- Read shared role defaults and workspace switches once inside an agent heartbeat batch. Each agent still has its own key, permissions and project checks.

## 2.0.128 (2026-12-12)

### Changed

- The AI Agents header keeps Guide and Hire an agent. Open chats from the chat panel. Owners can pause every agent in Settings > Security and resume them on the dashboard.
- On phones, page actions and view selectors wrap to fit. Long names, amounts and controls have more room in projects, tasks, messages, team records and the client portal.

## 2.0.127 (2026-12-12)

### Changed

- Open tasks, inbox and chat while invoices finish loading. Refresh comments on the affected tasks and keep edits fresh when reads overlap.
- Keep quieter conversations visible, pause failed history loads and mark replies read when visible. The demo explains when chat is unavailable.
- Close the mobile menu with Escape and return keyboard focus to the menu button.
- Read smaller task queues and recent blocks through optional filters on the existing API routes.
- Update the agent runtime to this release for more reliable live updates, Stop handling and text limits that preserve emoji. No database changes are needed.

## 2.0.126 (2026-12-12)

### Added

- Chat timings for the browser and runtime. See [Measuring chat speed](docs/agents/chat-timing.md).
- Optional private wake signals, batched health reports and compact setup context for the AI server. See [The agent runtime](docs/agents/runtime.md).

### Changed

- Chat can claim the next request from its event without listing two queues. First words can stream immediately after the thinking indicator. Older runtimes can still poll.
- Voice transcription can use name hints inside the standard context response.
- The runtime reserves warm process slots during startup. Scheduled jobs no longer evict a different agent's waiting chat process.

### Database

- 20261212700000_runtime_wake.sql

## 2.0.125 (2026-12-12)

### Added

- A voice note keeps its transcript: the agent saves it with `POST /api/v1/chat/messages/{id}/transcript` (MCP `save_chat_transcript`) while it holds the message, every chat read carries `transcript`, the conversation history brings it back on the next message, and the app shows it under the voice note. Chat retention clears it with the text.
- Agent runtime: voice notes are transcribed with voice activity detection (no invented words on silence) and a hint of the names in the agent's context, at most two at once (`VOICE_MAX_CONCURRENT`) with set CPU threads (`VOICE_CPU_THREADS`), inside one 3 minute budget that counts downloads. A voice note that could not be heard, sent without text, gets a fixed reply asking to send it again (or a shorter one) or type it.

### Database

- `20261212600000_chat_transcripts.sql`

## 2.0.124 (2026-12-11)

### Added

- Agent runtime: `MODEL=auto` follows the provider's recommended model on its own (Codex: the top model in its catalog), checked every `MODEL_FOLLOW_MINUTES` (default 60). A model priced above `MODEL_PRICE_CEILING` (USD per million output tokens, default 40) is held; a new model must pass one plain reply and one tool call on the runtime's login first; agents move from their next turn, never mid-turn. `runtime model pin <id>` and `unpin` roll back and resume; `runtime model check --dry-run` runs the next check, smoke test included, in any mode and changes nothing: run it before setting `MODEL=auto`. A fixed `MODEL` works as before.
- One agent's own model on the AI server: an Owner sets it on the agent's Access tab ("Where it runs", Model), or with `PATCH /api/v1/agents/{id}` `runtime_model` (MCP `update_agent`). The AI server's agents list carries it as `model`.
- The AI server heartbeat takes `model` and `model_hold`. The AI server card shows the model in use and any hold, and Owners are told once in the app when the model changes or a new model is held.

### Database

- `20261212500000_runtime_model.sql`

## 2.0.123 (2026-12-08)

### Changed

- The AI server rotating an assistant's key (a takeover of a hand-made key included) now records the AI server key as its maker, as it already did for company agents. Revoking the AI server key revokes it, and the assistant's own runtime heartbeat owns its health row instead of reading offline.

## 2.0.122 (2026-12-08)

### Added

- Agent runtime: every agent the AI server hosts sends its own heartbeat each minute with its own key, saying whether a chat, scheduled or work turn is running and since when, so it shows online and working in the app like any other agent.
- Agent runtime: the image carries `dbus` and `gnome-keyring`, so a slot tool that keeps a sign-in in the Secret Service can start a private keyring inside its own tool call.

### Changed

- An agent the AI server runs (a company agent set to `runtime_hosted`, or one whose key a live AI server key made) owns its health row: its own heartbeat writes the whole row and clears a container a fleet publisher left, and `POST /api/v1/agents/health` skips reports for it, listing them in the answer's new `skipped`. Other agents are unchanged.

## 2.0.121 (2026-12-08)

### Added

- Agent runtime: `"pm": false` in a custom slot's `agent.yaml` runs that agent's turns without the app's MCP server, for an agent that works only through its own servers and plugins. Its rules then say it works through its setup's tools. Chat, schedules and their delivery still go through the app, run by the runtime. Left out, nothing changes.

## 2.0.120 (2026-12-08)

### Added

- A `lean-auditor` agent profile: reads projects, goals, initiatives, tasks and audit history, proposes tasks for a person to approve, and notifies or asks people. 20 tools, about a third of the schema tokens of `generic` for the same key.
- Agent runtime: voice notes and audio files sent to a runtime-hosted agent reach it as text, transcribed on the AI server with a local speech model baked into the image (the audio never leaves the machine, and no key is needed). Up to 10 minutes or 20 MB per file and 3 minutes of transcribing per message; a file that cannot be transcribed is named in the prompt and the turn still runs. Messages without audio are unchanged.

## 2.0.119 (2026-12-08)

### Changed

- Agent runtime: a company agent's key that the AI server takes over now records the AI server key as its maker, so moving the agent off the AI server (or revoking the AI server key) revokes it too. Before, a taken-over key stayed live after the move and had to be revoked by hand.

### Database

- `20261212400000_ai_server_takeover_lineage.sql`

## 2.0.118 (2026-12-08)

### Added

- Agent runtime: each agent's own secrets in its slot's `secrets.env`. They go into that agent's profile only, so its turns, its schedule gate and its own MCP servers (as `${NAME}` references) see them and no other agent does. Reserved runtime names are refused, and a change reaches the next turn.

### Changed

- Agent runtime: turn processes no longer inherit the AI server key or the backup passphrase, and backups never include a `secrets.env` or any copy of one (a restore brings no secrets back).

## 2.0.117 (2026-12-08)

### Changed

- Moving a company agent that already has a key onto the AI server (`runtime_hosted: true` on `PATCH /api/v1/agents/{id}`, `update_agent`, or its Settings page) adds that key's scopes to every live AI server key, within what the Owner holds and never an admin power, and to the agent's key scopes. Sending `runtime_hosted: true` again adds anything still missing. Before, the runtime's first rotate of the agent's key was refused (`403 scope_escalation`) and the agent stayed offline.

## 2.0.116 (2026-12-08)

### Added

- Agent runtime: in a company chat turn, the chat's act-for pass is in the `PM_ACT_FOR` environment variable for that turn only, so a slot plugin that calls the REST API itself sends it as `X-Act-For` and acts within the asker's access. It is unset in turns with no pass, and MCP server processes never see it.

## 2.0.115 (2026-12-08)

### Changed

- An AI server key respects its own "every assistant" and "every company agent on the AI server" settings. With assistants turned off on it (`PUT /api/v1/api-keys/{id}/agents` with `all_assistants: false`, or MCP `set_host_key_agents`), `GET /api/v1/ai-server/agents` leaves assistants out and collecting or rotating an assistant's key answers 404. A server that runs company agents only never takes over an assistant's key held by another host. An assistant ticked by name on the key is still run, and Replace key keeps these settings.

## 2.0.114 (2026-12-08)

### Added

- Lean MCP profiles for one role each: `lean-assistant`, `lean-coordinator`, `lean-builder`, `lean-reviewer` and `lean-bookkeeper`. Each turn sends the model about a third of the tool descriptions or less (the assistant 16.6k tokens instead of 50k, the builder 11.1k instead of 32.8k). Pick one on an agent's MCP profile setting.
- The agent runtime's `usage.recorded` event carries `first_text_ms`, `rounds` and `tools_offered`, and `scripts/report-turn-times.ts` compares turn times before and after a profile change from those records (read-only).

### Changed

- New agents from the `personal-assistant` and `builder` templates start on `lean-assistant` and `lean-builder`. Agents already hired keep their profile until an Owner picks another.

## 2.0.113 (2026-12-08)

### Added

- Agents' replies in Telegram, Slack and Discord show as they are written: one message, edited in place at most every 2 seconds (3 in a Telegram group), the first post after a sentence or 1.5 seconds. When a platform refuses or rate limits an edit, the reply goes out as one new message instead. On by default; Stream replies on an agent's Rules tab turns it off.
- `stream_replies` on `PATCH /api/v1/agents/{id}`, the agent view and the MCP tool `update_agent`.
- The chat start call takes `stream_modes: ["edit"]` and answers `stream_mode`, `edit_every_ms` and `first_hold_ms`. Older runtimes keep `stream: false` and typing.

### Database

- 20261212300000_chat_stream_edits.sql

## 2.0.112 (2026-12-08)

### Added

- `GET /api/v1/inbox/messages/{id}` (and its older path `/api/v1/inbound-emails/{id}`) and the MCP tool `get_email` take a conversation id as well as an email id, so a pasted Inbox link's `?thread=` opens. A conversation answers its newest email that is not still receiving, exactly as that email's own id would. A conversation in an inbox the key cannot read, or with no complete email yet, is the same 404 as an unknown id.

## 2.0.111 (2026-12-08)

### Added

- `POST /api/v1/inbox/threads/{threadId}/reopen` and the MCP tool `reopen_inbox_thread` (people only): a handled thread goes back to Needs you. Reminders are not touched.

### Changed

- The open thread's header fits two rows: one state, the projects, and a More menu for the rest. Ask to plan again and Always filter this sender have Undo. Meetings show on one line, and the transcript flows with the page.
- The sender check is one quiet shield on the email: red when the email is suspicious and asks something of you, grey when there is nothing to act on. A forward names the forwarder, in the thread and in the list.
- The suggestions card reads as plain changes in five sections. Each row says what changes from and to, the project and who it is for, with one verb (Add, Apply, Skip) and a menu for Change. Groups show as one block, with Ungroup. Failed rows offer Retry and Skip, and settled rows fold into Not done.
- Mark handled can be undone from its toast, and a handled thread shows Reopen in its place.
- Toasts use the card's words (Added, Skipped, Undid), and Add all names what it could not add.

## 2.0.110 (2026-12-08)

### Added

- MCP tools that carry a fleet role's rules on the server:
  - `start_task` refuses work without a spec (ai_ready, a description, at least one criterion, dependencies met, the caller assigned) and lists every problem before anything is written. It then claims the task and moves it to in_progress.
  - `hand_off_task` needs in_progress and every criterion satisfied, posts the hand-off comment, then moves the task to in_review. It is safe to call again.
  - `task_timer` starts, pauses, resumes, stops or updates the caller's timer. Start joins the day's open entry on the task's project instead of making a second one.
  - `list_review_targets` (and `GET /api/v1/tasks/review-targets`) lists the work waiting for the caller's review in one request.
  - `record_verdict` records a review in one ordered call: the comment, one criterion per finding, the move back to in_progress, then the review row. It is safe to call again.
  - `add_project_member` adds one person to a project without replacing the others.
- `timer` pause takes `worked_until`, the time the work really stopped (it only ever shortens billed time). A new `update` action changes only an entry's description and task links.
- Every successful agent write over MCP adds one line to the activity feed by itself (`agent.write`, or the typed hand-off, verdict and timer events). People's writes and REST writes are not narrated.

### Changed

- `PATCH /api/v1/projects/{id}` answers 400 instead of 500 when `member_ids` names someone who is not on the team.

## 2.0.109 (2026-12-08)

### Added

- A reminder on a task or project can be for a teammate or an agent: the composer and the row menu offer For (default Me) to those allowed to choose, listing only people who can be assigned in that project. Standalone reminders stay yours.
- `PATCH /api/v1/reminders/{id}` and the MCP tool `update_reminder` take `owner_id`. Changing who a reminder is for needs an agent or tasks.manage_all, and a reminder that already rang rings again for its new person.

### Changed

- Approving, rejecting or asking about suggestions shows at once, with Undo. The list, counts and badge change on the click and roll back with a message if the save fails.
- Approving a bundle of suggestions takes 4 round trips at any size instead of 7 to 10.

### Database

- 20261212200000_reminder_owner_guard.sql

## 2.0.108 (2026-12-08)

### Added

- `POST /api/v1/inbox/threads/{threadId}/handled/undo` and the MCP tool `undo_inbox_thread_handled`. Mark handled now returns an `undo` receipt.
- `GET /api/v1/inbox/threads` gains `state`, plus `waits_on_you`, `confirm_project`, `reviewed`, `place` and `waiting` on each thread.

### Changed

- Inbox list: what waits on you comes first ("Needs you"), and the sidebar badge, that group and bold rows use one rule. It covers decisions, replies owed, drafts to copy, and suggestions or a guessed project until you mark the thread handled.
- Views, filters and Mail rules sit in one toolbar (Inbox, Updates, Filtered, a filter button and a More menu). Each row shows at most one status.
- Select threads to Send back or Mark handled together. Each row has its own menu. Mark handled can be undone.
- Keyboard: J/K or the arrows, Enter, E (mark handled and open the next thread that waits on you), X, Esc. On phones, Back closes the thread and keeps your place in the list.
- Search looks in every view, including the agent's summary and the emails' text, and finds whole domains, email addresses, invoice numbers and amounts (acme.com, dana@acme.com, INV-2041, 3.5k).

### Database

- 20261212150000_inbox_body_search.sql

## 2.0.107 (2026-12-08)

### Added

- `task.assigned` on the event feed (`GET /api/v1/events`, opt in with `types=task.assigned`): a task given to an agent, by anyone and any route (delegate_task and reassign included), reaches that agent with the task's ids and who did it.
- The standard agent runtime runs an agent's own schedules (`schedules` in its custom slot's `agent.yaml`: cron, time zone, prompt, an optional gate script and instructions file, where the reply goes, on or off) and wakes it for assigned tasks and answered or cancelled questions. See the runtime guide.

### Database

- 20261212100000_task_assigned_feed.sql

## 2.0.106 (2026-12-08)

### Changed

- Update checks run in parallel parts and no longer time out on private repos. Core checks runs the type-check, core-file check and lint in one part and the tests in four, each with 45 minutes, and the `checks` job passes only when every part passed (branch protection and Settings > Updates read it as before).
- An update's pull request is prepared without running the whole test suite a second time: the tests run once, on the pull request. Running `npm run upgrade` yourself still runs everything.
- The test suite runs faster: test databases start from a saved copy, and `npm run test:core -- --shard i/n` (or `PM_TEST_SHARD=i/n`) runs one balanced part.

## 2.0.105 (2026-12-07)

### Added

- An Owner can make a team inbox someone's personal inbox: Settings > Email, the inbox's menu, Make it personal (also `POST /api/v1/inbox/inboxes/{id}/make-personal` and the MCP tool `make_email_inbox_personal`). It is refused while anyone else would lose access; the person and their own agents keep reading it. Its addresses stay, and its default assignee, default project and decision recipient are cleared.
- A row menu item can show as not possible, with its reason.

### Database

- 20261212000000_inbox_make_personal.sql

## 2.0.104 (2026-12-07)

### Added
- **Triage plans can suggest a new task with its subtasks.** A plan's `create_task` item takes `parent_item`, the index of another new task in the same plan, so a meeting's pieces of one deliverable arrive as one parent with its subtasks. Adding the parent adds its waiting subtasks under it; adding a subtask first adds its parent. Accept edits take `parent_item: null` (Ungroup), `parent_task_id` (under an open task), `suggested_assignee_id`, and `remind_on` and `remind_at` for reminders.
- `create_task` takes `tags` (up to 5; ideas use `["idea"]`).
- The triage context lists the `team`, `today` and `timezone` in the workspace's time zone, open tasks per project (one busy project no longer crowds out the rest) and each project's `recently_done` titles.

### Changed
- **The suggested person gets the task.** When a person adds a suggested task, it goes to the member the agent suggested (when they can open the project); the card says who it is for.
- **Repeats are caught on suggestions too.** A suggestion that repeats one already waiting is skipped ("Already suggested"); one that looks like an open task waits with that reason.
- A suggestion keeps its check-this reason (unsure, aimed at someone else, no date) when it waits for you, also for meetings.
- `question_for_human` holds only a real question; waiting suggestions are counted from the plan itself.
- **"This is really them" settles it.** Confirming a sender marks their mail trusted, and later mail from that address reads as known even when a signature check fails (still shown in Details). Report as fake still wins.

## 2.0.103 (2026-12-07)

### Added
- **Agent replies stream live in the app chat.** The answer appears as it is written, with the agent's steps (reading tasks, searching, saving) shown as they happen and how long it worked. A **Stop** button ends a reply part way; what was written so far stays. A second tab, or coming back to the chat, picks up the reply where it is. Only the person in the chat receives the live stream.
- Agent runtime API for live replies: `POST /api/v1/chat/messages/{id}/start`, `/progress`, `/finish` and `/stop` (stop is people only), with the MCP tools `start_chat_message`, `post_chat_progress`, `finish_chat_message` and `stop_chat_message`. Agents that don't use them reply as before. Feed subscribers can opt in to the `chat.stop` event.
- `/new` with nothing after it in a personal DM gets a short reply confirming the new topic.

### Changed
- **Agent replies start much sooner.** The agent runtime keeps a warm process ready per agent, so a reply starts in under a second instead of about 8, and the first words show in about 1 second. Sending a message to an agent does less work before it returns.

### Database
- `20261211000000_live_chat.sql`

## 2.0.102 (2026-12-07)

### Added
- **New topic** in a chat with an agent (the chat's More menu, or `/new`; "new topic" or `/new` in a personal DM on Telegram, Slack or Discord): a divider marks it, and the agent reads only what follows plus anything still open from before. History is never deleted, and search can jump to any topic. `POST` and `GET /api/v1/chat/app/conversations/{id}/topics`, with the MCP tools `start_app_chat_topic` and `list_app_chat_topics`.
- On wide screens the chat docks beside the page and the page slides over to make room. With the chat open, a task opens on its own page instead of a second side view.
- A chat with an agent that can't connect says why and how to fix it, in one place, instead of taking messages.

### Changed
- The chat reads like a modern chat: replies without bubbles, plain task links, details on hover, and one message box you can click anywhere in. Its header keeps two buttons, with New topic, Search, full screen and the Telegram away setting in its More menu.
- Settings > Updates says how long an update usually takes, from this install's own recent updates (20 to 45 minutes before it has any), shows time so far and time left, and only says an update is stuck well past its usual time.
- `npm run test:core` runs the suites side by side (`PM_TEST_JOBS` sets how many), runs every suite even after a failure, and names each one that failed. `npm run test:core -- test:<name>` reruns chosen suites. The full list is `test:core:suites`.
- Side sheets share one width and a light dim, with no blur. A tooltip hides when its button is pressed.

### Database
- `20261210000000_chat_topics.sql`

## 2.0.101 (2026-12-07)

### Changed
- **Inbox and agent decisions show at once.** Mark handled, send back, send to agent, move to Inbox, answering or approving an agent's question, pausing or retiring agents, confirming a project and linking a task now update the list, the thread and every badge and count on the click; the save runs behind it. If it fails, the screen goes back and a message says what failed.

## 2.0.100 (2026-12-07)

### Added
- **Asana sections come over as initiatives.** Each project's sections become its initiatives, in Asana's order, with a status from the tasks placed in them. Section names that only sort work (status, priority, due buckets, untitled) are left out.
- **Match Asana people by hand.** The import has a People step listing everyone the workspace references (assignees, comment authors, members) with no matching email on Team: pick a member or Nobody. Choices are kept for later runs. API: `GET /api/v1/imports/asana/people`, `PUT` and `DELETE /api/v1/imports/asana/people/{id}`. MCP: `list_asana_import_people`, `set_asana_import_person`, `clear_asana_import_person`.
- The Done screen lists what was not brought over, with the reason.

### Changed
- **The Asana import brings more over, formatted.** Descriptions and comments keep Asana's formatting and mentions, project members join the project, milestones, approvals, followers and custom fields land where they belong, dates in custom fields read as dates, and a task in several Asana projects is imported once and lives in one.
- Large workspaces import reliably: tasks with hundreds of subtasks, emoji anywhere and failed file downloads (retried on the next run) no longer stop or skip anything, and the counts match Asana exactly.
- **Links read as words.** A link in a description or comment shows its label, a bare address shows a short form with the full address on hover, and previews (cards, rows, notifications) show text instead of raw addresses.
- **Subtasks stay inside their parent on the board and list.** A filter that matches only a subtask shows its parent with "2 subtasks match" (or "2 yours"). Moving a parent to Done happens at once, then offers to finish its open subtasks. A done parent with open subtasks says so and is not archived away.
- A cancelled or trashed invoice no longer locks the work type of the time it held, so that time can be marked Internal work.

### Database
- 20261209000000_asana_import_finish.sql

## 2.0.99 (2026-12-06)

### Added
- **Hide Search from the sidebar.** Settings > Workspace > Sidebar has a "Show Search" switch (on by default). Ctrl K or Cmd K opens search either way. API and MCP: `sidebarSearch` on `PATCH /api/v1/workspace/brand` and `sidebar_search` on `update_workspace_brand`.

### Changed
- Search sits under Notifications in the sidebar, without the shortcut label.
- An agent is refused at once (403), instead of being held for approval, for a write it may never make: setting its own billing, copies or hosting, changing its own owners, or managing an agent it does not manage.
- An agent's identity link request (`POST /api/v1/identities/link-requests`) is no longer held for approval: the person confirming the link is the approval.
- The tests every install runs on an update pass again (2.0.98's update stopped at Run the checks).

### Database
- 20261208000000_sidebar_search.sql

## 2.0.98 (2026-12-05)

### Changed
- **Running the Asana import again brings what it imported up to date.** A task takes Asana's new title, status (with when it was done), due date and assignee, and a comment takes Asana's edits, each only while nobody changed it here: an edit made in the app always wins. Tasks and comments of people added to Team since the last run (matched by email) are assigned to them, and "From Asana: <name>" comments move to their author. Deleted items stay deleted unless "Also bring back items deleted here" is ticked. The progress, Done screen and notice count what was updated.
- Tasks imported before this release: a re-run fills an empty assignee when Asana's assignee now matches someone on Team, and moves untouched "From Asana" comments to their author. Other fields update only where the app still agrees with Asana.

### Database
- 20261207100000_asana_import_updates.sql

## 2.0.97 (2026-12-05)

### Added
- **Daily AI server backups.** With `BACKUP_PASSPHRASE` set in the AI server's `.env` (setup now writes one), the runtime makes an encrypted backup once a day of the custom slots, memories, skills, chat history and undelivered answers, and stores it in the app's own private storage. The app never sees the passphrase or what is inside. It keeps 7 daily and 4 weekly backups. Keys, logins and `.env` are never in a backup.
- **Restore** with `runtime restore latest` (or a backup id, or `--file`) on a stopped runtime. The current copies are kept in `/data/pre-restore-*`.
- **The AI server card says when the last backup ran** or that backups are off, and warns when the last one is over 36 hours old.
- Over 50 MB, a backup leaves out the oldest chat history until it fits; slots, memories, skills and answers always go in.
- API: `GET`/`POST /api/v1/ai-server/backups`, `POST /api/v1/ai-server/backups/{id}/complete` and `GET /api/v1/ai-server/backups/{id}/download`, for the AI server key only.

### Changed
- The runtime treats a used-up AI budget (`402`) as a skip and holds that agent for 15 minutes instead of retrying, and does not retry a write answered `202 awaiting_approval`.

## 2.0.96 (2026-12-05)

### Added
- **How much an agent asks.** Each agent and assistant has a level on its Rules tab (and Your assistant): Ask me first, Ask for risky things (the default) or Fully autonomous. Risky means emailing clients, posting to the portal or chat channels, money, deleting and access. Money, deleting and access always ask, even when Fully autonomous. After an agent reads outside content (client email, a chat from someone outside the team) it asks before outward writes for the next hour, whatever its level.
- **Approve held writes in Needs you.** A held write names what it changes and where (for example: Atlas wants to delete task "Homepage" in Acme Site), shows a preview, and runs once, as the agent, when approved. If it can no longer be done, the approval says so.
- **Fully autonomous is a permission**, `agents.autonomy` ("Let agents work fully on their own"), held by Owners and by Admins by default. Everyone else can choose "Request full autonomy" and the people who can grant it are asked.
- API and MCP: `GET`/`PUT /api/v1/agents/{id}/autonomy`, `POST /api/v1/agents/{id}/autonomy/request`, `POST /api/v1/agents/{id}/autonomy/hint/dismiss` and their MCP tools.

### Database
- 20261207000000_agent_autonomy.sql

### Breaking
- Agents' class 3 to 5 writes (emailing clients, the portal, chat channels, money, deleting, access) now answer `202` with `status: "awaiting_approval"`, `reason: "autonomy"` and an `approval_id` until a person approves, unless the agent is set Fully autonomous (money, deleting and access always ask). Agent runtimes should treat a 202 as waiting, not retry it, and act on `question.answered`.

## 2.0.95 (2026-12-05)

### Added
- **Agents stop at 100% of their AI budget.** An agent or assistant whose budget is used up for the period no longer starts runs, claims new tasks or picks up chat; a run already going finishes. Chat sent to it waits and is delivered, oldest first, once the budget is extended, raised or removed, or the next period starts. The person and everyone who manages AI budgets are told once a period.
- **Extend a budget for the rest of the period.** People with Manage AI budgets choose "Extend by $X" (or another amount) on AI > Budgets, in Needs you, on the chat's wait line and on Your assistant, with Undo. Undo that puts a budget back over its limit tells nobody again.
- API and MCP: `POST /api/v1/ai-budgets/extend` (`extend_ai_budget`), people only. Run start, task claim and chat claim answer 402 `ai_budget_used_up` when the budget is used up, and the agent status answer gains `ai_budget`.

## 2.0.94 (2026-12-05)

### Added
- **AI server down alert.** When the AI server stops sending its heartbeat for 10 minutes, Owners and everyone who manages agents are told once ("Your AI server stopped responding"), and once more when it is back. Owners also get a Needs you item, "Open AI server", until it answers again. The AI server card says how long ago it stopped. Only the AI server key heard from most recently counts, so a replaced key that was never revoked raises no alarm.
- API and MCP: `GET /api/v1/ai-server/status` (`get_ai_server_status`) gains `down_since` on each key's heartbeat.

### Database
- 20261206900000_ai_server_backups_and_watch.sql (also adds the private backups bucket and table that AI server backups will use)

## 2.0.93 (2026-12-05)

### Added
- **AI budgets.** AI > Budgets sets a monthly AI budget for everyone with a role (each person with their assistants, on their own), for one person with their assistants, or for one agent. When more than one applies, the lowest counts. It shows this month's use, the people and agents nearest their limit first. Amounts are about: priced from the tokens each model used, since most AI servers report tokens rather than cost.
- People are told once at 80% and once at 100% of their budget, and whoever manages budgets is told when someone's budget is used up. Your assistant shows "80% used" and how much is left this month.
- New permission **Manage AI budgets** (`agents.budgets`): Owners by role, Admins by default, grantable to any role or person. Agents never hold it, so an agent cannot raise its own budget.
- API and MCP: `GET/PUT /api/v1/ai-budgets` (`list_ai_budgets`, `set_ai_budget`), `GET /api/v1/ai-budgets/usage` (`get_ai_budget_usage`) and `GET /api/v1/ai-budgets/mine` (`get_my_ai_budget`).

### Database
- 20261206700000_ai_budgets.sql

## 2.0.92 (2026-12-05)

### Changed
- Core checks pass again: quick search (`/api/v1/search`, `/api/workspace/search`) is listed as always on, because it covers tasks, projects, people, contacts and email and each group already follows its own module switch. Since 2.0.90 the module-guards test failed on these two routes, so an install's update pull request showed failed checks.

## 2.0.91 (2026-12-05)

### Changed
- **Updates no longer stop at "Run the checks" on a private repository.** The type-check now needs about 3 GB of memory, and GitHub's runner for a private repository caps Node near 2 GB, so the check aborted ("Aborted (core dumped)", exit 134) although the code was fine. The type-check now gets a 6 GB heap in Settings > Updates (`core-update.yml`), the Core checks workflow (`core-checks.yml`) and `npm run upgrade`.

### Breaking
- **If an update to an earlier version stopped at "type-check: Aborted (core dumped)",** your repository still runs the old update workflow, which this release replaces. Take this release once from the command line, giving the type-check the larger heap for that run (your current `npm run upgrade` does not set it yet): `NODE_OPTIONS=--max-old-space-size=6144 npm run upgrade -- --to v2.0.91` (PowerShell: run `$env:NODE_OPTIONS='--max-old-space-size=6144'` first), on a machine with at least 8 GB of memory. Then push the branch and open its pull request (or push to your default branch). Later updates work from Settings > Updates again.

## 2.0.90 (2026-12-05)

### Added

- Quick search: Ctrl K (Cmd K on a Mac), or Search at the top of the sidebar, finds tasks, projects, people, contacts and emails, and opens the one you pick. It finds only what you can already open.
- API and MCP: `GET /api/v1/search?q=` and `search_workspace`, with the same rules, group by group by the key's scopes.

### Changed

- The sidebar entry for your time and pay is "Time & pay" for everyone who gets both.
- A Member's Dashboard leads with pay only when they have earned or are owed something; otherwise it leads with their work.

## 2.0.89 (2026-12-05)

### Added

- Each email in an Inbox thread has Reply in Gmail, Reply in Outlook or Reply in your mail. Gmail opens the exact email on your own inbox; a team inbox, a forward or Outlook opens a reply to the sender with "Re: <subject>"; anything else uses your mail app.
- API and MCP: a thread's emails carry `internet_message_id` (null when the email arrived without one), and the thread carries `mail_host` (gmail, google-workspace, microsoft, icloud, other, or null).

### Changed

- The Inbox says "read only" once, at the foot of a thread.

## 2.0.88 (2026-12-05)

### Changed

- Settings > Email shows two kinds of inbox: Your inbox (your own address, only you see it) and Team inboxes (shared, like support@). Each card's empty state is its setup; the 3-step checklist is gone. Turning on email for the company is the first step of whichever inbox wizard an Owner starts, and returns to it. The empty Inbox shows the same rows from the same state.
- An inbox still waiting for its first email can be removed from its wizard.
- "New" marks only tasks that are yours (assigned, created or commented on), changed after you joined. The sidebar Projects entry and the Tasks tab no longer show counts, and imported tasks never name an API key as their sender.
- A project's board and list open on your own tasks, with "Showing your tasks · Show everyone". Your choice is kept per project, and your last choice is your default elsewhere. A link with `?assignee=me|all|<ids>` wins and is not saved.
- Your email changes through a Change email dialog that checks the new address and your password; the save bar is for your name only and sits flush on its card.

## 2.0.87 (2026-12-05)

### Added

- Chat opens at your first unread answer, under a "New" line, when it starts more than a screen up; otherwise at the bottom.
- You can quote a reply written under a quote, and a message that is only quotes and replies.
- API and MCP: the chats list returns `open_agent_id`, the agent a first visit opens (the one you talked to last, else your assistant).

### Changed

- New reminder, expired-question and suspended-member bells link to the task's own page, `/tasks/<id>`. Links stored before still open the task.
- Admins manage shared inboxes by default (`inbound_email.manage`), held back one release after shared inboxes became groups so that managing never read every inbox on older code.
- A message being sent shows a small clock after a second, and a failed one reads "Not sent · Retry · Remove". The message box keeps focus after Send, so the phone keyboard stays up.
- A photo in chat that fails to load shows as a file you can open or download.
- A picked choice card in guided setups is a thin brand ring and light tint, without the glow.

### Database

- `20261206600000_task_links.sql`

## 2.0.86 (2026-12-05)

### Added

- Quotes in chat: quote a whole message or highlight part of one, and each quote sits as a bubble above the message box with its own reply (up to 5 per message). Sent quotes show in the bubble; clicking one jumps to the quoted words. On phones, "Quote part" opens a reader to pick the words.
- Ctrl+F (Cmd+F) searches the open conversation, including older messages, with next and previous.
- Every task has its own address, `/tasks/<id>`, that opens as a full page with "Back to <project>". `/projects/<id>/tasks/<id>` redirects there.
- Guides for Your inbox, Team inboxes, Your assistant and Company AI, each opened from a Guide button on the screen it explains (Settings > Email's cards, AI's tabs) and shown only to people who can use it. Back returns where it was opened. Example prompts open the chat with the words typed in.
- AI > Your assistant: a setup wizard that is the whole page until it is done and resumes on any device, How to use me, what it remembers with Forget and Undo for a day, and Ask for one for team members who have none (guests are never offered one).
- AI > Company AI: a first-run checklist that leads the tab, then folds into a health line, Who you can ask, and Needs you in one place.
- API and MCP: chat messages take `quotes`; `GET .../conversations/:id?since=` returns only what changed; search returns `hits` and `total`; tools to ask for and manage your own assistant and its memory.

### Changed

- Opening a task from anywhere (notifications, the bell, Needs you, chat, lists) opens it beside what you are doing, never by way of the project page. With the chat open, the task and the chat sit side by side from 1024px; Escape closes the top one.
- The floating Ask button is an overlay: it no longer moves page content, stays visible on phones, and on larger screens steps aside only over a button it would mostly hide.
- Chat shows references as compact pills with at most one card, refreshes only what changed while an agent types, and says why a message was refused, with Edit.
- Settings > Email adapts to each person's role and setup, with wizards for your own inbox, team inboxes and the app's mail address. Inbox handlers are called "Sorted by".
- AI is always shown with the robot icon; the design check rejects sparkle icons.
- Links the server builds to a task (in API responses, notices and activity) now use `/tasks/<id>`, and an older `/projects/<id>?task=<id>` link opened from outside the app goes to the task's own page. The inbox's task filter parameter is `for_task`.
- `quote_of` on chat messages is deprecated in favour of `quotes`, kept at least three releases.

### Database

- `20261206400000_assistant_setup.sql`
- `20261206500000_chat_quotes.sql`

## 2.0.85 (2026-12-04)

### Changed

- Guests (clients) see only the people on their own projects, by name and photo, and never staff emails, titles, roles or task counts. This holds in the app, the API, MCP, member profiles, groups and chat references, and for an agent acting for a guest.
- Guests no longer see Team or the company AI entries; an assistant an Owner gave them still shows under its own name.
- A guest's database session can no longer read internal groups, group members, agent owners or agent audiences.

### Database

- `20261206300000_guest_privacy.sql`

## 2.0.84 (2026-12-04)

### Added

- Select mode for agent suggestions: when more than 2 wait in an email thread, a meeting or Needs you, tick several (Select all, Shift-click for a range) and Add, Skip or Approve them in one go.
- Skip shows Undo, and a refused action shows its reason and Retry on that item.

### Changed

- Agent actions respond at once. Add, Skip, Undo, Approve and answers to agent questions update the screen the moment you click, and an inbox Add does less than half the database work it did.
- Nothing is lost if you leave mid-action: each action is saved in the browser before it is sent and finishes after a reload or when the connection returns. Sending the same action twice never does it twice.
- Approving a task suggestion is one step on the server, so it can no longer end up approved without its task.
- Replies to a blocked agent and chat messages use the same safe sending.
- The unanswered chat check does nothing while AI Agents is off.

### Database

- `supabase/migrations/20261206000000_action_idempotency.sql`

## 2.0.83 (2026-12-04)

### Added

- Chat composer: type @ to mention a task, project, person or file, quote a message, keep a draft per chat, and use quick actions. Messages can be copied, quoted and searched, mentions show as cards, and on a phone the chat opens as a sheet.
- Attach files and images to chat messages. Uploads that never sent are cleaned up, and Try again re-sends the files too.
- Email senders read as Verified, Known, Unverified or Suspicious. Only real spoofing signs turn red, so a real client is never shown as untrusted. Confirm a sender or report a fake from the thread, and undo either.

### Changed

- Agents never see the names or paths of items the person chatting can't open.
- Mail from an unverified sender only applies small internal items (a task, a reminder, filing to a project, a comment); anything a client could see waits for review. A familiar address only counts when the mail passes SPF for the sender's own domain.

### Database

- `supabase/migrations/20261205500000_chat_files.sql`

## 2.0.82 (2026-12-04)

### Added

- The AI server: one place to run your agents and assistants. An Owner makes one AI server key in one click and follows a guided setup that writes the runtime's compose file and settings (key and app address filled in; ChatGPT, OpenAI or Anthropic), then watches a live checklist turn green. The standard agent runtime is published with each release. `docs/agents/runtime.md` defines how any runtime connects.
- Hired agents run on the AI server by default, which collects and rotates their keys; an Owner can move an agent onto or off it. One runtime per key, with Move to this server. The key works only on the AI server's own routes and can be replaced from the card.
- Chat: a floating Chat with AI button (Cmd+J on a Mac, Alt+J elsewhere) opens a chooser of the agents you can message, with Switch inside each chat. Ask AI is on every task menu. A typing bubble appears the moment you send. Status dots read green available, grey paused, red offline.
- Messages nobody answers say so: in the app with Try again, in Telegram, Slack or Discord with one short note, and the agent's owners get one update an hour. An agent that misses three in a row reads Not responding.
- Email: Settings > Email starts at My inbox and the shared inboxes you are in. Shared inboxes work like groups with members, and managing an inbox no longer means reading it (everyone who could read one before was added as a member). Guided setups for receiving mail, a new shared inbox (with Google Workspace and Microsoft 365 forwarding steps and a live check) and My inbox.
- New permissions: Hire agents (`agents.hire`) and Set up mail (`inbound_email.setup`), Owners by default.

### Changed

- Only Owners see or switch other people's personal inboxes.
- Rules for every inbox need Set up mail; rules for one inbox need Manage inboxes.
- Agent chat routes answer faster, and a new message reaches an agent's event feed at once.

### Database

- `supabase/migrations/20261205100000_ai_server_runtime.sql`
- `supabase/migrations/20261205200000_email_groups.sql`
- `supabase/migrations/20261205300000_chat_unanswered.sql`

## 2.0.81 (2026-12-04)

### Added

- Import from Asana (Settings > Data > Import from Asana). Paste an Asana personal access token (stored encrypted, never shown again), choose the projects, check how Asana people match your team by email, and the import runs in the background with progress, Pause and Cancel.
- It brings in projects, tasks and subtasks, assignees, dates, completion, tags, comments (kept with their time; from someone without an account they read "From Asana: <name>"), files and dependencies. Asana sections become tags, and section names like "In progress" or "Review" set the status.
- Safe to run again: each item remembers its Asana id, so a re-run adds only what is missing and never changes or deletes anything in the app. Items deleted in the app stay deleted unless you choose "Also bring back items deleted here".
- One summary notice at the end, with a results list you can download as CSV. No notification for each item.
- New permission Import data (`data.import`), Owners by default. `GET /api/v1/imports/asana`, sources, jobs, pause, resume, cancel and results, with matching MCP tools; saving or removing the token is for people only.

### Database

- `supabase/migrations/20261205000000_asana_import.sql`

## 2.0.80 (2026-12-04)

### Changed

- Needs reply in the Inbox shows in the attention color, like Needs you, instead of grey.

## 2.0.79 (2026-12-04)

### Added

- Chat inside the app. An Ask button in the sidebar (Cmd+J on a Mac, Alt+J elsewhere) opens a chat panel over any page, a full sheet on phones, to talk with your own assistant and the company agents you may use. AI Agents has a full chat page with every conversation and search.
- Replies arrive live, with a working indicator while the agent works, and an unread dot on Ask when an answer lands while the panel is closed. Opened from a task or project, the chat carries it as context ("Ask about this task" on the task menu).
- One timeline per agent: your messages with it in the app, Telegram, Slack and Discord direct messages, each marked with where it was sent. Answers go back where you asked.
- Optional: also send answers to your linked chat app when you are away from the app. Only the agent's answer is sent, never what you typed.
- `POST /api/v1/chat/app/messages`, conversations, search, unread, read and settings under `/api/v1/chat/app/`, with matching MCP tools, for people only. To agents the app is one more chat channel (`provider: 'app'`): messages arrive as `chat.message` and are answered through the same claim, typing and reply routes.

### Database

- `supabase/migrations/20261204950000_in_app_chat.sql`

## 2.0.78 (2026-12-04)

### Added

- An AI server key can serve every assistant, including ones made later (`all_assistants` on `PUT /api/v1/api-keys/{id}/agents` and `set_host_key_agents`, Owners only), so a new person's assistant hears its chat without a re-bind.

### Changed

- AI Agents reads each person's role and what is set up, so its screens can guide instead of hide.
- Hiring makes company agents only and opens on the templates, with Set it up with AI beside Next. Old links to the personal hire go to Your AI.
- The agent server and the agent service read as one AI server, with one line for company agents and one for assistants.
- An agent's Access tab keeps tools, connection snippets and scopes under Advanced. People who do not manage agents read "Only people who manage agents can change this agent."
- Paused agents say Paused across the org chart and Runs. A company agent that has never run anywhere reads "Not running: no AI server"; an offline one stays Offline.
- The Agent updates card is hidden while empty; guests get one clear empty state.

### Database

- `supabase/migrations/20261204900000_ai_server.sql`

## 2.0.77 (2026-12-04)

### Changed

- The Inbox list's "to review" count only counts suggestions the email shows. A reply the agent noted is owed is no longer counted, so the list and the email always agree.

## 2.0.76 (2026-12-03)

### Added

- Initiative permissions: Use initiative logs (`initiatives.read`: read and write an initiative's log) and Manage initiatives (`initiatives.manage`: create and edit initiatives). Both are on Roles & permissions and API key scopes. Everyone keeps what they had: Use initiative logs is given wherever Read tasks was held, Manage initiatives wherever Create tasks was, denies included. Seeing initiatives still follows project access; Trash stays with project managers and the initiative's creator.
- Payroll through the API and MCP, for people only: `POST /api/v1/payroll/rates`, `/adjustments` and `/payouts` (`schedule_pay_rate`, `add_pay_adjustment`, `record_payout`). `compensation.manage` and `payouts.manage` are key scopes that agents never get.
- `POST /api/v1/inbox/threads/{threadId}/move-tasks` (with a dry run) and `move_inbox_thread_tasks`: a thread's tasks follow it to another project.
- `PUT /api/v1/inbox/personal-policy` and `set_owners_read_personal_inboxes`: Owners only.
- `PUT /api/v1/projects/{id}/credentials/{credentialId}/members` and `share_credential`: who a saved login is shared with, people only, values never returned.
- `scope` (`all`, `team` or `agents`) on the v1 notifications list, groups, done and mark-all-read, and their MCP tools.
- `notify` on `POST /api/v1/entity-files`, announcing the file as the app does.

### Changed

- `inbound_email.manage` and `inbound_email.personal` are key scopes. Settings > Email writes need `inbound_email.manage` on the key (given to keys that could already triage); reads still accept `inbound_email.read`. Connected AI tools keep their own inbox.
- AI provider plans, project hourly rates and rejected-suggestion lessons save through audited routes.

### Database

- `supabase/migrations/20261204700000_permission_gaps.sql`

## 2.0.75 (2026-12-03)

### Added

- Chat shows that an agent is working on a request. Telegram and Discord show typing when an agent claims or extends a request; Slack marks the request with an eyes reaction, swapped for a check mark on the reply. A Slack connection needs the `reactions:write` scope for it; without it nothing shows and nothing fails.
- `POST /api/v1/chat/conversations/{id}/typing` and MCP `send_chat_typing`: send the indicator once (at most one per conversation every 3 seconds). The answer says how long it lasts and when to send it again (`repeat_after_seconds`), so an agent's worker repeats it while it works.

### Changed

- Confirm dialogs keep each button label on one line; the buttons stack, the action on top, when a label is too long to sit beside Cancel.

## 2.0.74 (2026-12-03)

### Added

- Retire agent (Owners, on the agent's page in AI Agents): suspends the agent, revokes its API keys, takes it off agent servers and inboxes, withdraws its open questions, stops its runs, releases its claims and closes its timers at the time it last worked. Every record of its work stays. An agent that still directs other agents is refused until they are moved (409 `orchestrates_agents`).
- Retired agents are hidden from AI Agents and pickers, with a Show retired filter. Restore makes one active again, without keys.
- Delete permanently, only for an agent with no history at all (409 `has_history` otherwise).
- `POST /api/v1/agents/{id}/retire`, `POST /api/v1/agents/{id}/restore`, `DELETE /api/v1/agents/{id}`, MCP `retire_agent`, `restore_agent` and `delete_agent`: an Owner's own key or connected AI tool only.

### Database

- `supabase/migrations/20261204600000_retire_agent.sql`

## 2.0.73 (2026-12-03)

### Changed

- A reply draft still waiting in Needs you counts once in the AI Agents badge, not again as an unread agent update.
- In Home project only mode, a task from a hidden project opened from the run feeds shows its parent task and what blocks it.

### Database

- `supabase/migrations/20261204400000_small_fixes.sql`

## 2.0.72 (2026-12-03)

### Changed

- Everything about agents lives in AI Agents. For anyone who has AI Agents, Notifications (the page and the bell) no longer lists Needs you or agent notices (an agent went offline, spent its budget, made a suggestion, sent a note), and the bell counts team notices only.
- AI Agents shows agent notices in a new Agent updates card: on Company AI for people who manage agents, on Your assistant for everyone else. The AI Agents badge counts what agents need from you plus unread agent updates, and the tab holding the card shows its unread count.
- People without AI Agents keep every notice in Notifications. Old links to Notifications > Needs you go on to AI Agents.
- The public API and MCP notifications answer as before.

### Database

- `supabase/migrations/20261204200000_agent_notices.sql`

## 2.0.71 (2026-12-03)

### Added

- Copies at once: each agent has a limit on how many copies of it may work at the same time (Limits on its page, 1 for new agents). A run, a task claim or a timer from one copy past the limit is refused with `copies_limit_reached`. Existing agents start at the most copies they have run at once.
- Each copy keeps its own timer (`instance_id` on time entries), so copies working in parallel are each billed for their own time.
- An agent's Billing tab (Owners and whoever manages billing): whether it bills, its own hourly rate or each project's, and every project or only chosen ones. `GET` and `PUT /api/v1/agents/{id}/billing`, MCP `get_agent_billing` and `set_agent_billing`; people only. Agents with client time in the last 180 days or a pay rate keep billing every project; others start with billing off. The home project is never offered.
- Invoices and client reports show one line per task with its total hours, and a note such as "2 copies worked in parallel" where copies overlapped.

### Changed

- Team lists people only. Everything about an agent (rules, MCP profile, billing multiplier, access) lives on its own page in AI Agents, and an agent's name links there for whoever may open it.

### Database

- `supabase/migrations/20261204100000_agent_parallel_billing.sql`

## 2.0.70 (2026-12-03)

### Changed

- Sign-in methods and the encryption key moved from Settings > Workspace to Settings > Security, next to the other controls for who gets in.
- AI provider plans moved from Settings > Workspace to AI Agents > Company AI > Analytics, the only place that uses them (Owners only).
- Settings > Workspace now holds Features, Projects, Sidebar, Brand and Region.
- Old links to the three sections forward to their new places.

## 2.0.69 (2026-12-03)

### Changed

- **Company knowledge moved to AI Agents > Company AI > Knowledge,** next to the agents that read it. Every member but a guest reads it there; people who do not manage agents see only that view. While the AI agents module is off it stays in Settings > Workspace. Old links to it in Settings move on to the new place.

## 2.0.68 (2026-12-03)

### Changed

- **Settings > Workspace has a Sidebar section** for the name under the logo, the Projects item and active projects. Each switch saves at once with Undo. Brand keeps the name, colors and logos (with Invert the logo), and its Reset no longer touches the sidebar. The page now runs Features, Projects, Sidebar, then Brand.
- **Saving one section never overwrites another:** the app's own `PATCH /api/workspace/brand` changes only the fields it is sent.
- **The projects choices say "home project":** Projects + home project, Projects only, Home project only. The section header names yours once.

## 2.0.67 (2026-12-03)

### Changed

- **The home project never blocks an agent for time tracking.** It is internal and never billed, so `GET /api/v1/agents/me/status` and `GET /api/v1/tasks/next` no longer report `time_tracking_off` for it or tell the agent to ask for tracking to be turned on.

## 2.0.66 (2026-12-03)

### Added

- **<Company> only:** a third choice in Settings > Workspace > Projects. The workspace runs as one project: the home project's tabs move into the sidebar, and other projects are hidden from lists, pickers and navigation, never deleted. Finances, payroll, timesheets and agent analytics still count every project. Switching shows what will be hidden and how to bring it back.
- **API and MCP:** `projects_mode` accepts `home_only`.

## 2.0.65 (2026-12-03)

### Added

- **`POST /api/workspace/leads/:id/convert`:** the app's own path to convert a lead, sharing `/api/v1/leads/:id/convert`'s code and rules (leads.manage, and a lead the member can open).

### Changed

- **Converting a lead in the app works again.** The browser called the convert function directly, which could no longer create the project after the table grant hardening; it now goes through the server. A failed convert keeps the dialog open with the reason.

## 2.0.64 (2026-12-03)

### Added

- **A home project for the company:** every workspace gets one project named after the company (from Brand), renamable, marked Home. It is the shared catch-all: every active person is on it, and every agent that handles a shared inbox. Mail from a shared inbox that names no project lands there; mail in a personal inbox never does. It is internal and never billed, and it cannot be trashed.
- **Settings > Workspace > Projects:** an Owner chooses Projects only, or Projects plus the home project (the default). Hiding it never deletes it; its work comes back when it is shown again. The switch updates open screens at once.
- **Converting a lead** offers to move the lead's open tasks and reminders from the home project into the new project.
- **API and MCP:** `GET`/`PUT /api/v1/workspace/projects-mode` (`get_projects_mode`, `set_projects_mode`, people only), `GET`/`POST /api/v1/leads/:id/home-items` (`list_lead_home_items`, `move_lead_home_items`), and `include_home` on project lists.

### Changed

- **The home project's People list** locks the people its rule adds; people added by hand stay editable.

### Database

- `20261204000000_home_project.sql`

## 2.0.63 (2026-12-03)

### Added

- **A project tab with several views has a menu:** the chevron beside Tasks, Files, Agents and Settings lists their views, so you can open Initiatives or Credentials in one step. On a phone, More lists each tab's views. The shared Tabs take a `views` list for any page.

## 2.0.62 (2026-12-02)

### Added

- **Agent server in AI Agents:** an Owner sets up the computer that runs the workspace's agents in one dialog: tick the agents it runs, make its key (shown once, kept on screen until Done), and see each server key with the agents it runs. Edit agents, Pause and Revoke work from the row. A server key never expires unless an Owner sets a date.
- **`GET` and `PUT /api/workspace/api-keys/:id/agents`:** the app's own path to the existing host key binding, with the same rules as `/api/v1/api-keys/:id/agents` (Owner only, a live key carrying only `agents.host`, active agents).

### Changed

- **Settings > Developers** shows what each agent server key runs, with Edit agents in its menu.

## 2.0.61 (2026-12-02)

### Added

- **Apply automatically, per inbox** (`auto_apply` on `PUT /api/v1/inbox/inboxes/:id` and `PUT /api/v1/me/inboxes/:id`, MCP `update_email_inbox` and `update_my_inbox`; default off). Off, every agent plan item is a suggestion a person adds or skips. On, the agent applies what the rules allow and each applied item keeps Undo. A personal inbox's person sets it on their own inbox, and people who manage inboxes set it on shared ones; an agent changing it gets `403 people_only`.
- **Replaced and Latest on an agent card:** after Send back, the same card shows the new reply, and Replaced shows the earlier one read-only. The thread read gains `plan.summary` and `plan.earlier`.

### Changed

- **The agent suggests first, for email and meetings alike.** Money, account and security matters, strangers, prospects, unverified senders and suspicious mail always wait for a person, whatever the setting. The inbox person's own instruction to the agent applies at once, within what that person could do themselves; only the workspace Owner skips the scope checks.
- **An item is either applied or suggested.** The in-between "unsure" state is gone from the card; older unsure items show as applied, with Undo. Rule reasons that only say "this is a suggestion" are hidden.
- **Suggestions wait 30 days** (was 14), and an expired one stays on the card, folded, instead of disappearing. The bell reads "N suggestions to add", still one per email.
- **An email sent back to the agent is planned again.** A repeated `idempotency_key` or `Idempotency-Key` no longer answers with the plan or triage made before the send back, answer or Move to Inbox.

### Database

- `20261202100000_suggestions_first.sql`

## 2.0.60 (2026-12-02)

### Added

- **`group` on an install's project tab** (`projectTabs` in `src/custom/index.ts`): `'files'`, `'agents'` or `'settings'` shows the tab as a view inside that core tab instead of its own tab. Left out, it stays a tab after the core ones.

### Changed

- **A project has 8 tabs, ordered by use:** Overview, Tasks, Communication, Time, Files, Agents, Billing and Settings. Initiatives is a view of Tasks; Brief and Credentials are views of Files; the Client portal is a view of Settings. `?tab=` names the view, so every earlier link (`?tab=initiatives`, `brief`, `credentials`, `portal`) opens the same place, and `?tab=invoices` and `?tab=communications` now open Billing and Communication.
- **A project's settings are its Settings tab** instead of a side panel. Edit project opens it. Save sends only the fields you changed, and leaving with unsaved edits asks first. The Projects list and a contact's page keep the quick-edit panel.
- **Confirmation dialogs render above the page,** so one opened from a hidden view still shows.

## 2.0.59 (2026-12-02)

### Added

- **`max_chars` on an agent's read of one email** (`GET /api/v1/inbox/messages/:id`, MCP `get_email`; default 60000, 8000 to 200000): the whole answer stays under it, with `payload_truncated`, `truncation_note`, `thread.message_count`, `thread.trimmed_messages` and `thread.trimmed_message_ids`. Read a trimmed message in full by its id. A trimmed read is never a question for a person.
- **`addressing` on that read:** where the inbox's own person stands on the email (`owner_position`: to, cc or absent; `was_in_to_earlier`; `to_names`), matched by address with any +tag ignored. Null when the inbox has no person.

### Changed

- **An agent's read of one email puts the new words first.** Earlier messages in `thread.messages` carry their own words (`new_text`) with from, to, cc and sent_at; their `text` and `html_text` are null (`text_omitted: true`). `html_text` is null when `text` has words (`html_text_omitted: true`). The keys stay. A reader that needs an earlier message's whole text reads it by its id. Long threads no longer cut off the newest email.
- **A task an agent linked to an email reads as the agent's,** also when it was linked through the API.
- **Mail to a +tag of one of your addresses (`name+demo@`) is direct or cc, not a blind copy,** and inbox aliases count as yours.
- **Triage rules:** a reminder with no date applies as unsure at most; on a blind copy a reply owed and a question still reach a person as suggestions; meeting notes that arrive by email suggest, after the trust checks (only a meeting package applies its links, filing and context on its own), and an Owner's own instruction still applies.
- **Less duplicate work:** a new task that repeats an open one (in its project, the same plan or the same conversation) is suggested instead of made, and the same comment is not left twice on a task within a day.
- **Less noise:** a newsletter is recognised by its unsubscribe footer (never a known person's mail, a teammate's or a reply), and the same alert again (same sender, subject and words, times and numbers aside) replaces the open one or, once one was triaged that day, is filtered. Money, account risk, security, codes and receipts always reach a person.

### Database

- `20261202000000_inbox_triage_fixes.sql`

## 2.0.58 (2026-12-02)

### Added

- **A shared bar chart** (`BarChart`): stacked series, series toggles, drill from a range to a day to its hours, a tooltip the caller draws, loading and empty states, sideways scroll on phones. It is on the design page.
- **`StepNumber`**, the one numbered step circle.
- The shared table can pin a totals row (`footer` on a column) and sit inside another card (`bare`).

### Changed

- **The inbox agent card holds everything the agent does on an email.** Beside its name it says what it is doing right now (reading the email, planning again, acting on your answer, writing a draft). Its question is answered in place and stays there with your answer, and the reply draft is a section of the same card. The separate waiting line, the answered strip at the end of the thread, the toolbar spinner and the second question box are gone. An answer shows the moment you send it. Show more appears only when a summary is cut off. A plan with only suggestions no longer shows an empty question, and the Agent label uses the agent icon.
- **One table of plan item kinds** (`src/lib/communications/plan-item-kinds.ts`) says how each kind groups on the card, whether it can be undone and restored, and its row's words; the server's restore check reads it too. Leads have their own section on the card.
- **My Tasks is the same personal list for everyone, Owners included:** Needs you, In progress, Assigned to you and Reminders. Agent work still being built is not on it; it lands in Needs you once it waits on you.
- **Settings > Developers lists every API key you may see, grouped as Mine, People and Agents.** People and Agents show only those with keys, each opening their own keys. Every member but a guest makes their own keys there; AI > Your assistant keeps your keys beside Connect AI, and agent keys are on each agent's Access tab too.
- **The sidebar's AI entry is AI Agents**, with the agent icon.
- **Finances** uses the shared table and bar chart, with the same numbers; My earnings scrolls sideways on phones.
- **Screens follow the design rules everywhere:** the client portal's type, chips, step numbers, filters, card padding and tooltips (a link in an email shows its real address in the app's tooltip). The design check's backlog is zero. On phones a settings section's buttons sit under its title.

## 2.0.57 (2026-11-27)

### Changed

- **The sidebar lists every entry again.** Leads, Contacts, Team and Finances are back in the list in their usual places; the More group is gone.
- **One width per page.** A page's header, tabs and content share one width, and wide screens lay settings and forms out in columns instead of one narrow strip (DESIGN.md Rule 9). Settings, a task page, My Tasks and Trash use the full width.
- **An agent's page:** Access is two columns (who it works for, who can use it, who manages it and what it may do; its keys and how its host connects), with what it reads below. Empty notes show one empty state with Add instead of six blank sections, on agents, company knowledge and project briefs too.
- **Dashboard:** Add task and New project sit in the header, the chart says what it counts, recent and due tasks sit side by side, and a task opens in the side panel.
- **My Tasks** puts Reminders in a rail beside the queue. A person's profile fills the page, with their work and projects side by side.
- **Settings:** related cards sit side by side (time zone and appearance, the security cards, Trash and Demo mode), notification settings flow in two columns, the audit log and Trash end with Show more, Invoice details save through the save bar, and email settings use the standard headers and empty states.
- **Finances, Time, Contacts and Leads** use the standard card headers, plain ink for money, Pill statuses and standard empty states; Leads says when a search matches nothing.
- **Every input shows its hint under the field**, as selects do, so fields in a row line up. Long tables such as Team end with Show more.

## 2.0.56 (2026-11-27)

### Added
- **Answer from chat.** A question or approval that reaches your Telegram or Slack has buttons (Approve and Reject, or its choices). One press answers it as you, checked as in the app, and the message changes to what happened, or to who got there first. An approval's message says what is approved (its summary and every detail row) above the buttons; when that is too long for one message it comes with a link to approve in the app. In Telegram each choice is its own button row. Slack buttons are a per-connection switch, "Answer buttons in Slack", turned on after pasting the Interactivity Request URL (`answer_buttons` on `PATCH /api/v1/chat/connections/{id}` and MCP `update_chat_connection`); Telegram works on its own. Someone suspended cannot answer from chat.
- `npm run test:e2e` scenario 8: the screens in a real browser (the system Chrome through `playwright-core`): sign in, answer in Needs you, hire step by step, Access, Trash and Undo. Set `CHROME_PATH` to choose a browser; without one it is skipped.

### Changed
- **Dialogs are shorter everywhere:** a two to four word title, no intro text, rarely needed fields under Advanced, and one button that names the action beside Cancel.
- Cards side by side are the same height; a long list scrolls inside its card and any total stays at the bottom.
- One icon means one thing: Sparkles is only for AI, agents show a robot, What's new shows a gift, and every row menu uses the same horizontal dots.
- No uppercase labels above headings and no colored left-edge stripes; status chips use the shared pill; one type scale and one card padding across the app.
- An unticked checkbox is easier to see in light mode.
- Moving a lead, contact, interaction, proposal, lead field, template or file to Trash happens at once, with Undo.
- The admin alert for a stopped assistant says plainly that the service that runs it is down.
- My Tasks question rows lead with the asker's face, like every other Needs you row.
- A lead field offers Undo only once it really went to Trash. Reviewing an agent session shows its timeline and activity open.
- Dev dependency `playwright-core` (no browser download).

### Database
- `20261127004100_chat_answers.sql`: single-use chat answer tokens, and `decided_via` `chat`.

### Breaking
- `decided_via` can be `chat` on questions and approvals (reads and `question.*` webhooks): treat it as the person's own decision. Keep choices short and at most five so they show as buttons.
- Slack: paste the Interactivity Request URL into your Slack app, then turn on "Answer buttons in Slack" on the connection; until then the message comes with its link, as before.

## 2.0.55 (2026-11-27)

### Added
- **Notifications by email and chat.** In Settings > Notifications each person chooses what reaches them by email or in their own chat (a message from the workspace bot with a link back). Needs you (questions, approvals, stuck agents) is on for both by default once a channel is on. Everything always shows in the app.
- `GET`/`PATCH /api/v1/me/notification-preferences` and MCP `get/update_notification_preferences` gain `chat_enabled`, `chat`, `chat_available` and `needs_you` (409 `chat_not_linked` like `email_not_set_up`).
- **Groups go to Trash and come back.** Moving a group to Trash acts at once with Undo; it is listed in Settings > Trash and restores exactly as it was (`POST /api/v1/trash/groups/{id}/restore`, `restore_from_trash`; MCP `trash_group`). While in Trash it grants nothing.
- Until AI is set up, the sidebar invites an Owner to set it up, and invites anyone whose assistant has no chat account linked to connect one. It can be hidden.

### Changed
- **The sidebar shows six everyday entries** (Dashboard, My Tasks, Inbox, Projects, AI, Notifications); Leads, Contacts, Team and Finances are under More, which opens by itself on their pages. An install's own entry placed after one of those sits under More too.
- Page tabs that do not fit on a phone or narrow window go under More, and the open tab always stays in view.
- **Trash acts at once, with Undo:** projects (from the list, the project page and a contact's page), tasks in bulk, a subtask, a comment, an initiative log entry, a time entry, an invoice, a credential, a retainer and a portal update.
- The Tasks toolbar on a phone keeps its words (search, Filter, Add task, then Board, List, Calendar, Template). The initiative page uses tabs for Tasks, Log and Brief, and filters its log with one Show button. Projects keeps one header row on a phone.
- Team has People and Groups tabs; a group's page is laid out in cards.
- The Inbox says "We could not confirm this sender" in plain words, with the technical result under Details. Sender rules say "Always read" instead of "Always triage".
- A paused or on-hold assistant explains itself in one simple line on its page and in chat.
- The Audit log filters through one Filter button beside Export. AI > Setup's Keys card says it opens everyone's keys.
- Dialogs fit a phone's visible screen, so tall ones such as the Discord setup no longer lose their header.
- Notification emails, including comment and file notices, go out from one delivery point with retries, and only while email sending is set up.
- `GET /api/v1/notifications` with `view=updates`, `unread` or `done` lists exactly what the app lists (snoozed notices and a blocked comment's notice are left out), and its total matches.
- A broken assistant reads "Not working", and Needs you looks the same everywhere, My Tasks included.
- A kind of update switched off in the app is off by email and chat too; Settings > Notifications shows it that way.
- Agents named on a new task are checked in the order named.

### Database
- `20261127003500_notifications_delivery.sql`: chat choices per person, the delivery queue with its trigger and pg_cron job (`pm-notification-deliveries`), and the Updates list function.
- `20261127003700_cleanup_projects.sql`: groups in Trash (listed, restorable, granting nothing meanwhile).

### Breaking
- Email and chat deliveries go out when pg_cron and the scheduler secret in Vault are set up, as for schedules; otherwise only the app's own notices are sent at once.
- `GET /api/v1/notifications` paged by `view` returns fewer rows (no snoozed notices, no blocked comment's notice) and a matching total.
- Restoring a group is refused (409) while another live group uses its short name or outside id.

## 2.0.54 (2026-11-27)

### Added
- **Snooze anything in Needs you** (later today, tomorrow, next week) from a row's menu, with Undo. It comes back on its own.
- **Updates grouped by what they are about** ("Website wireframes: 3 updates"). Open a group to read it all, Done to finish it, or show each update in place. One Filter button: from agents, or chosen projects.
- `GET /api/v1/notifications/groups` takes `from=agents` and `project_id` and returns `total`; `GET /api/v1/notifications?group_key=` lists one group; `mark-all-read` and `done` take `group_key`. MCP `list_notification_groups`, `list_notifications`, `mark_all_notifications_read` and `mark_notifications_done` take the same.
- **Task comments can notify the task's people:** `notify: true` on `POST /api/v1/tasks/:id/comments` and MCP `add_task_comment` tells its assignees and creator in the bell (the answer adds `notified`). It needs `notifications.send` and counts against `send_rate_per_minute`.
- The person (or group) an expired question was asked of is told once.
- An agent's page says "3 working now" when it runs several workers. Thread detail gains `reply_drafter`.
- **Brand logos come as Horizontal and Square, each for the light and dark theme**, with previews at real size, a guard against the wrong shape and a hint when a logo may not show on its theme. With no square logo, the tab icon is a square crop of the horizontal logo.
- On phones, Settings opens as a list of its pages.

### Changed
- **Agent pages:** the shared header and a phone menu; Pause keeps its place while the page loads and leaves "Paused X. Undo". Five tabs: Activity is on Overview, Agent notes on Rules, Connect on Access (old links land there). Rules saves through one save bar. Status words never show a clock under a minute.
- **Runs:** one Filter button, plain columns (Worked on, Started, Took), a run opens in the side panel, days count in your profile time zone, and the list ends with "Show 24 more of 76".
- **Analytics:** one Overview card with its filters in the header and one brand line chart picked from the stat strip. Its counts match Runs, and it never opens on an empty $0 chart.
- A reply draft for a personal inbox with no agent of its own goes to its person's assistant.
- The stopped-responding notice reads "X stopped responding. Its last check-in was N ago."; it moves to done when the agent is back.
- An agent's blocked comment counts once in the bell: its comment notice stays out of Updates until someone answers. How long something has waited reads the same on every Needs you row.
- **Your own API keys moved to AI > Your assistant**, beside Connect AI. Settings > Developers is for Owners, people who manage every key, and webhook managers; old links land on your keys.
- Every Settings page shows its own name. Account saves from a save bar, shows time zones as a city and offset ("Phoenix, UTC-7") with search, and picks the theme with System, Light or Dark. Security and Key lifetimes save from a save bar, and Security says what it keeps in plain words. Updates puts commands, file names and check output behind a Details fold.
- Confirm dialogs lost the ignored `doubleConfirm` prop.

### Database
- `20261127002900_agents_followups.sql`: `pm.agent_send_gate` (the send rate for comment notices) and a plainer `pm.run_watchdog` that also tells whoever an expired question was asked of.
- `20261127003100_settings_cleanup.sql`: `workspace_brand.logo_square_dark_path` (the square logo for the dark theme).
- `20261127003300_notifications_groups.sql` (functions only): grouped and filtered Updates, a group's rows, and a blocked comment's notice treated as part of the Needs you item.

### Breaking
- Personal assistants now get reply draft requests for their person's personal inbox in `GET /api/v1/inbox/reply-drafts` (they got none before).
- `/api/workspace/brand/logo` accepts a fourth `kind=square_dark`; the v1 logo routes take it too.

## 2.0.53 (2026-11-27)

### Added
- **Notifications center.** Notifications has Needs you, Updates and Done. Every question, approval, stuck agent, review and suggestion waiting on you is answered in place, saying how long it has waited ("Waiting on you 6 h"). Updates open in place and can be marked done, with Undo.
- **The bell.** Notifications in the sidebar opens the top of Needs you with its buttons and the latest Updates (a sheet on phones), with See all. Its badge is one number: what needs you plus unread Updates.
- **Blocked comments.** An agent's comment with `blocked: true` (REST `POST /api/v1/tasks/:id/comments`, MCP `add_task_comment`), or starting "[BLOCKED]", waits in Needs you for the task's assignees and creator and the agent's managers. Reply answers it in place. It leaves when a person replies, the agent comments again, or the task moves.
- `GET /api/v1/notifications` takes `view=unread` and keyset paging (`before` = `meta.next_cursor`); MCP `list_notifications` takes the same.
- **Email setup over the API and MCP:** shared inboxes, your addresses and domains, the relay domain, the MX check, your own inbox (`/api/v1/me/inboxes`), and a project's own addresses, sender domains and sender addresses, with the app's permissions.
- Your notification choices over the API and MCP (`/api/v1/me/notification-preferences`).
- Uploads over the API: the brand's logos, an agent's picture, a person's picture and a contact's photo; `remove_brand_logo` over MCP.
- Over the API and MCP: what revoking a key takes with it, what a group controls, a member's profile, AI provider plans, and the IPs left out of portal analytics.
- Resend invite over the API and MCP (the link only goes to the person's inbox). An Owner changes someone's sign-in email; you change your own over REST with your current password.
- `give_beyond_role` on making and editing an agent's key: an Owner gives a company agent a power its role lacks, as its Access tab does, logged.
- **Guessing API keys is limited per address.** After 300 different keys that match nothing within 5 minutes from one address, its requests get `429 too_many_bad_keys` until the window ends (`Retry-After` says how long). The same wrong key sent again counts once, so an agent retrying a revoked key never locks out other agents on its server. On Vercel the address is Vercel's own; elsewhere it is `x-real-ip` from your proxy.
- **The Discord relay (1.1.0) checks in every 5 minutes.** A relay quiet for 15 minutes reads Not receiving. Chat connections answer `relay_seen_at`.

### Changed
- An approval with a long list of details shows every row before Approve works. A second tap on Approve or a choice never decides twice.
- Needs you counts blocked comments as stuck work everywhere (AI home, bell, page, My Tasks), from the database rather than the tasks the browser holds.
- Pages send a Content-Security-Policy with a per-request script nonce and `'strict-dynamic'`. The client portal is unchanged.
- Settings > Developers creates webhook endpoints on the server, so their secret is stored encrypted.
- `npm run test:e2e` retries a request while the local dev server is still compiling.

### Database
- `20261127002600_chat_relay_heartbeat.sql`: when a Discord relay last checked in (`chat_connections.relay_seen_at`).
- `20261127002700_notifications_center.sql`: blocked comments with the task status they were raised at, who they wait on, and the count of each Updates view.

### Breaking
- **An agent replacing its own key keeps the old key 1 hour at most** (default 1 hour, was 24; longer asks are cut to 1). Switch to the new key within the hour. Owners rotating an agent's key keep their choice.
- **Without `APP_ENCRYPTION_KEY`, new webhook endpoints and new signing secrets are refused** (`409 encryption_key_missing`). Add the key to make or rotate webhooks; existing ones keep working.
- A key that is not an agent's sending `blocked: true` on a comment gets `422 blocked_agents_only`. Agents see no other change: "[BLOCKED]" keeps working.
- An uploaded HTML file previewed in the app runs its `<script>` tags but not inline event handlers (`onclick=`).
- **Custom scripts need the page's nonce.** An install's own inline or third-party `<script>` (in `src/custom` or `next.config`) that carries no nonce no longer runs. Load scripts with `next/script` (Next adds the nonce) or read it from the `x-nonce` request header.
- Relay operators: update the Discord relay to 1.1.0 to get stop detection. Older relays are not flagged.

## 2.0.52 (2026-11-27)

### Changed
- **Agent limits are enforced, not advisory.** An agent over its budget, or holding a run past `max_run_spend_cents`, is refused every write a paused agent is (402 `budget_exceeded`, `run_spend_exceeded`); a run's cost and tokens only go up (409 `spend_decrease`), and usage under a run counts even when the run reports less. New per-agent limits `write_rate_per_minute` and `send_rate_per_minute` count across all its keys, and MCP handshakes count against the key's rate.
- **Safe defaults at hire.** A new company agent starts with 30 writes and 10 messages a minute and keys that end after 90 days, with no spend budget until an Owner sets one, pre-filled on the hire Access step and clearable (numbers in `src/lib/agent-defaults.ts`). Existing agents and keys keep what they had. A key list says when a key ends within two weeks.
- **Who an agent may ask.** An agent's approval (and a question whose answer acts) goes only to its managers, escalation target, people on the project who are not guests, its orchestrator chain or an Owner (422 `approver_not_allowed` with who it may ask). No agent asks a guest anything.
- **Act-for needs proof.** A pass for a chat account needs a message from it to that agent in the last 30 minutes (403 `act_for_no_recent_message`); a DM to someone who did not just write needs `chat.notify`, acting for them or not.
- **AI setup is boxed in.** A key a setup session makes carries at most its template's powers; money, people, settings, act-for, keys, webhooks and credentials wait for the Owner's Allow on the setup screen, as does a webhook to a new address. The setup screen lists every key the session made, with Revoke. A setup session may now set an agent's powers (`set_agent_powers`), within the same limits.
- A key with `api_keys.manage_all` that is not an Owner's never pauses, revokes, edits or strips an Owner's key or an Owner's agent's key (403 `owner_key_protected`).
- docs/operating/security-model.md: what the app guarantees, what to set up once, and the known limits.

### Database
- `20261127002500_agent_limits_security.sql`: write and send rates per agent, the write gate, spend that only goes up, run spend counted with its usage, AI setup keys and the requests that wait on the Owner.

### Breaking
- **Harnesses that act for chat users mint the pass right after the message arrives** (within 30 minutes), and DMs to people who did not just write need `chat.notify`. An agent asking a reviewer agent to approve must have it as its orchestrator, or ask a person.
- **An agent over its budget is held on every write, not only `start_run`**: 402 `budget_exceeded` (and `run_spend_exceeded` for an unfinished run past `max_run_spend_cents`) on anything a paused agent is refused. Heartbeats, telemetry, finishing a run and releasing claims still work. Only agents that already have a budget are affected.
- **Run cost and tokens only go up**: sending a lower `cost_usd`, `tokens_in` or `tokens_out` on `update_run` or a retried start is 409 `spend_decrease`. Send running totals.
- **New agent keys end after 90 days when no lifetime is sent**, including `create_api_key` for an existing agent and the successor of a never-ending agent key on rotate. A harness that mints keys without `expires_in_days` must renew them (the key list warns two weeks ahead).
- **Agents made over the API start with 30 writes and 10 messages a minute** (429 `write_rate_limited`, `send_rate_limited`), and MCP `initialize` and `tools/list` now count against the key's rate.
- **Approvals and questions whose answer acts go only to people the agent may ask** (422 `approver_not_allowed`), and a question to a guest is 422 `asked_guest`.
- A key with `api_keys.manage_all` that is not an Owner's gets 403 `owner_key_protected` on an Owner's key or an Owner's agent's key.
- **In an AI setup session**, keys come back without sensitive powers (`needs_owner_confirm` says which), a power outside the template is 403 `ai_setup_scope_outside_template`, a key with nothing left to grant is 422 `ai_setup_nothing_granted`, a webhook to a new address is made switched off, and `set_agent_powers` refuses sensitive powers (403 `ai_setup_needs_owner`).

## 2.0.51 (2026-11-27)

### Added
- **One AI area.** The sidebar's Assistant and Agents become one "AI" entry with three tabs: Your assistant (your own assistant, Connect AI and Chat accounts, moved out of Settings > Account), Company AI (the agents as an org chart with who each works for and who can use it, plus Runs and Analytics) and Setup (Owners: assistants, the agent service, chat apps, keys). With assistants off, nobody sees assistant screens; Owners get one card to turn them on. Old addresses (`/agent`, `/agent/<id>`, `/agent/new`, `/assistant`, `/settings/assistants`) redirect.
- **Needs you hub.** Every question, approval, blocked run, review and suggestion from an agent lands in one list, answered in one tap, with who asked, how long it has waited and what it unblocks. An agent comment starting with "[BLOCKED]" shows there too until agents send a blocked run.
- **An agent's Access tab.** Who it works for, who can use it, Ask first, Only through its orchestrator, Asks people directly, and what it may do as one list: its powers and its keys' scopes are one set, edited in the permission grid and saved to every live key (`GET`/`PUT /api/v1/agents/:id/powers`, MCP `get_agent_powers`, `set_agent_powers`). Keys live here: edit, pause, one-click Replace key (the old key works one more hour), revoke with one confirm.
- **Revoke unused keys** in Settings > Developers (keys never used or unused for 90 days, previewed first, with the keys each revoke would also take down; a key tree still in use or holding your own key is kept), with Active, Paused and Revoked tabs. `POST /api/v1/api-keys/revoke-unused`, MCP `revoke_unused_keys`.
- **Hiring starts with "Personal assistant or company agent?"** A new Orchestrator template (receives work, routes it to its team, settles their blockers, brings people one short question), a nudge to add one when hiring a second company agent, and docs/agents/structure-your-team.md. `POST /api/v1/assistants/for-person` (MCP `hire_personal_assistant`) gives one person their assistant.
- **Worker pools.** Several workers can run one agent: `instance_id` on runs, heartbeats and usage, with live workers on the agent (`live_instances`). Chat messages and conversations can be claimed like tasks (`/api/v1/chat/messages/:id/claim|extend|release`, `/api/v1/chat/conversations/:id/claim|extend|release`, MCP `claim_chat_message` and the others); follow-ups in a held conversation go to its holder. `GET /api/v1/chat/conversations/:id` (MCP `get_chat_conversation`). `resume_notes` on runs. A host key (`agents.host`, an Owner's key bound to some agents) reads their events at `GET /api/v1/events?agents=` and holds leases in their names, nothing else.
- **Answers that do the thing.** A question or approval can carry a whitelisted action (first: turning a project's time tracking on or off) that the app performs with the answerer's own permissions when they choose it. Every place a person answers shows one sentence the app writes from the action itself (never the agent's words), and says so when they cannot do it. Reads gain `proposed_actions[].sentence`, `you_may_perform` and `you_cannot`.
- **Blocked runs.** `PATCH /api/v1/agents/runs/:id` with status `blocked` and a reason tells the agent's managers and shows in Needs you until the run moves.
- `max_run_spend_cents` in agent limits stops a run that costs more. `next_task` and `get_my_status` say up front when work cannot start (`skip_reason: time_tracking_off`).
- **Everything in the app over the API and MCP.** About 75 new `/api/v1` routes and 200 MCP tools: Trash list and restore, project edit and archive, goals, brief entries, portal settings (never the link or PIN), pausing every agent, workspace settings, assistants, chat connections (never a token), notifications (done, snooze, groups), webhook delivery history, requeue and secret rotation, inbox rules and filing, a person's inbox decisions (people and their connected AI tools only, never agents), contacts and leads, identities, template runs, billing. Money and team writes need scopes agents never hold by default; `settings.manage` is new and never for agents.
- `POST /api/v1/context/clear` and `/restore` (MCP `clear_agent_notes`, `restore_context`): clear what an agent wrote in its own notes, with Undo.
- docs/operating/backups-and-recovery.md: what Trash covers, point-in-time recovery, copying Storage files, the encryption key, testing a restore.
- `npm run test:e2e`: real flows over HTTP on the local Docker stack (scripts/e2e/README.md).

### Changed
- **Specialists ask their orchestrator first.** A question from an agent that has an orchestrator, sent to a person, goes to its orchestrator unless "Asks people directly" is on (`ask_people_directly`); `requested_to` says who it was meant for. Approvals and questions that carry an action are not rerouted.
- **Security**: a portal PIN check is one locked step per portal with limits per visitor, per portal and per day, and an unreadable visitor address still counts. A link the chat bot sends to someone it does not know carries a short code to type on the confirm page. Changing your own email or password needs your current password (a fresh sign-in for Google-only accounts), signs out other sessions and tells the old address. Signed-in writes from another site are refused. An agent cannot pin notes into its own context or a person's memory. Portal visitors cannot upload web pages, scripts or SVG files; uploads are capped at 50 MB and 50 a day per portal. Every response carries HSTS (one year, this host only), nosniff, Referrer-Policy and frame-ancestors. Database errors answer in plain words. SMTP tests only try mail ports on public hosts. Revealing a saved credential in the app is audited. A key made by hiring an agent over the API goes down with the key that made it.
- A confirm dialog asks once (no second "Are you absolutely sure?").
- An agent restoring its own archived notes gets pinned ones back unpinned. A password reset link used too late says it timed out. `GET /api/v1/trash` answers in a few queries per page.
- The agent page's Rules and powers tab is called Rules.

### Database
- `20261127002000_agent_runtime.sql`: worker instances, chat conversations and claims, resume notes, host keys, run spend limit, blocked runs, actions on questions, orchestrator-first questions.
- `20261127002400_security_fixes.sql`: the portal PIN limiter and chat link confirm codes.

### Breaking
- **Agents under an orchestrator now send questions to it first.** If an orchestrator's harness does not answer its team's questions, turn on "Asks people directly" on the specialist's Access tab (or `PUT /api/v1/agents/:id/access` with `ask_people_directly: true`).
- **Signed-in writes need a same-site Origin.** A script that calls `/api/workspace/*` or other session routes with a browser cookie from another site is refused; use an API key and `/api/v1` instead.
- **An agent answering an acting question for its person must show them the action first.** When an agent answers for the person it works for with the choice that performs an action, it must have sent that person the action's sentence in chat since the question was asked, or the answer is refused with 409 `action_not_shown` (which carries the sentence to send).
- **Agents cannot pin their own notes.** An agent saving `pinned: true` into its own notes or its person's memory gets 403 `agent_cannot_pin`, and editing a pinned note there gets 403 `pinned_note_kept`. Save without `pinned` (a person pins what every run needs) and add a new note instead of editing a pinned one.
- **Revoking a key takes down the agent keys it made by hiring over the API.** Keys made that way before this release are not linked and stay.
- **Old AI addresses redirect.** `/agent`, `/agent/<id>`, `/agent/new`, `/assistant` and `/settings/assistants` redirect to `/ai`. Custom links keep working; update them when convenient.
- Apply this release's migrations with or before the deploy. Until they run, chat claims, host keys and blocked runs do not work, and a portal with a PIN stays locked.

## 2.0.50 (2026-11-27)

### Added
- **Orchestrators and who can use an agent.** An agent can work under an orchestrator (any depth up to 4, no loops), and the org tree reads at `GET /api/v1/agents/tree` (MCP `get_agent_tree`). Each company agent has "who can use it": everyone, roles, groups or people, with exceptions, limited further by every orchestrator above it. The app checks it everywhere work reaches an agent: assigning, chat, mentions, hand-offs, child runs, approving suggestions and repeats. An agent under an orchestrator takes work only from it, hands work only to its own team, and stops picking up unassigned work by itself. "Ask first" turns a request into one approval for the agent's managers. `GET`/`PUT /api/v1/agents/:id/access` (MCP `get_agent_access`, `set_agent_access`). See docs/agents/identity-and-access.md, "Orchestrators and who can use an agent".
- **Near-instant events without a public address.** `GET /api/v1/events` is a cursor feed (chat messages, answered questions, run updates, optional agent events) that waits up to 25 seconds for something new; `wait` also works on `GET /api/v1/chat/messages`. MCP `get_events`. Cost, limits and failure handling are in docs/agents/events-and-webhooks.md. New docs/agents/what-belongs-where.md: what the core owns and what a harness or install owns.
- API key Pause and Resume in Settings > Developers and on an agent's Connect tab, with Undo.
- Notifications show who sent them.
- One logo set for the services the app connects to, with a state badge (connected, waiting, problem), and a provider picker where you used to type a provider.
- Template warnings when key dates are out of order or a task is due before one it waits on; validate answers `warnings`.
- `download_url` (a short signed link) on file reads over the API: entity files, invoices, portal updates and their attachments.

### Changed
- **Security**: files in project, lead, contact, invoice and portal storage are private and open through short signed links; who may read, change or delete a file follows the record it belongs to. Comments cannot be moved to another task or given another author. Time entry links follow the time entry. Lead notes are shown as safe text. The sign-in check now runs on every page (signed-out visits go to the sign-in page) and the API answers cross-origin requests. Notifications are limited to records sender and recipients can both open, links to that record's pages; a link that is not an in-app path is dropped and the notice still goes out. Guests no longer send notifications directly; their comments and uploads still notify the team. Request bodies over 1 MB (5 MB with inline files, 6 MB for MCP) answer 413. A task the caller cannot see answers the same 404 as one that does not exist. Webhook endpoints only receive events their creator can read. Avatar links must be https or the app's own.
- **API**: a page past the end answers an empty page (was 500), and every list keeps a stable order across pages. Dates accept YYYY-MM-DD or any ISO 8601 date-time, stored as the date written, and refuse days that do not exist; years 1900 to 2200. Text has sensible limits (title 500, name 200, description 100,000, comment 50,000, 50 tags) and refuses invisible control characters; bodies nested deeper than 64 levels answer 422. Every 429 carries Retry-After. The person or agent asked can answer a question with `questions.ask` or `approvals.decide`.
- **Agents and schedules**: with the AI agents module off, agent keys get `403 MODULE_OFF` and agent-run schedules wait. Resuming a schedule on a skipped day runs it that day. A schedule that pauses itself tells its people. Questions to someone who is suspended expire and the asker is told. A power given to an agent with a key is taken back when it leaves the agent's last key. Reorder and assignee changes are safe under concurrent use. Run history keeps whole chains together until all of it is past retention.
- **Screens**: a name can no longer be saved empty. Guests see only the questions and approvals that involve them. Analytics counts only finished runs in success rates. The audit log reads in plain words. One time zone rule: your profile's zone, from your browser until you choose one. The agent page no longer shifts while it loads. Hiring cannot create the same agent twice. Moving to Trash acts at once with Undo.

### Database
- `20261127001000_agent_hierarchy_access.sql`: orchestrators, who can use an agent, ask first.
- `20261127001100_event_feed.sql`: the event feed and its 7-day pruning job `pm-event-feed-prune`.
- `20261127001200_security_hardening.sql`: storage access rules and private file buckets, comment and time link rules, server-set fields.
- `20261127001300_api_hardening.sql`: an expired claim cannot be extended.
- `20261127001400_lifecycle_fixes.sql`: schedules, suspended members' questions, key-given powers, safe reorder, run retention.
- `20261127001500_ui_fixes.sql`: guest question visibility, hire requests, finished-run counts, the time zone flag.

### Breaking
- **Apply this release's migrations with or before the deploy.** New code before the migrations: reordering tasks, `GET /api/v1/events` and setting an agent's access answer 503 until they run. Migrations before new code: stored file links stop opening in the previous release's screens (client portal included) until the new code is live.
- **A webhook endpoint follows its maker's reach.** It stops receiving a project's events when the person or agent who made it cannot read that project (or is suspended). Check endpoints made by people who have since lost access.
- **Signed-out visits now redirect to the sign-in page** (the request filter never ran before). An install that relied on a page being open without signing in must list it in `src/custom/middleware.ts`.
- **Stored public file addresses no longer open.** API readers use `download_url`.
- **With the AI agents module off, agent keys are refused** (`403 MODULE_OFF`).

## 2.0.49 (2026-11-27)

### Added
- **Edit an agent's key in place**: "Edit name and access" on agent keys in Settings > Developers and Edit on each key in the agent's Connect tab. An Owner can add a power the agent's role lacks (such as Act for a person) right there; it is granted to the agent and put on the key in one step, with no new key to copy.
- **A private release repository works too.** Optional `PM_UPSTREAM_TOKEN` (a read-only token for the release repository) lets Core checks, the Core update workflow, `npm run upgrade` and Settings > Updates read releases when the repository is private. With a public repository and no token, nothing changes. `npm run upgrade -- --fetch-only` fetches release tags and prints the newest, merging nothing (it adds the `upstream` remote if it is missing).
- **One design system, written down and checked.** `DESIGN.md` has binding Rules for every screen. New shared pieces: `Pill`, `PanelHeader`, `Card`, `EmptyState`, `UndoLine`, `SaveBar`, `IconButton`, `ShowMore`, `Tabs`, `FilterButton`, `LineChart`, `PermissionGrid`, and one time format family (`src/lib/time-format.ts`). `/design` shows every pattern with the real components, in light and dark. `npm run check:design` fails on banned markup above a baseline that only goes down; it checks custom code in `src/custom` too.
- A toast can carry one action, such as Undo.
- `AGENTS.md` release rule: everything a person can do in the app ships with its REST route and MCP tool, or a stated reason it must stay with a person.

### Changed
- Roles & permissions refuses to give an agent a permission on the app channel (`422 agent_api_only`): agents only use the API, so the grant would do nothing. Removing an old one still works.
- The Core update workflow scopes each GitHub token to its own repository URL.
- Status labels are sentence case ("In progress") everywhere and use five tones; `Badge variant="purple"` now shows the brand tone.
- A person or agent has the same avatar tone and initials everywhere; avatar colors no longer come from the brand color.
- Times read one way: "5 min ago", "2 h ago", "Yesterday", "Nov 26"; durations "16 min", "1 h 5 min".
- Side panels have one header, with no uppercase label above the title.
- A selected stat is underlined in the brand color instead of filled. Cards are padded 16px on phones and 20px on wide screens.
- Light mode: pale status text and unticked boxes now meet contrast.

## 2.0.48 (2026-11-27)

### Added
- **Set up agents with AI.** Hire an agent now starts with "Set it up with AI" or "Step by step". An Owner lets a connected AI tool (Claude, ChatGPT) set up agents for one hour, or makes a one-hour setup key for a tool that is not connected. The page shows each agent as the AI makes it, with Review and End access now. Over MCP the session adds `hire_agent` and the setup tools only; over REST, `POST /api/v1/agents/hire`. Every change is recorded as the tool acting for the Owner.
- **API keys you can manage**: Pause and Resume (the secret keeps working again on resume), edit a key's name and scopes, and each key's state (active, paused, expired, revoked) with a `state` filter. Over the API: `POST /api/v1/api-keys/:id/pause` and `/resume`, `PATCH /api/v1/api-keys/:id`, MCP `pause_api_key`, `resume_api_key`, `update_api_key`. Every change is in the audit log with before and after.
- **Hiring and agent profiles**: upload a picture when hiring or later from the profile, a review step before hiring, powers beyond the agent's role (Owner only), the key in the connect snippets' header, a webhook field, and Take off project.
- **Settings > Assistants** starts with the Agent service step (its key shown once, then Waiting, then Connected). Chat connections show Waiting, Connected, Quiet, Not receiving or Off; a bot token or Slack signing secret can be replaced in place; messages sent while an assistant was paused are delivered when it works again.
- **Notifications foundation**: mark notifications done, snooze anything until later, a grouped feed, and one Needs-you count shared by My Tasks and Agents. `GET /api/v1/notifications` gains `view` and `category` filters and new fields.
- **Agents home**: a Decided view, and declining a suggestion with a reason.
- **Projects and groups**: change the template a project's agent works from, Pause here for an agent with access but no setup, Mark checked on entries an agent wrote, a group's "Used for" list, and "Also change the role of anyone already in it" when adding people to a group (`only_new`).
- **Settings**: audit log CSV export, a preview of what a shorter retention removes, a preview of the keys a revoke takes with it, and each webhook endpoint's health.
- **Design rules**: `DESIGN.md` now has binding Rules for every screen, and `AGENTS.md` points every builder at them.

### Changed
- Notices that announce something waiting on you (a question, an approval, an agent's findings, an inbox decision) no longer appear in the Notifications list or its count; the item itself lives in My Tasks or Agents, counted once.
- A paused key's replaced secret stops working too, and a key cannot be rotated while it is paused.
- Removing an agent from a project's members also removes its setup on that project.
- Adding people to a group no longer changes the role of anyone already in it unless you tick the option.
- An added key scope must be held by the person editing the key as well as by the key's member. An AI setup key cannot be edited, paused or rotated.
- Replacing a Telegram bot token refuses another bot's token before touching that bot's webhook.
- Keys an AI setup session makes for agents do not depend on the setup key, so revoking it later leaves them working.

### Database
- `20261127000100_assistant_fixes.sql`: personal agents held while Assistants is off, chat connection refusals, switching a connection's agents in one step.
- `20261127000200_agents_home_fixes.sql`: one display status for agent runs, and runs in the feed name their task.
- `20261127000400_project_agent_fixes.sql`: an agent's project setup goes when its project membership does; pinning keeps an entry's updated time.
- `20261127000500_ai_setup.sql`: AI setup sessions.
- `20261127000600_key_management.sql`: pausing API keys.
- `20261127000700_notifications_foundation.sql`: notification categories, done and snooze, the grouped feed.

### Breaking
- **Personal agents need Assistants on.** While Settings > Assistants is off, personal agents are held: their writes get `423 assistants_off`. If you run personal agents, turn Assistants on before or right after updating.

## 2.0.47 (2026-11-26)

### Added
- **Templates live with the work.** Settings > Templates lists company-wide and project-only templates with a switch between them, and every project has its own templates behind "Manage templates" at the foot of the "From a template" picker. The Templates sidebar entry is gone; `/templates` now opens Settings > Templates.
- **A new template editor**: key dates ("Launch date", with one main date), roles (required or not, with a default person), fill-in fields (text, date, person or choice), an AI guidance note, and steps that are due a number of days before or after a key date, done by a role, a person or whoever runs it, and that can wait on other steps. Problems show at the exact field as you type, and Save waits until there are none.
- **Running a template** is a short flow: key dates, roles, fields, then a preview of every dated, assigned task (past due dates flagged) before anything is made. By default the run creates an initiative for its tasks, and you land on it.
- **Change dates**: an initiative made from a template shows which template and key dates it came from, and Change dates moves its unfinished tasks with the new dates, after a preview that lists what moves and what keeps its date (tasks you changed by hand stay unless you tick them). Over the API: `POST /api/v1/task-templates/runs/:runId/reflow` (MCP `reflow_template_run`) with `dry_run`.
- **AI drafts a run, a person approves it.** An agent proposes a run (`draft_template_run`, `POST /api/v1/task-templates/:id/drafts`), which becomes an approval for a person. The project's Initiatives tab shows a Needs approval card, and the approval offers Review: the same dated task list, with steps the agent added or left out marked. Only a person approves, the tasks are created as them, and a draft is never run twice.
- **Recurring work on one scheduler**: schedule a template (every Monday, the 1st of each month, the last Friday, every 2 weeks, in your time zone, with an end date), with its own roles and fill-ins, optional initiative per run and "skip if the last one is still open"; and Repeat on any task, on a schedule or after it is done, copying title, description, people, tags, priority, initiative and subtasks with shifted dates. Missed dates after downtime run once; a schedule whose owner lost access, was paused or turned the assistant switch off pauses and says why. Settings > Templates lists schedules with their next run and history. API `/api/v1/schedules`, `/api/v1/task-templates/:id/schedules`, `/api/v1/tasks/:id/repeat`, and MCP tools.

### Changed
- Edit project, the template editor and the initiative panel share one "discard changes?" guard.
- An install's own sidebar item placed after Templates now sits after Projects.

### Database
- `20261126000300_template_reflow_drafts.sql`: AI-drafted template runs and their approval, and moving a run's dates.
- `20261126000400_schedules.sql`: schedules for templates and repeating tasks, their occurrence history, and the `pm-schedules-due` job.

## 2.0.46 (2026-11-26)

### Added
- **Initiatives**: a named body of work inside a project, with an owner (a person or a group), a status (planned, active, paused, done), its health while active (on track, at risk, blocked), dates, and its own tasks, log and brief. A project's new Initiatives tab shows each one as a card with its progress; an initiative's page has its Tasks (the project board, kept to its tasks), a Log of updates, decisions, issues and notes, and a Brief. On the project's Tasks tab, filter by initiative, see each task's initiative on its card, and set it on a task. A task belongs to at most one initiative; subtasks follow their parent; moving a task to another project clears it. Guests see initiatives and progress but never the log, and the client portal never shows them.
- Initiatives over the API and MCP: `/api/v1/projects/:id/initiatives` (with `/entries`), tools `list_initiatives`, `get_initiative` (an agent's starting read: header, progress, open issues, recent log, pinned brief), `create_initiative`, `update_initiative`, `list_initiative_entries`, `add_initiative_entry`, `update_initiative_entry`; `create_task`, `update_task`, `search_tasks` and `GET /api/v1/tasks` take `initiative_id`; `get_task_brief` adds the task's initiative. Webhooks `initiative.created`, `initiative.updated`, `initiative.deleted`, `initiative_entry.created`, `initiative_entry.updated`; `task.*` payloads add `initiative_id`.
- **Templates, version 2 (API and MCP)**: named key dates (each task due a number of days before or after one, negative allowed), roles mapped to a person or agent when the template runs (optionally required, with a default member), dependencies between top-level steps (carried onto the real tasks), a guidance note for AI, and a template that belongs to one project or to the whole company. A run can create an initiative for its tasks (`create_initiative: true`). Agents build templates predictably: `GET /api/v1/task-templates/schema` publishes the format, `validate` returns every error with its exact path and a fix hint, and `preview` shows the exact dated, assigned task list a run would create, writing nothing. See `docs/agents/templates.md`.

### Changed
- A project's own templates are written by whoever manages the project; company-wide templates still need `templates.manage`.
- `template.run` payloads add `key_dates` and `initiative_id`.
- The unsummarized-triage and inbox questions lists accept `handled=me`.

### Database
- `20261126000100_initiatives.sql`: initiatives and their log, `tasks.initiative_id`, the initiative brief scope, Trash, activity, live updates and webhooks for them.
- `20261126000200_templates_v2.sql`: template key dates, roles and guidance, a run's key dates, role members and initiative, and the link from a run to the tasks it made.

## 2.0.45 (2026-11-26)

### Changed
- A reviewer agent asked directly for an approval or a question that names the asker's run (`run_id`) can start its own run under that run (`parent_run_id`), so builder and reviewer sit in one run tree. This works while the question is open, or for 24 hours after it is answered; group questions do not link.
- Run trees show only the place in the chain, not the title or task, for runs on projects the reader cannot open.

## 2.0.44 (2026-11-26)

### Changed
- **Settings > Updates shows where you are.** Up to date is a calm confirmation with when it last checked. An available update is one clear "X is ready" with how far behind you are, any breaking or database notes called out, and Update now. While updating, the page is a single progress view (step N of 4, how long it has run, what is happening now) with nothing asking you to act until Apply; a stopped update says what failed and the one thing to do; a deploy that takes over 30 minutes says so and points at your host's deploys; afterwards it says "You're on X" with what changed.
- Owners see a small update mark beside their profile in the sidebar and beside Updates in Settings: a dot when an update is available, a progress ring while one runs, amber when it needs you or the deploy is slow, red when it stopped.
- Update now, Try again and Apply update show only when the GitHub connection can update; otherwise the page shows what to fix.
- Connect AI is no longer linked under the profile in the sidebar; it stays in Settings > Account.
- Core checks pass on Windows checkouts that convert line endings.

## 2.0.43 (2026-11-26)

### Changed
- Step headers in dialogs and setup flows fit the space they sit in: every step name where there is room, only the current step's name in a narrower dialog (others on hover), and a compact progress bar when narrow. The Add chat app dialog's fourth step no longer runs off the edge.

## 2.0.42 (2026-11-26)

### Changed
- Slack messages from agents never notify a whole channel: `<!channel>`, `<!here>`, `<!everyone>`, user groups and any other broadcast form arrive as plain text. People mentioned by name still are.
- A Discord reply that saves or drops a channel webhook no longer undoes a relay secret rotated at the same moment.

## 2.0.41 (2026-11-26)

### Added
- **Company chat**: a chat connection is now either for personal assistants (direct messages only, as before) or for company AI. A company bot reaches the agents an Owner picks: mention one by name, map a channel to one, or message the bot directly for the default. Each channel listens to mentions only or to every message (kept as context, never answered). Replies go in a thread, can also go to the channel or privately to the sender, and on Slack carry the agent's name and picture. The sender is who the work is for, so the agent never does more than both may. New webhook `chat.message` and routes `/api/v1/chat/messages`; see `docs/agents/company-chat.md`.
- **Approvals name who decides**: an approval goes to a person, a group, or an agent named on purpose (a reviewer agent decides with its own key; nobody approves their own request). A person's approval is decided in the app, or over the API only with a key that carries the new `approvals.decide`; a connected AI tool can never decide one. Every decision records how it was made (`decided_via`: app, api_key, agent, act_for).
- **Agent watchdog**: every 5 minutes the app notices what time changed. An agent that stops responding tells its owners ("Nova stopped responding 12 minutes ago") and again when it is back; webhooks `agent.offline` and `agent.online`. Runs idle for 2 hours are stored as timed out (`run.finished`). Questions past their expiry close and tell whoever asked (`question.expired`). A webhook that keeps failing tells the Owners.
- **Keeping data** (Settings > Security, Owner): how long to keep webhook deliveries (30 days by default), uptime history (90 days), agent events, finished runs and chat text (forever by default). A daily job applies it.
- **One webhook for every assistant**: an endpoint can serve every assistant an assistant setup made (`assistant_setup_id`), instead of one endpoint and secret per person.
- **API version**: every `/api/v1` answer carries `X-PM-API-Version`, every webhook envelope carries `api_version`, and the tool catalog returns it. `docs/agents/README.md` states the compatibility promise: the contract only gains fields, and removals are announced first.
- **Discord** is a third chat app beside Slack and Telegram, for personal and company connections. Discord sends messages only over a live connection, so each install runs the small relay in `relay/discord` (one command or Docker) on a server it controls; the app signs and checks every relayed message. Company replies carry each agent's name and picture through a channel webhook.
- **Chat apps in Settings** start from Slack, Telegram and Discord cards, then one Add chat app action that offers only the connections still free.
- **Agents can start a conversation**: `POST /api/v1/chat/messages` (MCP `send_chat_message`). A personal assistant messages only its own person; a company agent posts only in channels mapped to it, and messages a person directly only while acting for them or with the new `chat.notify`. Replies come back to the same agent. Rate limited per agent and per recipient.
- **Files in chat**: photos, voice notes, audio, documents and video from Telegram, Slack and Discord arrive as attachments, and the agent a message went to downloads them through `GET /api/v1/chat/messages/{id}/attachments/{n}` (never exposing a provider address or token; 20 MB cap).
- **Waiting on a person**: a run can be `waiting` while its agent waits for an answer. A question or approval may name its `run_id`; the run waits while the question is open, and goes back to running when it is answered, so human-gated work never times out. A run set to waiting by hand times out after 7 days. Webhook `run.updated`.
- **Chains of agents**: `delegate_task` with `mode: assign` hands a whole task to another agent, so a person, their assistant, a company agent and its specialists form one run tree at any depth (up to 8), with the person recorded as who it is for throughout. Cycles and deeper chains are refused, and a hand-off never widens access.
- **Agents that work in other systems**: `GET /api/v1/agents/me/status` (MCP `get_my_status`) tells any agent key whether it may start work (paused or over budget), with webhooks `agent.paused`, `agent.resumed` and `budget.exceeded`. The new `questions.ask` lets an agent ask people or request approvals without project access, approvals can link to the thing they are about (`action.external_url`, shown as "Open in ..."), and a new External agent template sets this up. See `docs/agents/external-agents.md`.

### Changed
- Email-made tasks, reminders, reply-draft notices and "needs you" notices follow each inbox's own defaults (default assignee and project, primary handler, decision recipient) whenever a request leaves them out. A triage plan's new task follows the agent's create rules, so an agent that needs sign-off makes a suggestion. The person who asked for a draft hears when it is ready.
- Agent spend is counted once: a run's own totals, plus usage and turns that name no run. Budgets and Analytics use the same rule, so a budget can no longer be passed by spend reported two ways. Usage may name its run (`run_id`).
- Webhook retries are on by default when webhooks are set up; an Owner can turn them off.
- Webhooks are only sent to public addresses (private, loopback and cloud metadata addresses are refused, and redirects are not followed). Set `WEBHOOKS_ALLOW_PRIVATE_TARGETS=true` for receivers on your own private network.
- New inboxes use plan-based triage. Older email triage routes, tools and fields are marked deprecated in the API docs with their replacements, and the deprecated tools are left out of the tool list; all of them keep working.
- `/api/v1/assistant/messages` and `assistant.message` are deprecated aliases of the chat routes and `chat.message` for personal assistants.
- Every API route states its permission explicitly. The audit history route always needs `audit.read`.
- Agent spend records who the work was for, so it can be split by person.

### Database
- `20261125000700_approval_decisions.sql`: how approvals were decided, and `approvals.decide` for admins and members on the API.
- `20261125000800_agent_spend.sql`: one rule for agent spend, used by budgets and Analytics.
- `20261125000900_webhook_setup_scope.sql`: webhook endpoints for an assistant setup, and single-pass webhook fan-out.
- `20261125001100_chat_targets.sql`: personal and company chat connections, the agents and channels a company bot reaches, and chat context.
- `20261125001200_contract_cleanup.sql`: plans as the default triage mode for new inboxes, and `api_version` on webhook envelopes.
- `20261125001300_watchdog_retention.sql`: the agent watchdog, retries on by default, and data retention.
- `20261125001400_external_agents.sql`: agent status, pause and budget events, and `questions.ask`.
- `20261125001500_chat_outbound_media.sql`: messages agents start, chat attachments and their retention, and `chat.notify`.
- `20261125001600_delegation_chain.sql`: how a task was handed on, and depth and cycle guards for chains of runs.

## 2.0.40 (2026-11-25)

### Added
- **Inbox handling for agents**: `GET /api/v1/inbound-emails/{id}` (also `/api/v1/inbox/messages/{id}`) and `GET /api/v1/inbox/messages/{id}/context` add `handled_by_me`, `primary_handler`, `default_assignee`, `default_assignee_ids` (a group default resolves to its leads), `default_project_id` and `decision_recipient` to `inbox`. `latest_triage` carries `category`. The email list (`GET /api/v1/inbound-emails`, MCP `list_inbox`) accepts `handled=me`.
- **An assistant that cannot answer says so in chat**, once per hold: on hold, paused by its person (with a link to resume) or unable to answer (its admin is told). Strangers and group chatter not addressed to it get nothing new.
- An assistant on hold whose host stopped reporting shows "On hold. Its host is not responding." on its person's page and in Settings > Assistants > Status, and admins are told once a day.
- Agent owners without `agents.manage` can open their own agent's page, with what they may change. `GET /api/v1/agents/{id}` adds `is_owner`.

### Changed
- The sidebar Agents badge counts everything in Needs you (questions, approvals, blocked work, reviews and suggestions), the same number as the tab.
- Agents > Analytics opens on Runs; Revenue and Profit come after Runs, Busy time and Tokens.
- Agent keys are made in the same step dialog as personal keys.
- Linked chat accounts are called "Chat accounts" in Settings > Account and on the Assistant page, with Unlink in both.
- Pause or resume one agent from its profile header in one click.
- Webhook signing secrets stored before encryption are sealed the next time they are delivered with or revealed, when `APP_ENCRYPTION_KEY` is set. Signatures do not change.
- Audit retention no longer keeps rows only because they name an agent template.

### Database
- `20261125000600_table_grants.sql`: the browser database roles hold only the table rights the app uses (anon reads only the workspace brand; signed-in members keep exactly what their row policies allow, never TRUNCATE, REFERENCES or TRIGGER), the same for future tables, and the audit retention change.

## 2.0.39 (2026-11-25)

### Changed
- **A real conversation stays in the Inbox.** A conversation the agent ever read as work no longer moves to FYI when a later read finds nothing left to do; it stays in the Inbox as handled. Only mail that never needed anyone goes to FYI.
- **A reply draft waiting to be copied keeps its conversation in the Inbox**, with a "Draft ready" pill, until it is copied, a newer email arrives, or a person marks it handled. The list updates as soon as a draft is written or copied.
- **A forward and the sender's later reply are one conversation.** When someone forwards a client's email in and the client then replies directly, the reply joins the same conversation (same inbox, same subject, within 30 days, exact address match). New mail only; existing conversations are not merged.
- The reply draft shows as the agent's card ("Drafted a reply", your request, the draft, Copy and Ask again) and takes the place of a quiet "No action needed" line.

### Database
- `20261125000500_inbox_threads.sql`: reply drafts join live updates.

## 2.0.38 (2026-11-25)

### Changed
- **In-app updates open their pull request on your own repository.** The update workflow could try to open it on the public repo instead, because the upgrade adds a remote named `upstream`, and fail at its last step with "Resource not accessible by personal access token (createPullRequest)", even with the right token. Every `gh pr` call now names your repository.
- **Settings > Updates tests write access too**, with requests GitHub always rejects, so nothing in your repository changes. A permission that looks missing shows as "Check permissions" with the permission named; updates can still run.
- The token setup lists all eight permissions as a numbered list, in the app and the README.

### Breaking
- An install on 2.0.37 or earlier runs its old update workflow, which can fail at the last step. Update to 2.0.38 once from the command line (`npm run upgrade`, then push). After that, Settings > Updates works.

## 2.0.37 (2026-11-25)

### Added
- **Sign in with Google**, next to email and password. An Owner picks the sign-in methods in Settings > Workspace (under Brand): email and password, Google, or both. The login page shows only what really works: Google appears only while the Google provider is on in Supabase, and Google only shows a single "Continue with Google" button.
- **Forgot password** on the login page: an email link to set a new password. The answer never says whether an account exists.
- **Sign-in in Settings > Account**: set or change your password, and link or unlink Google, always keeping one way in. A login another app made (a shared Supabase project) keeps its password; the app never changes it.
- Invites can be accepted with Google when the Google email matches the invite. The first Owner can be claimed with Google after the setup code.
- A member with no photo gets their Google photo; a photo they set is never replaced.
- Changing the sign-in methods warns, by name, who would have no way in.

### Changed
- Only people on the team get in, by password or Google; anyone else is signed out with a plain message. Nobody is ever added by signing in.
- The minimum password length in Settings > Account is 8, matching invites.

### Database
- `20261125000400_google_sign_in.sql`: `business_settings.sign_in_methods` (default both), Owner-only like other workspace settings, and three service-only functions the sign-in screens use.

### Breaking
- To offer Google, turn on the Google provider in Supabase (Authentication > Sign In / Providers), add `<your app url>/auth/callback` to Redirect URLs, and turn on manual linking. On a Supabase project shared with other apps, Google may already be on: your existing members can then sign in with Google as soon as this release lands. Choose Email and password in Settings > Workspace if you do not want that.

## 2.0.36 (2026-11-25)

### Changed
- A task templates test no longer fails at random on a slow machine: its database call limit leaves room for background work. Nothing in the app changed.

## 2.0.35 (2026-11-25)

### Changed
- **Any project color**: next to the preset colors, a custom swatch opens a picker with a hex field, in Edit project and in project setup.
- Active projects in the sidebar are listed A to Z.

## 2.0.34 (2026-11-25)

### Added
- **Task templates**: set up repeat work once, then make it in one click. A template is one task or a playbook of tasks with subtasks, due dates counted in days from a start date, fill-in fields such as `{product}` used in titles and descriptions, and an assignee per task (a named person, or whoever uses it). A template can be locked to one project.
- **Where to use them**: a Templates page in the sidebar, "From a template" in the New task panel, and "From a template" on a project's Tasks tab. Using one shows every task it will make before anything is created, and makes them all or none.
- `templates.manage` permission (Owners and Admins by default) to set templates up; using one needs `tasks.create` and access to the project.
- REST `/api/v1/task-templates` (list, get, create, update, delete to Trash, `POST /:id/run`, `GET /:id/runs`), MCP tools `list_task_templates`, `get_task_template`, `run_task_template`, `create_task_template`, `update_task_template`, and the `template.run` webhook event.
- Templates go to Settings > Trash and can be restored.

### Database
- `20261125000300_task_templates.sql`: `task_templates`, `task_template_runs`, the `task_template_run_stats` view, the `templates.manage` permission, and task templates added to the Trash functions.

## 2.0.33 (2026-11-25)

### Changed
- **Edit project opens in the side panel**, like a task, instead of a centered box. Sections read top to bottom (Basics, People, Schedule, Time and budget, Billing) with the save bar pinned at the bottom. Closing with unsaved edits asks first, and a blocked save jumps to the field that needs fixing.
- Project edits check that the due date is not before the start date and that the billing email looks right.
- A contact added from Edit project becomes the primary client.

## 2.0.32 (2026-11-25)

### Added
- **Key lifetimes on Settings > Developers**: Owners set how long new people's keys and AI agent keys last. For everyone but an Owner, that lifetime is also the longest key they can make.
- MCP `update_agent` takes `limits` and `paused`, the same as `PATCH /api/v1/agents/:id`.

### Changed
- An Assistant shows **On hold** while every agent is paused or its own agent is paused, instead of Working. Chat replies wait until it is resumed.
- The `project_paused` hint points agents at `list_my_projects`.
- API docs and `WEBHOOKS.md` cover agent limits, pause and owner groups, run parent and root ids, approvals asked of a group, the personal-assistant template, `context.memory` and the `assistant.message` payload.

## 2.0.31 (2026-11-25)

### Added
- **Wake signal for mail sent back**: `GET /api/v1/inbox/signal` (and MCP `get_inbox_signal`) adds `plans_newest_queued_at`, the latest of when ready mail arrived or was put back for the agent (sent back, answered, moved out of Filtered). Agent hosts should wake when it moves.
- **Expiry for personal API keys**: new keys take an expiry (30 days, 90 days, 1 year or none) in the New key dialog, and `expires_in_days` over the API and MCP. Owners can set a personal key lifetime (`/api/workspace/key-settings/personal`) that is the maximum for everyone else, as the agent key lifetime already is.
- Approving a suggestion an agent made from an email links that email to the new task.
- **Docs for bringing your own agent**: `docs/agents/` covers the work loop, events and webhooks, identity and access, setting everything up from a chat, and Assistants.

### Changed
- People in a group that handles an inbox read it while they are in the group, and lose it when they leave or the group stops handling it.
- A suggestion that names an email (`metadata.message_id`) must name one its maker can read (422 `message_not_readable`); an agent's approval files the email under the normal project rules.

### Database
- `20261125000200_followups.sql`: `messages.requeued_at`, the personal key lifetime, group inbox access derived from membership, and removal of the access rows earlier releases copied for group handlers.

## 2.0.30 (2026-11-25)

### Added
- **Agent handoff**: a run may start under a parent run (`parent_run_id`), and the whole chain shares one root and one person it is for, which no agent can switch. `delegate_task` (MCP) and `POST /api/v1/tasks/{id}/delegate` hand a subtask to a specialist agent through the normal assignment rules; `get_run_tree` shows the chain, and the run view lists parent and children.
- **Context at every level**: alongside project briefs, company knowledge (Settings > Workspace), group knowledge (each group's page), agent notes (each agent's profile) and personal memory. Personal memory is seen only by its person and, when they switch on "Remember things for me", their own assistant; never by an Owner. Agents read pinned entries for their level in their briefing and task brief, and search across what they may see (`search_context`, `add_context`, `/api/v1/context`).
- **Agent templates and tool profiles as data**: Owners create, edit and archive them over the API and MCP, and export or import them, without a code change. Code-defined ones still work and cannot be overridden.
- Personal memory needs the new permission `context.memory` for a person's own keys, and a connected AI tool reaches it only when the person ticks it on the consent screen.

### Changed
- Core MCP profiles are now just `generic`; other profiles in use on an install are kept as workspace profiles with the same tools.
- An Owner can no longer make or rotate a key for someone else's personal assistant: only the person, or the assistant host collecting its key, can.
- Re-binding a personal assistant to another person resets its settings.

### Database
- `20261125000100_handoff_scopes_registries.sql`: run lineage and task delegations, context scopes on project context with personal memory rules, template and profile rows, the agent's template key on the member, and `context.memory`.

## 2.0.29 (2026-11-25)

### Added
- **Connect AI** (Settings > Account, and the sidebar): anyone connects Claude, ChatGPT, Cursor, Claude Code or Codex to their own projects and tasks by pasting one address and signing in. The tool can read their projects and tasks, create tasks, update tasks assigned to them and manage their own reminders, never more than they can, and never admin powers or keys, even for an Owner. Each person sees their connected apps, where each returns to, and can disconnect any of them. A personal key is offered for tools that cannot sign in.
- The MCP server is now an OAuth 2.1 protected resource: discovery documents (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`), open client registration, authorization code with PKCE (S256), rotating refresh tokens with reuse detection, and a consent screen that names where the tool returns to.
- **Owners can turn connections off** for the whole workspace (Settings > Security); suspending a person disconnects their tools for good.
- **Tool catalog**: `GET /api/v1/mcp/tools` lists the tools a caller may use, with their schemas and a version, so another MCP server can offer them.

### Changed
- Sign-in and the connect consent page can no longer be shown inside another site's frame.

### Database
- `20261125000000_connect_ai.sql`: OAuth clients, codes, grants and tokens (stored only as hashes), the workspace switch, an hourly clean-up (`pm-oauth-sweep`), and suspension revoking a person's connections.

## 2.0.28 (2026-11-25)

### Changed
- Core checks read a database schema file over 1 MB again (one test stopped at 1 MB in 2.0.27). No app change; take this release instead of 2.0.27 if your checks failed.

## 2.0.27 (2026-11-25)

### Added
- **Limits per agent** (an agent's Rules and powers, Owner): runs at once, requests per minute (across all its keys) and a budget in dollars or tokens per day, week or month. Over budget, new runs are refused (402) and its owners are told once per period; usage is always recorded. Templates can carry limits. No limit applies until one is set.
- **Pause**: pause one agent from its profile, or every agent at once (Owner only) from Settings > Security or the Agents home. Paused agents still read, report health and usage, and finish or release what they hold; people are never paused. Pausing an agent's assignment on a project stops its writes there.
- **Audit log** (Settings > Security, Owner): filter by who, who it was for, action and date, keep entries for as long as you choose (`audit_retention_days`, daily clean-up), and export with `GET /api/v1/audit/export` (permission `audit.export`). Signed-in changes to members, keys, agents, settings, permissions and modules are recorded too.

### Changed
- The audit log is append-only: nothing can edit or delete an entry except the retention clean-up, and secrets, tokens and webhook address paths are removed before anything is written. Public and signed-in database roles can no longer write to it or to the team activity log.

### Database
- `20261124001500_limits_audit.sql`: agent limits, the pause switches, a single request gate for limits and pause, the audit log export order, append-only and retention, write-time redaction, and audit rows for signed-in security changes.

## 2.0.26 (2026-11-24)

### Added
- **Assistant**: each person's own assistant, with its own page (`/assistant`, shown under the name your workspace gives it). It shows what the assistant did (with Undo), what needs you, and plain switches: Sort my inbox, Create tasks for me, Draft replies, Remind me, plus Pause. No keys, scopes or templates ever show. The switches are enforced by the server, including inside inbox sorting. A broken assistant tells the person "paused" and tells their admin.
- **Settings > Assistants** (Owner): turn assistants on, name them, choose who gets one by role or group, give everyone theirs with a preview first, and see which ones need attention.
- **Chat connections**: an Owner connects Slack or Telegram once. Messages reach the app, which checks the sender's linked account and passes the message to that person's assistant (webhook `assistant.message`, carrying ids only, or a poll). The assistant answers with `POST /api/v1/assistant/messages/{id}/reply`. Strangers get a connect link only in a direct message. Chat text stays private to the person's assistant.
- **Developers settings, reorganised**: API keys, Webhooks and MCP and API docs. Keys and webhook endpoints are made in short step dialogs that show their secret once, keys can be rotated with an overlap, and Webhooks stays visible with a "Turn on webhooks" option when the feature is off.

### Changed
- Personal agents may read and sort only their own person's inboxes, never shared ones, and see only projects their person can open.

### Database
- `20261124001400_assistant_chat.sql`: assistant preferences, chat connections (sealed credentials), chat messages, chat rate limits, the `assistant.message` webhook (sent only to a personal agent's own endpoints), and a trigger that keeps "Sort my inbox" following the person's inboxes.

## 2.0.25 (2026-11-24)

### Added
- **Personal agents**: an agent bound to one person (`delegate_of`) always sees and does only what that person may, owns nothing beyond them, escalates to them first, and records them as who its work is for. One per person per template.
- **Assistant setups by role or group** (Owner): `POST /api/workspace/assistants/provision` gives everyone a personal agent in one action (paged, with a dry run), and new members get one when they join. The agent tool collects each agent's key once (`POST /api/v1/assistants/{id}/key`, permission `assistants.provision`), so nobody handles hundreds of secrets.
- **Leaving cleans up**: suspending a person pauses their personal agents and revokes their keys, passes and pending links in one step, and removes them as owner of agents until they return. Re-binding or unbinding a personal agent revokes its keys. Personal agents never get a sign-in.
- **Key lifetime and rotation**: an optional lifetime for new agent keys (Settings, `key-settings`), and `POST /api/v1/api-keys/{id}/rotate` for a new secret with the old one kept for an overlap (24 hours by default, at most 7 days). Revoking a key also revokes what it, and every key it was rotated from, made.
- **Webhook signing secrets are encrypted** for new endpoints when `APP_ENCRYPTION_KEY` is set. Settings > Encryption moves existing ones; deliveries never rewrite a secret in this release.
- **Project badges from an install**: `projectBadges` in `src/custom/index.ts`.

### Changed
- Suggestions waiting for review count in every project you can reach, from any agent, no longer only in projects with one company's autonomy switch. Core screens no longer show or edit that company's fleet fields; an install edits them from its own project tab.
- Core agent screens use generic wording ("Directed by a person", "Woken on demand", "Replied in chat").
- A new core agent template, Personal assistant.

### Database
- `20261124001300_personal_agents_secrets.sql`: personal agent binding and its guards, assistant setups, provisioning, the suspend and re-bind cascades, key lifetime and rotation (with an hourly `pm-api-key-rotations` job), and a key revoke that follows rotations.

## 2.0.24 (2026-11-24)

### Changed
- Fixes the 2.0.23 build: a quote in the API docs text stopped the app from compiling. Take this release instead of 2.0.23.

## 2.0.23 (2026-11-24)

### Added
- **Move to project**: a task action everywhere tasks appear (card and row menus, the task panel and page, bulk selection, and an agent's task receipts in the inbox). Comments, files, subtasks (including ones in Trash), reminders, links, claims and activity move with it. Nobody gains access silently: if assignees cannot open the target project, you choose to remove them or add them to it. Moving a conversation offers to move the tasks an agent made from it. Over the API and MCP: `PATCH /api/v1/tasks/{id}` or `update_task` with `project_id`, plus an optional `lost_access`.
- **Agent event labels**: agents attach labels to any event when they log it, or later with `POST /api/v1/agent-activities/{id}/labels`. Analytics has a Labels breakdown, and `GET /api/v1/agent-activities?label=` filters by label.
- **Export every agent event to a data system**: `GET /api/v1/agent-events/export` (scope `agent_events.export`) returns every event and run in order from a resumable cursor, never skipping or repeating one. A webhook event, `agent_event.created`, can be opted into per endpoint, with a type filter. After restoring the database from a dump into a new cluster, export again from the start.
- **Cost by provider**: usage and runs may name a `provider`. Analytics splits usage by model and provider, and keeps priced and unpriced usage apart.
- **AI provider plans** (Settings > Workspace): an Owner records a subscription's monthly cost, and Analytics shows an estimated share, labelled as an estimate and never added to measured cost.
- Analytics totals are computed on the server, so long ranges and large teams load in full.

### Changed
- "Send back to the agent" now settles the earlier plan and its open question, so the agent's new plan is accepted, and the thread shows that a new plan is coming. The agent's context marks `sent_back`, superseded plans and tasks in Trash.
- The thread header has a labelled "Mark handled" button and a separate "More actions" button.
- Moving a task over the API needs `tasks.create` in the target project. A key that manages only its own tasks can now move them.

### Database
- `20261124001200_agent_event_pipeline.sql`: event labels, an export sequence on events and runs, `provider` on runs, the `agent_event.created` webhook, the provider plans table, and server-side analytics aggregates (`agent_analytics_window_v2`, `agent_run_stats`, `agent_question_stats`).

## 2.0.22 (2026-11-24)

### Added
- **Groups** (Team > Groups): Finance, Legal, Support. A question or approval can go to a group, and any member answers; an agent can escalate to a group, and a group can own an agent. API and MCP. Managing groups (`groups.manage`) is Owner-only by default: its holder can join groups that own agents or decide approvals.
- **Linked chat accounts**: people link their Slack, Teams, Telegram or other chat accounts (Settings > Account), confirmed through a one-time link the assistant sends them, or linked by an Owner. Agent tools look up who a chat user is and how to reach a person or group (`/api/v1/identities/resolve`, scope `identities.read`).
- **Acting for someone**: an agent with `agents.act_for` gets a 15-minute pass for a person with a linked account (`POST /api/v1/delegations`, header `X-Act-For`). While acting, it sees and does only what both it and that person may, and every run, question, task, comment and audit row records who it was for (`principal_id`).
- **Analytics** (Agents > Analytics, formerly Usage): selectable stat tiles with sparklines (runs and success, busy time, tasks done, PRs, tokens in and out, model cost, questions and time to answer, incidents, rework, blocked time) driving one chart, and breakdowns by agent, project, model and role. Revenue and profit appear only when billing is on, an agent actually bills, and the viewer may see finances. Unpriced or subscription usage reads "Unpriced", never $0.
- **Analytics cards from an install**: `agentAnalyticsCards` in `src/custom/index.ts` adds cards below the breakdown.
- **Inbox handlers and defaults**: an inbox can be handled by several agents, people or groups, with one primary. Each inbox can name a default assignee, a default project and who gets its decisions (Owner only); they apply only when a request leaves them out. Sender rules can apply to one inbox (`scope: 'inbox'`, `inbox_id`), and a person's rule always wins over an agent's. Queue, drafts and signal take `?handled=me`.
- An agent's decision now shows inside its reply in the email thread.

### Changed
- The Usage tab is now Analytics; old links redirect. One company's fleet cards (billing gaps, model evals, dispatcher reliability, Telegram attention) left the core view.
- A person's workspace sender rule switches off agents' rules for the same sender and topic, and is always applied first.
- `POST /api/v1/notifications` may name an inbox, message or conversation; with `audience: "owner"` it then reaches that inbox's decision recipient.

### Database
- `20261124000900_identity_groups_principal.sql`: groups and group members, questions asked to a group, escalation and ownership by group, linked identities and link requests, delegation tokens, and `principal_id` on runs, questions, tasks, comments, activities and the audit log.
- `20261124001000_inbox_handlers.sql`: inbox handlers, per-inbox defaults and sender rule scope.

## 2.0.21 (2026-11-24)

### Added
- **Hire an agent** (`/agent/new`): a guided page instead of a team invite. Pick a template, give it a name, role, owners and personality, choose its projects with each project's settings and instructions, set its powers and rules in plain words, then connect it: a key shown once and ready-to-paste setup for Claude Code, Codex or any MCP client, plus its briefing as an AGENTS.md. Also one call: `POST /api/workspace/agents`, v1 and MCP `create_agent`.
- **Agent profiles** (`/agent/{id}`): live status, current run, what it needs from you, runs, projects, rules and powers, keys and its briefing.
- **Agents home redesigned**: one Needs you inbox (your agents first), a roster that stays usable at hundreds of agents (search, filters, roles, owners, grouping, paging), a runs feed and usage.
- **Agents on projects**: each project has an Agents tab. An agent on a project has its own settings (a form declared by its template, such as a repository and branches for a builder or a check interval for a watcher), its own instructions and a pause switch. API and MCP: `/api/v1/projects/{id}/agents`, `set_project_agent`, `list_my_projects`.
- **Project brief**: project context becomes a brief with sections (overview, goals, rules, decisions, links, glossary, history), pinned entries every agent reads, and search (`search_project_context`). Existing entries are sorted into sections.
- **Guided project setup** (`/projects/new`): basics, brief, goals, agents and people in one flow, or one call (`POST /api/v1/projects/setup`, MCP `setup_project`).
- **Agent roles and owners**: an optional role label (builder, reviewer, anything) and one or more people who own each agent. Owners get its questions and alerts first and can manage it on projects it is already on; keys and project access stay with Owners and project managers.
- Agents' briefings and task briefs include their project settings, instructions, role and the pinned brief.

### Changed
- An agent's questions go to its `escalate_to`, then its first owner, then the oldest workspace Owner.
- Agents are hired, not invited: the team invite no longer offers the agent role.
- The old per-project agent page redirects to the project's Agents tab.

### Database
- `20261124000800_agent_workspaces.sql`: `project_agents`, `agent_owners`, agent role and description on members, brief sections, pinned entries and search on project context, and an agent counts view.

## 2.0.20 (2026-11-24)

### Added
- **Inbox triage over MCP.** Eighteen tools give any MCP agent the email triage loop the REST API already offers: `list_inbox`, `get_triage_queue`, `get_email`, `get_email_triage_context`, `submit_triage_plan`, `record_email_triage`, `create_task_from_email`, reply drafts, sender rules, attachment links and labels, inbox questions, the unsummarized-triage list and the inbox signal. Each calls its REST route with the caller's key, so an agent reaches only the inboxes it may read. Long threads and busy projects are trimmed to fit, with notes saying what was cut. `pm_guide` adds an inbox section for keys that see these tools.

### Changed
- Creating a task from an email (`POST /api/v1/inbox/messages/{id}/tasks`) follows the agent's rules like `POST /api/v1/tasks`: an agent whose new tasks need approval gets a suggestion (202, with the email's id in its metadata) instead of a live task, and one whose finished work goes to review gets the task in review. Agents on the default rules see no change.

## 2.0.19 (2026-11-24)

### Added
- **Approvals.** An agent asks a person to approve an action before doing it (a deploy, an email, a payment, a merge): `POST /api/v1/approvals` (MCP `request_approval`, `get_approval`), on a task, a project or neither, with an optional expiry. It arrives like a question, with the action's type and every detail shown and Approve or Reject buttons; only the person asked, or the Owner, decides, and the asked person must be a person, not an agent. Decisions come back by polling, `answer_question`, or the `question.*` webhooks.
- **Reviews without a PR.** `submit_task_review` takes a verdict and notes on any work; `pr_url` and `head_sha` are optional but come together. PR reviews behave exactly as before.
- **Agents' own events.** Activity types `note` and `custom.<namespace>.<name>` with a plain-text `title` (up to 200 characters) record anything an agent wants on the feed without a core change. They never change an agent's status, the needs-you list or analytics totals.
- **Tool profiles as a registry.** Installs add their own MCP profiles in `src/custom/agent-profiles.ts`, each listing the tools it sees. Core profiles see the same tools as before.

### Changed
- `src/custom` has a new starter file, `agent-profiles.ts` (an empty list for installs that merge).
- A member whose install profile is later removed from code sees only `pm_guide` until an Owner picks another profile.

### Database
- `20261124000600_open_agent_vocabulary.sql`: `questions.kind` and `action` for approvals, and the activity type and agent profile checks become shape patterns (validation of known values moves to code). Existing rows are unchanged.

## 2.0.18 (2026-11-24)

### Added
- **Runs.** One record per piece of agent work: status, plan, progress notes, tokens, cost, model, what started it, the task it was for, and a link to the harness's own trace. `POST /api/v1/agents/runs` to start (a repeated `external_id` updates the same run), `PATCH` and `/finish` while working, `GET` to list and read; MCP `start_run`, `update_run`, `finish_run`, `list_runs`, `get_run`. Only the run's agent, or a key with `agents.manage`, writes it; a finished run's outcome is fixed. A run silent for two hours reads as timed out.
- Agents that never start runs still show their work: each `turn.completed` that names no run appears in the runs feed as a finished run (scheduled turns that did nothing are left out). A turn that names its run (`run_id` or `run_external_id`, optional) is counted on that run. Usage and cost totals are unchanged.
- A task shows its latest run (status, agent, title, times) in `GET /api/v1/tasks/{id}` and `get_task_brief` while AI agents are on.
- Webhook events `run.started` and `run.finished`.

### Database
- `20261124000500_agent_runs.sql`: the `agent_runs` table (server writes, members read their own or all with `agents.manage`), the `agent_run_feed` view, run webhook triggers, and a partial index on `agent_activities` for turns that name a run.

## 2.0.17 (2026-11-24)

### Added
- **Context packs.** Each agent gets a briefing generated live from its real setup: who it is, what its key may do in plain words, its rules, the projects it reaches, the tools it can call, the house conventions (start with `get_task_brief`, claim before working, `ask_human` when stuck, and so on), how it reports health, and its webhooks. `pm_guide` now includes it as `context`; `GET /api/v1/agents/me/context` returns it for the calling key, and `?format=md` or `?format=skill` downloads it as an AGENTS.md or SKILL.md for a harness's repo. It is never stored, so it never goes stale, and it only shows what the viewer may see.
- **Agent templates**: data-health watcher, inbox triage, builder and weekly reporter, each a set of rules, suggested scopes and webhook events, and a brief. `GET /api/v1/agent-templates`, `POST /api/v1/agents/{id}/template` (MCP `list_agent_templates`, `apply_agent_template`). Templates grant nothing the caller could not grant. Installs add their own in `src/custom/agent-templates.ts`.
- **Export and import.** `GET /api/v1/agents/{id}/export` saves an agent's setup as a file (no secrets); `POST /api/v1/agents/import` creates or updates an agent from it through the same checks as the setup tools, with a dry run, a report of anything it could not match, and keys or webhooks made only when asked. A failed import revokes the keys and removes the webhooks it made.

### Changed
- `src/custom` has a new starter file, `agent-templates.ts`. An install that merges this release gets it as an empty list.

## 2.0.16 (2026-11-24)

### Added
- **Set up an agent from a chat.** Everything the agent setup screens do is now an API and MCP tool, so an AI can configure an agent from a description: `create_agent` (`POST /api/v1/agents`, Owner only), `create_api_key`, `list_api_keys`, `revoke_api_key` (`/api/v1/api-keys`), `set_agent_projects` (`PATCH /api/v1/agents/{id}/projects`), webhook endpoints (`/api/v1/webhook-endpoints`), and `get_agent_setup` to check the result. Agent keys never see these tools.
- A key made over the API grants only scopes the calling key carries and the new key's member holds. Only an Owner makes keys for another member, and only for an agent. Secrets are shown once and never stored for replay.
- **Key lineage.** A key made over the API remembers the key that made it, and revoking a key (from Settings or the API) also revokes every key it made, each logged.
- `api_keys.manage_all` and `webhooks.manage` can be granted to API keys in Team > Access. No role has them on the API by default.

### Changed
- `/api/v1/team-members`: no key can create an Owner or make someone one; adding an agent or Admin is Owner only; an Owner's own row changes only with that Owner's key.

### Database
- `20261124000400_agent_setup_api.sql`: `api_keys.created_by_key_id` (fixed once set) and `revoke_api_key_tree` (service role only). Apply it before making keys over the API.

## 2.0.15 (2026-11-24)

### Added
- **Heartbeat from the agent itself.** `POST /api/v1/agents/heartbeat` (MCP `heartbeat`): any agent reports that it is up, whether it is working, a short status note, and how often it promises to beat (`expected_interval_seconds`, 30 to 86400). An agent is shown offline after two missed beats plus a minute, so an hourly agent no longer looks down between runs. No container or host publisher needed. Where a host publisher already reports an agent, the publisher stays the source of liveness and the agent's beat only updates its note.
- **Idempotency-Key** on every API POST: a retry with the same key replays the first successful answer (`Idempotency-Replayed: true`) instead of doing the work twice; the same key with a different body is refused (422), and one still running answers 409. Keys last 24 hours. MCP create tools take `idempotency_key`.
- **Task brief.** `GET /api/v1/tasks/{id}/brief` (MCP `get_task_brief`): the task, its project and context, recent comments, files, blockers, open question, claim and the caller's agent rules in one bounded answer, cut to fit with flags saying what was left out. The MCP guide tells agents to start every task with it.

### Changed
- The host health publisher may leave out `container` and may declare `expected_interval_seconds`; its current body works unchanged.

### Database
- `20261124000300_agent_plumbing.sql`: heartbeat columns on `agent_health` (`container` optional, `expected_interval_seconds`, `status_note`), the `api_idempotency_keys` table with its claim and cleanup functions (service role only), and the hourly `pm-api-idempotency-cleanup` job.

## 2.0.14 (2026-11-24)

### Added
- **Webhooks for work.** Endpoints can subscribe to `task.created`, `task.updated`, `task.deleted`, `comment.created`, `question.asked`, `question.answered`, `question.cancelled`, `suggestion.created`, `suggestion.decided` and `review.submitted`, on the same signing, retries and re-send as invoice events. Each payload is the subject's current state plus `project_id`, `task_id`, `member_ids` (who it concerns) and `actor_id` (who made the change, so an agent can skip its own). `task.updated` lists what changed; reordering and claims send nothing. Events for one task arrive in order. See WEBHOOKS.md.
- **Filters per endpoint**: only some projects, and only events that concern one member (their tasks, claims, questions and suggestions). An agent's harness can now hear about its own work and nothing else.
- Endpoints can be edited in Settings > Developers.

### Changed
- Webhooks no longer need Client invoicing. Work events need only the Webhooks module; invoice events still need both, and existing endpoints receive exactly what they did before. Webhook retries run whenever Webhooks is on.
- Writes through the API, MCP and the app send due webhooks straight after the change instead of waiting for the next retry run.

### Database
- `20261124000200_agent_webhooks.sql`: the work event triggers (one existence check, nothing written when no endpoint listens), endpoint project and member filters, per-subject ordering, and the retry claim and schedule gated on Webhooks only.

## 2.0.13 (2026-11-24)

### Added
- **Questions.** Any member (an agent or a person) asks another a question and gets the answer back, on a task, a project or neither: `POST /api/v1/questions` with optional choices (1 to 10, shown as buttons), free-text answers allowed by default, and an optional expiry. `GET /api/v1/questions/{id}` to poll for the answer, `GET /api/v1/questions` to list, `/answer` and `/cancel`. MCP: `ask_human`, `get_question`, `list_questions`, `answer_question`, `cancel_question`. The person asked defaults to whoever the agent's rules escalate to, else the Owner.
- The asked person's bell rings and links to My Tasks, where the question shows under "Needs you now" with its answer card; a task with an open question shows it on the card and in the task panel, and `GET /api/v1/tasks/{id}` returns `open_question`. Answering, cancelling, expiring or trashing the question clears the bell.
- Who sees a question follows task access: the asker, the person asked, and members who can open its task or project. The person asked can always answer, even without access to the task.

### Database
- `20261124000100_questions.sql`: the `questions` table (soft delete, server writes only, member reads by task and project access) and its triggers that keep a task's project, ring and clear the bell.

## 2.0.12 (2026-11-24)

### Added
- **Claims.** An agent (or a person) takes a task for a set time: `POST /api/v1/tasks/{id}/claim` (default 30 minutes, up to 240), `/claim/extend` while working, `DELETE` to release. Nobody else can claim it meanwhile. A claim that runs out frees the task; work a claim picked up goes back to the pool on release or expiry. The task shows who is working on it, and managers can release a stuck claim. MCP: `claim_task`, `extend_claim`, `release_task`.
- **What next.** `GET /api/v1/tasks/next` (MCP `next_task`): the caller's assigned work first, then unassigned work it may pick up, skipping blocked, claimed, in-review and done tasks.
- **Incident keys.** Creating a task with `dedupe_key` returns the open task with that key in the project instead of a duplicate, and counts the repeat ("Happened 6 times"). A repeat after it is done opens a new task.
- **Rules per agent** (Team, an agent's settings; `PATCH /api/v1/team-members/{id}`; MCP `set_agent_rules`): can it pick up unassigned work, does finishing close the task or send it to review, do its new tasks go live or wait for approval (as suggestions), and who it escalates to. Defaults keep today's behaviour.

### Database
- `20261124000000_agent_work_blocks.sql`: claim, incident key and agent rule columns, the claim and next-task functions (service role only), task triggers that leave claims out of edits and unread marks, and `task_suggestions.goal_id` optional (a suggestion an agent's rules turned it into may have no goal).

## 2.0.11 (2026-11-23)

### Changed
- Triage plan items aim work at `owner`, `company`, `teammate`, `client` or `other` only; the older values one company's agents sent are no longer accepted. Audit question selections start with `AUDIT_QUESTIONS:` only.

### Database
- `20261123000600_neutral_names_only.sql`: renames stored plan items from the older `ciaran` and `agency` to `owner` and `company`, renames selections starting `GREG_QUESTIONS:` to `AUDIT_QUESTIONS:` (same meaning), and limits the addressee rule to the five values.

### Breaking
- An agent of your own that still sends `addressee: "ciaran"` or `"agency"`, or writes `GREG_QUESTIONS:`, must send `owner` or `company` and write `AUDIT_QUESTIONS:` instead. Such a plan item is now refused with a 422.

## 2.0.10 (2026-11-22)

### Changed
- An auditing agent's "findings are waiting on you" notification clears for any agent's name once no finding waits, not only one agent's exact title.
- An auditing agent's question selection is read from a project context entry starting `AUDIT_QUESTIONS:`. Entries starting with the older `GREG_QUESTIONS:` still read the same.

### Database
- `20261123000500_neutral_findings_notification.sql`: the findings trigger clears any notification titled "... findings are waiting on you" on the project.

## 2.0.9 (2026-11-22)

### Changed
- An agent project's pipeline strip shows its last merge again: it now reads the typed `pr.merged` event (older untyped rows still count).
- Agent wording fits any team's agents: "an agent" instead of "the dev agent" in task tooltips, the API docs and the MCP guide; directed turns are "a person messaging the agent" rather than Telegram; no "on the VPS" instructions.
- The API docs page shows a generic MCP config (`.mcp.json` for Claude Code and most clients) before the Hermes example.

## 2.0.8 (2026-11-22)

### Changed
- Database functions are locked down: the public (anon) key can call none of the app's functions, and signed-in members only the ones their screens, row policies and checks use. Each function already checked permissions inside; this closes the door as well.
- `npm run test:function-grants` (part of `test:core`) fails when a function is open wider than it should be.

### Database
- `20261123000400_function_grants.sql`: revokes EXECUTE from PUBLIC and anon on every function in `pm`, keeps members only on the functions they need, keeps the service role on everything it had, and removes Supabase's default grants on new functions in `pm` (and anon's in `pm_custom`). Postgres still gives every new function to PUBLIC, so each new core function revokes it itself, and the test checks.

### Breaking
- Your own browser code can call only the core `pm` functions listed in `scripts/verify-function-grants.ts`; call any other from your server code (`src/custom/api.ts`). Your own functions in `pm_custom`: Postgres still lets everyone call a new function, so add `REVOKE ALL ON FUNCTION pm_custom.your_function(...) FROM PUBLIC, anon` to any the public must not call.

## 2.0.7 (2026-11-22)

### Changed
- The live 3D agent room (Agent > Live, `/live`) is gone from the app, with its 3D models and textures (about 18 MB), the YouTube jukebox route and five 3D libraries (`three`, `@react-three/fiber`, `@react-three/drei`, `@react-three/postprocessing`, `suncalc`). It was built around one company's four agents. Old links (`/agent/live`, `/live`, `/command`) open the Agent page.

### Breaking
- If your own code in `src/custom` imported anything from `src/components/command` or used those libraries, add the libraries to `package.json` yourself and copy what you need into `src/custom`. The `team_members.scene_preferences` column stays for now and is no longer read or written.

## 2.0.6 (2026-11-22)

### Changed
- The live agent floor (`/live`, Agent > Live and `/api/live/state`) needs a signed-in member who manages agents. It was open to anyone with the address and showed real task titles, reviews and agent activity.

### Breaking
- A screen that showed `/live` without signing in (a wall display, a shared link) now lands on the sign-in page. Sign in there with an account that manages agents.

## 2.0.5 (2026-11-22)

### Changed
- The live agent room (Agent > Live) seats any workspace's agents: four stations by role (auditor, planner, builder, reviewer), filled by name, then by job title, then by any agent left, and labelled with each agent's own name or the role.
- Triage plans name who work is aimed at as `owner` or `company` (with `teammate`, `client`, `other`). Agents that still send the older `ciaran` and `agency` keep working: they read as `owner` and `company`.
- Review, inbox and settings text no longer names one company's people or clients: "Reviewed and waiting on your merge", example addresses like `acme@yourdomain.com`, neutral MCP profile descriptions.

### Database
- `20261123000300_neutral_addressee.sql`: `plan_items.addressee` accepts `owner` and `company` (the older values stay valid) and defaults to `owner`.

## 2.0.4 (2026-11-22)

### Changed
- A new install whose database is not ready shows **Set up the database** with the steps (run `supabase/schema.sql`, add `pm` and `pm_custom` to Supabase's exposed schemas) instead of a sign-in page nobody can use.
- The README, `.env.example`, agent skills and guides match 2.0: five required variables, the rest optional or set in Settings; the setup screens in order; receiving client email with Resend; your own tables in `pm_custom`; webhook retries turned on in Settings > Developers.

## 2.0.3 (2026-11-22)

### Changed
- Settings > Developers > Webhook retries shows only while retries are off. Turned on there, it shows the result, and it is gone on the next visit: once on, there is nothing to manage.

## 2.0.2 (2026-11-22)

### Added
- Settings > Workspace > Brand: "Show active projects" lists the first five active projects in their own section of the sidebar, now set apart from how the Projects item works (Page opens the Projects page, Menu folds the active projects under it). Each workspace keeps what its sidebar showed; the setup wizard's presets set both.

### Changed
- Settings > Workspace > Encryption shows only while there is something to do: the app key is missing or invalid, or saved values still use the older keys. After a move it shows the result, and it is gone on the next visit.
- Every migration run refreshes the app's scheduled jobs (pg_cron) in a transaction of their own. A large migration, like the 2.0 move, could leave pg_cron running its jobs as they were before, so webhook retries failed. Installs already on 2.0 are fixed by their next deploy that applies database updates, or by running `npm run db:migrate` once.

### Database
- `20261123000200_sidebar_active_projects.sql`: `workspace_brand.sidebar_active_projects`, on where the sidebar listed projects (`sidebar_projects` = list), off where they were a menu.

## 2.0.1 (2026-11-22)

### Changed
- Core checks pass on installs and the public repo again: the task source test no longer rebuilds an old schema from this repo's own git history, which differs there.

## 2.0.0 (2026-11-23)

The app moves into its own schema, so it can share a Supabase project with a company's other apps: their tables, logins and data stay theirs, and the app's updates only ever change the app's own schema.

### Added
- Everything the app makes lives in schema `pm` (an install's own tables in `pm_custom`). Nothing of the app is created in `public`. Supabase-global names carry a prefix: storage buckets `pm-<name>`, storage policies `pm: <name>`, scheduled jobs `pm-<name>`, Vault entries `pm_<name>`.
- Install into a Supabase project that already has other apps ("Using a database you already have" in the README). Logins are shared and roles are not: an invited person who already has a confirmed login signs in with it, with their own PM role, and the app never changes the email or password of a login it did not create.
- On such a project, claiming the Owner account needs a setup code from the host (`PM_SETUP_CODE`); someone who already has a login can claim with it.
- `npm run test:pm-schema`: a fresh install matches an upgraded one, and installing next to another app changes nothing of theirs.
- `npm run storage:copy-to-pm` and `npm run fix:custom-schema` (see Breaking).

### Changed
- Team members are added by the app's server (`pm.add_team_member`), never by a sign-up: nobody becomes a member just by having a login. Fresh installs have no trigger on `auth.users`; upgraded ones keep theirs until 2.1.
- Production builds apply database changes after the app has built, then check the database can serve the new version before it goes live. A failed build never leaves the database ahead of the live version.
- check:core reads custom migrations against `pm_custom` (files dated before 2.0 against `custom`).

### Database
- `20261123000000_move_to_pm.sql`: moves every table, view, sequence and function of the app from `public` and `communications` into `pm`, with its data, indexes, constraints, row security, triggers and realtime. Only the app's own objects move (named in the file). Also: prefixed jobs, Vault entries and storage buckets (with their policies; the old buckets stay until 2.1), `custom` into `pm_custom`, and a bridge for the previous version during the deploy (views and wrappers in the old places, removed in 2.1).
- `20261123000100_team_members_from_server.sql`: `pm.add_team_member`, `pm.login_for_email`, `pm.logins_exist` (service role only) and `team_members.login_owned`.

### Breaking
- Take 1.11 first: it creates `pm` and `pm_custom` and adds them to Supabase's exposed schemas. Settings > Updates says if they are missing; the 2.0 build refuses to deploy until they are there, and the live version keeps running.
- The move runs with the update when your host has `SUPABASE_DB_URL` (automatic database updates). Otherwise run `npm run db:migrate` against production right after merging; until the move has run, the 2.0 build refuses to go live.
- Files: the build copies your files into the `pm-` buckets (or run `npm run storage:copy-to-pm`). Until it finishes, reads fall back to the old buckets, and links already sent keep working. The brand logos are linked from `pm-brand` directly, so if they cannot be copied the build stops and the live version keeps running.
- Your own code: run `npm run fix:custom-schema` (it changes `custom` to `pm_custom` in `src/custom`). New custom migrations use `pm_custom`.
- Anything outside the app that reads your Supabase tables directly (a script, another tool) must read schema `pm` instead of `public`. The app's own API (`/api/v1`) and its MCP server are unchanged.
- During the deploy, browser tabs still on the previous version stop getting live updates, and members' reads of projects and time entries there can fail until the tab reloads.

## 1.11.0 (2026-11-22)

### Added
- The empty schemas `pm` (the app) and `pm_custom` (an install's own), ready for 2.0, which moves the app into them so it can share a database with a company's other apps. The migration adds both to Supabase's exposed schemas itself, keeping every schema already listed. The setup wizard and Settings > Updates say how to add them when it couldn't.
- `npm run test:outsiders`: a signed-in account with no active membership reads and changes nothing in any of the app's tables.

### Changed
- Outsiders get nothing. An account with no active membership (another app's user on a shared Supabase project, or a deactivated member) could read the agent health, Trash event and region tables, and upload, change or delete files in the avatars, portal files and entity files buckets. Each now needs an active membership; members see no difference, and public file links keep working.
- The migration runner keeps its tracking table with the app's tables and never creates or reads one in a database that doesn't hold the app (or whose `public.app_migrations` belongs to another app).

### Database
- `20261122100000_pm_schemas_and_outsiders.sql`: the `pm` and `pm_custom` schemas, their exposure, and the members-only policies.

## 1.10.0 (2026-11-22)

### Added
- One encryption key for the whole app: `APP_ENCRYPTION_KEY` (64 hex characters) encrypts email account passwords, project credentials and integration secrets, with a separate key derived for each use.
- Settings > Workspace > Encryption (Owners) shows the key's state and moves values saved under the older keys onto the new one (`npm run secrets:reencrypt` does the same from a terminal).
- Integration secrets set in the app instead of the host, saved encrypted, with the host's variables still working as a fallback:
  - The Resend receiving key and webhook signing secret: Settings > Email > Receiving.
  - The GitHub update token and repository: Settings > Updates.
- "Turn on webhook retries" in Settings > Developers makes the scheduler secret, saves it, and writes it with the app's address into Supabase Vault. No hand-made secret or Vault entry.
- The setup wizard starts with "Connect your server" when a required setting is missing (`APP_ENCRYPTION_KEY`, `NEXT_PUBLIC_APP_URL`), with a key generated in the browser and the steps to add it. Nothing else opens until they are set; this only applies before the first Owner exists.
- When the Supabase settings themselves are missing, every page shows a plain setup page naming them, instead of an error.

### Changed
- `SMTP_ENCRYPTION_KEY` and `PROJECT_CREDENTIALS_ENCRYPTION_KEY` are no longer needed for new installs. On existing installs they keep opening what was saved under them until it has been moved. New values use `APP_ENCRYPTION_KEY` as soon as it is set, and the older keys until then, so nothing breaks before you add it.
- The setup checks list `APP_ENCRYPTION_KEY` as required (a value that isn't 64 hex characters counts as not set) instead of the two older keys.

### Database
- `20261122090000_app_secrets.sql`: the encrypted integration secrets table (service role only), and the Vault writer for webhook retries (made only where Supabase Vault exists).

### Breaking
- None for running installs. To finish moving: add `APP_ENCRYPTION_KEY` to your host and redeploy, run the move in Settings > Workspace > Encryption, then remove the two older keys once it says nothing is left. Keep a safe copy of the key: if it is lost, saved passwords and keys cannot be recovered.

## 1.9.0 (2026-11-21)

### Added
- Settings > Updates has a Database updates card for Owners: whether each update changes the database on its own while it deploys, a switch to turn that off and apply changes by hand, the steps to set it up when the host lacks the connection string, and a check that every database change this version carries has landed, naming any that did not.
- The setup wizard's checks include `SUPABASE_DB_URL`, so a new install knows on day one whether updates will change its database on their own.

### Changed
- Production deploys apply pending migrations whenever the host has `SUPABASE_DB_URL` (or `DATABASE_URL`), unless an Owner turned it off in Settings > Updates. `MIGRATE_ON_DEPLOY=true` is no longer needed; `MIGRATE_ON_DEPLOY=false` now keeps deploys from ever changing the database.
- Only an Owner can change automatic database updates or whether Owners read personal inboxes. Admins who manage business settings could change the second before; now the app and the database both refuse.

### Database
- `20261121090000_database_updates_switch.sql`: the Owner's switch for automatic database updates, and a guard so only an Owner changes it or the personal inbox policy.

### Breaking
- If your host has `SUPABASE_DB_URL` set but not `MIGRATE_ON_DEPLOY=true`, production deploys start applying database changes on their own from this release. To keep applying them by hand, set `MIGRATE_ON_DEPLOY=false` in your host before you take this update: that alone keeps deploys from changing the database. (Later you can turn the switch off in Settings > Updates and remove the variable.)
- A deploy leaves a database alone, with a warning in the build log, when the database has no record of its migrations (it was loaded from `schema.sql` without `npm run db:migrate -- --baseline`). Settings > Updates says so and gives the command.

## 1.8.0 (2026-11-21)

### Added
- A fresh install starts at the setup wizard. Step 1 is Create your account: the first account becomes the Owner, with no need to add a user in Supabase first. Until someone does it, every visit goes there; after that it is gone for good.
- The wizard's Email step connects the account invites and notifications are sent from (Google, Resend or any SMTP server), checking the connection before it saves, with an optional test email. If `SMTP_ENCRYPTION_KEY` is missing it shows how to add it.
- Owners can look through the setup wizard any time from Settings > Workspace > Features > Preview setup. A preview shows every step, the account step included, and saves nothing.

### Changed
- The setup wizard can no longer be skipped as a whole. Optional steps still have Skip for now.
- Projects as a menu in the sidebar (Settings > Workspace > Brand) starts closed every time the app opens, and stays as you leave it while you move between pages. It no longer has a New project link (new projects start on the Projects page or the Dashboard). All projects is the last item, shown when there are four or more projects or when some are completed or archived.

### Database
- `20261121080000_first_owner_lock.sql`: two sign-ups at the same moment can no longer both become the first Owner.

## 1.7.0 (2026-11-21)

### Added
- Region, in Settings > Workspace (Owners): the workspace's currency, its number and date format, and the day weeks start on, with a live preview and Undo. Every amount and date in the app, the client portal, invoice PDFs and emails follows it. The setup wizard asks for the currency and format with the parts of the app, and makes sure a currency is chosen when Client invoicing or Team pay is on.
- Invoices, retainers and billing plans keep the currency they were made in, so changing the workspace currency never relabels them. Retainers in different currencies on one project draft as separate invoices, and the invoice form only offers retainer months and tracked time in the invoice's own currency. Invoices in the public API carry a read-only `currency` (ISO 4217).

### Changed
- Money shows in the workspace currency and locale: no decimals from 1,000 up, the currency's decimals below only when there are any, and none ever for currencies such as JPY. Pay rates, payroll and earnings use the workspace currency. A single invoice always shows its exact amount; only totals round.
- Totals over invoices count only the workspace currency and say how many invoices in other currencies they leave out, instead of adding different currencies together.
- Calendars, date pickers, the timesheet and "this week" figures start on the workspace's first day of the week, Monday by default. Calendars and date pickers used to start on Sunday.
- Activity lines, Trash labels and billing notices written by the database show amounts in the record's own currency, with their cents as before.

### Database
- 20261121070000_workspace_region.sql

## 1.6.1 (2026-11-21)

### Changed
- Only the person or an Owner changes a sign-in email. The email decides who can reset the password, so an Admin could otherwise take over someone else's account, and with it their personal inbox.
- `npm run test:core` passes in installs again: a 1.6.0 test read an old schema by a commit only the source repository has.

## 1.6.0 (2026-11-21)

### Added
- A setup wizard for the first Owner: workspace name, logo and color; how you'll use it (a preset, then each part on or off); invoice details when Client invoicing is on; an email check; inviting the team; and the first projects. Every step can be skipped, and it picks up where it left off. A check at the top says if a required environment variable is missing. After it, the Dashboard shows a short Getting started list for anything skipped.
- Invitations: invited people get an email with a link to choose their own password (it works once and lasts 7 days). When email is not set up, the inviter copies the link instead. People who have not signed in yet show as Invited on the Team page, with Resend invite and Copy invite link.
- Personal inboxes: anyone can connect their own email in Settings > Email > Your inbox (Owners, Admins and Members by default), choose the agent that sorts it, and share it with named people. It is private: Owners see that it exists and whether it works, not its mail, unless an Owner turns on "Owners can read personal inboxes", which everyone then sees. The owner of a personal inbox triages it.
- Projects in the sidebar, in Settings > Workspace > Brand: a list of the first five (as before) or a menu of every active project under Projects. The wizard's preset picks one: a list for Agency, a menu for Internal team and Solo.

### Changed
- The theme follows the device live when set to System, keeps in step across open tabs, and a System choice on your account clears a Light or Dark left on the device.
- The Inbox is for any email about your projects, not only clients': wording across the Inbox, projects and tasks says email, and a project's client email domains and addresses are now its Sender domains and Sender addresses.
- Every project shows its Time tracking tab while Time is on; with tracking off for that project, the tab says so and offers to turn it on.
- Team pay is called Team pay everywhere (the Finances tab, its card and the Team row menu's Pay rate) and is one table of people. Members with approved hours and no pay rate are told to ask an Owner.
- Stat strips line up their values, fall back to two rows or a list before a label would be cut off, and agent analytics speaks plainly ("No usage data yet").
- One format for hours ("2.5h") and money (cents below $1,000, whole dollars above); counts are no longer in the code font.
- Settings > Client portal saves exclusions as you add or remove them, with Undo. On phones, the Settings tabs keep the current one in view.
- Sentence case for buttons and headings that were still in Title Case, and for table headers.
- Only Owners invite agents or send an agent a sign-in link, since an agent can sort personal inboxes.

### Database
- 20261121060000_personal_inboxes.sql
- 20261121061500_team_invites.sql
- 20261121063000_sidebar_projects_style.sql

## 1.5.0 (2026-11-21)

### Added
- Team pay, a module of its own: pay rates, payroll, payouts and each person's earnings. Client invoicing (the former Billing and finance) keeps invoices, retainers, payments and company revenue. Turn on either, both or neither in Settings > Workspace > Features.
- One Time view: your hours week by week, and the team's for people who see all time (each person's days in their own timezone, agent hours as worked time), with the review queue where approvals apply. It is a tab in Finances when a money module is on, and its own page at /time when neither is.
- Settings > Billing (Owners): invoice details with Client invoicing on, hour approvals with either money module on. Settings > Client portal holds the portal analytics exclusions.

### Changed
- With neither money module on, finished hours are approved as they are logged and stay editable. With either on, approved hours stay locked as before.
- The client portal no longer needs Contacts. Client emails now do: with Contacts off, none are sent.
- Finances is tabbed (Overview, Time, Payroll, My earnings), each tab shown only to people who may see it; the sidebar names the page each person actually gets.
- Settings starts with Account, then Updates and Workspace. /settings/business now opens Settings > Billing.

### Database
- 20261121050000_team_pay_module.sql

### Breaking
- Team pay arrives matching your current Billing switch. If you run payroll without client invoicing, turn Team pay on and Client invoicing off in Features.

## 1.4.0 (2026-11-21)

### Added
- Team member profiles: click anyone on the Team page to see who they are (role, local time, joined, last active), their open and recently finished tasks, their projects, their hours (with Time on), their recent activity and simple usage (active days, actions this month, last sign-in). What a viewer sees follows their role: Owners and Admins see everything, Members see a colleague's shared projects and tasks, Guests see only people on their shared projects. Edit, Permissions and a new Suspend / Reactivate action work from the profile and the Team page.

### Changed
- Numbers in a row are one stat strip instead of a grid of separate tiles, across the dashboard, finances, payroll, billing, portal analytics, agent analytics, project tabs and profiles. On phones a strip becomes a label and value list.
- `npm run upgrade` clears Next.js's generated route types before type-checking, so a leftover `.next` folder no longer fails the check after a merge.
- The loading screen no longer breaks a short workspace name mid-word.

## 1.3.0 (2026-11-21)

### Changed
- Owners only, by default: the Admin role no longer starts with company money (revenue, invoices, payroll, pay rates, payouts) or workspace setup (business details, email setup, webhooks). Admins still run the team, projects, tasks and hour reviews. An Owner can grant any of these to a person in Access control.
- A workspace always keeps at least one active Owner: demoting, suspending or removing the last one is refused.
- Guests (clients, contractors) see only the people on the projects they share, without email addresses, and cannot create API keys or open Trash.
- When the Inbox's database schema is not exposed in Supabase, the Inbox and Settings > Email say how to fix it, in place of a load error. The README install steps include it.
- Access messages say "Ask an Owner or Admin".

### Database
- 20261121040000_owner_only_defaults.sql

### Breaking
- Admins lose the money and workspace-setup permissions listed above. If an Admin needs them, an Owner grants them in Team, Roles & permissions or a person's Access control.
- New installs: in Supabase, Project Settings, Data API, add `communications` to Exposed schemas, or the Inbox stays off.

## 1.2.0 (2026-11-20)

### Changed
- The database is one file: `supabase/schema.sql`. The agent tables, API keys for agents and the API audit log (formerly `supabase/schema_ai_agent.sql`) are part of it, and the Features switches decide what is used. A fresh install runs that one file.
- A fresh install's API audit log, project goals, task suggestions and agent activity log get their intended access rules. Before, installs built from the schema files kept open rules on those four tables: any signed-in member could read and write them. The migration below fixes installs made that way.
- Removed an unfinished accounting invoice source draft (`supabase/schema/accounting-invoice-source.sql` and the `/api/internal/accounting/invoices/snapshot` route it needed), which no install used, and `supabase/seed.sql`, a stale demo data script that emptied the main tables.

### Database
- 20261121031500_agent_table_access_policies.sql

## 1.1.3 (2026-11-20)

### Changed
- A fresh install works: `supabase/schema.sql` and `supabase/schema_ai_agent.sql` now run on a new Supabase project without errors. Before, the SQL editor stopped partway (an outdated REVOKE, an Owner check a new database cannot pass, and a Realtime step naming a table the second file creates). The test database now applies both files strictly, the way Supabase does.
- `public/pdf.worker.min.mjs` is no longer tracked: `npm install` writes it, and on Windows its line endings made the working tree look changed, which stopped `npm run upgrade`. If an upgrade stops on that file, run `git checkout -- public/pdf.worker.min.mjs` and upgrade again.
- Core checks pass in the public repo: the update tests load libsodium in a way its 0.7.16 release supports.
- The first-run brand step says where the light logo shows.

## 1.1.2 (2026-11-20)

### Changed
- The email parser is postal-mime 4.2.1 everywhere: the monorepo's tests ran 4.0.4 while installs and production run 4.2.1, which keeps a text attachment's final line break. Core checks pass in the public repo.

## 1.1.1 (2026-11-20)

### Changed
- Core checks pass in the public repo and in installs: five more core tests read the schema from the monorepo's path.

## 1.1.0 (2026-11-20)

### Added
- Inbox: the agent's reply card under each email and meeting. It lists what the agent suggests or did, every task and reminder it made with its own action (Not a task, Not needed, Unlink, Restore), and Add all, Undo all and Restore all for everything at once.
- Inbox: reminders the agent set from an email have Not needed with Undo, like Not a task on its tasks.

### Changed
- A reload right after a change always reads fresh data, so Undo never shows the old state.
- Core checks pass in the public repo and in installs: a core test read the schema from the monorepo's path, and another failed now and then on timing.

## 1.0.0 (2026-11-20)

### Added

- Workspace modules. Owners switch whole parts of the app on or off in Settings > Workspace > Features: Time tracking, Billing and finance, Contacts, Leads, Client portal, Inbox, AI agents, Credentials and Webhooks. Presets (Agency, Internal team, Solo) set a mix at once, and modules that need another switch together. A module that is off is hidden everywhere, for everyone, Owners included; the API answers `403 MODULE_OFF`, MCP hides its tools and its background jobs stop. No data is deleted: switching it back on restores everything.
- First-run setup. On a fresh install the Dashboard asks the Owner to pick a preset or choose features, once.
- Brand settings. Owners set the workspace's name, tagline, description, brand color (the full shade scale is generated from one pick, with optional per-shade overrides), accent color, light and dark logos and favicon in Settings > Workspace > Brand. The app, the client portal, emails and invoice PDFs all read it, and a change shows on the next page load. With no logo uploaded, every place shows the name instead; with no favicon, one is drawn from the name's first letter and the brand color.
- A home for each install's own work, which core never edits, so updates never conflict with it: code in `src/custom`, database changes in `supabase/migrations/custom` (in a database schema named `custom`), files in `public/custom`, agent skills, agents and commands in `.claude/skills`, `.claude/agents` and `.claude/commands` under any name that does not start with `pm-`, and CI workflows in `.github/workflows/custom-*.yml`.
- Plug-in points in `src/custom`: sidebar entries, pages at `/x/<slug>`, project tabs, Dashboard cards, Settings pages, API routes at `/api/x/<path>` (signed-in members only unless a route says otherwise), public paths, and the theme and Next.js settings. Each item can follow a module, a permission or roles.
- Versioned releases. Each release is a `vX.Y.Z` tag and a GitHub release with these notes. `npm run upgrade` merges a release, keeps the install's own dependencies, scripts and crons in `package.json` and `vercel.json`, then installs, type-checks and runs the tests. It never pushes. A conflict in any other file stops the update and leaves the repo as it was.
- In-app updates. Settings > Updates shows the installed version, any newer release and its notes. With a GitHub token set up (`PM_GITHUB_TOKEN`, `PM_GITHUB_REPO`), an Owner prepares the update (a GitHub workflow merges it on a branch, runs the checks and opens a pull request), looks at the checks and preview, then applies it. Without the token, the page explains how to update with `npm run upgrade`.
- `npm run check:core`. It fails when an install has changed a core file or a custom migration reaches outside the `custom` schema, and says how to fix it. A GitHub workflow runs it with type-check, lint and tests on every pull request.
- A migration runner, `npm run db:migrate`. It applies new core migrations, then the install's own, each in its own transaction, and records them in `public.app_migrations`. `--status` lists applied and pending files and `--dry-run` shows what would run. With `MIGRATE_ON_DEPLOY=true`, production deploys on Vercel apply migrations before the build.
- Instructions for AI agents: `AGENTS.md` (core's rules), `src/custom/AGENTS.md` (the install's own facts), and the skills `pm-add-custom-feature`, `pm-add-custom-table`, `pm-upgrade` and `pm-propose-core-change`. In an install, a Claude Code hook stops agents from editing core files and points them to `src/custom` instead.

### Changed

- The AI agents module replaces the `NEXT_PUBLIC_ENABLE_AGENTS` environment variable.
- With Billing and finance off, Finances becomes Time and shows only time approvals, and approving time needs no pay rate.
- The client portal, billing crons, webhooks, payroll, budget emails and inbox plans each check their module. A portal link answers like an unknown link while the portal is off.
- Three internal pay functions that any signed-in user could call are now internal only.
- Invoice PDFs, emails and the portal read the logo, name and colors from Settings > Workspace > Brand, so an install's own brand reaches them.
- Open tabs pick up a module switch at once, and demo mode can switch modules.

### Database

- 20261120194316_workspace_modules.sql
- 20261120201517_module_guards.sql
- 20261121001500_workspace_brand.sql
- 20261121003000_neutral_relay_domain_default.sql

### Breaking

- Your repository must carry the public repo's history to take updates. If yours was made by copying files, clone the public repo, copy your own work into the client-owned paths above, and push that as your repository. `npm run upgrade` explains the steps if it finds no shared history.
- Adopt the migration runner once. First apply the four migrations under Database above if your database does not have them yet: in Supabase, open the SQL Editor, paste and run `supabase/migrations/20261120194316_workspace_modules.sql`, then `supabase/migrations/20261120201517_module_guards.sql`, then `supabase/migrations/20261121001500_workspace_brand.sql`, then `supabase/migrations/20261121003000_neutral_relay_domain_default.sql`, in that order (all four are safe to re-run). Then run `npm run db:migrate -- --baseline` with `SUPABASE_DB_URL` (or `DATABASE_URL`) set to your database's session or direct connection URL (not the port 6543 transaction pooler). After that, `npm run db:migrate` applies every new migration.
- `NEXT_PUBLIC_ENABLE_AGENTS` no longer does anything, and every module starts switched on. If you ran with agents off, switch AI agents off in Settings > Workspace > Features after updating, then remove the variable.
- The brand moved out of code into Settings > Workspace > Brand, and core no longer ships its own logo and favicon files. A workspace starts with the neutral name "Workspace", no logo and the default teal. After updating, an Owner sets the name, colors, logos and favicon there. If you changed the name, colors or logo in core files, restore those files first.
- Move any other edits you made to core files into `src/custom`, and any database changes into `supabase/migrations/custom` in the `custom` schema. `npm run check:core` lists what is left.
