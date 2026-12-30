# Task templates for agents

A task template is a playbook set up once and run again and again: one task, or an ordered list of tasks with subtasks, planned around key dates, assigned by role, with dependencies. A run turns it into real tasks in a project, and, when you ask (`create_initiative: true`), a new section holding them.

An agent can write templates and run them over MCP or REST. The rules are strict and every refusal names exactly what to fix, so you can write, check, fix and retry without a person in the loop.

## The loop

1. **Read the schema**: `get_task_template_schema` (REST `GET /api/v1/task-templates/schema`). JSON Schema for the template, a change and a run, every error code, and the example below.
2. **Write the template as JSON** and **validate** it: `validate_task_template` (`POST /api/v1/task-templates/validate`). Nothing is saved. Fix every error, validate again.
3. **Create** it: `create_task_template` (`POST /api/v1/task-templates`). Send an `idempotency_key` (REST: `Idempotency-Key`) so a retry never makes two.
4. **Preview a run**: `preview_task_template_run` (`POST /api/v1/task-templates/{id}/preview`). The exact dated, assigned task list, dependencies and section. Nothing is written.
5. **Run** it with the same input: `run_task_template` (`POST /api/v1/task-templates/{id}/run`), with an `idempotency_key`.

To change a template: `update_task_template` (`PATCH /api/v1/task-templates/{id}`). Validate a change first by sending it with `template_id`:

- Send `expected_version`, the version you read. If someone saved since, the answer is 409 `template_changed` and nothing is overwritten. Every version is kept (`list_task_template_versions`, `restore_task_template_version`).
- `schedules_at_risk` names the schedules the change would leave without something a run needs, such as a new required lead time without a default, and `stops_schedules` those a move to one project stops. Each names up to 20 of `total`, and `hidden` counts those in projects you cannot open. Tell the person, then save, and fix those schedules.

To turn finished work into a template: `get_initiative_template` (`GET /api/v1/projects/{id}/initiatives/{initiativeId}/template`) answers a section as the template it would make, with `notes` on what it could not keep. Nothing is saved. Swap names for roles, add fields for what changes each time, validate, create.

## The template

| Property | What it is |
|---|---|
| `name` | 1 to 120 characters. |
| `description` | When to use it. Also the description of a run's section. |
| `project_id` | The project it belongs to (shown and run only there), or `null` for company-wide. |
| `guidance` | One note for whoever fills it in, a person or an agent: what to look at, how to pick dates. |
| `key_dates` | Named anchors: `[{ "key": "launch", "label": "Launch date", "main": true }]`, 1 to 10. Left out, one: `start`. `main` is the date a run's section targets (default the first). |
| `roles` | `[{ "key": "designer", "label": "Designer", "default_member_id": null, "required": true }]`, up to 20. A run maps each role to one member, a person or an agent. |
| `inputs` | Lead times a run fills in: `[{ "key": "print_lead", "label": "Print lead time", "unit": "weeks", "default": 3 }]`, up to 20. `unit` is `weeks` (default) or `days`. `required` defaults to true: a run needs a value or the default. With `false`, blank counts as 0 and the preview says so. |
| `day_off` | Where a calculated date that lands on a day off goes: `next` working day, `previous`, or `keep`. `null`: the project's setting, then the workspace's, else `next` for a template with date rules and `keep` for one without. |
| `fields` | Fill-ins: `[{ "key": "product", "label": "Product", "type": "text" }]`, up to 10. `type` is `text` (default), `date` (YYYY-MM-DD), `member` (a member id; fills in their name) or `choice` (with `options`). `required` defaults to true. |
| `items` | The tasks in order, 1 to 50 (200 with subtasks). |

Each task in `items`:

| Property | What it is |
|---|---|
| `key` | Stable id: lowercase letters, numbers, `.`, `-`, `_`. Tasks without one get `t1`, `t2`, subtasks `t1.1`. Set your own on any task another depends on. |
| `title`, `description` | `{product}` is replaced by that field's value. Every `{key}` needs a field. |
| `priority`, `tags` | `low`, `medium` (default), `high`, `urgent`; up to 20 tags. |
| `anchor` | The key date its due date counts from. Default: the first key date. |
| `due_in_days` | Days from the anchor, -3650 to 3650. Negative is before it. `null`: no due date. |
| `date_rule` | Dates the task from another task or a key date instead, in place of `anchor`, `start_in_days` and `due_in_days`. See below. |
| `role` | Assigned to the member the run maps this role to. |
| `assignee` | Used when no role is mapped: `"runner"` (whoever runs it), a member id, or `null`. |
| `depends_on` | Keys of other top-level tasks it waits on. Top-level tasks only, no loops. A run makes them real task dependencies. |
| `subtasks` | Up to 30, one level, the same properties except `depends_on`. |

## Steps dated from each other

A long process rarely hangs off one key date. With `date_rule`, a step counts from another step, so a longer lead time or a moved date carries through to everything after it.

```json
{
  "name": "Craft fair stand",
  "inputs": [{ "key": "print_lead", "label": "Print lead time", "unit": "weeks", "default": 3 }],
  "day_off": "next",
  "items": [
    { "key": "proof", "title": "Approve the print proof", "anchor": "start", "due_in_days": 10 },
    { "key": "venue", "title": "Confirm the venue", "anchor": "start", "due_in_days": 5 },
    { "key": "delivery", "title": "Prints delivered", "depends_on": ["proof"],
      "date_rule": { "from": "proof", "days": 1, "input": { "key": "print_lead", "sign": 1 }, "not_before": [{ "from": "venue", "weeks": 1 }] } },
    { "key": "courier", "title": "Book the courier", "date_rule": { "from": "delivery", "weeks": -1 } },
    { "key": "stand", "title": "Build the stand", "depends_on": ["delivery"], "date_rule": { "from": "delivery", "days": 5, "work_days": 3 } }
  ]
}
```

Run it with `"inputs": { "print_lead": 5 }` to use five weeks this time.

| In `date_rule` | What it is |
|---|---|
| `from` | The key of a top-level task or a key date. No loops, limits included. |
| `weeks` | Calendar weeks, two decimals at most, negative for before. |
| `days` | Working days, counted after the weeks. Negative for before. |
| `calendar_days` | Every day counts, weekends and holidays too. Never together with `weeks` or `days`. |
| `input` | A lead time added (`sign: 1`) or taken off (`sign: -1`). With `calendar_days` its unit must be `days`. |
| `not_before` | Up to 10 limits of the same form. The latest of the rule and its limits is the date. |
| `work_days` | How many working days the step takes, its due date included. It sets the start date and never changes the due date. |

How a date is worked out:

1. The template's weeks and a lead time in weeks are added first, and move on the calendar. Part weeks round down to whole days: 2.5 weeks is 17 days, -2.5 is -18.
2. The result lands on a working day, then `days` are counted from there.
3. When the weeks come to less than one, they count as that part of a working week instead: 0.4 weeks is 2 working days, Monday to Friday.
4. No lag at all is the same date.
5. `day_off` moves a date that lands on a day off. A limit never moves back, weeks never stay on a day off, and key dates stay as entered.

Working days are the project's own (`schedule_calendar`), else the workspace's, else Monday to Friday. See [Working days](#working-days). `date_rule` and `depends_on` are separate: waiting never sets a date, and a date never blocks. A step counted back from a later one (`courier` above) happens before it.

The preview shows each step's `dated`: the date its rule gives, `moved_from` when a day off moved it, which `limit` won, and `waiting_on` when what it counts from has no date yet.

### Working days

`get_working_days` (`GET /api/v1/workspace/working-days`) answers the workspace's: `weekdays` (0 Sunday to 6 Saturday), `holidays` and `day_off`. A project follows them until its `schedule_calendar` sets its own; `use_workspace_days: true` there goes back to them. Only the Owner's own key may change them (`set_working_days`), never an agent.

## Worked example: a product launch

Planned back from the launch date, with a kickoff, three roles and a chain of dependencies.

```json
{
  "name": "Product launch",
  "description": "Everything a launch needs, planned back from the launch date.",
  "project_id": null,
  "guidance": "Set the launch date from the release plan. The copywriter writes the announcement; the reviewer checks it before it goes out.",
  "key_dates": [
    { "key": "kickoff", "label": "Kickoff" },
    { "key": "launch", "label": "Launch date", "main": true }
  ],
  "roles": [
    { "key": "designer", "label": "Designer", "required": true },
    { "key": "copywriter", "label": "Copywriter" },
    { "key": "reviewer", "label": "Reviewer", "default_member_id": null }
  ],
  "fields": [
    { "key": "product", "label": "Product" },
    { "key": "tier", "label": "Launch tier", "type": "choice", "options": ["Small", "Major"] }
  ],
  "items": [
    { "key": "brief", "title": "Write the {product} launch brief", "assignee": "runner", "anchor": "kickoff", "due_in_days": 2 },
    { "key": "assets", "title": "Design the {product} launch assets", "role": "designer", "anchor": "launch", "due_in_days": -14, "depends_on": ["brief"],
      "subtasks": [{ "key": "assets.social", "title": "Social cards for {product}", "role": "designer", "anchor": "launch", "due_in_days": -12 }] },
    { "key": "copy", "title": "Write the {product} announcement ({tier} launch)", "role": "copywriter", "anchor": "launch", "due_in_days": -7, "depends_on": ["brief"] },
    { "key": "review", "title": "Review the {product} announcement", "role": "reviewer", "anchor": "launch", "due_in_days": -3, "depends_on": ["copy", "assets"] },
    { "key": "ship", "title": "Launch {product}", "priority": "urgent", "assignee": "runner", "anchor": "launch", "due_in_days": 0, "depends_on": ["review"] },
    { "key": "retro", "title": "Review how the {product} launch went", "anchor": "launch", "due_in_days": 14, "depends_on": ["ship"] }
  ]
}
```

### Validate

A mistake, such as `"anchor": "go_live"` on `assets` and `copy` depending back on `review`, comes back as:

```json
{
  "valid": false,
  "errors": [
    { "path": "items[1].anchor", "code": "unknown_anchor", "message": "\"go_live\" is not one of this template's key dates", "hint": "Use one of: kickoff, launch. Or add { \"key\": \"go_live\", \"label\": \"...\" } to key_dates." },
    { "path": "items[2].depends_on[1]", "code": "dependency_cycle", "message": "These tasks wait on each other in a loop: copy waits on review waits on copy", "hint": "Remove one of these dependencies: copy on review, review on copy.", "cycle": ["copy", "review", "copy"] }
  ],
  "template": null,
  "can_save": true
}
```

Every error has a `path` (a JSON path into what you sent), a stable `code` to branch on, a `message` and a `hint` with the fix. Create and update refuse with exactly the same list (422, `details.errors`; `details.reason` is the first code). The codes are in `error_codes` on the schema endpoint.

### Preview

```json
{
  "template_id": "<id>",
  "project_id": "<project id>",
  "key_dates": { "kickoff": "2026-12-01", "launch": "2027-01-15" },
  "roles": { "designer": "<agent member id>", "copywriter": "<member id>", "reviewer": "runner" },
  "values": { "product": "Aurora", "tier": "Major" },
  "create_initiative": true,
  "initiative": { "owner_role": "designer" }
}
```

The answer lists every task with its key, title (fill-ins replaced), `due_date` (the brief 2026-12-03, assets 2027-01-01, the launch 2027-01-15, the retro 2027-01-29), `assignee_id` and subtasks; `dependencies` as `{ "task": "review", "waits_on": "assets" }`; and the section: "Product launch: Aurora, Major", active, target date 2027-01-15, owned by the designer. `ok: false` lists every reason the run would be refused, with paths such as `key_dates.launch` (`missing_key_date`) or `roles.designer` (`role_unmapped`).

### Run

Send the same input to `run_task_template`. The run makes the section (because the input asks for one), then every task inside it (each sends `task.created`), the dependencies, and records the run with a link from each task to its template item and planned due date. It answers `{ run, tasks, initiative, notes }` and sends one `template.run` webhook with `key_dates` and `initiative_id`.

## Rules worth knowing

- **Who may write**: a company-wide template needs `templates.manage`. A project's template needs `projects.manage` (whoever manages the project) or `templates.manage`, on a project you can open. Moving a template between scopes needs both.
- **Who may run**: `tasks.create` on the project. A project's template runs only in its project.
- **Assigning others**: a run that maps a role to anyone but you needs `tasks.manage_all` (403 `cannot_assign_others`). A role's default member and assignees written in the template stand, because the template's author chose them. Someone who cannot open the project is left unassigned, and `notes` says so.
- **Key dates**: every key date needs a date in the run, except `start`, which defaults to today (`start_date` sets it too).
- **Section**: off by default, so a run behaves as it always has. `create_initiative: true` makes one; `initiative.owner_role`, `owner_member_id` or `owner_group_id` picks one owner (default: you). Sending `initiative` without `create_initiative: true` is refused.
- **Agents whose new tasks need approval** cannot run templates (403 `needs_approval`); they draft a run instead (below). Preview still works.
- **Older clients**: a client that replaces `items` without the newer item properties drops them for those tasks, and the tasks get new keys. Keep each task's `key` when you edit.
- **Idempotency**: create, update and run take an idempotency key; the same update sent twice also leaves one version.

## Work already started: read it, change it, undo it

`list_template_runs` or a section's `template_run` gives the `run_id`. `get_template_run` (`GET /api/v1/task-templates/runs/:runId`) answers every step with its date, what dates it, what it waits on, the finish and what you may change.

`change_template_run` (`POST /api/v1/task-templates/runs/:runId/change`) moves a step, says when it was finished, skips it, moves a key date or a lead time, or changes who fills a role. What counts from a step moves with it. Look first with `dry_run: true`, then send the same with `expected_revision` from the answer:

```json
{ "run_id": "<run id>", "dry_run": true, "steps": [{ "step": "artwork", "due_date": "2027-01-15" }] }
```

- **Your own steps** need `tasks.manage_assigned`. Dates that would move earlier then come back in `waiting`: the work's owner decides on those. The finish stays on the dates the tasks have until then, so time is won only once the earlier dates are taken (`update_dates`).
- **A date set by hand stays.** It comes back in `kept`, and later steps count from it.
- **`late`** in the answer says what gets later, from when to when and by how many working days. Say why in the same call (below).
- `list_template_run_changes` is the history; `undo_template_run_change` takes one change back, exactly.

### Everything in progress

`list_all_template_runs` (`GET /api/v1/task-templates/runs`) lists started work across projects, what needs someone first: its status, its next step and who has it, when it finishes and how many working days that is from the first plan. Filter with `status` (`late`, `needs_date`, `paused`, `finished`), `template_id`, `group_id` or `project_id`. `meta.counts` answers "how many are late?" without reading them all.

Templates for the same kind of work can sit in a group: `list_template_groups`, and `set_template_group` to move one (needs Manage templates). A group changes where a template is listed, never what it makes.

## Say why something is late

A date that moves other tasks later needs a reason. A date that holds nobody up does not. A delay has a reason from the workspace's list, who it waits on, and details. Send at least one of them.

1. **Look first**: `change_template_run` with `dry_run` answers `needs_reason`, and `moved` says what gets later.
2. **Read the list**: `list_delay_reasons` (`GET /api/v1/delay-reasons`). Never pick an archived one. `needs_details` means details are required with it. `settings.reason_required` means a `reason_id` is needed every time a step gets later, also when nothing else moves.
3. **With a new date**: `change_template_run`, `update_task` and `reflow_template_run` take `delay`. `report_task_delay` (`POST /api/v1/tasks/:id/delays`) takes `due_date`, for any task. All of them move what follows a step of template work.
4. **Refused without one**: `422 reason_required`. Nothing was saved. `details.moves` is what would get later, `details.hidden` how many more you may not see, `details.reasons` the list. Send the same request again with `delay`. Never make a reason up: ask the person when you do not know it.
5. **Finished late**: the finish is always saved. Send `delay` with it to move what follows. Without it the later dates wait (`template_change.needs_reason`), the owner of the work is told once, and `report_task_delay` on the finished task moves them.
6. **No new date yet**: `report_task_delay` without `due_date`. The task shows as delayed until it gets one.
7. **Afterwards**: `explain_template_run_change` for an entry in the history with `late` and no `delay`.

Every delay writes itself into the section's log. `list_initiative_entries` with `include_delays` lists them among the entries, so never add one by hand.

```json
{ "task_id": "<task id>", "due_date": "2027-01-20", "reason_id": "<reason id>", "waiting_on": { "name": "Northwind Labels" }, "details": "The proof came back with the wrong size" }
```

- **`waiting_on`** is exactly one of `{ "member_id" }`, `{ "role" }` (a role of the template work) or `{ "name" }`. It never changes who has the task.
- **One delay for a change.** Steps that only moved along are not late by themselves.
- **Reading why** needs `delays.view`, which keys and agents do not have until someone gives it to them. Saying why does not. A guest with it reads the reason, who and the days, never the details.
- **Getting it wrong is fine**: `correct_delay` replaces what a delay says and keeps what it said before.
- **What delays cost**: `get_delay_report` (`GET /api/v1/delays/report`) adds up the working days that started work finishes later, by reason and by who it waited on. Only what moved the finish counts. Undone delays cost nothing, a corrected one counts once, and "the first date was wrong" is in `corrected`, not in `lost`. `list_delays` has the delays themselves. Both need View tasks beside `delays.view`.
- `delay_note` on `update_task` still works. It is kept as a delay with details, and reads back only with `delays.view`.

## Change a live run's dates (reflow)

A run that made a section stays live: when a key date moves, its tasks can move with it. `reflow_template_run` (`POST /api/v1/task-templates/runs/:runId/reflow`) takes the run's id (`run.id` from the run), `key_dates` with only the dates that change, optional `include_task_ids`, and `dry_run`.

```json
{ "run_id": "<run id>", "key_dates": { "launch": "2027-01-22" }, "dry_run": true }
```

- **Dates come from key date plus offset, or each step's `date_rule`**, from the run's own copy of the template. Dependencies never move dates.
- **Only untouched tasks move**: not done, not in Trash, and still due on the date the run planned. A task someone changed by hand comes back in `kept` with `reason: "hand_changed"`; send its id in `include_task_ids` to move it anyway. Done and trashed tasks come back in `ignored`.
- **Only what you may edit moves**: `tasks.manage_all`, or `tasks.manage_assigned` for your own tasks and their subtasks. The rest comes back in `kept` with `reason: "cannot_edit"`. Using it needs `tasks.create` on the project.
- **The section's dates** follow under the same rule: its target the main key date, its start the earliest one, each only while it still is the old date. `held` names the one that stays because the other was set by hand and is in its way.
- **A step with `work_days`** keeps its working days: its start is counted again from its new due date.
- **Warnings** name every new key date or due date before today.
- `dry_run: true` answers the plan and writes nothing. Without it, everything changes in one transaction: the tasks, their planned dates, the run's key dates and the section's dates. A person's change is logged in the team activity log (`initiative.key_dates`).
- 409 `run_not_live`: the run made no section. 409 `run_changed`: someone changed the dates a moment ago; dry run again.

## Draft a run for a person to approve

An agent can propose a run from real data, and a person approves it. Nothing is created until they do. It is how an agent whose new tasks need approval uses templates.

1. **Draft**: `draft_template_run` (`POST /api/v1/task-templates/:id/drafts`) takes what `run_task_template` takes, plus `extra_steps` (whole tasks to add, as template items), `removed_steps` (keys of the template's tasks or subtasks to leave out; a step dated from one counts from what that one counted from), `note` (why, for the person deciding), and an `idempotency_key`. It is checked like a run, every error with its path. Role maps and added steps are not limited by your own rights: the approver's are checked when they decide.
2. **The approval**: the draft asks through the approvals primitive: a question of kind `approval`, action type `template_run`, `details.draft_id`. It goes to the template's owner when they may create tasks in the project, else a person who manages the project, unless you name `asked_to` or `asked_to_group`. It expires in 14 days unless `expires_at` says otherwise. The approval appears in My Tasks and `question.created` fires.
3. **Wait**: `get_template_run_draft` answers `status`: `pending`, `approved` (with `run_id`), `rejected`, or `expired` (its approval expired or was withdrawn). Or wait for `question.answered`.

```json
{
  "template_id": "<id>",
  "project_id": "<project id>",
  "key_dates": { "kickoff": "2027-05-03", "launch": "2027-06-01" },
  "roles": { "designer": "<member id>" },
  "values": { "product": "Nova", "tier": "Minor" },
  "create_initiative": true,
  "extra_steps": [{ "title": "Press kit for {product}", "anchor": "launch", "due_in_days": -3 }],
  "removed_steps": ["retro"],
  "note": "Launch date from the release plan; no retro for a minor launch.",
  "idempotency_key": "nova-launch-draft"
}
```

While it is pending, the draft carries `preview`: the run it would make, each task marked `change: "added"` when the draft adds it, `removed_tasks`, and `template_changed_since` when the template changed after you drafted. The draft still makes what it saw.

**Deciding** is for people only. Approve on the approval card in the app, `POST /api/v1/task-templates/drafts/:draftId/approve` (or `/reject`) in the app or with a person's own key holding `approvals.decide`, all go the same way: only whom the approval names (or the Owner), never an agent, a personal agent acting for its person included (403 `draft_needs_person`). The approver needs `tasks.create` on the project, and every role map and added step is checked against their own right to assign others (403 `cannot_assign_others`). Approving makes the run as the approver, through the same path as any run (`template.run` fires), noted "Drafted by <agent>" on the run (`draft_id`, `drafted_by`, `note`) and on its section. A second approve is 409 `draft_decided`. If the run cannot be made, the draft stays pending and the approval open.

## Run a template on a schedule

`create_template_schedule` (`POST /api/v1/task-templates/:id/schedules`) runs a template on every date of a recurrence: the payroll upload on the 1st of each month, the Monday report every week.

```json
{
  "recurrence": { "freq": "monthly", "month_day": 1 },
  "timezone": "America/New_York",
  "roles": { "owner": "runner" },
  "values": { "client": "Acme" },
  "skip_if_open": true
}
```

- **recurrence**: `freq` daily, weekly or monthly, `interval` (every N), `weekdays` for weekly (0 Sunday to 6 Saturday), and for monthly either `month_day` (1 to 31; the 31st is each month's last day) or `month_week` (1 to 4, -1 for the last) with `month_weekday` (the first Monday, the last Friday).
- **When**: each run happens at the start of its date in `timezone` (an IANA zone, default the workspace's), from `start_date` (default today) to `end_date` (optional).
- **Key dates**: every key date is the run date plus `key_date_offsets[key]` days (default 0).
- **Fill-ins**: a field keyed `date` or `month` is filled on each run (`2026-12-01`, `December 2026`); the rest come from `values`. Lead times come from `inputs`, else the template's defaults.
- **skip_if_open** (default true): while the previous run still has a task not done, the run is skipped and recorded with reason `previous_run_open`.
- **Who runs it**: the schedule runs as `run_as`, whoever set it up or last changed what it makes, with their rights checked on each run. Losing them, or the template or project going to Trash, pauses the schedule and notifies them (`paused_reason`).
- **Checked like a run**: setting it up previews its first date, so a refusal lists every error with its path, as `preview_task_template_run` does.
- **Exactly once**: each date runs once (a run claims it before making anything). After downtime only the latest missed date runs, its dates anchored to that date, never the time it ran. A failed run is tried once more five minutes later, then the schedule pauses with a notification.

Each run is an ordinary run (`via: "schedule"`, `schedule_id` set, `template.run` as usual). `list_schedules`, `get_schedule` (with `upcoming`, the next five dates) and `list_schedule_occurrences` (created, skipped with a reason, failed with an error) show what it does; `update_schedule`, `pause_schedule`, `resume_schedule` (from today, missed dates are not made) and `delete_schedule` change it.

### A task that repeats

`set_task_repeat` (`PUT /api/v1/tasks/:id/repeat`) makes a single task repeat on the same scheduler, with the same `recurrence`. Its copies are due on the recurrence's dates counted from the task's due date (a task without one gets the first date on or after today). `mode` `schedule` (the default) makes the next copy when the current one falls due, so one copy is always ahead; `after_done` makes it when the current one is completed, due on the next date after that day. A copy keeps the title, description, assignees, project, section, tags and priority, with its subtasks copied unchecked; the repeat then follows the newest copy. `clear_task_repeat` stops it.
