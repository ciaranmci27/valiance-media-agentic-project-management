import type { EndpointDoc } from '../docs-data';

const OWN = ["notifications.manage_own, on a person's own key or connected AI tool (agents are refused), with the AI agents module on"];

/** Files in in-app chat (lib/chat/app-files.ts): a person attaches photos and documents to what they write to an agent. */
export const APP_CHAT_FILES_ENDPOINTS: EndpointDoc[] = [
  {
    method: 'POST', path: '/api/v1/chat/app/uploads', group: 'Chat', scopes: OWN,
    description: 'A link to upload one file of up to 20 MB to, for a message you write to an agent from the app, valid for two hours: { upload_id, upload_url, token, expires_at, max_bytes }. PUT the bytes to upload_url, then send the message (POST /api/v1/chat/app/messages) with files: [{ upload_id, name }], at most 10. On send the app reads each file back, takes its type from its own bytes (never the name or the type you declared) and keeps it in its own storage; the agent lists it in attachments (kind, name, mime_type, size) and fetches it with GET /api/v1/chat/messages/{id}/attachments/{n}. An upload never sent is removed after a day; at most 50 wait at once (429 too_many_uploads). Agents are refused (403 people_only).',
    restOnly: 'A binary file upload (PUT the bytes to a signed link), which an MCP tool call cannot carry (tools.ts: binary uploads stay off MCP).',
  },
  {
    method: 'GET', path: '/api/v1/chat/app/messages/:id/files/:n', group: 'Chat', scopes: OWN,
    description: "One file of your own chat message (n its index in the message's attachments): the bytes, with the file's name and a safe type; HTML, SVG and XML always as a download. A file you sent from the app is read from the app's storage; one you sent on Telegram, Slack or Discord is fetched from the provider now (413 attachment_too_large past 20 MB, 502 provider_refused). Someone else's message reads as missing (404). The thread (GET /api/v1/chat/app/conversations/:id) also gives each file a url: a signed link for an hour for a file sent from the app, else this route. Never cached. Agents are refused (403 people_only).",
    params: [
      { name: 'id', type: 'uuid', required: true, description: 'The message' },
      { name: 'n', type: 'number', required: true, description: "The file's index in attachments" },
    ],
    restOnly: 'A file download (bytes), which an MCP tool result cannot carry (tools.ts: file downloads stay off MCP).',
  },
];
