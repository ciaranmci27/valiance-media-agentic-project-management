import type { EndpointDoc } from '../docs-data';

const OWN = ["notifications.manage_own, on a person's own key or connected AI tool (agents are refused), with the AI agents module on"];
const AGENT_ID = { name: 'id', type: 'uuid', required: true, description: 'The agent (from GET /api/v1/chat/app/conversations)' };

/** In-app chat: a person talks to their assistant and the company agents they may reach, from inside the app (lib/chat/app.ts). */
export const APP_CHAT_ENDPOINTS: EndpointDoc[] = [
  {
    method: 'POST', path: '/api/v1/chat/app/messages', group: 'Chat', scopes: OWN,
    description: "Write to an agent from the app, as the Ask panel does: your own assistant, or a company agent you may reach (it holds agents.act_for, and its audience, orchestrator and ask-first rules let you). The agent hears it as any chat message: chat.message on its event feed and webhook with provider app, read with GET /api/v1/chat/messages/{id}, claimed, typing shown in the app, answered with POST /api/v1/chat/messages/{id}/reply. A company agent mints its pass with the message's act_for ({ provider: 'app', external_id: <your member id> }). Answers 201 { message, delivery, notice }: delivery sent, held (your assistant is paused: it gets it on resume), awaiting_approval (its managers were asked first) with notice, the line the app shows in the conversation. 404 for an agent that is not yours to write to; 403 agent_not_available (its audience or orchestrator leaves you out), agent_cannot_act_for, agent_suspended; context, a ref or a quote_of you cannot open reads as missing (404), nothing recorded. The agent reads refs and quote_of on the message, and every ref listed at the end of text. A ref the agent's own access does not reach goes to it as its kind and id only (agent_can_open: false, name \"(an item you can't open)\", no path), never its name, also in context and that line. Agents are refused (403 people_only): an agent never writes as a person. Never logs the text. MCP: send_app_chat_message.",
    body: [
      { name: 'agent_id', type: 'uuid', required: true, description: 'The agent you write to' },
      { name: 'text', type: 'string', required: false, description: 'At most 8000 characters; may be empty when files are sent' },
      { name: 'context', type: 'object', required: false, description: '{ task_id } or { project_id }: what it is about, one you can open. The agent reads it as context and at the end of text' },
      { name: 'refs', type: 'array', required: false, description: 'At most 5 [{ kind: task, project, initiative or person, id }] it points at (@-mentions), each one you can open (GET /api/v1/chat/app/refs). The first task or project is its context when context is left out' },
      { name: 'quote_of', type: 'uuid', required: false, description: 'A message of this conversation it quotes (put the quoted words in text too)' },
      { name: 'client_id', type: 'string', required: false, description: 'Your own id for this message (8 to 64 letters, digits, _ or -): a retry with it is the same message' },
      { name: 'retry_of', type: 'uuid', required: false, description: 'Try again: your earlier message to this agent; its files go again with this one (not with files). 409 files_gone when one is no longer stored: attach them again' },
      { name: 'files', type: 'array', required: false, description: 'At most 10 [{ upload_id, name }] from POST /api/v1/chat/app/uploads. Each is checked from its own bytes and listed on the message as attachments' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/conversations', group: 'Chat', scopes: OWN,
    description: 'Your chats in the app: every agent you may write to (your own assistant first, then company agents you may reach), each with its state (ready, working, paused, on_hold, offline, not_responding: its last 3 requests went unanswered) and state_words, the last message with it on any channel (text, from me or agent, at, provider, status: yours waiting, answered, handled or not_sent; null for an answer), unread (its answers in the app after read_at) and read_at. Answers { chats }. Never cached. MCP: list_app_chats.',
  },
  {
    method: 'GET', path: '/api/v1/chat/app/conversations/:id', group: 'Chat', scopes: OWN,
    description: "Your timeline with one agent: your messages with it across every channel (the app, and your DMs with it on Telegram, Slack and Discord; never a channel conversation, which others read), oldest first. Each message: id, from (me, agent, or app for a line the app itself said), text, at, provider, status (your own: waiting, answered, handled, not_sent, unanswered: no agent answered it in time), hold (your own the agent does not have yet: held, kept for your paused assistant until it is back; approval, its managers were asked first, so write again once one approves; else null), link (on a line the app said: { label, path }, the page its last line points at, to show as a link), context, refs (what it points at: kind, id, name, path, agent_can_open), quote_of (the message it quotes, or null), reply_to, client_id, attachments. Also agent, has_more, read_at, working_until (while the agent holds one of your messages or shows typing) and examples (prompts to start with). Someone else's assistant reads as missing (404). Never cached. MCP: get_app_chat.",
    params: [AGENT_ID],
    queryParams: [
      { name: 'before', type: 'uuid', description: 'A message id: the page before it' },
      { name: 'around', type: 'uuid', description: 'One of your messages with this agent (a search hit): up to 10 messages before it, it, and up to 100 after it, with has_newer (more after those)' },
      { name: 'limit', type: 'number', description: '1 to 100, default 50' },
    ],
  },
  {
    method: 'POST', path: '/api/v1/chat/app/conversations/:id/read', group: 'Chat', scopes: OWN,
    description: "Marks your conversation with an agent read up to now, and on screen now (seen_only: on screen only). While it is on screen (seen in the last minute), answers stay in the app instead of also going to your linked chat. Answers { agent_id, read_at, seen_at }. Not written to the audit log. MCP: mark_app_chat_read.",
    params: [AGENT_ID],
    body: [{ name: 'seen_only', type: 'boolean', required: false, description: 'Only note it is on screen; nothing is read' }],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/unread', group: 'Chat', scopes: OWN,
    description: 'How many answers in the app you have not read, over every agent, and which agents they are from, and which agents are working on one of your messages right now: { unread, agents, working, working_until (until when, the latest) }. The dot on the Ask button. Never cached. MCP: count_unread_app_chat.',
  },
  {
    method: 'GET', path: '/api/v1/chat/app/search', group: 'Chat', scopes: OWN,
    description: 'Searches your messages with agents and the answers to them, across agents and channels, newest first, at most 30: { results: [{ agent, message }] }. Never cached. MCP: search_app_chat.',
    queryParams: [
      { name: 'q', type: 'string', description: 'At least 2 characters' },
      { name: 'agent_id', type: 'uuid', description: 'Only your messages with this agent' },
    ],
  },
  {
    method: 'GET', path: '/api/v1/chat/app/refs', group: 'Chat', scopes: OWN,
    description: 'What you may point a message at (refs on POST /api/v1/chat/app/messages), only ever records you can open: { results: [{ kind (task, project, initiative, person), id, name, path (where it opens), meta (the project, or the person\'s title or role), status, assignee ({ id, name, avatar } or null), due_date, avatar, agent_can_open (with agent_id; else null) }] }. Never cached. MCP: list_app_chat_refs.',
    queryParams: [
      { name: 'q', type: 'string', description: '1 to 100 characters: tasks, projects, initiatives and people by name. Left out: your recent ones' },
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
