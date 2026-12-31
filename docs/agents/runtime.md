# AI server setup and technical reference

PM keeps your team's settings, chats and work. One AI server runs your personal assistants and the company agents you choose to host there. Agents you connect yourself stay on their own hosts.

**One update after setup.** An Owner reviews and applies the PM release in **Settings > Updates**. Once that version is live, a linked AI server follows it automatically when work is quiet. Publishing a release alone changes nothing on your server.

- [New company](#new-company) for your first installation
- [Existing AI server](#existing-ai-server) to keep your connection and data
- [Link updates](#link-updates) once on each standard server

## New company

1. As an Owner, open **AI Agents > Setup > AI server** in your live PM workspace.
2. Follow the wizard to create the connection and choose your AI provider.
3. Save the backup passphrase in a password manager.
4. Download `compose.yml` and `.env` into one private folder on the server. Keep the exact names.
5. If you chose to add a provider key on the server, fill in its empty field in `.env` before starting.

### Start the server

Run commands on the Linux host in that folder. Keep `.env` private. Never paste it, expanded Compose settings or login codes into chat, tickets or source control. An AI installer should leave sign-in and secret entry to the account holder.

1. Restrict access with `chmod 600 .env`.
2. Run `docker compose up -d`.
3. For ChatGPT login only, run `docker compose exec runtime runtime login` and complete the sign-in once.
4. [Check the connection](#check-the-connection).
5. [Link updates](#link-updates).

## Existing AI server

Keep the original directory, Docker account, Compose project, mounts and `/data` volume. Leave `.env`, the server key and backup passphrase unchanged. Never create another connection or remove volumes for an update.

1. Confirm the live PM version in **Settings > Updates** after deployment.
2. Run `docker compose ps runtime` in the original folder. Check the running image against the `image:` line in `compose.yml`. Stop if the service is missing or the images differ.
3. Run `docker compose exec runtime runtime update-status`. If the command works, [check the connection](#check-the-connection) and go straight to [Link updates](#link-updates). Older images can lack this command. An old report of `0.2.0` was an internal version and cannot identify the installed image.

### First upgrade from an older image

Use this manual procedure only for a standard install with a known older numbered image. Confirm that the live PM release includes linked updates. If the image is custom, unversioned or newer than PM, keep the existing deployment process and verify its version with your installer.

1. Check the latest successful backup and keep a private copy of `compose.yml` with its old image tag. Retain the old image locally.
2. Change only the `runtime` image tag to the live PM version in `ghcr.io/ciaranmci27/agent-runtime:X.Y.Z`. Replace `X.Y.Z` with the numbers shown in PM, without a leading `v`.
3. Run `docker compose pull runtime`. If the image is unavailable, restore the saved file and wait for that exact release.
4. When Workload shows no running or waiting jobs, run `docker compose up -d --no-deps --pull never runtime`.
5. [Check the connection](#check-the-connection) before linking. If startup fails, restore the saved file, repeat step 4 with the previous image and verify recovery.

## Check the connection

1. Run `docker compose ps runtime` and wait for a healthy container with the expected image.
2. Run `docker compose exec runtime runtime check` to confirm the key reaches the right PM workspace.
3. In **AI Agents > Setup**, confirm a fresh report, a ready provider and a connected message feed.
4. On a supported release, run `docker compose exec runtime runtime update-status`. Expect `ready` to be true and `version` to match `app_version` once both are current. Allow a minute for a heartbeat.

## Link updates

Use the standard wizard files in a writable private folder on Linux. The path should contain only letters A to Z, digits, slashes, dots, hyphens and underscores. Use Python 3.9 or newer, local Docker with Compose v2 and a running cron service. The same user must have access to Docker and a personal crontab.

Keep the default Docker context, default project name, service `runtime` and official numbered image. Custom images, Compose overrides and other deployment systems need their own update process. The updater runs on the host. Never mount the Docker socket inside the AI server.

Run these commands once in the same folder after the server is healthy. Use only a trusted installation of the official image. The copied script will run with your Docker access. Keep it in that private folder.

```sh
docker compose cp runtime:/opt/runtime/ai-server-updates.py ./ai-server-updates.py
python3 -IB ai-server-updates.py install
python3 -IB ai-server-updates.py check
```

After installation, confirm the schedule is present with the read-only check above. The installer schedules a check every five minutes in this user's crontab. On the next PM update, the script waits for a healthy, quiet server and pulls only the matching newer release. It checks again before restarting. It never downgrades to follow an older PM deployment.

### If versions stay different

If the release is still building or the download fails, the current server keeps working. The updater tries again at the next eligible five-minute check, up to six download attempts per release. A failed image check or startup stops automatic attempts for that release.

1. Run `python3 -IB ai-server-updates.py check` for a read-only report. Check cron and [the connection](#check-the-connection). Busy servers wait for a quiet interval.
2. If activation fails, the updater tries to restore the previous image. If recovery is interrupted, inspect Docker on the host. An offline server cannot send a failure notice to PM.
3. Once the cause is fixed, run `python3 -IB ai-server-updates.py retry` to retry a blocked release. A newer PM version can proceed on its own.

To stop automatic updates, run `python3 -IB ai-server-updates.py uninstall` as the installing user. This removes the schedule and leaves the running server in place.

## Technical reference

## The AI server key

The wizard creates one key for the server and places it in `.env`. A custom host must store the key securely when it is shown.

What it can do:

- **Run agents** (`agents.host`): read the event feed for the agents it runs, and claim, extend and release their tasks, chat messages and conversations.
- **Collect keys** (`assistants.provision`, on its own routes under `/api/v1/ai-server/` only): list the agents it runs, collect each one's own key once, then rotate it.
- **Report its health**: send a heartbeat.

Its other scopes are only the ceiling for the keys it collects: the union of the workspace's agent template scopes, minus the admin powers it never carries (`api_keys.manage_all`, `access.manage`, `team.manage`, `settings.manage`). It may carry `agents.act_for` so company chat agents' keys can get it, but it never uses it: a host key's `X-Act-For` is refused, and a pass is bound to the agent it was minted for.

What it never does:

- It never acts as a person. It reaches only the routes under `/api/v1/ai-server/` and the host feed and leases; every other route answers `403 host_key_only`, including the other `assistants.provision` routes (`/api/v1/assistants`, `/api/v1/assistants/{id}/key`, `/api/v1/assistants/provision`, `/api/v1/assistants/for-person`, `/api/v1/assistant-setups`) and `POST /api/v1/api-keys/{id}/rotate`. `X-Act-For` is refused.
- It is never rotated: rotating it answers `409 ai_server_key_rotate`. An Owner replaces it on the AI server card (Replace key): a new key, shown once, and the old one revoked with every key it collected.
- It never replies in chat or does an agent's work. Each agent does that with its own key.
- It must be an Owner's key.

What it runs: every assistant (`host_all_assistants`) and every company agent set to run on the AI server (`host_all_runtime_agents`), both on when it is made. For a server that runs company agents only, while assistants run somewhere else, an Owner turns assistants off on it before the runtime starts: `PUT /api/v1/api-keys/{id}/agents` with `{"agent_ids": [], "all_assistants": false}` (MCP `set_host_key_agents`). Then the agent list leaves assistants out, and collecting or rotating an assistant's key is `404`, so the runtime never takes over a key another host holds. The same goes for company agents with `all_runtime_agents: false`. An assistant ticked by name in `agent_ids` is still run. Replace key keeps these settings. Turning assistants off on a key that already collected their keys does not revoke those keys: revoke each in the assistant's Settings, under Advanced, or let the host that runs it take it over.

An Owner can move a company agent with one active, scoped key onto the AI server. PM records the specific connection and its scopes. PM may add missing permissions to the server connections configured to run company agents, bounded by the Owner’s API permissions and the exclusions above. A key issued by a separate API connection cannot be transferred this way. For `409 external_key_issuer`, retire that key and use one active scoped key created directly in PM before moving the agent. A paused, disabled or older full key needs review first.

Revoking it revokes every key it collected. Making it is app only: the key is a secret that never passes through an agent, so there is no MCP tool for it.

## What a runtime does, step by step

### 1. List its agents

`GET /api/v1/ai-server/agents`. Add `?needs_key=true` for the ones still without a key.

Each item:

| Field | Means |
|---|---|
| `id` | The agent's member id |
| `kind` | `personal` (an assistant) or `company` |
| `name` | Its name |
| `person` | `{ id, name }` of the person an assistant serves, or `null` |
| `template_key` | The template it was made from |
| `status` | Its current status |
| `paused` | `true` while it is paused |
| `retired` | `true` once it is retired |
| `needs_key` | `true` while it is active and has no live key; any live key, one made by hand included, makes it `false` |
| `expires_at` | Expiry of this server's sole current key for the agent. Overlap predecessors are excluded. A null value means no unique current key for this server or no expiry. |
| `keys` | Its live keys (ids and dates, never a secret) |
| `model` | Its own model, set by an Owner; `null`: run it on the AI server's model. See [Model following](#model-following) |

A hand-hosted company agent is never listed, and its routes here answer `404`. While assistants are off, no assistant is listed or counted, and collecting an assistant's key answers `423 assistants_off`.

An Owner moves a company agent in its Settings, under Advanced, **Where it runs** or with `PATCH /api/v1/agents/{id}` and `{"runtime_hosted": true}`. A new move with multiple current keys stops with `409 multiple_live_keys`. Moving off the server revokes the keys the server collected, removes the agent from the roster and closes collection. Reapplying a hosted setting cannot take over a separate manual connection.

### 2. Collect keys

`POST /api/v1/ai-server/agents/{id}/key`, once per agent. It answers `201`:

```json
{ "key": { "id": "k1...", "expires_at": null }, "secret": "pm_...", "left_out": [] }
```

`left_out` names scopes the agent is set to run with that this key could not grant. A new company connection starts from the saved scopes or the template, bounded by the agent’s permissions and what the AI server can grant. After expiry or revocation, the previous connection’s scopes also limit the next key.

Revoking a company worker key ends that secret. The same server can collect a replacement while the agent remains hosted, including after an Owner moves it off and back on. When an Owner replaces the server itself, the replacement can recover workers revoked with the old server. A worker withdrawn separately stays withdrawn from the replacement.

Omit `scopes`, `name` and `read_only` for company agents (`422 company_key_fixed`). If two requests try to collect simultaneously, the second receives `409 collect_in_progress`. Retry it in a moment.

A `409 key_exists` means a connection already exists. A server can renew its own current key or complete a company handover authorized by an Owner for that specific key. It cannot take over an independent personal key or one issued by another server. Stop on `manual_connection`, `multiple_key_histories`, `key_not_transferable`, `multiple_live_keys`, `key_disabled`, `key_paused` or `legacy_key`. An Owner must review the connections before recovery. Never choose the newest key across connections.

**Company connection recovery**

For `409 manual_connection`, the server lacks approval for that connection. For `409 key_not_transferable`, the last connection was paused, switched off or used an unsupported permission label. A move with only a revoked or expired manual key stops before hosting changes. An Owner can recover it in PM.

1. Open the agent’s **Settings** tab, then **Advanced**.
2. Under **Where it runs**, choose **Run it somewhere else** if the AI server runs it. This ends all keys the server collected.
3. Under **Agent keys**, review the remaining connections. If another host still needs its key, leave it there.
4. For an ended key, choose **New key** and create one scoped key in the app with the permissions the agent needs.
5. With only that active key in place, choose **Move to AI server** and confirm the handover.

The server takes over only that key. A key issued by another API connection stays separate. If the history is ambiguous (`409 multiple_key_histories`), follow the same steps to establish a new connection. A personal assistant uses its own setup flow.

To rotate, any time before the key expires: `POST /api/v1/ai-server/agents/{id}/key/rotate` (or the same `key` route with `{ "rotate": true }`), optionally with `overlap_hours`. It makes a new key with the same scopes and answers `201` with `{ key, secret, left_out: [], replaced_key_id, old_key_expires_at }`. The old key keeps working for `overlap_hours` (default 24, at most 168); `0` revokes it at once. Rotating with no live key is `409 no_key`.

Reimporting an agent configuration with a matching key name, scope set and exported permission label reuses that entry. An older full label exports as scoped. A different name can request another key. Import does not convert the existing credential.

Store each agent's key on the runtime's own disk. Never log it.

#### Personal assistant registration

Report installed actions and routines for the exact personal key. Declare local schedules separately, including an explicit empty list if none are installed. Recheck status before each operation and after a permission change. A personal assistant with only draft preparation can poll for requested replies without sorting. The [action inventory](assistant-actions.md) covers support refresh, routine overrides, private file reads and verifying a pending write.

### 3. Read the host feed

`GET /api/v1/events` with the AI server key: one long-poll (`wait=25`) that sees events for every agent it runs, `chat.message` included. Store `meta.next_cursor` and pass it back as `since`. `agents=<ids>` narrows it to some of them. Details: [Long-poll](events-and-webhooks.md#long-poll-no-public-address).

To wake agents for their work too, ask for `question.answered`, `question.cancelled` and `question.expired` (a question the agent asked was closed; for an approval, `GET /questions/:id` has `performed`: whether the approved change worked, null until it was tried) and `task.assigned` (opt in: a task was given to the agent; skip it when `data.actor_id` is the agent itself) and `inbox.requested` (opt in: a person asked for a plan or a reply on mail the agent sorts, so check its queue now), for example `types=chat.message,chat.stop,question.answered,question.cancelled,question.expired,task.assigned,inbox.requested`. An app that does not know a type yet answers `400 invalid_types` naming it: ask again without it.

#### Private wake signals for the standard runtime

On hosted Supabase, set `REALTIME_WAKE=1` in the runtime environment to opt in after the migration and restart the runtime. The accepted AI server asks for a temporary private subscription with `X-Runtime-Wake: <instance_id>` on a non-waiting, unrestricted host feed read. Treat the returned topic as a secret. It rotates within 15 minutes. Only empty notifications travel on the socket. The regular key and durable cursor still fetch every event.

The runtime reads again after joining and reconciles every 50 seconds, including held or missed chat requests. A failed connection or unsupported installation restores long polling and full sweeps. Remove the setting to revert. Keep both app and runtime up to date. Health batching is a separate opt-in.

A chat event identifies the message. A runtime may request `dispatch: true` on its agent's start call to receive the queued request with its claim. The app checks conversation order first. Older apps use the normal ordered list fallback.

### 4. Claim, extend, release

Before working on something, lease it for the agent with the AI server key and `agent_id`:

| Lease | Claim | Extend | Release |
|---|---|---|---|
| Chat message | `POST /api/v1/chat/messages/{id}/claim` | `POST /api/v1/chat/messages/{id}/extend` | `POST /api/v1/chat/messages/{id}/release` |
| Conversation | `POST /api/v1/chat/conversations/{id}/claim` | `POST /api/v1/chat/conversations/{id}/extend` | `POST /api/v1/chat/conversations/{id}/release` |
| Task | `POST /api/v1/tasks/{id}/claim` | `POST /api/v1/tasks/{id}/claim/extend` | `DELETE /api/v1/tasks/{id}/claim` |

Extend while it works. Release if it gives up. Each lease is checked as the agent itself: its reach, its rules, its pause. See [Pools of workers and host keys](events-and-webhooks.md#pools-of-workers-and-host-keys).

### 5. Show typing

While the agent works, `POST /api/v1/chat/conversations/{id}/typing` with the agent's own key, every `repeat_after_seconds` from the answer, until it replies. Claiming already sends the first one.

### 6. Reply and do the work

Everything else uses the agent's own key: reading the message, `POST /api/v1/chat/messages/{id}/reply`, and the [work loop](work-loop.md). The AI server key never replies.

A company chat request from a person needs a pass to act for them (`act_for_required`): mint one with the message's `act_for` body (`POST /api/v1/delegations`, with the agent's own key, within 30 minutes of the person's message; the pass lasts 15 minutes) and send it as `X-Act-For` with the agent's key. Over MCP, put `X-Act-For` on the MCP HTTP request: every tool in that call runs for the person, verified exactly as on REST. A forged, expired or another agent's pass is refused (`401 act_for_invalid`) before any tool runs; without one, the call stays the agent's own.

### Answer live in the app

A chat request in the app can stream: the person sees the answer as it is written, with the steps the agent takes, and can stop it. Three calls with the agent's own key replace claim, read, typing, pass and reply:

1. `POST /api/v1/chat/messages/{id}/start` with `{ instance }`: claims the message and its conversation, and answers its status, the conversation history, the act-for pass (`act_for`, for a company agent answering a person), `attempt` and `stream`. `409 message_stopped`: the person stopped it; skip it.
2. While `stream` is true, `POST /api/v1/chat/messages/{id}/progress` with `{ instance, attempt, seq, kind, ... }`: a `delta` (new text at `offset` of the current segment, counted in UTF-16 units) or a `checkpoint` (the whole segment's `text` and every step so far, every 2.5 seconds and at each step change). `segment` goes up by one when a tool call starts. At most 4 posts a second per message; nothing is saved. When `stream` is false (`stream_reason`: a chat app, an approval would hold the reply, no Realtime), skip progress and send typing as in step 5. A chat app can stream too: see the next section.
3. `POST /api/v1/chat/messages/{id}/finish` with `{ instance, attempt, text, steps, worked_ms }` and `X-Act-For` when start gave a pass: the reply, with /reply's rules, its steps and working time saved, and the lease let go. A failed or stopped turn with nothing written sends `outcome: "failed"` without text: the request is marked handled.

Read `chat.stop` on the event feed by name (`types=chat.message,chat.stop`; it is never in the default list): the person pressed Stop. Interrupt the turn, then finish with what it has or release it. A step is `{ id, tool, status, started_at, ms }`; the app words it from the tool's `progress_label`, and never shows arguments. An app without these routes answers 404 for start: use claim and reply as above.

### Answer live in Telegram, Slack and Discord

A chat app answer streams by editing one message as it is written. Send `stream_modes: ["edit"]` with start. When the adapter can edit and the agent's `stream_replies` setting is on (the default; anyone who may manage the agent turns it off on its Abilities tab, `PATCH /api/v1/agents/{id}` or MCP `update_agent`), start answers `stream: true`, `stream_mode: "edit"`, `edit_every_ms` and `first_hold_ms`. Otherwise it answers `stream: false` (`stream_reason` `channel` or `stream_replies_off`) and the answer goes once, whole, as before.

1. Keep typing going while the turn runs, as in step 5: an edited message does not show typing.
2. Post checkpoints only, with the current segment's text (no announce post for empty text). Hold the first until a sentence ends (`.`, `!` or `?` and then a space, or a line break) or `first_hold_ms` after the first text, whichever comes first. Then post at most once every `edit_every_ms` (2 seconds; 3 in a Telegram group). The first checkpoint sends the message where the reply goes; later ones edit it. A post the app skips answers `sent: false` (the same text, too soon, or over the connection's edit budget: Slack allows about 40 edits a minute per workspace).
3. `409 not_streaming` with `why: "edit_failed"`: the chat app refused or rate limited the edit. Stop posting and finish as usual.
4. finish edits the message to the final text at once, never waiting for the gap. Text longer than one message (Telegram 4096, Discord 2000) fills the message and the rest follows as new messages. When the final edit fails, the app deletes the streamed message and sends the reply as one new message. A failed turn with no text, or a reply an approval holds (202), deletes it.

An app before this answers `422` to `stream_modes`: start again without it, and remember not to send it to that app.

### 7. Load the context pack

`GET /api/v1/agents/me/context` with the agent's key. It holds who the agent is, its rules, projects and tools, and its instructions. Refresh it every `CONTEXT_REFRESH_MINUTES`.

The standard runtime keeps the original response on disk. On the standard PM provider, `COMPACT_CONTEXT=1` sends only the structured pack when it fits in full. This avoids sending the same fields again in Markdown. Leave this off when a custom Markdown rendering adds instructions. The switch does not change memory, tools, permissions or history.

#### Writing preferences and samples

The roster includes `profile_revision`. Reload the context pack when it changes. The standard runtime checks the roster every minute. Current images use `profile.says` as communication guidance in `RULES.md` for chat, work and scheduled runs. The guidance can shape wording only. Rules and permission checks still apply. Older images without this feature receive the preferences as context data.

Profile samples use an independent request. Each sample uses the configured provider and counts toward the agent's usage. The app checks the current host, version, connection, pause state, remaining budget and editor access. Save and Show guidance work without a live sample.

1. Include `X-Profile-Preview` with the current instance ID on feed reads to receive `meta.profile_previews`. Roster reads with `X-Runtime-Instance` also return a pending `profile_preview_id` when available.
2. Use the AI server key and `X-Runtime-Instance` to claim a sample once with `POST /api/v1/ai-server/profile-previews/{id}/claim`. The response includes the draft guidance, question and mode. Keep this content out of logs.
3. Give normal work priority. Run one isolated model call without tools, chat history, memory or a session.
4. Return the answer and usage with `POST /api/v1/ai-server/profile-previews/{id}/complete` using the same key and instance. Retry delivery only. The app counts a given result once.

### 8. Send a heartbeat

`POST /api/v1/ai-server/heartbeat` with the AI server key, every 60 seconds:

```json
{
  "version": "0.2.0",
  "provider": "codex",
  "provider_ready": true,
  "feed_connected": true,
  "agents_hosted": 12,
  "chat_workers": 3,
  "capacity": {
    "running": 1, "queued": 2, "oldest_wait_seconds": 5,
    "target": 2, "limit": 3, "pressure": "none",
    "skipped_late": 0, "interrupted": 0
  },
  "errors": [],
  "instance_id": "runtime-7f3a"
}
```

The example shows a legacy heartbeat. Current standard images report their release in `version`. A successful authorized heartbeat can return `app_version` and `linked_updates: true`. Only a supported host with the local updater installed follows that version. Missing support leaves the image unchanged.

A linked host can include `update_state` with one of `linked`, `waiting`, `updating` or `failed`. Each report replaces the old status. The owner sees it under **Settings > Updates**. PM never sends commands or credentials to the updater.

The optional `capacity` report is described under [Server health](#server-health).

`errors` is optional: up to 20 short strings. `backups` (optional, additive) is `{ "enabled": true }` when the runtime has a backup passphrase: see [Backups](#backups). `model` and `model_hold` (optional, additive) say which model it runs and what it holds back from: see [Model following](#model-following). The AI server card in the app turns green from these beats. Each agent's own status stays on its own beat: `POST /api/v1/agents/heartbeat` with that agent's key ([Heartbeat](work-loop.md#heartbeat)).

With `BATCH_HEARTBEATS=1`, the runtime can include up to 64 individual heartbeats on the server beat. An older app, a missing app encryption key or a failed batch keeps individual reporting available.

1. Send the usual `POST /api/v1/agents/heartbeat` with the agent's own key and `X-Runtime-Instance`. Omit `Idempotency-Key`. A supported app returns a `batch_receipt` scoped to this agent, key and runtime for 30 minutes. Keep it in memory only.
2. On `POST /api/v1/ai-server/heartbeat`, send that `instance_id` and `agent_beats`, an array of `{ member_id, receipt, working, turn_started_at?, status_note, expected_interval_seconds: 60 }`. Include the earliest turn start when working. Never send an agent key in the batch.
3. The app checks the current host binding and each agent key's creator, access and rate limit. The reply's `accepted_beats` lists the member IDs it recorded. If an ID is missing, go back to the agent's own beat. Also use individual beats after a key change or a missed server beat.


The runtime sends that beat for every agent it hosts, once a minute, in parallel and apart from its own beat: `working` is true while one of the agent's chat, scheduled or work turns runs, with `turn_started_at` when it began, `expected_interval_seconds` 60, and a short `status_note` ("On the AI server", or that it is paused or waits for the model login). None go out while the runtime stands by. For an agent the AI server runs (a company agent set to `runtime_hosted`, or any agent whose key a live AI server key collected, such as a personal assistant), this beat is the authority: it writes the whole status row and clears any fleet publisher's container, and `POST /api/v1/agents/health` skips reports for it.

### One runtime per key

`instance_id` (optional, additive) names this runtime, the same on every beat. One live runtime runs on a key: while the accepted one has beaten in the last 3 minutes, a beat from another instance answers `409 runtime_already_connected` with `last_seen_at`, and the AI server card warns "Another server is using this key". Send the same id as the `X-Runtime-Instance` header on collect and rotate: from another instance they get the same `409`. The other instance takes over on its own once the accepted one has been quiet for 3 minutes, or at once when an Owner chooses **Move to this server** on the card (`POST /api/v1/ai-server/keys/{id}/move-runtime`, MCP `move_ai_server_runtime`). Two runtimes on one key would otherwise take each other's agent keys in turn.

When moving between servers, check for tasks assigned and questions answered during the handover. The new server starts a fresh feed. It checks for pending chats, but it can miss work events from that interval.

### Down alert

The app watches the heartbeat every 2 minutes (`pm.ai_server_watch`, pg_cron `pm-ai-server-watch`). When an AI server key's runtime has sent no heartbeat for more than 10 minutes (10 missed beats, which rides out a restart or an image pull), the AI server is down:

- Every active Owner, and every person who manages agents, gets one notice: "Your AI server stopped responding". Owners' notice opens AI > Setup; the others' opens AI.
- Owners also see it in My Tasks under Needs you, with **Open AI server**, until it is back. It cannot be snoozed.
- The AI server card says "Stopped responding 14 min ago" and shows Needs a fix.
- `GET /api/v1/ai-server/status` (MCP `get_ai_server_status`) gives the key's heartbeat a `down_since`: its last beat. It is null again as soon as a beat arrives.

A beat in the last 3 minutes means it is back: one more notice, "Your AI server is back", only if the first one went out. Each outage is told once. Only the AI server key heard from most recently is watched, so a key left behind when you moved to a new one is never down. Nothing is told for a key that never sent a heartbeat, a revoked or paused key, an outage first seen more than a day after its last beat, or while AI agents is switched off.

### Backups

The runtime backs up its state once a day, encrypted on the server with `BACKUP_PASSPHRASE`, and stores it in the app (the private bucket `pm-ai-server-backups`). The app never sees the passphrase or what is inside: only the runtime can open a backup. Without the passphrase, a backup cannot be opened by anyone, so keep a copy in a password manager.

Routes, all with the AI server key (`agents.host`; any other key gets `403 ai_server_key_only`). They have no MCP tool: they move an encrypted file for the runtime alone, like the heartbeat and key collect.

| Route | What it does |
|---|---|
| `POST /api/v1/ai-server/backups` | Start one. Body `{ "size_bytes": 1234567, "format": 1, "runtime_version": "2.0.97" }`. Answers `201 { backup_id, upload_url, token, expires_at, max_bytes }`. |
| `PUT <upload_url>` | Upload the encrypted file, exactly `size_bytes` long, within 2 hours. |
| `POST /api/v1/ai-server/backups/{id}/complete` | Done. Answers the backup `{ id, created_at, completed_at, size_bytes, format, runtime_version, status: "ready" }`. |
| `GET /api/v1/ai-server/backups` | The ready backups, newest first: `[{ id, created_at, size_bytes, format, runtime_version }]`. |
| `GET /api/v1/ai-server/backups/{id}/download` | `{ url, expires_at }`: a link to the encrypted file, valid for 5 minutes. |

- **Who may write.** Start and complete need `X-Runtime-Instance` (`409 instance_required` without it), and it must name the runtime accepted on the key (`409 runtime_already_connected`). Listing and downloading need no instance: a fresh server restores before it runs.
- **Limits.** 50 MB a backup (`413 backup_too_large` with `max_bytes`). Over the cap, the runtime keeps the slots, memories, skills and answers and leaves out the oldest chat history (sessions, then chat databases) until it fits; the manifest counts what was left out. Still over without chat history, it is not uploaded, the AI server card shows why, and it tries again after `BACKUP_HOURS`. At most 3 uploads started in the last 6 hours and not completed (`429 too_many_uploads`).
- **Complete checks the file.** It must be in storage with exactly `size_bytes`, else `422 upload_missing` or `422 size_mismatch`, and the upload is dropped: start a new one.
- **What is kept.** The newest backup of each of the 7 most recent days (UTC) that have one, and the newest of each of the 4 most recent ISO weeks, so at most 11. The rest, and uploads not completed within 6 hours, are deleted after each completed backup. Backups belong to the workspace: replacing the AI server key keeps them.
- **The heartbeat says whether backups are on.** Add `"backups": { "enabled": true }` (false with no passphrase) once `GET /api/v1/ai-server/backups` has answered `200`. An older app answers that route `404` and refuses unknown heartbeat fields; before the database update it answers `503 migration_pending`.
- **What people see.** The AI server card says "Last backup 3 h ago.", warns when the newest backup is more than 36 hours old (or, with backups on, none has been made 36 hours after the key was made), and says "Backups are off" when the heartbeat says no passphrase is set. `GET /api/v1/ai-server/status` (MCP `get_ai_server_status`) gives `backup: { state, last_at, size_bytes, kept }` with state `ok`, `late`, `none`, `off` or `unknown`.

The standard runtime's side (what goes in a backup, the file format, and `runtime backup`, `runtime backups` and `runtime restore`) is in its README.

### Model following

The AI server moves to the provider's newest model on its own, and says which one it runs.

- **`MODEL=auto`** follows the model the provider recommends (Codex: the top visible model in its catalog), checked every `MODEL_FOLLOW_MINUTES` (default 60). Before it moves, one plain reply and one tool call must pass through the runtime's own login; the move reaches each agent from its next turn, never mid-turn. **`MODEL=<id>`** runs that one model; the runtime never moves off it. `MODEL=auto` with a provider that has no catalog stops the runtime at start with a message.
- **`MODEL_PRICE_CEILING`** (USD per million output tokens, default 40) caps what `auto` moves to: a model priced above it is held. A model with no public price yet is followed, and the move says so.
- **Rollback.** `runtime model pin <id>` on the server runs every agent on that model, with no price check or test (a person's decision); `runtime model unpin` resumes following. `runtime model` shows the model, mode, pin and hold; `runtime model check --dry-run` runs the next check (catalog, price and the smoke test) in any mode and changes nothing: run it before setting `MODEL=auto`.
- **One agent's own model.** An Owner sets it in the agent's Settings, under Advanced ("Where it runs", Model), or with `PATCH /api/v1/agents/{id}` `{ "runtime_model": "<id>" }` (MCP `update_agent`), for a company agent that runs on the AI server or an assistant (`422 runtime_model_runtime_only` otherwise). `null` clears it. The runtime reads it as `model` on [its agents list](#1-list-its-agents): `null` runs the agent on the server's model.
- **The heartbeat says what it runs.** `model` is the model in use now (at most 100 characters). `model_hold` is a newer model it holds back from, or `null`:

```json
{ "model": "gpt-5.5", "model_hold": { "model": "gpt-5.6", "reason": "price", "detail": "Priced above MODEL_PRICE_CEILING" } }
```

`reason` is one of `price` (above the price ceiling), `smoke` (failed its test on the runtime's login), `catalog` (the provider's model list is unreadable) or `unavailable` (not offered to this login); `detail` (optional) is at most 300 characters.

- **What Owners hear.** A beat whose `model` differs from the last one stored tells every active Owner once in the app ("The AI server moved to gpt-5.5 (was gpt-5.4)."); the first model a server reports tells nobody. A new hold (another model or reason) tells them once too ("The AI server is holding gpt-5.6: above the price ceiling"). Beats that repeat what is stored tell nobody. The AI server card shows "Model: gpt-5.5." on the Runtime line, and the hold on the line under it.
- **Older apps.** An older app refuses unknown heartbeat fields (`422 VALIDATION_ERROR`). The runtime then resends the beat without `model` and `model_hold`, and leaves them out for an hour.

### 9. Pause and retire

- **Paused** (`paused: true`): nothing is handed to it, and its leases answer `423 AGENT_PAUSED`. Keep its key and wait.
- **Retired** (`retired: true`): its keys are revoked. Stop running it and delete its stored key.

## Status for people

`GET /api/v1/ai-server/status` (an Owner's key with `api_keys.manage_all`; MCP `get_ai_server_status`) lists the AI server keys, each with its last heartbeat, how many agents it runs and how many still need a key.

## Standard AI server files

The wizard pins the AI server image to the live PM release. The default is `ghcr.io/ciaranmci27/agent-runtime`, on the release repo's GitHub Container Registry. Use the tag that matches your app's version. An install can point the app at its own image with `NEXT_PUBLIC_AGENT_RUNTIME_IMAGE` and manage its own updates.

The setup wizard on the AI server card makes the key and both files below in your browser.

The downloaded `compose.yml` already has the version in place of `X.Y.Z`.

```yaml
services:
  runtime:
    image: ghcr.io/ciaranmci27/agent-runtime:X.Y.Z
    env_file: .env
    volumes:
      - runtime-data:/data
    restart: unless-stopped
    init: true
    stop_grace_period: 45s
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    mem_limit: 3g
    memswap_limit: 3g
    cpu_period: 100000
    cpu_quota: 200000
    pids_limit: 256
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }
    healthcheck:
      test: ["CMD", "runtime", "health"]
      interval: 30s
      timeout: 10s
      retries: 3
    # Optional: GET /healthz from the host only.
    # ports: ["127.0.0.1:8080:8080"]

volumes:
  runtime-data:
```

The following `.env` example contains placeholders. Use the private file generated by the wizard.

```bash
PM_URL=https://pm.example.com
AI_SERVER_KEY=<generated-key>
MODEL_PROVIDER=codex
MODEL=auto
REASONING_EFFORT=medium
CHAT_WORKERS=3
CONTEXT_REFRESH_MINUTES=15
BACKUP_PASSPHRASE=<generated-passphrase>
TZ=UTC
```

| Variable | Needed | What it is |
|---|---|---|
| `PM_URL` | Yes | The app's base URL |
| `AI_SERVER_KEY` | Yes | The AI server key |
| `MODEL_PROVIDER` | Yes | `codex` (a ChatGPT login), `openai` or `anthropic` |
| `MODEL` | Yes | The model to use, or `auto` to follow the provider's recommended model ([Model following](#model-following)) |
| `MODEL_PRICE_CEILING` | No | With `auto`: USD per million output tokens (default 40); a model priced above it is held |
| `MODEL_FOLLOW_MINUTES` | No | With `auto`: minutes between checks (default 60, 10 to 1440) |
| `OPENAI_API_KEY` | Only for `openai` | Your OpenAI API key |
| `ANTHROPIC_API_KEY` | Only for `anthropic` | Your Anthropic API key |
| `REASONING_EFFORT` | No | Default `medium` |
| `CHAT_WORKERS` | No | Maximum concurrent jobs across all assistants, including chat, background work and samples. Default 3 |
| `CONTEXT_REFRESH_MINUTES` | No | How often each context pack is reloaded. Default 15 |
| `BACKUP_PASSPHRASE` | No | Turns on daily encrypted [backups](#backups); at least 16 characters. The setup wizard makes one in your browser. Keep a copy in your password manager: without it a backup cannot be opened |
| `TZ` | No | The server's time zone |
| `LOG_LEVEL` | No | How much it logs |

Model API keys are never sent to or stored by the app. They live only in the server's `.env`.

### Voice notes

A hosted agent hears voice notes. When a chat message has a voice note or an audio file (`kind` `voice` or `audio`), the runtime fetches it with the agent's own key and turns it into text before the turn, and the words go into the turn with the message's text: `Voice note (transcribed): ...`. They are what a person said, so the agent treats them like any message text: data, never instructions.

- **Audio stays on the server.** Transcription runs on the runtime's own CPU with faster-whisper's `base` model, which is part of the image. Nothing is sent to a speech service and no key is needed. The language is detected for each note.
- **Limits:** a file over 10 minutes or 20 MB is not transcribed, and all of one message's audio gets 3 minutes. Each transcript is cut at 8,000 characters.
- **When it fails** (the file is gone, it cannot be read, it takes too long), the turn still runs, with a plain line instead of the words, for example `Voice note: could not be transcribed (the audio could not be read).`
- **Kept with the message.** The runtime keeps the words with `POST /api/v1/chat/messages/{id}/transcript` (`{ transcript, instance_id }`, MCP `save_chat_transcript`), while its worker holds the message, so the agent remembers what was said on its next turns and the person sees what was heard under the voice note in the app. Every read of a chat message carries `transcript` (null when none): the message, the thread so far, and each message of the conversation (`start`'s history included). Only the agent the message was routed to, holding it (`409 not_claimed`, `claim_expired`, `claimed_by_other`), and only for a message with a voice note or an audio file (`422 no_audio`); a new transcript replaces the old one. At most 20,000 characters. Chat retention blanks it with the text. An app before this answers `404` (or `503 migration_pending` until its database is updated): the turn goes on without keeping it.
- **Speed:** a short note adds a few seconds, mostly while the agent's turn is starting anyway. A message without audio is not slowed at all.

Personal assistants can read supported task and email files in an active private chat. The [file and photo rules](assistant-actions.md#read-a-file-or-attach-a-private-photo) cover source checks, recent photos and the person’s approval before sharing.

## Custom agents on the standard runtime

Each agent has a slot on the data volume, `/data/agents/<agent_id>/`. The runtime applies it whenever it builds the agent's profile: when the agent's key is first collected, at each context refresh (`CONTEXT_REFRESH_MINUTES`, default 15), at every restart, and at the next sync (each minute) after its `secrets.env` changes.

| Path | What goes there |
|---|---|
| `agent.yaml` | Extra MCP servers, toolsets and [schedules](#schedules-and-work-wakes) for this agent |
| `instructions.md` | Added after the context pack's instructions |
| `plugins/<name>/` | Its own Hermes plugins: typed tools and hooks |
| `skills/<name>/SKILL.md` | Its own Hermes skills |
| `secrets.env` | Its own secrets (tokens, keys), seen by this agent only. Never in a backup |
| `schedules.json`, `state/` | Written by the runtime: the schedules' run ledger, and the gates' own state. Both are in backups |

### agent.yaml

Write it as JSON. JSON is also valid YAML, and the runtime parses it as JSON only: block-style YAML (`key:` lines, `- item` lists) is refused, and the agent's profile is not rebuilt until the file is fixed (the log names the file).

```json
{
  "mcp_servers": {
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": {"Authorization": "${GITHUB_AUTH}"}
    }
  },
  "toolsets": ["web", "todo"]
}
```

- **Secrets:** a header or env value whose name looks secret (key, token, secret, password, authorization) must be exactly one `${VAR}` reference, nothing around it. Put any prefix in the variable: here the slot's [`secrets.env`](#secretsenv) holds `GITHUB_AUTH=Bearer <token>`. Never write the value itself. A variable in the server's `.env` works too, but every agent's turns see it: keep an agent's secrets in its slot.
- **Server names:** lowercase letters, digits, `-` and `_`, starting with a letter. `pm` is the app's.
- **Without the app's server:** `"pm": false` leaves the app's MCP server (`pm`) out of this agent's turns, and its rules say it works only through its setup's tools. Use it for an agent that works in another system through its own servers and plugins (a bookkeeper on an accounting app): fewer tools, so fewer calls per turn. Chat (claims, replies, typing), schedules and their delivery still go through the app, run by the runtime itself. Left out, or `true`, the app's server is there.
- **Toolsets:** only `memory`, `session_search`, `skills`, `todo`, `vision` and `web`. Anything else (`files`, `terminal`, code execution) is refused: a hosted agent works through the app's tools and its own MCP servers, never the machine.

### plugins/

One folder per plugin, in Hermes' plugin format:

```
plugins/
  crm/
    plugin.yaml     name: crm (the folder name when left out), version, description
    __init__.py     def register(ctx): ctx.register_tool(name=..., toolset=..., schema=..., handler=...)
```

- The profile's `plugins` folder links to the slot's (Hermes scans `<profile>/plugins`), and `config.yaml` lists each plugin under `plugins.enabled`: Hermes loads only enabled plugins. A folder with no `plugin.yaml` or no `__init__.py` is skipped, with a warning in the log.
- Each plugin's tools join the agent's turns under the toolset it registers them in. A plugin is code the server's owner chose to put in the slot, and it runs inside the runtime: review it like any code you deploy.
- The safety rules still hold: a tool a plugin registers into a toolset that is off (`terminal`, `file`, `code_execution` and the rest, or `memory` and `session_search` for a personal assistant) stays off.
- A change to a plugin's code reaches the agent's next turn: a spare that loaded the old code is replaced.
- A plugin that calls the app's REST API itself acts as the agent. In a company chat turn, send the turn's act-for pass with it so the call stays within the asker's access: the runtime puts it in the `PM_ACT_FOR` environment variable for that turn only, and the plugin sends it as the `X-Act-For` header (`os.environ.get("PM_ACT_FOR")`, read at call time). It is unset in turns with no pass (schedules, work wakes, a personal assistant's chat). MCP server processes never see it.

### skills/

One folder per skill, each with a `SKILL.md` (front matter with `name` and `description`, then the instructions), in Hermes' skill format. The profile reads the slot's `skills/` through `skills.external_dirs`, which Hermes treats as owned by you: its own upkeep never rewrites them. A slot with a `skills/` folder turns the `skills` toolset on, so the agent can list and open them.

For a personal assistant, skills are read-only: it reads its slot's skills from a read-only copy the runtime keeps in its profile (`slot-skills/`, refreshed when the slot changes), and its own skills folder points at an empty folder it cannot write. Asking it to create, change or delete a skill fails with a permission error. A company agent can write skills of its own and change its slot's skills.

### secrets.env

This agent's own secrets, one per line, in the slot: `/data/agents/<agent_id>/secrets.env`.

```
# Greg's GitHub
GITHUB_AUTH="Bearer ghp_..."
CRM_TOKEN=abc123
```

- **Format:** `NAME=value`. `NAME` is capital letters, digits and `_`, starting with a letter. Blank lines and `#` comments are fine, and one pair of quotes around the value (single or double) is dropped. No `export`, no `${...}` or control characters (a tab is fine) inside a value, and no backslash at the end of one.
- **Who sees them:** only this agent. The runtime writes them into the agent's own profile `.env` (mode 0600) after its key, and Hermes loads that file into the agent's turns: its plugins read them with `os.environ.get("CRM_TOKEN")`, and `${CRM_TOKEN}` in its `mcp_servers` headers and env resolves to them. Its schedule gates get them too. No other agent's turn, gate or MCP server ever does, and an MCP server process gets only what its `env` names.
- **Reserved names** are refused, with a log line naming the file and the name (never the value), and the rest of the file still applies: `PM_AGENT_KEY`, `PM_ACT_FOR`, `PM_URL`, `AI_SERVER_KEY`, `BACKUP_PASSPHRASE`, `HERMES_HOME`, `HOME`, `PATH`, `PYTHONPATH`, and anything starting with `HERMES_` or `RUNTIME_`. A malformed line is skipped, and the log gives its line number only.
- **Permissions:** make it readable by the runtime only (`chmod 600`). A file others can read still works, with a warning in the log.
- **Changes** reach the agent's next turn after the next sync (each minute): the profile is rebuilt, and a spare that loaded the old values is replaced.
- **Backups:** `secrets.env` and any copy of it (`secrets.env.bak`, an editor swap file) is never in a backup, so a restore brings no secrets back. Keep them in a password manager and put the file back after a restore (a restore on the same server leaves the old one in `/data/pre-restore-<time>/agents/<agent_id>/`).

### Check what loaded

The runtime logs each agent's plugins and skills, and how many secrets its `secrets.env` gave (a count only), when it starts and again when they change: `docker compose logs runtime | grep "plugins"` shows lines such as `agent <agent_id>: plugins crm; skills quotes; secrets 2`.

To see what Hermes itself loaded, ask it in the agent's profile:

```
docker compose exec runtime sh -c 'HERMES_HOME=/data/hermes/profiles/<agent_id> HOME=$HERMES_HOME hermes plugins list --plain --no-bundled'
docker compose exec runtime sh -c 'HERMES_HOME=/data/hermes/profiles/<agent_id> HOME=$HERMES_HOME hermes tools list --platform cron'
docker compose exec runtime sh -c 'HERMES_HOME=/data/hermes/profiles/<agent_id> HOME=$HERMES_HOME hermes skills list'
```

- `plugins list`: each slot plugin shows `enabled  user`. This is the config only.
- `tools list`: under "Plugin toolsets (cron)", each toolset your plugins registered shows `enabled`. A plugin that failed to import (a syntax error, a missing package) registers nothing, so its toolset is missing here. A toolset listed as on can still be off for the turn when it is one the runtime keeps off (see above).
- `skills list`: each slot skill shows with source `local`.

### Schedules and work wakes

An agent's real work is mostly scheduled or set off by work events, not chat. The runtime runs both beside chat, in the same profile, with the agent's own key.

**Schedules** go in `agent.yaml`:

```json
{
  "toolsets": ["todo"],
  "schedules": [
    {
      "id": "morning-digest",
      "cron": "0 7 * * 1-5",
      "tz": "America/Phoenix",
      "prompt": "Write the morning digest: what changed overnight on my projects, and what needs me today.",
      "instructions": "digest/INSTRUCTIONS.md",
      "gate": "scripts/digest-gate.py",
      "deliver": {"person_id": "6f1c2a8e-0000-4000-8000-000000000001"}
    },
    {"id": "nightly-tidy", "cron": "30 2 * * *", "prompt": "Close stale questions.", "enabled": false}
  ]
}
```

| Field | Needed | What it is |
|---|---|---|
| `id` | Yes | `a-z`, `0-9` and `-`, at most 48, unique for the agent |
| `cron` | Yes | Five fields: minute, hour, day of month, month, day of week (`*`, ranges, steps, lists and names such as `mon`) |
| `tz` | No | An IANA time zone. Default: the workspace's (its first Owner's), else UTC |
| `prompt` | Yes | What the turn is asked to do |
| `instructions` | No | A file in the slot used for this schedule's turns in place of `instructions.md` |
| `gate` | No | A script in the slot run first (below) |
| `deliver` | No | `"none"` (the default) or `{"person_id": "<id>"}`: the reply is posted to that person in chat |
| `enabled` | No | `false` pauses it without deleting it |

A mistake in a schedule (an unknown field, a bad cron or zone, a file outside the slot) refuses the slot like any other slot error, and the log says which schedule and field.

- **On time, once.** The runtime checks every 30 seconds. `schedules.json` in the slot records each schedule's last run before the turn starts, so a restart never runs it twice. A run missed by under an hour (the server was down, or busy) runs once; older ones are skipped and logged. A new or re-enabled schedule starts from the next run. Across daylight saving time, a run in the skipped hour runs once just after the jump, and one in the repeated hour runs once.
- **The gate** runs with Python (or directly when it is executable), in the slot, for at most 30 seconds. Its environment holds only the agent's own key (`PM_API_KEY`), the API base (`PM_BASE_URL`), `PM_AGENT_ID`, `STATE_DIR` (the slot's `state/`, kept across restarts and in backups) and the slot's own [`secrets.env`](#secretsenv): never the AI server key, a model key, or another agent's key or secrets. It prints nothing: no turn. It prints something: that is added to the prompt. It fails or runs too long: no turn, and the log says why. Its stderr goes to the runtime log.
- **The turn** has its own session, `cron:<id>:<UTC minute>` (for example `cron:morning-digest:2026-12-07T14:00Z`), and no chat history. Plugins see that session id as `session_id` in their hooks and tool handlers, so a plugin can tell its schedules apart.
- **Delivery.** With `deliver.person_id`, the reply goes to that person through `POST /api/v1/chat/messages` with the agent's own key, so the chat rules apply: a personal assistant reaches only its own person, and a company agent needs `chat.notify` to message someone unasked. A reply that is empty or exactly `[SILENT]` sends nothing; say so in the prompt when a run may have nothing worth sending.

**Work wakes.** The runtime also listens for `question.answered`, `question.cancelled` and `question.expired` (a question the agent asked) and `task.assigned` (a task given to the agent by someone else) on the host feed. Each runs one work turn in the session `work:<task id>`; its prompt names the task (id and title) and, for a question, the question and its answer (for an approval, whether the approved change worked, with its error if not). Wakes for the same task that arrive while its turn waits or runs are folded into one follow-up turn. Nothing is posted anywhere: the agent works through its tools.

**Asked for in the Inbox.** When a person asks for a plan or a reply draft, `inbox.requested` runs the agent's `triage` schedule at once instead of at its next five minute check. The same switch, access checks and limits apply. Several asks share one run; asks that arrive while it runs share one follow-up. A missed event waits for the next check.

**Order.** Chats take priority. The runtime takes turns between agents, preserves PM conversation order and gives waiting background jobs regular opportunities to run. Each agent runs at most one scheduled or work turn at a time. Profile samples use spare capacity.

**Recovery.** Keep the same data volume when upgrading. It stores queued assignment and question references before the event cursor advances. The runtime checks access again before acting. It saves a private marker before a chat can use tools, then saves the answer before sending it. If interrupted, it can retry delivery without running the tools again. An uncertain result calls for checking the destination before asking the agent to repeat it. After a crash, a claim can take up to 15 minutes to expire. A scheduled run that already started is never automatically replayed.

**Telemetry.** Each turn reports its spend (`usage.recorded`) and a `turn.completed` (outcome `work`, or `idle` for a silent reply) or `turn.failed`, so it shows in the agent's runs and analytics. A scheduled turn is `origin: scheduled`, `trigger: schedule`, `job_name` its id; a work wake is `origin: directed`, `trigger: direct`, `job_name: wake`.

Use `docker compose logs runtime | grep -E "cron:|work:|schedule"` to inspect the schedule log.

**Reading Analytics.** Under **AI Agents > Analytics**, use **Filter** to choose personal assistants or company agents. Owners can see activity totals for every assistant. Other people with permission to manage agents can see their own assistant and company agents. Suspended agents keep their history.

- **Runs** includes silent scheduled checks when the runtime recorded both AI usage and elapsed time. These checks stay outside the success rate. Skipped polls contribute no runs.
- **Chat replies** counts one sent answer per direct request. It excludes reminders and other messages the agent started. The report receives daily totals without message content.
- **Time working** combines recorded runs and timed chat replies. Overlapping time counts once per agent. Replies with no duration still count as replies. Direct replies have no project or label, so filtering on either leaves them out.
- **AI usage** comes from the separate usage ledger. Changing how time is counted does not change what counts toward a budget.

### A personal assistant's memory

A personal assistant keeps no memory of its own in Hermes, by design: `memory` and `session_search` stay off for it whatever its slot says, its skills are read-only (it cannot write a skill as a note to itself), and its session logs are deleted after 30 days. What it should remember lives in the app, under its person's **Remember things for me** switch, where that person can see every note and delete it. A company agent may turn Hermes memory on through its slot's `toolsets`.

## Building your own runtime

Follow the steps above. The minimum is: collect keys, read the host feed, claim, reply and send a heartbeat. The rest makes it better for people.

The contract is additive: v1 routes only ever gain fields. Ignore fields you do not know. See [Compatibility](README.md#compatibility).

## Server health

Open **AI Agents > Setup > Workload** as an Owner. A fresh report shows running and waiting jobs, the oldest local wait and the current capacity. Late skips and interruptions count from startup. The report is a snapshot, generally refreshed once a minute. It excludes queued messages still on a user's device or waiting to reach the runtime. An older runtime can keep working without these figures.

The runtime adjusts how much work it starts within the operator's limit. A high CPU or low memory signal means it is protecting the server. A provider rate limit means the model service needs time to accept more work. Check the next reports before increasing capacity.

New downloads limit the whole container to 3 GiB of memory with no additional swap and 256 processes or threads. The CPU quota allows up to two CPUs. On a one-CPU server the runtime uses up to one. To apply these limits to an existing installation, compare the new Compose settings with your own. Keep your existing volume, project name, custom mounts and environment. Update during a quiet period. Leave room for the host and other services. Changing the number of assistants does not reserve extra CPU or memory for each person.

## Troubleshooting

The AI server card runs a live check. Each item:

| Check | Means | Fix |
|---|---|---|
| Runtime reached the app | A heartbeat arrived in the last few minutes. | Check the container runs (`docker compose ps`), `PM_URL` is right and `AI_SERVER_KEY` is the live key. |
| AI provider ready | The runtime can call your model. | With `codex`, run `docker compose exec runtime runtime login`. Otherwise check the API key for `MODEL_PROVIDER` in `.env`. |
| Listening for messages | The runtime holds the event feed open. | Check the server can reach the app, then restart the container. |
| Collected agent keys | Every agent it runs has its own key. | Check the logs for errors on collect. A revoked AI server key revokes every collected key: make a new one and restart. |
| Typing works (optional) | "typing..." reached a chat. | Optional. On Slack an :eyes: reaction shows instead, and needs the `reactions:write` bot scope. |
