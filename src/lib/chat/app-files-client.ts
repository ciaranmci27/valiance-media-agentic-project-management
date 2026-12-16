'use client';

import { useSyncExternalStore } from 'react';
import { workspaceApi } from '@/lib/agent-workspace';
import { toast } from '@/components/ui/Toast';
import {
  APP_CHAT_FILE_MAX_BYTES, APP_CHAT_FILES_MAX, showsInline,
  type AppChatFileInput, type AppChatFileView, type AppChatUploadLink,
} from './app-files-shared';

/**
 * The files waiting under the composer, per agent (like a draft): each one
 * uploads as soon as it is added, straight to storage through a signed link
 * (XHR, for its progress), then goes with the message as { upload_id, name }.
 * Removing one cancels its upload; a failed one offers Retry. Shared by the
 * Ask panel and AI > Chats, so the tray is the same in both.
 */

export interface TrayFile {
  id: string;
  agentId: string;
  /** The file chosen, or null for one already uploaded and put back (a refused message, edited): it can't be uploaded again. */
  file: File | null;
  name: string;
  size: number;
  /** The browser's guess, for the tile only: the server checks the bytes. */
  mime: string;
  /** A local preview for an image the browser shows (an object URL), else null. */
  preview: string | null;
  state: 'uploading' | 'done' | 'failed';
  /** 0 to 1 while uploading. */
  progress: number;
  uploadId: string | null;
  error: string | null;
}

let tray: TrayFile[] = [];
const requests = new Map<string, XMLHttpRequest>();
const listeners = new Set<() => void>();
const emit = () => { tray = [...tray]; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const patch = (id: string, change: Partial<TrayFile>) => {
  if (!tray.some((item) => item.id === id)) return;
  tray = tray.map((item) => (item.id === id ? { ...item, ...change } : item));
  emit();
};
const localId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}${Math.random().toString(36).slice(2)}`);

const EMPTY: TrayFile[] = [];
let lastAll: TrayFile[] | null = null;
const byAgent = new Map<string, TrayFile[]>();
/** The files waiting for this agent's next message, in the order added. */
export function useChatTray(agentId: string | null): TrayFile[] {
  return useSyncExternalStore(subscribe, () => {
    if (!agentId) return EMPTY;
    if (lastAll !== tray) { lastAll = tray; byAgent.clear(); }
    let list = byAgent.get(agentId);
    if (!list) { list = tray.filter((item) => item.agentId === agentId); byAgent.set(agentId, list); }
    return list.length ? list : EMPTY;
  }, () => EMPTY);
}

/** Where the tray stands: Send waits while anything uploads or failed. */
export function trayStatus(items: readonly TrayFile[]): { uploading: boolean; failed: boolean; ready: number } {
  return {
    uploading: items.some((item) => item.state === 'uploading'),
    failed: items.some((item) => item.state === 'failed'),
    ready: items.filter((item) => item.state === 'done').length,
  };
}

/** A pasted image arrives as "image.png": it reads as what it is. */
export function pastedName(file: File): string {
  const extension = (file.type.split('/')[1] ?? 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
  return `Pasted image.${extension}`;
}

/**
 * Adds files to the agent's tray and starts their uploads. Past 10 files or
 * 20 MB a file, or an empty file, it says which and leaves that one out.
 */
export function addChatFiles(agentId: string, files: readonly File[], options: { pasted?: boolean } = {}): number {
  let room = APP_CHAT_FILES_MAX - tray.filter((item) => item.agentId === agentId).length;
  const refused: string[] = [];
  let added = 0;
  for (const file of files) {
    const name = options.pasted && file.type.startsWith('image/') && (!file.name || /^image\.\w+$/i.test(file.name)) ? pastedName(file) : file.name || 'File';
    if (room <= 0) { refused.push(`At most ${APP_CHAT_FILES_MAX} files per message`); break; }
    if (file.size > APP_CHAT_FILE_MAX_BYTES) { refused.push(`${name} is over ${APP_CHAT_FILE_MAX_BYTES / (1024 * 1024)} MB`); continue; }
    if (file.size === 0) { refused.push(`${name} is empty`); continue; }
    const item: TrayFile = {
      id: localId(), agentId, file, name, size: file.size, mime: file.type,
      preview: showsInline(file.type) ? URL.createObjectURL(file) : null,
      state: 'uploading', progress: 0, uploadId: null, error: null,
    };
    tray = [...tray, item];
    room--;
    added++;
    void upload(item);
  }
  emit();
  if (refused.length) toast('error', [...new Set(refused)].join('. '));
  return added;
}

async function upload(item: TrayFile): Promise<void> {
  try {
    const link = await workspaceApi<AppChatUploadLink>('/api/workspace/app-chat/uploads', { method: 'POST' });
    if (!tray.some((entry) => entry.id === item.id)) return;
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      requests.set(item.id, xhr);
      xhr.open('PUT', link.upload_url);
      xhr.setRequestHeader('content-type', item.mime || 'application/octet-stream');
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.upload.onprogress = (event) => { if (event.lengthComputable) patch(item.id, { progress: Math.min(0.99, event.loaded / event.total) }); };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(xhr.status === 413 ? 'Too large' : 'Not uploaded')));
      xhr.onerror = () => reject(new Error('Not uploaded'));
      xhr.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
      xhr.send(item.file!);
    });
    patch(item.id, { state: 'done', progress: 1, uploadId: link.upload_id });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    patch(item.id, { state: 'failed', error: error instanceof Error ? error.message : 'Not uploaded' });
  } finally {
    requests.delete(item.id);
  }
}

/**
 * Files a refused message carried, back in the tray as uploaded (the server
 * checks quotes and words before it claims files, so their upload ids still
 * go with the next message). Kept to the tray's room; returns how many.
 */
export function restoreChatFiles(agentId: string, files: readonly AppChatFileInput[], previews: readonly AppChatFileView[] = []): number {
  const room = Math.max(0, APP_CHAT_FILES_MAX - tray.filter((item) => item.agentId === agentId).length);
  const back = files.slice(0, room).map((file, index): TrayFile => {
    const view = previews[index];
    return {
      id: localId(), agentId, file: null, name: file.name, size: view?.size ?? 0, mime: view?.mime_type ?? '',
      // The local preview may be gone (revoked, or a reload): the tile shows the file's kind instead.
      preview: null, state: 'done', progress: 1, uploadId: file.upload_id, error: null,
    };
  });
  if (!back.length) return 0;
  tray = [...tray, ...back];
  emit();
  return back.length;
}

/** Takes a file out of the tray, cancelling its upload. */
export function removeChatFile(id: string): void {
  requests.get(id)?.abort();
  const item = tray.find((entry) => entry.id === id);
  if (item?.preview) URL.revokeObjectURL(item.preview);
  tray = tray.filter((entry) => entry.id !== id);
  emit();
}

/** Discard only the temporary tray created for a queue edit. Never abort
 * an upload still running in the person's normal draft. */
export function discardQueueFiles(trayKey: string) {
  for (const item of tray.filter(file => file.agentId === trayKey)) removeChatFile(item.id);
}

/** Uploads a failed file again. */
export function retryChatFile(id: string): void {
  const item = tray.find((entry) => entry.id === id);
  if (!item || item.state !== 'failed' || !item.file) return;
  const again: TrayFile = { ...item, state: 'uploading', progress: 0, error: null, uploadId: null };
  tray = tray.map((entry) => (entry.id === id ? again : entry));
  emit();
  void upload(again);
}

/**
 * Empties the agent's tray into a message: the files to send, and how they
 * look until the saved message comes back (local previews, kept a few
 * minutes). Only when every file is uploaded; otherwise null.
 */
export function takeChatFiles(agentId: string): { files: AppChatFileInput[]; previews: AppChatFileView[] } | null {
  const mine = tray.filter((item) => item.agentId === agentId);
  if (mine.length === 0) return { files: [], previews: [] };
  if (mine.some((item) => item.state !== 'done' || !item.uploadId)) return null;
  tray = tray.filter((item) => item.agentId !== agentId);
  emit();
  const urls = mine.map((item) => item.preview).filter((url): url is string => !!url);
  if (urls.length) window.setTimeout(() => urls.forEach((url) => URL.revokeObjectURL(url)), 5 * 60_000);
  return {
    files: mine.map((item) => ({ upload_id: item.uploadId!, name: item.name })),
    previews: mine.map((item, index) => ({
      index, kind: item.preview ? 'photo' : 'document', name: item.name, mime_type: item.mime || null, size: item.size, url: item.preview,
    })),
  };
}
