'use client';

import { forwardRef, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Download, Upload, X } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { invalidateTables } from '@/lib/query-cache';
import { APP_CHAT_TABLES } from '@/lib/reads';
import { IconButton } from '@/components/ui/IconButton';
import { FilePreviewModal } from '@/components/ui/FilePreviewModal';
import { formatBytes } from '@/components/inbox/inbox-badges';
import { FileTypeIcon } from '@/components/portal/format';
import { APP_CHAT_FILE_ACCEPT, APP_CHAT_FILE_MAX_BYTES, APP_CHAT_FILES_MAX, showsInline, type AppChatFileView } from '@/lib/chat/app-files-shared';
import { addChatFiles, removeChatFile, retryChatFile, useChatTray, type TrayFile } from '@/lib/chat/app-files-client';

/**
 * Files in a chat, on screen: the native picker (Attach a file in the
 * composer's + menu), pasting and dropping files onto the conversation, the tray of files waiting above
 * the message box (each uploading as it is added, with Remove, and Retry
 * when it failed), and a message's files in the thread (photos as a grid
 * that opens the preview with previous and next, other files one row each,
 * downloaded with their name), and under a voice note what the agent heard
 * (its transcript). The upload queue is lib/chat/app-files-client.ts.
 */

const MAX_MB = APP_CHAT_FILE_MAX_BYTES / (1024 * 1024);
const Retry = ICONS.retry;

// ── Adding files ─────────────────────────────────────────────────────────

/** The hidden file field behind the composer's Attach a file (the + menu clicks it). */
export const AttachInput = forwardRef<HTMLInputElement, { agentId: string | null }>(function AttachInput({ agentId }, ref) {
  return (
    <input
      ref={ref}
      type="file"
      multiple
      accept={APP_CHAT_FILE_ACCEPT}
      className="sr-only"
      tabIndex={-1}
      aria-hidden="true"
      onChange={(event) => {
        if (agentId && event.target.files?.length) addChatFiles(agentId, Array.from(event.target.files));
        event.target.value = '';
      }}
    />
  );
});

/**
 * The conversation as a place to drop files: while files from outside the
 * browser are dragged over it, it says where they will go. Drops here never
 * reach a task's own drop target behind the panel.
 */
export function ChatDropZone({ agentId, agentName, className, children }: {
  agentId: string | null;
  agentName: string | null;
  className?: string;
  children: React.ReactNode;
}) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const carriesFiles = (event: React.DragEvent) => !!agentId && event.dataTransfer.types.includes('Files');
  return (
    <div
      className={className}
      onDragEnter={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(event) => {
        if (!carriesFiles(event)) return;
        event.stopPropagation();
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event)) return;
        event.stopPropagation();
        depth.current = 0;
        setOver(false);
        // Dropped on the message box itself: it has taken them already.
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (agentId && event.dataTransfer.files.length) addChatFiles(agentId, Array.from(event.dataTransfer.files));
      }}
    >
      {children}
      {over && (
        <div className="pointer-events-none absolute inset-0 z-20 flex animate-fadeIn items-center justify-center bg-surface/80 p-3 backdrop-blur-sm motion-reduce:animate-none">
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-brand-400/70 px-6 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-brand-500/15">
              <Upload size={22} className="text-brand-300" aria-hidden="true" />
            </span>
            <p className="text-base font-semibold text-white">Drop to attach to {agentName ?? 'this agent'}</p>
            <p className="text-xs text-zinc-400">Up to {APP_CHAT_FILES_MAX} files, {MAX_MB} MB each</p>
          </div>
        </div>
      )}
    </div>
  );
}

/** A file name that shortens in the middle as space runs out, keeping its ending ("quarterly-ho…final.csv"). */
function MiddleName({ name, className }: { name: string; className: string }) {
  const dot = name.lastIndexOf('.');
  const keep = Math.min(name.length, Math.max(8, dot > 0 ? name.length - dot + 5 : 8));
  const head = name.slice(0, name.length - keep);
  return (
    <span className={`flex min-w-0 whitespace-pre ${className}`}>
      <span className="truncate">{head}</span>
      <span className="flex-shrink-0">{name.slice(name.length - keep)}</span>
    </span>
  );
}

// ── The tray ─────────────────────────────────────────────────────────────

/** The files waiting to go with the next message, above the message box; nothing when there are none. */
export function AttachTray({ agentId, canRetry = true }: { agentId: string | null; canRetry?: boolean }) {
  const items = useChatTray(agentId);
  if (items.length === 0) return null;
  const uploading = items.filter((item) => item.state === 'uploading').length;
  return (
    <div className="mb-2">
      <ul className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 pt-0.5" aria-label="Files to send">
        {items.map((item) => <TrayTile key={item.id} item={item} canRetry={canRetry} />)}
      </ul>
      <span className="sr-only" role="status" aria-live="polite">{uploading ? `Uploading ${uploading} file${uploading === 1 ? '' : 's'}` : ''}</span>
    </div>
  );
}

function TrayTile({ item, canRetry }: { item: TrayFile; canRetry: boolean }) {
  const failed = item.state === 'failed';
  const meta = failed ? (item.error && item.error !== 'Not uploaded' ? `Not uploaded: ${item.error}` : 'Not uploaded')
    : item.state === 'uploading' ? `${formatBytes(item.size)} · ${Math.round(item.progress * 100)}%`
      : formatBytes(item.size);
  return (
    <li
      className={`relative flex h-14 w-[232px] flex-shrink-0 items-center gap-2.5 overflow-hidden rounded-xl pr-1 ring-1 ring-inset ${failed ? 'bg-red-500/[0.08] ring-red-400/40' : 'bg-white/[0.04] ring-white/[0.08]'}`}
      aria-label={`${item.name}, ${failed ? 'not uploaded' : item.state === 'uploading' ? 'uploading' : 'ready'}`}
    >
      {item.preview
        // eslint-disable-next-line @next/next/no-img-element -- a local preview of the person's own file
        ? <img src={item.preview} alt="" className="h-14 w-14 flex-shrink-0 object-cover" />
        : (
          <span className="ml-2 flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.06]">
            <FileTypeIcon mimeType={item.mime || 'application/octet-stream'} size={18} className="text-zinc-400" aria-hidden="true" />
          </span>
        )}
      <span className="min-w-0 flex-1">
        <MiddleName name={item.name} className="text-xs font-medium text-zinc-200" />
        <span className={`block truncate text-[11px] tabular-nums ${failed ? 'text-red-300' : 'text-zinc-500'}`}>{meta}</span>
      </span>
      {failed && canRetry && <IconButton icon={<Retry />} label={`Retry ${item.name}`} size="sm" onClick={() => retryChatFile(item.id)} />}
      <IconButton icon={<X />} label={item.state === 'uploading' ? `Cancel ${item.name}` : `Remove ${item.name}`} size="sm" onClick={() => removeChatFile(item.id)} />
      {item.state === 'uploading' && (
        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-white/[0.06]" aria-hidden="true">
          <span className="block h-full bg-brand-400 transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${Math.max(4, item.progress * 100)}%` }} />
        </span>
      )}
    </li>
  );
}

// ── A message's files ────────────────────────────────────────────────────

/** Where a file of a saved message downloads with its name (the person's own route). */
const fileRoute = (messageId: string, index: number) => `/api/workspace/app-chat/messages/${messageId}/files/${index}`;

/**
 * A message's files in the thread: photos the browser shows as a grid of up
 * to four (a fifth and more as "+N" on the last), opening the preview with
 * previous and next; everything else one row each, downloaded with its name
 * (SVG, HTML and HEIC included: never shown in place). A photo whose link
 * ran out asks for the thread again, once.
 */
export function MessageFiles({ messageId, files, mine, onExpired }: {
  /** The saved message, or null while it is still sending (local previews). */
  messageId: string | null;
  files: readonly AppChatFileView[];
  mine: boolean;
  /** A photo did not load (its signed link ran out, or the file is not a picture a browser shows); by default the thread is read again once. Until a link loads it shows as a file row. */
  onExpired?: () => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const asked = useRef(false);
  // Photos whose link did not load: shown as a file row (its icon and name, opening or downloading like any file).
  // By link, so a fresh signed link after the thread reads again gets another try.
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const photos = files.filter((file) => showsInline(file.mime_type) && !!file.url && !broken.has(file.url));
  const others = files.filter((file) => !photos.includes(file));
  if (files.length === 0) return null;
  const shown = photos.slice(0, 4);
  const extra = photos.length - shown.length;
  const failedLoad = () => {
    if (asked.current) return;
    asked.current = true;
    if (onExpired) onExpired();
    else invalidateTables([...APP_CHAT_TABLES]);
  };
  const current = open === null ? null : photos[open] ?? null;
  const grid = shown.length === 1 ? ''
    : shown.length === 2 ? 'grid h-40 grid-cols-2'
      : 'grid h-[240px] grid-cols-2 grid-rows-2';
  return (
    <div className={`flex w-full min-w-0 flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
      {shown.length > 0 && (
        <div className={`${grid} w-[min(100%,320px)] gap-1 overflow-hidden rounded-2xl ${shown.length === 1 ? 'w-auto max-w-[min(100%,320px)]' : ''}`}>
          {shown.map((file, i) => (
            <button
              key={file.index}
              type="button"
              onClick={() => setOpen(i)}
              aria-label={`Open ${file.name ?? 'photo'}`}
              className={`relative block min-h-0 overflow-hidden bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${shown.length === 3 && i === 0 ? 'row-span-2' : ''}`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a signed link to the person's own file */}
              <img
                src={file.url!}
                alt={file.name ?? ''}
                loading="lazy"
                onError={() => { setBroken((current) => new Set(current).add(file.url!)); failedLoad(); }}
                className={shown.length === 1 ? 'block max-h-[240px] w-auto max-w-full object-cover' : 'h-full w-full object-cover'}
              />
              {extra > 0 && i === shown.length - 1 && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-base font-semibold text-white">+{extra}</span>
              )}
            </button>
          ))}
        </div>
      )}
      {others.map((file) => <FileRow key={file.index} file={file} href={messageId ? fileRoute(messageId, file.index) : null} />)}
      <FilePreviewModal
        isOpen={current !== null}
        onClose={() => setOpen(null)}
        file={current ? { name: current.name ?? 'Photo', file_url: current.url!, mime_type: current.mime_type ?? 'image/png' } : null}
        position={open === null ? undefined : {
          index: open,
          count: photos.length,
          onPrev: () => setOpen((i) => (i === null ? i : Math.max(0, i - 1))),
          onNext: () => setOpen((i) => (i === null ? i : Math.min(photos.length - 1, i + 1))),
        }}
      />
    </div>
  );
}

function FileRow({ file, href }: { file: AppChatFileView; href: string | null }) {
  const name = file.name ?? 'File';
  const body = (
    <>
      <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.06]">
        <FileTypeIcon mimeType={file.mime_type ?? 'application/octet-stream'} size={16} className="text-zinc-400" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <MiddleName name={name} className="text-sm text-zinc-200" />
        {file.size !== null && <span className="block text-[11px] tabular-nums text-zinc-500">{formatBytes(file.size)}</span>}
      </span>
      {href && <Download size={14} className="flex-shrink-0 text-zinc-500 group-hover/file:text-zinc-300" aria-hidden="true" />}
    </>
  );
  const shape = 'group/file flex w-[min(100%,320px)] items-center gap-2.5 rounded-xl bg-white/[0.04] py-2 pl-2 pr-3 ring-1 ring-inset ring-white/[0.07]';
  if (!href) return <div className={`${shape} opacity-70`}>{body}</div>;
  return (
    <a href={href} download={name} aria-label={`Download ${name}`} className={`${shape} transition-colors hover:bg-white/[0.07] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500`}>
      {body}
    </a>
  );
}

/**
 * What a message's voice notes said, as the agent heard them, under the
 * voice note: quiet secondary words with a small Transcript label, folded to
 * four lines with Show more when longer.
 */
export function MessageTranscript({ transcript, mine }: { transcript: string; mine: boolean }) {
  const words = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const el = words.current;
    if (el && !open) setCut(el.scrollHeight > el.clientHeight + 1);
  }, [open, transcript]);
  return (
    <div className={`flex w-[min(100%,320px)] flex-col gap-0.5 px-1 ${mine ? 'self-end' : 'self-start'}`}>
      <span className="text-[11px] text-zinc-500">Transcript</span>
      <p ref={words} className={`whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-400 ${open ? '' : 'line-clamp-4'}`}>{transcript}</p>
      {(cut || open) && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="inline-flex items-center gap-1 self-start rounded px-1 text-xs font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
