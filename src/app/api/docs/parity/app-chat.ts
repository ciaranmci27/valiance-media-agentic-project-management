import type { EndpointDoc } from '../docs-data';

const OWN = ["notifications.manage_own, on a person's own key or connected AI tool (agents are refused), with the AI agents module on"];
/** quote_of keeps working at least three releases after quotes arrived (docs/agents/README.md, Compatibility). */
const QUOTE_OF_REMOVAL = 'no sooner than three releases after quotes (2.0.86) arrived';
const QUOTE_OF_IN = { name: 'quote_of', replacement: 'quotes: [{ message_id, excerpt, note }], each part of a message it quotes with its own reply', removal: QUOTE_OF_REMOVAL };
const QUOTE_OF_OUT = { name: 'quote_of (on each message)', replacement: 'quotes: [{ message_id, excerpt, note, from, author }], in order; quote_of is the first one\'s message_id', removal: QUOTE_OF_REMOVAL };
const AGENT_ID = { name: 'id', type: 'uuid', required: true, description: 'The agent (from GET /api/v1/chat/app/conversations)' };

/** In-app chat: a person talks to their assistant and the company agents they may reach, from inside the app (lib/chat/app.ts). */
export const APP_CHAT_ENDPOINTS: EndpointDoc[] = [
  {
    method: 'POST', path: '/api/v1/chat/app/messages', group: 'Chat', scopes: OWN,
    description: "Write to an agent from the app, as the Ask panel does: your own assistant, or a company agent you may reach (chat is on for it: chat on GET /api/v1/agents/{id}; and its audience, orchestrator and ask-first rules let you). A connected AI tool writes to its person's own assistant only (403 own_assistant_only). The agent hears it as any chat message: chat.message on its event feed and webhook with provider app, read with GET /api/v1/chat/messages/{id}, claimed, typing shown in the app, answered with POST /api/v1/chat/messages/{id}/reply. A company agent mints its pass with the message's act_for ({ provider: 'app', external_id: <your member id> }). Answers 201 { message, delivery, notice }: delivery sent, held (your assistant is paused: it gets it on resume), awaiting_approval (its managers were asked first) with notice, the line the app shows in the conversation (null while the agent cannot connect: the conversation already says so). 404 for an agent that is not yours to write to; 403 agent_not_available (its audience or orchestrator leaves you out), agent_cannot_act_for, agent_suspended; context, a ref or a quote_of you cannot open reads as missing (404), nothing recorded. The agent reads refs and quotes on the message, every ref listed at the end of text, and each quote in text as \"> <author> wrote:\" quote lines with its reply under it, before the general message. Each quote must be in a message of your own conversation with this agent, matched on its letters and digits (case, spaces, punctuation and Markdown aside), or in an email you can read (source inbox), else 422 quote_not_found, nothing recorded; quotes too long to store together (replies full of characters JSON escapes) are 422 quotes_too_long. A ref the agent's own access does not reach goes to it as its kind and id only (agent_can_open: false, name \"(an item you can't open)\", no path), never its name, also in context and that line. Agents are refused (403 people_only): an agent never writes as a person. Never logs the text. MCP: send_app_chat_message.",
    body: [
      { name: 'agent_id', type: 'uuid', required: true, description: 'The agent you write to' },
      { name: 'text', type: 'string', required: false, description: 'The general message. At most 8000 characters with the replies under quotes; may be empty when files are sent or a quote has a reply' },
      { name: 'context', type: 'object', required: false, description: '{ task_id }, { project_id } or { conversation_id } (an Inbox email or meeting): what it is about, one you can open. The agent reads it as context and at the end of text. About an email, it also reads its newest message id and what waits on its plan (at most 12 lines: item id, kind, title, date, person), as they are when it reads, and may open that one conversation and change its plan for you for 24 hours, when you and it may both do so in that inbox' },
      { name: 'refs', type: 'array', required: false, description: 'At most 5 [{ kind: task, project, initiative or person, id }] it points at (@-mentions), each one you can open (GET /api/v1/chat/app/refs). The first task or project is its context when context is left out' },
      { name: 'quotes', type: 'array', required: false, description: 'At most 5 [{ message_id, excerpt, note }]: parts of messages in your conversation with this agent it quotes, in order. Or words from an email, meeting notes or a transcript you can read: { source: inbox, thread_id, message_id (the email\'s), excerpt, note }, stored with inbox_message_id (message_id is then null) and its sender, or who said it, as author; the agent reads them marked as quoted from an email, not as a request. excerpt is the quoted words as plain text (1 to 1000 characters, its first occurrence in the message text or in one reply under one of its own quotes, never in the words it quotes; a cut one may end with ...); note is your reply tied to that quote (may be empty). Stored with who wrote each (from, author)' },
      { name: 'quote_of', type: 'uuid', required: false, description: 'Deprecated: use quotes. A message of this conversation it quotes whole, taken as one quote with no reply of its own (quote lines at the top of text are taken out). Not with quotes' },
      { name: 'client_id', type: 'string', required: false, description: 'Your own id for this message (8 to 64 letters, digits, _ or -): a retry with it is the same message' },
      { name: 'interrupt_of', type: 'uuid', required: false, description: 'With client_id, stop your latest open app request and restart with both messages for one answer. Tool actions already taken remain. Up to 20 additions, 10 files and 8000 characters including quoted words and context. A changed conversation returns 409.' },
      { name: 'after_reply_to', type: 'uuid', required: false, description: 'With client_id, send only once this app request has a saved, uninterrupted answer in the same topic and no newer request. Otherwise 409. Cannot be used with interrupt_of.' },
      { name: 'retry_of', type: 'uuid', required: false, description: 'Try again: your earlier message to this agent; its files go again with this one (not with files). 409 files_gone when one is no longer stored: attach them again' },
      { name: 'files', type: 'array', required: false, description: 'At most 10 [{ upload_id, name }] from POST /api/v1/chat/app/uploads. Each is checked from its own bytes and listed on the message as attachments' },
    ],
    deprecatedFields: [QUOTE_OF_IN, QUOTE_OF_OUT],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/conversations', group: 'Chat', scopes: OWN,
    description: 'Your chats in the app: every agent you may write to (your own assistant first, then company agents you may reach), each with its state (ready, working, paused, on_hold, offline, not_responding: its last 3 requests went unanswered, or its AI account cannot be used) and state_words, trouble (null, or { kind, since, resets_at, detail } while its AI account cannot be used; messages are still tried), unavailable (null, or { reason: not_connected, key_lapsed or not_reporting; fixer: you or admin; fix_href: where you fix it, or null } when it cannot answer until reconnected), the last message with it on any channel (text, from me or agent, at, provider, status: yours waiting, answered, handled or not_sent; null for an answer), unread (its answers in the app after read_at) and read_at. Answers { chats, open_agent_id } (open_agent_id: the chat to open when none is named, the agent you talked to last on any channel, else your assistant, else null). Never cached. MCP: list_app_chats.',
  },
  {
    method: 'GET', path: '/api/v1/chat/app/conversations/:id', group: 'Chat', scopes: OWN,
    description: "Your timeline with one agent: your messages with it across every channel (the app, and your DMs with it on Telegram, Slack and Discord; never a channel conversation, which others read), oldest first. Each message: id, from (me, agent, or app for a line the app itself said), text, at, provider, status (your own: waiting, answered, handled, not_sent, unanswered: no agent answered it in time), hold (your own the agent does not have yet: held, kept for your paused assistant until it is back; approval, its managers were asked first, so write again once one approves; else null), link (on a line the app said: { label, path }, the page its last line points at, to show as a link), topic (true on a new topic's divider, a line the app said), context, refs (what it points at: kind, id, name, path, agent_can_open), quotes (what it quotes, in order: [{ message_id, excerpt, note, from: me, agent or other, author }]; text is then the general message; for a reply in Telegram or Discord, the words it replies to, message_id null when they are no message here; source inbox: words from an email or meeting, with thread_id and inbox_message_id), quote_of (the first message it quotes, or null; deprecated: read quotes), reply_to, interrupt_of (the request it interrupted), client_id, attachments, transcript (your voice notes and audio files as the agent heard them; null when none), and on an agent's answer steps and worked_ms (live chat; null when not stored) and plan_changes (what it changed on an email's waiting plan because of the message it answers: [{ id, thread_id, added, changed, removed, already, undone }]; left out when nothing changed). Also agent, has_more, read_at, working_until (while the agent holds one of your messages or shows typing), working_since (when it took that hold; null for typing only), examples (prompts to start with) and ref_items (every record the page's messages point at by link or id that you can open, by id, each as GET /api/v1/chat/app/refs answers it). With since, only what changed: { agent, messages (at or after since, oldest first: merge by id), has_gap (more than a page changed: read the page again), statuses ([{ id, status, hold }] of your own messages of the last day), read_at, working_until, ref_items }. Someone else's assistant reads as missing (404). Never cached. MCP: get_app_chat.",
    params: [AGENT_ID],
    queryParams: [
      { name: 'before', type: 'uuid', description: 'A message id: the page before it' },
      { name: 'around', type: 'uuid', description: 'One of your messages with this agent (a search hit): up to 10 messages before it, it, and up to 100 after it, with has_newer (more after those)' },
      { name: 'limit', type: 'number', description: '1 to 100, default 50' },
      { name: 'since', type: 'string', description: 'The time (ISO 8601) of the newest message you have: only what changed since (a cheap refresh)' },
    ],
    deprecatedFields: [QUOTE_OF_OUT],
  },
  {
    method: 'POST', path: '/api/v1/chat/app/conversations/:id/read', group: 'Chat', scopes: OWN,
    description: "Marks your conversation with an agent read up to now, and on screen now (seen_only: on screen only). While it is on screen (seen in the last minute), answers stay in the app instead of also going to your linked chat. Answers { agent_id, read_at, seen_at }. Not written to the audit log. MCP: mark_app_chat_read.",
    params: [AGENT_ID],
    body: [{ name: 'seen_only', type: 'boolean', required: false, description: 'Only note it is on screen; nothing is read' }],
  },
  {
    method: 'POST', path: '/api/v1/chat/app/conversations/:id/topics', group: 'Chat', scopes: OWN,
    description: "Starts a new topic with an agent, as New topic in the app and /new or 'new topic' in your DM with it do (send new topic in Slack, which keeps / for its own commands): from here on the agent reads only what is said after the divider, on every channel (the app and your DMs on Telegram, Slack and Discord; a company channel is everyone's and never resets), plus anything still open from before (a message it has not answered, one held or waiting on approval, a live claim, a question it started that you have not answered) and the messages a reply or quote points at. Its running summary starts again (GET /api/v1/chat/conversations/{id} answers summary null until it writes a new one, and topic_started_at). Nothing is deleted or hidden from you. The divider is a line the app says (from app, topic true) and is posted once to each of your DMs with the agent. With nothing said since the current topic started, nothing changes: started false. Only a person starts a topic; nothing an agent sends does. Answers { started, started_at, message (the divider, or null) }. 404 for an agent that is not yours to write to. MCP: start_app_chat_topic.",
    params: [AGENT_ID],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/conversations/:id/topics', group: 'Chat', scopes: OWN,
    description: 'The topics of your conversation with an agent, newest first (at most 30): { topics: [{ id (the divider), at, first ({ id, from, text, at } of the first message after it, or null) }], current_started_at (where the current topic starts, or null) }. Read around one with GET /api/v1/chat/app/conversations/{id}?around=<first.id>. Never cached. MCP: list_app_chat_topics.',
    params: [AGENT_ID],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/unread', group: 'Chat', scopes: OWN,
    description: 'How many answers in the app you have not read, over every agent, and which agents they are from, and which agents are working on one of your messages right now: { unread, agents, working, working_until (until when, the latest) }. The dot on the Ask button. Never cached. MCP: count_unread_app_chat.',
  },
  {
    method: 'GET', path: '/api/v1/chat/app/search', group: 'Chat', scopes: OWN,
    description: 'Searches your messages with agents and the answers to them, across agents and channels, newest first, on what you read: their plain text and your replies under quotes, never a link\'s address; case insensitive. Answers { results: [{ agent, message }] (at most 30), hits: [{ id, at, agent_id }] (every match, at most 500, newest first), total (how many match among the newest 2000 candidates) }. Never cached. MCP: search_app_chat.',
    queryParams: [
      { name: 'q', type: 'string', description: 'At least 2 characters' },
      { name: 'agent_id', type: 'uuid', description: 'Only your messages with this agent' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/refs', group: 'Chat', scopes: OWN,
    description: 'What you may point a message at (refs on POST /api/v1/chat/app/messages), only ever records you can open: { results: [{ kind (task, project, initiative (a section), person), id, name, path (where it opens), meta (the project, or the person\'s title or role), status, assignee ({ id, name, avatar } or null), due_date, avatar, agent_can_open (with agent_id; else null) }] }. Never cached. MCP: list_app_chat_refs.',
    queryParams: [
      { name: 'q', type: 'string', description: '1 to 100 characters: tasks, projects, sections and people by name. Left out: your recent ones' },
      { name: 'ids', type: 'string', description: 'Comma separated ids (at most 20) of any kind: those records instead' },
      { name: 'agent_id', type: 'uuid', description: 'An agent you write to: each result says whether it may open it' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/settings', group: 'Chat', scopes: OWN,
    description: 'Your in-app chat choices: away_forward (an answer to what you wrote in the app also goes to your linked chat while you have not had that conversation on screen for a minute) and away_channel ({ provider, label } of the chat app it would go to, or null when none is linked). MCP: get_app_chat_settings.',
  },
  {
    method: 'PATCH', path: '/api/v1/chat/app/settings', group: 'Chat', scopes: OWN,
    description: 'Turns away_forward on or off (409 chat_not_linked to turn it on before you link a chat app). Only the answer goes, under the agent\'s name with a link back, through your own verified account and the hourly limit per person; what you typed never does. Answers the settings again. MCP: update_app_chat_settings.',
    body: [{ name: 'away_forward', type: 'boolean', required: true, description: 'On or off' }],
  },
];
