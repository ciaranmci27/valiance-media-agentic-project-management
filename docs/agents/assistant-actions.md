# Personal assistant action inventory

Use the current assistant access response to choose tools. A route in this inventory describes the maximum PM supports. It says nothing about what an installed runtime implements, its profile, the current key or a specific person's choices. The person can turn off a setting without changing anyone else's access.

The [action rules](../../src/lib/assistant-actions.ts) define each stable ID, personal setting, permissions, dependencies and approval mode. The [route policy](../../src/lib/api/assistant-routes.ts) checks all the IDs for a request together. Unlisted v1 operations are closed to personal assistants. Existing API checks still apply to everyone. Core MCP tools call the same v1 handlers. A custom runtime calling REST needs the same checks even when it doesn't use MCP.

Every row requires **AI agents**, an active person and assistant, a working installation, current access for the calling installation and the person. A person can opt into a missing action and its dependencies under workspace policy. This adds a decision for that installation only. It leaves the key and team permissions unchanged. Explicit restrictions still apply. Permissions below are the ordinary minimums, including the [usual implications](../../src/lib/access-control.ts). Project, task, contact, lead and inbox reach are checked separately. A task manager's rights on assigned work never grant rights on another project. The assistant needs a writable key for writes. Ordinary writes use the agent's approval policy and existing route rules. **Always** needs human approval, regardless of that policy. A queued write or suggestion has no completed result yet.

The tables give representative core tools. REST paths omit `/api/v1`. Where a tool offers a wider operation, only the listed subset is available.

## Core work

| Action IDs | Personal setting | Permissions and limits | Route or tool |
| --- | --- | --- | --- |
| `projects.read`, `projects.edit` | `read_work`, `edit_work` | projects.read, projects.manage. Plain fields only. Inline contacts also need contacts.edit. | list_projects, get_project, list_my_projects, update_project. POST /projects accepts no member assignments. |
| `sections.read`, `sections.edit` | `read_work`, `edit_work` | projects.read, initiatives.manage. Detail includes the entries and project brief, requiring both reads. | list_initiatives, get_initiative, create_initiative, update_initiative |
| `entries.read`, `entries.edit` | `read_work`, `edit_work` | initiatives.read, subject to entry ownership and management rules | list_initiative_entries, add_initiative_entry, update_initiative_entry |
| `goals.read`, `goals.edit` | `read_work`, `edit_work` | goals.read, goals.manage | list_project_goals, create_project_goal, update_project_goal |
| `project_context.read`, `project_context.write` | `read_work`, `edit_work` | project_context.read, project_context.manage on the project, including initiative scopes | get_project_context, search_project_context, add_project_context, PATCH /projects/{id}/context/{entryId} |
| `tasks.read`, `tasks.create`, `tasks.edit`, `tasks.assign` | `read_work`, `create_tasks`, `edit_tasks`, `assign_tasks` | tasks.read, tasks.create, tasks.manage_assigned. Assigning others or replacing assignees needs tasks.manage_all. Agent create and close policies still apply. | search_tasks, get_task, create_task, update_task, delegate_task. Task lists omit comments without comments.read. Detail includes comments and the open question. A brief also includes project, section, files and context. |
| `subtasks.edit` | `edit_tasks` | tasks.manage_assigned. New child tasks also need tasks.create. Delegation requires assignment and checks the receiving agent. | add_subtask, update_subtask, reorder_subtasks, set_task_parent |
| `comments.read`, `comments.create` | `read_work`, `post_comments` | tasks.read on the task. Notifying people also needs notifications.send. An occurrence note on a repeated create can add a comment. | list_task_comments, add_task_comment |
| `files.read`, `files.upload` | `read_work`, `share_files` | files.read, files.upload on the target. Linking an existing file requires read access. A mail attachment also needs inbox.read. | list_task_files, get_task_file_link, add_task_file, list_entity_files, POST /entity-files and /tasks/{id}/files/uploads |
| `questions.read` | `read_work` | tasks.read or questions.ask. The latter alone covers the caller's unplaced questions. | list_questions, get_question, get_approval. Plain ask_human remains available, executable proposals and decisions are closed. |
| `reminders.read`, `reminders.create`, `reminders.edit` | `read_work`, `remind_me` | reminders.manage_own and the ordinary owner and place checks. source_message_id needs inbox.read. | list_reminders, add_reminder, update_reminder |
| `memory.read`, `memory.write` | `remember` | Any valid scope, then the scoped context service checks the caller and the person. Search limited to member memory needs no project context. Broad search needs both reads. | list_context, search_context, add_context. No clear, restore or arbitrary entry edit. |

## Future work and time

| Action IDs | Personal setting | Permissions and limits | Route or tool |
| --- | --- | --- | --- |
| `templates.read`, `templates.edit` | `read_work`, `manage_schedules` | Reading requires tasks.create or templates.manage. Creating, editing and validating require templates.read for follow-up retrieval, plus templates.manage or projects.manage for a project template. | list_task_templates, get_task_template, preview_task_template_run, create_task_template, update_task_template |
| `recurring.edit` | `manage_schedules` | tasks.manage_assigned and tasks.create. Repeats may copy assignees and subtasks. | set_task_repeat, GET /tasks/{id}/repeat with schedules.read |
| `schedules.read`, `schedules.edit` | `read_work`, `manage_schedules` | tasks.read, tasks.create or templates.manage for applicable reads. Writes need tasks.create and authority over the source. Project planning needs tasks.manage_all to change dates. | list_schedules, get_schedule, list_schedule_occurrences, create_template_schedule, update_schedule, plan_project_schedule |
| `time.read`, `time.edit`, `timers.manage` | `read_time`, `track_time` | Time tracking. time.manage_own for own entries, time.read_all for team reads, time.manage_all for team edits. Existing locks apply. | list_time_entries, update_time_entry, timer. A POST with an end time logs hours. Without one it starts a timer. Changing segments or end time needs both write actions. |

Running or drafting a template can create assigned tasks and subtasks. It requires all those actions, plus sections.edit when creating a section. Reflow requires tasks.edit. A generic schedule edit may affect a repeat or a template. Approval, retry and scheduled workers must recheck the current action set before execution. Personal schedules, template drafts and triage plans store the original person and key IDs internally. A worker checks that exact pair again, including the current permissions, project pauses and runtime support. A replacement key cannot resume the old work. Older personal jobs missing the original key must be created again. A person can still reject a pending draft.

## Communications

| Action IDs | Personal setting | Permissions and limits | Route or tool |
| --- | --- | --- | --- |
| `chat.attachments.read` | `read_attachments` | notifications.manage_own and a chat message routed to this assistant | GET /chat/messages/{id}/attachments/{n}. Binary REST download. |
| `inbox.read`, `inbox.triage` | `sort_inbox` | Inbox. The person needs inbound_email.personal and a current share. The assistant needs inbound_email.read and, to sort, inbound_email.triage. | list_inbox, get_email, list_inbox_threads, get_inbox_thread, get_triage_queue, record_email_triage, submit_triage_plan, list_unsummarized_triage, mark_triage_summarized |
| `inbox.drafts` | `draft_replies` | Inbox read and triage scope. A suggested reply in triage needs this too. | list_reply_drafts, write_reply_draft. Fulfil a request without sending. |
| `communications.read`, `communications.send` | `read_history`, `send_updates` | Inbox. communications.read, communications.manage. Sends require projects.read and contacts.read. **Always** for sends. | list_client_communications, send_client_notification with project_summary only. Only the verified primary contact receives the approved plain text. PM adds no portal links or billing details. |
| `portal.read`, `portal.publish` | `read_portal`, `publish_portal` | Client portal. portal.read plus files.read for updates with signed attachments. portal.manage and projects.read for publishing. **Always** for publishing. | list_portal_updates, post_portal_update. No settings, welcome links, replacement or attachment writes. |

The same rules cover /inbox/messages and the older /inbound-emails routes, plus /tasks/{id}/messages and /emails. Meeting conversations share Inbox visibility. Creating a task from mail requires inbox.read, inbox.triage and tasks.create. Omitted assignees use eligible Inbox defaults. An empty assignee list opts out. A nonempty `assignee_ids` list or a plan's `suggested_assignee_id` needs `tasks.assign`. Ordinary task creation has no Inbox dependency.

Existing sorters keep eligible mail actions without gaining direct tools. Four Inbox settings cover task comments, file attachments, project notes and leads during sorting only. Each appears when sorting is on and its broader control is off. Enabling the broader control replaces the narrower permission. Switching it off again clears both. If sorting or the relevant module is disabled, the corresponding mail work stops.

Plan items add the corresponding task, assignment, subtask, reminder, file, comment, context or lead requirements. If an item needs a disabled switch, the server returns 422 with its zero-based index and each disabled switch in details.items. Nothing is recorded. Unknown items, reversals and sender mapping changes stop the whole request. Triage context includes projects, tasks and reminders. A runtime must check access again before generating or sending an email digest, an open-asks summary or a draft notice. A chat DM alone carries no structured source that identifies a digest.

## Clients and billing

| Action IDs | Personal setting | Permissions and limits | Route or tool |
| --- | --- | --- | --- |
| `contacts.read`, `contacts.edit` | `read_clients`, `edit_clients` | Contacts. contacts.read, contacts.manage. No address-list replacement or primary client changes. | list_contacts, get_contact, create_contact, update_contact, list_project_contacts |
| `leads.read`, `leads.edit`, `leads.convert` | `read_sales`, `edit_sales` | Leads and Contacts. Both the agent and person need leads.read_all access. Read scope leads.read, edit scope leads.manage. Conversion also needs projects.edit and contacts.edit. | list_leads, get_lead, log_lead_interaction, create_lead, update_lead, convert_lead |
| `proposals.read`, `proposals.edit` | `read_sales`, `edit_sales` | Leads and Contacts. Both the agent and person need leads.read_all access. Read scope leads.read, edit scope leads.manage. No sent, accepted or rejected status. | list_lead_proposals, create_lead_proposal, update_lead_proposal |
| `invoices.read`, `invoices.notices` | `read_billing` | Client invoicing and Time tracking. invoices.read. Notices are for the owner. | list_invoices, list_project_invoices, get_invoice, list_invoice_payments, list_billing_draft_notices, mark_billing_draft_notices_relayed |
| `invoices.draft` | `draft_invoices` | Client invoicing and Time tracking. The person manages invoices. The assistant needs the narrow invoices.draft permission and invoice read access. **Always**. | POST /projects/{id}/invoice-drafts. Requires a private request. Report saved only with a verified ID and draft status. Never send or substitute a task. |
| `retainers.read`, `reports.read` | `read_billing`, `read_reports` | Client invoicing and Time tracking. Both require invoices.read. | list_retainers, get_earned_work. The report only covers earned work. |

## Enable invoice drafts for one assistant

The person must be able to manage invoices. Billing and its dependencies must be on. The installation must report invoice reading and drafting. These choices belong to signed-in people. Agents cannot approve their own access.

1. Open **AI Agents → Your assistant → Settings**.
2. For an eligible manual connection, select **Use guided settings** to opt in. Renewal stays manual.
3. Find **Prepare invoice drafts**. Review the included billing access. If PM offers **Request access**, an owner can decide under **AI Agents → Setup → Assistant access**.
4. Choose **Enable** after approval. If the assistant already has the necessary access, use its existing switch instead.
5. Ask for a draft in private chat. Check project, currency, lines and pre-tax amounts in **My Tasks**. Approval saves an unsent draft. It cannot send the invoice, collect money or edit a paid invoice.

For advanced manual configuration, an owner can still use **Settings → Advanced → Permissions and keys** for their own assistant. Explicit scope changes close additional guided grants. A replacement manual connection needs a new choice. Automatic renewal on the same server can retain a choice with identical permissions and a new support report.

## Choose mail and schedules

If your workspace cannot receive email yet, choose **Request email setup**. PM tells an owner you need a receiving domain. The request includes no mail or email address. When PM notifies you that the domain is saved, return to setup and verify that a forwarded message arrives.

Starting a conversation in PM needs no external account. **Settings** lists your own inboxes. Choosing a specific set stops automatic sharing of future inboxes. Saving an empty set removes sharing. A request for a reply can work without background sorting. Select an inbox, allow sorting, then start the five-minute check under **Routines** if the installation has no schedule. Pausing a routine preserves custom timing. Removing a pause on a local default restores its installed timing. The last reported result can be older than the most recent empty poll.

## Registration and upgrades

A personal runtime reports its exact installed action IDs with `PUT /api/v1/agents/me/assistant-support` and a JSON object containing `version` (1) and `actions` (an array of IDs, possibly empty). Send it at startup, when the installed set or key changes and daily. An empty array withdraws support. The declaration belongs to the key and the current person. It never changes a permission or preference.

For standard PM tools, send `runtime` as `stock`, verify the echo and compare `reported_runtime` in status. Omitted runtime means `custom`. The status field is null before the first report. `key_management` on the server roster governs collection and rotation independently. A custom installation can use a server-managed credential. Stock uses `mcp_actions` and `mcp_routines`, independent of current user grants. Declare installed routine IDs in `routines` and refresh when the installation, `supported_routines` or runtime kind changes. Omitting routine IDs clears them.

Read `data.assistant_access` from `GET /api/v1/agents/me/status` before discovery and each operation. Compare the installed IDs with `supported_actions` and refresh when `support_refresh_due` is true. Use only the current `actions` for direct work. Each entry has an `id` and `approval` of `none`, `policy` or `always`. The handler also checks the target and the operation's arguments. Report a 202 response as pending until the matching approval and result confirm completion.

In a private conversation, `help` can link to a relevant personal setting. Links open a choice. They never replay a request. For schedules, `routines` returns only configured overrides. A routine has `id` and `enabled`. A custom clock also has `time` (24-hour HH:mm), `timezone` and `weekdays` (Sunday is 0). Triage uses the fixed interval. Apply pauses before falling back to local defaults and check current access again at execution. Report status and dates only at `PUT /agents/me/assistant-routines/{id}/outcome`. For direct PM delivery use `POST /chat/messages` with `provider` set to `app`, the current person's `person_id`, plain `text` and one `Idempotency-Key` per scheduled delivery.

The optional `inbox_plan_actions` array supplements `actions` only for items inside a triage plan. It can contain `comments.create`, `files.upload`, `project_context.write` and `leads.edit`. It grants no separate tools. Check `inbox.read`, `inbox.triage` and the complete item requirements, including `files.read` for attachments. A reporting runtime must register and read fresh status before use, even if the initial response lists legacy actions.

Before the first declaration the previous set of operations remains subject to current access. Unregistered runtimes including plain MCP keep the legacy set, with opt-in for direct comments, uploads and time tracking. New operations need a runtime report. After registration, a stale declaration (48 hours), another key or a different person supplies no access. Recreate older queued work that cannot be attributed to a specific assistant key and person. Review any uncertain prior approval in My Tasks before requesting it again.

## Boundaries and gaps

- **Missing PM operations.** There is no general reply-send route for inbox drafts, separate meeting-only read or general reporting endpoint. Sending a project summary cannot send a reply or invoice.
- **Tool gaps.** Downloading chat bytes, preparing large file uploads and some individual detail reads use REST. A core MCP tool does not imply that a separate runtime implements it. Unreported new tools stay unavailable.
- **No separate personal setting.** Heartbeats, own run reporting, status, discovery, team lookup, chat delivery including GET /events?types=chat.message and the assistant's own bell keep their existing guards. Mixed workspace search, audit history, cross-inbox lead home items and bulk setup stay closed.
- **Human or administrative control.** Meeting ingestion, inbox decisions, approvals, time reviews, account and membership changes, agent configuration, keys, credentials, webhooks, imports, payroll and Team pay stay outside this policy. The same applies to payments, broad invoice writes, rates, retainer changes, trash, destructive replacements and deletion.
- **Maintenance.** Add each new personal action to the action rules and route policy, including indirect entry points, and exercise both the concrete path and MCP template in [the isolated route checks](../../scripts/verify-assistant-routes.ts). Never use a setting to grant a key scope or bypass a module.
