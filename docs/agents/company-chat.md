# Company chat

For admins and harness builders. The company bot puts company agents (an "Ops AI", a "Finance Bot") in Slack, Telegram or Discord channels and DMs. Whoever asks is the person the agent works for on that message: it never does more than both the agent and that person may.

Personal assistants use the other bot, the personal one: [Assistants](assistants.md). Each kind needs its own Slack app, Telegram bot or Discord application; you can have both.

## Connect

AI > Setup > **Chat** > **Add chat** > **Company AI (channels and DMs)**. Owners only. Bot tokens are stored encrypted.

**Slack**

1. At api.slack.com/apps, create an app for your workspace, separate from the personal assistants app.
2. Under OAuth & Permissions, add the bot scopes `chat:write`, `chat:write.customize`, `im:history`, `im:write`, `channels:history`, `groups:history`, `channels:read`, `groups:read`, `files:read` and `reactions:write`, then install it. Changed the scopes later? Reinstall the app.
3. Under App Home, turn on the Messages Tab.
4. In the app, choose Slack, paste the Bot User OAuth Token and the Signing Secret, and press **Connect**.
5. Copy the **Request URL**. In Event Subscriptions, paste it and subscribe to the bot events `message.im`, `message.channels` and `message.groups`.
6. Invite the bot to each channel it should hear: `/invite @your-bot`.
7. Optional, to answer questions and approvals from Slack: under Interactivity & Shortcuts, turn Interactivity on and paste the **Interactivity Request URL** the connection shows. Then turn on **Answer buttons in Slack** on the connection (or `PATCH /api/v1/chat/connections/{id}` with `answer_buttons: true`). Until then the message comes with its link only.

`chat:write.customize` lets each reply carry the agent's own name and avatar. `im:write` lets a reply go privately by DM. `channels:read` lets you map a channel by its name. `reactions:write` puts an :eyes: reaction on a request while an agent works on it (without it, nothing shows and nothing fails).

**Telegram**

1. Make a bot with @BotFather (`/newbot`) and add it to your groups.
2. To hear every message in a group (listen all, below), send BotFather `/setprivacy` and choose **Disable**. Otherwise Telegram only sends the bot commands, replies to it and mentions of it.
3. In the app, choose Telegram, paste the token and press **Connect**.

Telegram has no per-message name: replies keep the bot's name. To give an agent a chat of its own, connect one more company bot and make that agent its default. You can add as many as you like. A bot sends its messages to one place, so connecting one here stops whatever used it before.

**Discord**

Discord needs one extra piece the others don't. A Discord bot hears ordinary messages only over Discord's Gateway, a live websocket, and the app's host (Vercel) cannot keep one open. So you run a small relay, shipped in the repo at `relay/discord/`, on any server you control. It holds the Gateway and posts each message to the app, signed. Full guide: [relay/discord/README.md](../../relay/discord/README.md).

1. At discord.com/developers/applications, create an application, separate from the personal assistants one.
2. On its Bot page, turn on **Message Content Intent**, then press **Reset Token** and copy the token.
3. In the app, choose Discord, paste the token and press **Connect**.
4. Copy the **relay secret** (shown once) and the **relay address**. Lost the secret? **New relay secret** on the row makes another; the old one stops working.
5. Invite the bot with **Invite the bot to your server**. It asks for View Channels, Send Messages, Read Message History, Send Messages in Threads and Manage Webhooks.
6. Run the relay with `DISCORD_BOT_TOKEN`, `PM_INBOUND_URL` and `PM_RELAY_SECRET` (one Docker or Node command). The row reads **Waiting for relay** until the relay says hello, then **Connected**. It checks in every 5 minutes; a relay that goes quiet for 15 minutes reads **Not receiving** until it is back.

Manage Webhooks lets each reply carry the agent's own name and avatar: the app makes one webhook per channel the first time an agent answers there and keeps it, encrypted, with the bot token. Without it, replies come from the bot with the agent's name in bold on the first line. A thread's messages count as its parent channel's, so a mapped channel's threads route the same way.

## In the app

The app is one more chat channel, with nothing to connect: people press **Ask** in the sidebar (or Cmd+J on a Mac, Alt+J elsewhere), or choose **Open full screen** in the chat panel, and write to their assistant or any company agent they may reach. A company agent is reachable when chat is on for it and its audience, orchestrator and ask-first rules let that person use it (the same check as every other door; an ask-first agent asks its managers once and says so in the conversation).

For the harness nothing changes: the message is `chat.message` with `provider: "app"` (`connection_kind` personal for an assistant, company otherwise, `channel.direct: true`). Read it, claim it, show typing and reply exactly as for Slack or Telegram. A company request's `act_for` is `{ "provider": "app", "external_id": "<the person's member id>", "workspace_id": null }`: mint the pass with it as usual (the same 30-minute rule). Sent from a task or project, the message carries `context` (`kind`, `id`, `name`, `path`), also said at the end of its `text`. In the app, a claim or a typing call (`repeat_after_seconds` 8) shows "<Agent> is working" until the reply lands.

A person's timeline with an agent merges their DMs with it on every channel (the app, Telegram, Slack and Discord DMs; never channel talk), each message marked with its channel. Replies go back where the question was asked. Optionally (the settings button in full-screen chat), an answer to a message sent from the app also goes to the person's linked chat app when they have not had that conversation on screen for a minute: only the answer, under the agent's name, with a link back; never what they typed. People's routes: `/api/v1/chat/app/*` (MCP `send_app_chat_message`, `list_app_chats`, `get_app_chat` and the rest), people only.

### Let people chat with an agent

One switch decides it: **People can chat with this agent**, on the agent's page (Overview, and Connections under Chat) and in the New agent wizard. An Owner turns it on and off. While it is on, the agent works on behalf of whoever asks, within what both of them may do.

- A new agent the AI server runs has it on, unless you turn it off while creating it.
- An agent nothing answers for has no switch, only what to do first: run it on the AI server, or connect its own host.
- Over the API: `chat: true` on `POST /api/v1/agents/hire` or `PATCH /api/v1/agents/{id}` (MCP `hire_agent`, `update_agent`). `GET /api/v1/agents/{id}` answers `chat` as `{ on, answers, issue, can_change }`.

Under it sit two permissions, each on the agent and on the key it works with: `agents.act_for` and `notifications.manage_own`. The switch sets them together. Off takes `agents.act_for` away. A host that only polls its messages, with no webhook, is not seen until it first answers: turn chat on over the API once.

## Choose the agents

On the connection, **Choose agents**:

- Only company agents (not personal assistants).
- Chat must be on for each ([Let people chat with an agent](#let-people-chat-with-an-agent)). Without it the app refuses it (`422 agent_cannot_act_for`). The picker marks those agents, with **Turn it on** beside each.
- One is the **default**: DMs to the bot go there.

## Map channels

Type a channel's name (`#finance`, or a public Telegram group's `@name`) or paste its id (`C0123ABC`, `-100123...`, or a Discord channel id from Copy Channel ID), pick an agent and what it hears. A private group has no name to look up: mention the bot there once, then pick it from **Heard lately** under the field:

| Listen | What is recorded |
|---|---|
| **Mentions only** (default) | Only messages that mention the bot or name an agent. |
| **Every message** | Every message, as context for the mapped agent. A mention is still a request. |

Removing an agent from the connection removes its channel mappings, in one step (the dialog names them first).

## Who gets a message

In this order:

1. **An agent named with @** ("@Finance Bot what is our cash?"), in a DM or any channel: a request to that agent.
2. **A DM to the bot**: a request to the default agent.
3. **A mapped channel**: a mention of the bot is a request to the mapped agent. With **Every message**, anything else is context for it.
4. **A mention of the bot in an unmapped channel**: a request to the default agent.
5. Anything else is ignored and not recorded.

A request with nobody to take it (no default set) gets "No AI is set up to answer here yet. Ask your admin."

## Requests and context

- **A request** (`is_request: true`) is from a linked, verified, active person. That person is the principal: the agent acts for them.
- **Context** (`is_request: false`, status `context`) is the rest of a listening channel. It is never a request, never answered (`409 not_a_request`) and needs no marking. It tells the agent what was said.

People not linked yet:

| | |
|---|---|
| Asking in a DM | A one-time link to connect their account (at most once an hour), as for personal chat |
| Asking in a channel | "Message me directly to connect your account.", in the message's thread. No link where others read it. |
| Chatting in a listening channel | Recorded as context with their provider id and no person. Never acted on. |

## Privacy

Channel context is chat like any other: stored in the app with the same privacy as personal chat.

- Only the agent it was recorded for can read it, with its own key. Any other agent reads it as missing (404).
- Webhooks carry ids only, never text. Text never reaches the app's logs.
- Only channels an Owner set to **Every message** are recorded beyond mentions.
- Disconnecting the connection deletes its chat history in the app.

## What the harness receives

The harness is the server that runs the agent. Choose **Run it on the AI server** when you create the agent and your AI server does all of this for it: [AI server setup and technical reference](runtime.md).

`chat.message`, on a webhook endpoint filtered to the agent (`member_id`). Ids only. Full payload: [WEBHOOKS.md](../../WEBHOOKS.md).

```json
{
  "type": "chat.message",
  "data": {
    "message": { "id": "6f1e...", "provider": "slack", "connection_kind": "company", "conversation_id": "C0FIN", "thread_id": null, "external_message_id": "1732550000.000100", "external_user_id": "U0ANA" },
    "agent_id": "a1a1...",
    "is_request": true,
    "route": "channel",
    "channel": { "id": "C0FIN", "name": "#finance", "direct": false, "mapped_agent_id": "a1a1...", "listen": "all" },
    "thread": { "id": null, "message_ids": ["5d0a..."] },
    "person": { "id": "98b9...", "name": "Ana Lopez" },
    "act_for": { "method": "POST", "path": "/api/v1/delegations", "body": { "provider": "slack", "external_id": "U0ANA", "workspace_id": "T0ACME" } },
    "read": { "method": "GET", "path": "/api/v1/chat/messages/6f1e..." },
    "reply": { "method": "POST", "path": "/api/v1/chat/messages/6f1e.../reply" }
  }
}
```

No webhook? Poll `GET /api/v1/chat/messages` (MCP `list_chat_messages`); `?status=context` lists context.

## How the harness answers

1. Read the text: `GET /api/v1/chat/messages/{id}` (MCP `get_chat_message`) with the agent's key.
2. If `is_request` is false, stop: it is context.
3. Mint a pass for the sender with the `act_for` body: `POST /api/v1/delegations`. Send its token as `X-Act-For` on every call made for them, so a project they cannot open stays closed to the agent too. See [Acting for a person](identity-and-access.md#acting-for-a-person).
4. While you work, show it. Claiming the message or conversation (`claim_chat_message`, `claim_chat_conversation`) shows the person the agent is working: "typing..." on Telegram and Discord, an :eyes: reaction on Slack. Typing lasts only about 5 seconds on Telegram and 10 on Discord, so the worker repeats `POST /api/v1/chat/conversations/{id}/typing` (MCP `send_chat_typing`, with the message's `chat_conversation_id`) every `repeat_after_seconds` from its answer (4 on Telegram, 8 on Discord) until it replies. A call within 3 seconds of the last answers `sent: false, reason: rate_limited`; Slack answers `sent: false, reason: not_supported` (its reaction stays until the reply swaps it for a tick, or handled or release takes it off). A provider error never fails anything.
5. Reply: `POST /api/v1/chat/messages/{id}/reply` (MCP `reply_in_chat`) with `X-Act-For`. Without it: `403 act_for_required`; with a pass for someone else: `403 act_for_mismatch`.

```json
{ "text": "About 40k in checking.", "also_send_to_channel": false, "private": false }
```

- In a channel the reply goes in a thread under the message, under the agent's name and avatar (Slack).
- `also_send_to_channel: true` also shows it in the channel (Slack `reply_broadcast`).
- `private: true` sends it to the sender by DM instead.
- On Discord, a reply to a channel message shows in the channel: as a reply to it (from the bot, the name in bold) or, through the channel webhook, under the agent's name with a mention of the asker, since a webhook cannot reply to a message. Discord has no `reply_broadcast`, so `also_send_to_channel` changes nothing there. Inside a thread it answers in the thread.
- In a DM it answers in place.

## Starting a conversation

A company agent can post first: a daily report in its channel, an alert to the person it works for. `POST /api/v1/chat/messages` (MCP `send_chat_message`).

```json
{ "channel": "#finance", "text": "Cash at close: 41,200.", "link": { "url": "https://pm.example.com/reports/cash", "label": "Open the report" } }
```

Who it may reach:

| Where | Rule |
|---|---|
| A channel | Only a channel mapped to the agent on a company connection that lists it. Being the default agent does not widen this: the default answers DMs, it does not post wherever it likes. Map the channel to it. Otherwise `403 channel_not_allowed`. |
| A person's DM (`person_id`) | Only an active member with a verified linked account on that connection, and only when they wrote to the agent in the last 30 minutes (a pass naming someone else is `403 act_for_mismatch`), or unasked with **Message people unasked** (`chat.notify`) on both the agent and its key (`403 chat_notify_required`). No role holds `chat.notify` by default: an Owner grants it to the agent under Team > Roles & permissions and adds it to the key. |

- Each connection allows 60 started messages an hour per agent and 20 an hour per recipient, a person or a channel, whichever agents send (`429 chat_rate_limited`).
- A paused or on-hold agent cannot send (`423`, like other writes).
- It goes under the agent's own name and avatar where the provider allows, as replies do. `link` shows as a Slack link, a Telegram button under the message or a Discord link.
- When several connections reach the person, it goes from one they have written to, and of those the one where the agent is the default. (A Telegram bot cannot message somebody who never opened it.) Send `connection_id` or `provider` to choose another; when that leaves no single one, the call answers `409 choose_connection` with the options.
- It is recorded as a started message (no webhook event). A reply to it comes back to the same agent as a request, route `reply`, with `in_reply_to` naming it: in its thread (Slack), quoting it (Telegram, Discord), or in a DM the next messages after it, until a day passes with no word or the person names another agent.
- Approve and reject buttons are not offered yet: send a `link` to the approval instead.

## Replies that quote

A message that replies to another in Telegram or Discord reaches the agent with the words it replies to (in Telegram, the part the person picked), cut to 1,000 characters. They come before the message as `> Ana wrote:` and quote lines, in every read of its text, and in `quotes` (`message_id` is null when that message was not routed to this agent in that chat). They are never part of the person's own words: an agent named only in a quote is not addressed. Slack replies stay in their thread, so nothing is quoted. Chat retention clears the quoted words with the text.

## Files

People can send the bot photos, voice notes, audio, video and documents (Telegram, Slack and Discord). The message lists them as `attachments` (`index`, `kind`, `name`, `mime_type`, `size`, `duration_seconds`, `download`); `chat.message` says `has_attachments` and `attachment_count`. A file with no words is still a request. A caption is the message's text.

The app stores only the provider's reference, never the bytes. The agent fetches a file with `GET /api/v1/chat/messages/{id}/attachments/{n}` and its own key; the app gets it from the provider and streams it through, so the bot token and the provider's address never leave the server. Only the agent the message was routed to can fetch it. Files over 20 MB are refused (`413 attachment_too_large`). Slack needs the `files:read` bot scope for this. Chat retention forgets file references with the text, and a voice note's transcript (kept with `POST /api/v1/chat/messages/{id}/transcript`) with it.

## When the agent will not answer

If the agent is paused (on its agent page, or every agent paused), the app says so once per chat until it is back: "Ops AI is paused for now. It will reply when it's back." The message is still recorded and sent to it.

If it is suspended, never connected, or its host stopped reporting: "Ops AI can't answer right now. Try again later." A suspended agent is never sent the message.

In a channel the line goes in the message's thread.

## Answering from chat

A person who turned on chat in Settings > Notifications gets each question or approval asked of them as a message from the workspace bot, with buttons: **Approve** and **Reject**, or the question's choices (up to five). Pressing one answers it as that person, checked exactly as in the app, and the message changes to what happened ("Approved: Deploy 214 redirect rules"), or to "Already answered by Mia." when someone got there first.

- Telegram: works on every connection (a connection made before buttons asks Telegram for presses the first time it sends some). Slack: only once **Answer buttons in Slack** is on (after the Interactivity Request URL is pasted); off by default, and until then the message comes with its link only. Discord: the message comes with a link, no buttons.
- Each button works once, for the person it was sent to, from their own linked account, for 7 days or until the question closes. Telegram presses are checked with the connection's secret token, Slack's with the signing secret and Slack's five-minute window.
- An approval's message says what is approved, its summary and every detail row whole, above Approve and Reject. When that does not fit one message (Telegram 4096 characters, Slack 3000), it comes with its link only and is approved in the app.
- A question's choices are one button per row in Telegram, so they read on a phone.
- No buttons for a written answer, more than five choices or a template draft to review: those open in the app.
- Someone suspended cannot answer from chat, whatever is still open.
- An approval decided this way reads `decided_via: "chat"`.
