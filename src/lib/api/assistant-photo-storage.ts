import 'server-only';
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { streamChatAttachment } from '@/lib/chat/attachments';
import { sniffFile } from '@/lib/chat/app-files';
import { BUCKETS } from '@/lib/supabase/schema';
import { pmStorage } from '@/lib/supabase/storage';
import { storeTaskFileBytes } from '@/lib/task-files/service';
import { ApiError, conflict, notFound } from './errors';

const limit = 8 * 1024 * 1024;
const tooLarge = () => new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Choose an image up to 8 MiB.');
const wrongFormat = () => new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Choose a single JPEG, PNG or WebP image.');
export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

export async function readPhoto(db: SupabaseClient, source: Record<string, unknown>, index: number) {
  const item = Array.isArray(source.attachments) && source.attachments[index];
  if (!item || !['photo', 'document'].includes(item.kind)) throw notFound('Chat photo');
  if (item.size > limit) throw tooLarge();
  const response = await streamChatAttachment(db, source, index);
  const reader = response.body?.getReader();
  if (!reader) throw notFound('Chat photo');
  const blocks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > limit) throw tooLarge();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) throw tooLarge();
      blocks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const input = Buffer.concat(blocks);
  const mime = sniffFile(input, '').mime_type;
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) throw wrongFormat();
  // Decode the content instead of trusting filenames or provider headers.
  // Re-encode a copy without location, EXIF, trailing bytes or other metadata.
  const sharp = (await import('sharp')).default;
  const bytes = await (async () => {
    try {
      const picture = sharp(input, { limitInputPixels: 36_000_000, failOn: 'warning' });
      const metadata = await picture.metadata();
      if ((metadata.pages ?? 1) !== 1 || 'image/' + metadata.format !== mime) throw wrongFormat();
      return await picture.rotate().toBuffer();
    } catch {
      throw wrongFormat();
    }
  })();
  if (bytes.byteLength > limit) throw tooLarge();
  return { bytes, mime, name: 'Chat photo.' + (mime === 'image/jpeg' ? 'jpg' : mime.slice(6)), sha: digest(bytes), original: digest(input) };
}

export async function storePhoto(db: SupabaseClient, project: string, task: boolean, image: Awaited<ReturnType<typeof readPhoto>>) {
  if (task) {
    const stored = await storeTaskFileBytes(db, project, image.bytes, image.mime, image.name);
    return { path: stored.path, url: null };
  }
  // Same convention as project uploads. A content-addressed path prevents
  // concurrent requests for the same image from adding another object.
  const path = 'project/' + project + '/0-' + image.sha + '.' + image.name.split('.').at(-1);
  const bucket = pmStorage(db).from(BUCKETS.entityFiles);
  const { error } = await bucket.upload(path, image.bytes, { contentType: image.mime, upsert: false });
  if (error) {
    if (!/already exists|duplicate/i.test(error.message) && Number(error.status) !== 409) {
      throw new ApiError(502, 'STORAGE_ERROR', 'The photo could not be saved.');
    }
    // Project uploads can also come from people. Do not trust the name alone.
    const { data } = await bucket.download(path);
    if (!data || data.size !== image.bytes.length || digest(Buffer.from(await data.arrayBuffer())) !== image.sha) {
      throw conflict('The existing project file could not be verified.');
    }
  }
  return { path, url: bucket.getPublicUrl(path).data.publicUrl };
}
