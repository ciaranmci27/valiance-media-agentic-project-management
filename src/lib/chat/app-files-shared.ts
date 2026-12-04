import { z } from 'zod';
import { CHAT_ATTACHMENT_MAX_BYTES } from './types';

/**
 * Files in in-app chat, the words and limits both sides share (client-safe).
 * The server side is app-files.ts; the browser's upload queue is
 * app-files-client.ts; the screens are components/chat/Attachments.tsx.
 */

/** What Try again says when a file of the message is no longer stored. */
export const APP_CHAT_FILES_GONE = 'Attach the files again to retry';

/** Files one message may carry. */
export const APP_CHAT_FILES_MAX = 10;
/** The largest file, the same limit agents fetch any chat file under (Telegram's bot limit). */
export const APP_CHAT_FILE_MAX_BYTES = CHAT_ATTACHMENT_MAX_BYTES;
/** Upload links a person may hold open at once (each lasts two hours; an unsent one is removed after a day). */
export const APP_CHAT_OPEN_UPLOADS_MAX = 50;

/** What the file picker offers: images, PDFs, text, office documents, CSV and zip. Drop and paste take any file the server can check. */
export const APP_CHAT_FILE_ACCEPT = [
  'image/*', 'application/pdf', 'text/plain', 'text/markdown', 'text/csv', '.txt', '.md', '.csv', '.json',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.rtf', '.zip',
].join(',');

/** One file on send: the upload it was put to and the name the person sees. */
export const appChatFileInputSchema = z.object({
  upload_id: z.uuid('upload_id is the id an upload link gave'),
  name: z.string().trim().min(1, 'name is the file name').max(255, 'At most 255 characters'),
}).strict();
export const appChatFilesSchema = z.array(appChatFileInputSchema).max(APP_CHAT_FILES_MAX, `At most ${APP_CHAT_FILES_MAX} files per message`);
export type AppChatFileInput = z.infer<typeof appChatFileInputSchema>;

/** POST /api/v1/chat/app/uploads answers this: PUT the bytes to upload_url, then send the message with files [{ upload_id, name }]. */
export interface AppChatUploadLink {
  upload_id: string;
  upload_url: string;
  token: string;
  expires_at: string;
  max_bytes: number;
}

/** A file on a message as the person reads it in their timeline. */
export interface AppChatFileView {
  index: number;
  kind: string;
  name: string | null;
  /** Checked from the file's own bytes when it was sent from the app; the provider's word for other channels. */
  mime_type: string | null;
  size: number | null;
  /**
   * Where it opens: for a file sent from the app, a signed link that lasts an
   * hour (ask for the thread again once it has passed); for a file from
   * Telegram, Slack or Discord, the app's own route that fetches it. Null
   * when it could not be signed.
   */
  url: string | null;
}

/** Images every browser shows safely; anything else (SVG, HEIC) is a download. */
const INLINE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const showsInline = (mime: string | null | undefined) => !!mime && INLINE_IMAGES.has(mime);

/** One line for a message with files and no words, for the chat list and previews: "Photo", "3 photos", "File: plan.pdf", "2 files". */
export function filesPreview(files: readonly { kind: string; name: string | null; mime_type?: string | null }[]): string {
  if (files.length === 0) return '';
  const photos = files.filter((file) => file.kind === 'photo').length;
  if (photos === files.length) return photos === 1 ? 'Photo' : `${photos} photos`;
  if (files.length === 1) return `File: ${files[0].name ?? 'attachment'}`;
  return `${files.length} files`;
}
