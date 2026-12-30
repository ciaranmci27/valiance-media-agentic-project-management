import { randomBytes } from 'node:crypto';
import {
  ChatProviderError, cleanFileName, cleanMimeType, countOrNull, downloadCapped, postJson, postJsonQuick, safeEqual, secondsToMs, tooLarge,
  type ChatAdapter, type ChatCredentials, type ConnectResult, type InboundAttachment, type InboundQuote, type ParsedInbound,
} from './adapter';

/**
 * Telegram: a bot from BotFather, its token pasted by an Owner. Connecting
 * calls getMe (the bot's username, and its id as the workspace) and
 * setWebhook with this connection's address and a secret token the app
 * makes; Telegram sends that token back in X-Telegram-Bot-Api-Secret-Token on
 * every update, which is how a request is verified. Text messages from
 * people reach the assistant; a retry carries the same update_id.
 * Removing the connection deletes the webhook. Replies over Telegram's 4096
 * characters go as several messages.
 *
 * Files: a photo (its largest size), voice note, audio, document, video or
 * round video becomes an attachment holding Telegram's file_id, with its
 * caption as the text; a message with a file and no caption is still a
 * message. The app fetches a file only when the agent asks (getFile, then
 * the file link, which holds the bot token, so it is proxied and never
 * handed out). Telegram's bots download at most 20 MB.
 *
 * A link goes as an inline keyboard url button under the last part.
 *
 * Working: sendChatAction typing shows "typing..." for about 5 seconds; an
 * agent's worker repeats it (lib/chat/working.ts).
 *
 * Streaming: a reply is edited in place (editMessageText) at most every 2
 * seconds in a private chat and every 3 in a group, inside Telegram's limits
 * (about one message a second per chat, 20 a minute per group). The same
 * text again ("message is not modified") is success; a 429 is rate_limited
 * with Telegram's retry_after. A draft is removed with deleteMessage.
 */

const TELEGRAM_API = 'https://api.telegram.org';
const TELEGRAM_MAX = 4000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Telegram's payloads are read field by field
type Loose = any;

const botUrl = (token: string, method: string) => `${TELEGRAM_API}/bot${token}/${method}`;

/** A delivery error older than this no longer says how the bot is: Telegram tries a waiting message again well within it. */
const DELIVERY_ERROR_MS = 60 * 60_000;

/** The secret Telegram echoes back: 1 to 256 of A-Z, a-z, 0-9, _ and -. */
export function newTelegramSecret(): string {
  return randomBytes(32).toString('hex');
}

function refused(answer: Record<string, unknown>, what: string): ChatProviderError {
  const code = String(answer.error_code ?? 'failed');
  return new ChatProviderError('telegram', code, `${what}: ${typeof answer.description === 'string' ? answer.description.slice(0, 200) : code}`);
}

/** A stream call's refusal: a 429 is rate_limited with Telegram's retry_after. */
function streamRefused(answer: Record<string, unknown>, what: string): ChatProviderError {
  if (answer.error_code === 429) {
    const wait = secondsToMs((answer.parameters as Loose)?.retry_after);
    return new ChatProviderError('telegram', 'rate_limited', `${what}: Telegram is rate limiting this bot`, wait);
  }
  return refused(answer, what);
}

const description = (answer: Record<string, unknown>) => (typeof answer.description === 'string' ? answer.description : '').toLowerCase();

/** Stream calls: Telegram answers 200 or a JSON refusal; never waits out a limit. */
async function streamCall(credentials: ChatCredentials, method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await postJsonQuick('telegram', botUrl(credentials.bot_token, method), body)).json;
}

export const telegramAdapter: ChatAdapter = {
  provider: 'telegram',
  identityProvider: 'telegram',
  hasWorkspaces: false,

  verify({ headers, credentials }) {
    const sent = headers.get('x-telegram-bot-api-secret-token') ?? '';
    return !!credentials.secret_token && sent.length > 0 && safeEqual(sent, credentials.secret_token);
  },

  parse(body): ParsedInbound {
    let update: Loose;
    try { update = JSON.parse(body); } catch { return { kind: 'ignore', reason: 'invalid_json' }; }
    if (typeof update?.update_id !== 'number') return { kind: 'ignore', reason: 'not_an_update' };
    // A press of one of the app's answer buttons.
    const press = update.callback_query;
    if (press && typeof press === 'object') {
      if (!press.from || press.from.is_bot || typeof press.data !== 'string' || typeof press.id !== 'string') return { kind: 'ignore', reason: 'not_a_press' };
      return {
        kind: 'button',
        dedupeKey: `update:${update.update_id}`,
        workspaceId: null,
        userId: String(press.from.id),
        conversationId: press.message?.chat?.id !== undefined ? String(press.message.chat.id) : null,
        messageId: press.message?.message_id !== undefined ? String(press.message.message_id) : null,
        token: press.data.slice(0, 64),
        callbackId: press.id,
      };
    }
    const message = update.message;
    if (!message || typeof message !== 'object') return { kind: 'ignore', reason: 'not_a_message' };
    if (!message.from || message.from.is_bot) return { kind: 'ignore', reason: 'not_a_person' };
    const words = typeof message.text === 'string' ? message.text : typeof message.caption === 'string' ? message.caption : '';
    const raw = words.trim();
    const attachments = telegramAttachments(message);
    if ((!raw && attachments.length === 0) || message.chat?.id === undefined) return { kind: 'ignore', reason: 'empty' };
    // Opening the bot sends /start: that is a hello.
    const text = /^\/start(\s|$)/.test(raw) ? (raw.replace(/^\/start\s*/, '') || 'hi') : raw;
    const replied = message.reply_to_message?.message_id;
    const quote = telegramQuote(message);
    return {
      kind: 'message',
      dedupeKey: `update:${update.update_id}`,
      workspaceId: null,
      userId: String(message.from.id),
      userHandle: typeof message.from.username === 'string' ? `@${message.from.username}` : null,
      conversationId: String(message.chat.id),
      threadId: message.message_thread_id !== undefined ? String(message.message_thread_id) : null,
      messageId: message.message_id !== undefined ? String(message.message_id) : null,
      text,
      ...(attachments.length ? { attachments } : {}),
      ...(attachments.length && message.message_id !== undefined && /^[\w-]{1,64}$/.test(String(message.media_group_id ?? ''))
        ? { albumId: String(message.media_group_id) } : {}),
      replyToMessageId: replied !== undefined ? String(replied) : null,
      ...(quote ? { quote } : {}),
      direct: message.chat?.type === 'private',
      // In a group: a reply to a bot's message, or a /command. A mention of
      // this bot's handle is checked in inbound, which knows the handle.
      addressed: message.chat?.type === 'private' || message.reply_to_message?.from?.is_bot === true || raw.startsWith('/'),
    };
  },

  async send(credentials, message) {
    let first: string | null = null;
    // Telegram has no per-message name: the bot's own name stays. An answer
    // in a group replies to the message it answers (the first part only).
    const replyTo = message.replyTo && /^\d+$/.test(message.replyTo) ? Number(message.replyTo) : null;
    for (let at = 0; at < message.text.length; at += TELEGRAM_MAX) {
      const last = at + TELEGRAM_MAX >= message.text.length;
      const answer = await postJson('telegram', botUrl(credentials.bot_token, 'sendMessage'), {
        chat_id: message.conversationId,
        text: message.text.slice(at, at + TELEGRAM_MAX),
        ...(message.threadId ? { message_thread_id: Number(message.threadId) } : {}),
        ...(replyTo !== null && at === 0 ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
        // Answer buttons, then a link button, under the message (the last part).
        ...((message.link || message.buttons?.length) && last ? { reply_markup: { inline_keyboard: [
          // A question's choices one per row, readable on a phone; Approve and Reject side by side.
          ...(message.buttons?.length
            ? (message.buttonsStacked
              ? message.buttons.map((button) => [{ text: button.label.slice(0, 64), callback_data: button.token }])
              : [message.buttons.map((button) => ({ text: button.label.slice(0, 64), callback_data: button.token }))])
            : []),
          ...(message.link ? [[{ text: message.link.label, url: message.link.url }]] : []),
        ] } } : {}),
      });
      if (answer.ok !== true) throw refused(answer, 'Telegram refused the message');
      const id = (answer.result as Loose)?.message_id;
      if (first === null && id !== undefined) first = String(id);
    }
    return { externalMessageId: first };
  },

  supportsButtons: true,
  buttonTextMax: TELEGRAM_MAX,

  async enableButtons(credentials) {
    if (credentials.buttons === '1') return null;
    // A connection from before answer buttons: its webhook asked for messages
    // only. Same address, same secret; presses come too from now on.
    const info = await postJson('telegram', botUrl(credentials.bot_token, 'getWebhookInfo'), {});
    const url = (info.result as Loose)?.url;
    if (info.ok !== true || typeof url !== 'string' || !url) throw refused(info, 'Telegram did not say where its webhook is');
    const hook = await postJson('telegram', botUrl(credentials.bot_token, 'setWebhook'), {
      url, secret_token: credentials.secret_token, allowed_updates: ['message', 'callback_query'],
    });
    if (hook.ok !== true) throw refused(hook, 'Telegram did not take the webhook');
    return { ...credentials, buttons: '1' };
  },

  async acknowledge(credentials, callbackId, text) {
    try {
      await postJson('telegram', botUrl(credentials.bot_token, 'answerCallbackQuery'), { callback_query_id: callbackId, text: text.slice(0, 190) });
    } catch {
      // The press is decided either way; the button only keeps spinning a moment longer.
    }
  },

  async editMessage(credentials, input) {
    const answer = await postJson('telegram', botUrl(credentials.bot_token, 'editMessageText'), {
      chat_id: input.conversationId, message_id: Number(input.messageId), text: input.text.slice(0, TELEGRAM_MAX),
      reply_markup: { inline_keyboard: [] },
    });
    if (answer.ok !== true) throw refused(answer, 'Telegram did not change the message');
  },

  streamEdit: {
    maxChars: TELEGRAM_MAX,
    gapMs: (direct) => (direct ? 2_000 : 3_000),
    async edit(credentials, draft, message) {
      if (!/^\d+$/.test(draft.messageId)) throw new ChatProviderError('telegram', 'bad_message', 'Telegram message ids are numbers');
      if (message.text.length > TELEGRAM_MAX) throw new ChatProviderError('telegram', 'too_long', 'The text is longer than one Telegram message');
      const answer = await streamCall(credentials, 'editMessageText', {
        chat_id: draft.conversationId, message_id: Number(draft.messageId), text: message.text,
        ...(message.link ? { reply_markup: { inline_keyboard: [[{ text: message.link.label, url: message.link.url }]] } } : {}),
      });
      if (answer.ok === true || description(answer).includes('message is not modified')) return;
      throw streamRefused(answer, 'Telegram did not change the message');
    },
    async remove(credentials, draft) {
      if (!/^\d+$/.test(draft.messageId)) return;
      const answer = await streamCall(credentials, 'deleteMessage', { chat_id: draft.conversationId, message_id: Number(draft.messageId) });
      if (answer.ok === true || description(answer).includes('message to delete not found')) return;
      throw streamRefused(answer, 'Telegram did not delete the message');
    },
  },

  // "typing..." under the chat's name for about 5 seconds (or until the bot sends a message).
  typing: {
    lastsSeconds: 5,
    repeatSeconds: 4,
    async send(credentials, target) {
      const answer = await postJson('telegram', botUrl(credentials.bot_token, 'sendChatAction'), {
        chat_id: target.conversationId,
        action: 'typing',
        // A forum topic: the action shows in that topic.
        ...(target.threadId && /^\d+$/.test(target.threadId) ? { message_thread_id: Number(target.threadId) } : {}),
      });
      if (answer.ok !== true) throw refused(answer, 'Telegram refused the typing action');
    },
  },

  async openDirect(_credentials, userId) {
    // A private chat's id is the person's own id (they must have started the bot).
    return userId;
  },

  async resolveChannel(credentials, input) {
    const value = input.trim();
    // A chat id (-100123...) or a public group's @username: getChat knows both.
    const chatId = /^-?\d{1,20}$/.test(value) ? value : `@${value.replace(/^[@#]/, '')}`;
    const answer = await postJson('telegram', botUrl(credentials.bot_token, 'getChat'), { chat_id: chatId }).catch(() => null);
    const chat = answer?.ok === true ? answer.result as Loose : null;
    if (chat?.id !== undefined) return { id: String(chat.id), name: typeof chat.title === 'string' ? chat.title : typeof chat.username === 'string' ? `@${chat.username}` : null };
    if (/^-?\d{1,20}$/.test(value)) return { id: value, name: null };
    throw new ChatProviderError('telegram', 'chat_not_found', `Telegram does not know a group called ${chatId}. Add the bot to the group and paste the group's chat id instead.`);
  },

  async connect({ credentials, inboundUrl, displayName, expectedBotId }) {
    const me = await postJson('telegram', botUrl(credentials.bot_token, 'getMe'), {});
    if (me.ok !== true) {
      throw new ChatProviderError('telegram', String(me.error_code ?? 'failed'), 'Telegram did not accept that bot token. Copy it from BotFather again.');
    }
    const bot = me.result as Loose;
    // Another bot's token: never point its webhook here (that would cut off whatever uses it).
    if (expectedBotId && bot?.id !== undefined && String(bot.id) !== expectedBotId) {
      const other: ConnectResult = { credentials: { bot_token: credentials.bot_token }, workspaceId: String(bot.id), botId: String(bot.id), botHandle: null, displayName: displayName ?? 'Telegram' };
      return other;
    }
    if (!/^https:\/\//.test(inboundUrl)) {
      throw new ChatProviderError('telegram', 'not_https', `Telegram only sends to a public https address, and this app is at ${new URL(inboundUrl).origin}.`);
    }
    const secret = newTelegramSecret();
    const hook = await postJson('telegram', botUrl(credentials.bot_token, 'setWebhook'), {
      url: inboundUrl, secret_token: secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true,
    });
    if (hook.ok !== true) throw refused(hook, 'Telegram did not take the webhook');
    const username = typeof bot?.username === 'string' ? bot.username : null;
    return {
      credentials: { bot_token: credentials.bot_token, secret_token: secret, buttons: '1' },
      workspaceId: bot?.id !== undefined ? String(bot.id) : null,
      botId: bot?.id !== undefined ? String(bot.id) : null,
      botHandle: username ? `@${username}` : null,
      displayName: displayName ?? (typeof bot?.first_name === 'string' ? bot.first_name : 'Telegram'),
    };
  },

  async checkReceiving(credentials, { inboundPath, heardAt, now }) {
    const answer = await postJson('telegram', botUrl(credentials.bot_token, 'getWebhookInfo'), {});
    // A revoked token is 401, one of a deleted bot 404.
    if (answer.ok !== true && (answer.error_code === 401 || answer.error_code === 404)) return 'token_refused';
    if (answer.ok !== true) throw refused(answer, 'Telegram did not say where its webhook is');
    const info = answer.result as Loose;
    if (typeof info?.url !== 'string' || !info.url) return 'webhook_gone';
    // The path holds this connection's id. The host is not compared: an app may answer at more than one.
    let path = '';
    try { path = new URL(info.url).pathname; } catch { /* Not an address of ours. */ }
    if (!path.endsWith(inboundPath)) return 'webhook_elsewhere';
    // Messages wait, the last try failed lately, and nothing got through since.
    const failedAt = typeof info.last_error_date === 'number' ? info.last_error_date * 1000 : null;
    const failing = failedAt !== null && now - failedAt <= DELIVERY_ERROR_MS && (heardAt === null || failedAt > heardAt);
    return failing && info.pending_update_count > 0 ? 'delivery_failing' : null;
  },

  async disconnect(credentials) {
    try {
      await postJson('telegram', botUrl(credentials.bot_token, 'deleteWebhook'), {});
    } catch {
      // Removing the connection never waits on Telegram.
    }
  },

  openUrl({ botHandle }) {
    return botHandle ? `https://t.me/${botHandle.replace(/^@/, '')}` : null;
  },

  async fetchAttachment(credentials, attachment, maxBytes) {
    if (attachment.size !== null && attachment.size > maxBytes) throw tooLarge('telegram', maxBytes);
    const info = await postJson('telegram', botUrl(credentials.bot_token, 'getFile'), { file_id: attachment.ref });
    if (info.ok !== true) throw refused(info, 'Telegram would not hand over the file');
    const file = info.result as Loose;
    const path = typeof file?.file_path === 'string' ? file.file_path : '';
    if (countOrNull(file?.file_size) !== null && file.file_size > maxBytes) throw tooLarge('telegram', maxBytes);
    if (!/^[A-Za-z0-9_\-./]{1,512}$/.test(path) || path.includes('..')) {
      throw new ChatProviderError('telegram', 'no_file_path', 'Telegram did not give a path for the file (it may be over 20 MB)');
    }
    // The file link holds the bot token: fetched here, never handed out or logged.
    const got = await downloadCapped('telegram', `${TELEGRAM_API}/file/bot${credentials.bot_token}/${path}`, { maxBytes });
    if (!got.body) throw new ChatProviderError('telegram', `http_${got.status}`, `Telegram answered ${got.status} for the file`);
    return { body: got.body, size: got.size, mimeType: got.mimeType };
  },
};

/**
 * What a message quotes: the part its sender picked (quote), else the whole
 * message it replies to. A reply to a message in another chat (external_reply)
 * carries only the picked part and where it came from.
 */
function telegramQuote(message: Loose): InboundQuote | null {
  const replied = message.reply_to_message;
  const text = [message.quote?.text, replied?.text, replied?.caption].find((words) => typeof words === 'string' && words.trim());
  if (!text) return null;
  const origin = message.external_reply?.origin;
  const user = replied ? replied.from : origin?.sender_user;
  const chat = replied ? replied.sender_chat : origin?.sender_chat ?? origin?.chat;
  const name = chat?.title ?? ([user?.first_name, user?.last_name].filter(Boolean).join(' ') || user?.username || origin?.sender_user_name);
  return {
    text,
    // An anonymous admin or a channel posts as the chat: from is then a stand-in, not a person.
    authorId: !chat && user?.id !== undefined ? String(user.id) : null,
    authorName: typeof name === 'string' ? name : null,
    bot: !chat && user?.is_bot === true,
  };
}

/** Telegram's files on a message, each with its file_id; a photo is its largest size. */
export function telegramAttachments(message: Loose): InboundAttachment[] {
  const out: InboundAttachment[] = [];
  const add = (kind: InboundAttachment['kind'], file: Loose, extra: { name?: unknown; mime?: unknown } = {}) => {
    if (typeof file?.file_id !== 'string' || !file.file_id || file.file_id.length > 255) return;
    out.push({
      kind,
      ref: file.file_id,
      name: cleanFileName(extra.name ?? file.file_name),
      mime_type: cleanMimeType(extra.mime ?? file.mime_type),
      size: countOrNull(file.file_size),
      duration_seconds: countOrNull(file.duration),
    });
  };
  if (Array.isArray(message.photo) && message.photo.length) {
    const sizes = message.photo as Loose[];
    const largest = sizes.reduce((best, size) => ((size?.file_size ?? (size?.width ?? 0) * (size?.height ?? 0)) > (best?.file_size ?? (best?.width ?? 0) * (best?.height ?? 0)) ? size : best), sizes[0]);
    add('photo', largest, { mime: 'image/jpeg' });
  }
  if (message.voice) add('voice', message.voice);
  if (message.audio) add('audio', message.audio, { name: message.audio.file_name ?? message.audio.title });
  if (message.document) add('document', message.document);
  if (message.video) add('video', message.video);
  if (message.video_note) add('video', message.video_note, { mime: 'video/mp4' });
  return out;
}
