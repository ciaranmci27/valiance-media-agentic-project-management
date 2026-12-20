'use client';

import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { NewSinceDivider } from './TaskUnread';
import { setReadData, useRead, warmRead } from '@/lib/query-cache';
import { taskFileCandidatesRead, taskFilesRead } from '@/lib/reads';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Check, Download, Eye, FileText, FolderOpen, Image as ImageIcon, Link2, Loader2, Mail, Plus, Upload, X } from 'lucide-react';
import type { Task } from '@/lib/types';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { toast } from '@/components/ui/Toast';
import { Tooltip } from '@/components/ui/Tooltip';
import { Popover } from '@/components/ui/Popover';
import { Button } from '@/components/ui/Button';
import Modal, { ModalAdvanced } from '@/components/ui/Modal';
import { FileInput } from '@/components/ui/inputs/FileInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { FilePreviewModal } from '@/components/ui/FilePreviewModal';
import { storedFileHref } from '@/lib/storage/stored-file-url';
import { EmptyState } from '@/components/ui/EmptyState';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { Bone, CardAction, Skeleton } from '@/components/projects/TabLayout';
import { formatBytes, formatFullTime } from '@/components/inbox/inbox-badges';
import { setTaskFileCount } from './task-file-counts';
import {
  addTaskLink, downloadTaskFile, linkTaskFile, taskFileViewUrl, trashTaskFile, uploadTaskFile,
  type TaskFileCandidates, type TaskFileView,
} from '@/lib/task-files/client';

type Picker = 'email' | 'project';

/**
 * The task's Files & links: its own uploads, the email attachments and
 * project files linked to it (never copied), and web links. Add from the
 * device (or drop files on the section), from the task's emails, from the
 * project's files, or by address. The caller's `section` draws the heading,
 * so it matches the panel or the page.
 */
export function TaskFiles({ task, section, isNew }: {
  task: Task;
  /** Added since the person last looked: a divider goes above the first. */
  isNew?: (file: TaskFileView) => boolean;
  section: (parts: { count?: ReactNode; action?: ReactNode; children: ReactNode }) => ReactNode;
}) {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const canRead = hasPermission(access, 'files.read') || hasPermission(access, 'files.manage');
  const canAdd = hasPermission(access, 'files.upload');
  const canManage = hasPermission(access, 'files.manage');

  const [uploading, setUploading] = useState<{ key: string; name: string }[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [addingLink, setAddingLink] = useState(false);
  const [preview, setPreview] = useState<TaskFileView | null>(null);
  const [dragging, setDragging] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const enabled = canRead && !isDemoMode;

  // Cached reads (reads.ts): the files are warmed before the panel opens;
  // the Add menu's candidates load as it opens, ahead of the click they need.
  const filesRead = useRead(enabled ? taskFilesRead(task.id) : null);
  const candidatesRead = useRead(enabled && canAdd && (menuOpen || picker) ? taskFileCandidatesRead(task.id) : null);
  const filesFailed = filesRead.failed || filesRead.refreshFailed;
  const files = filesFailed ? null : filesRead.data ?? null;
  const candidatesFailed = candidatesRead.failed || candidatesRead.refreshFailed;
  const shownCandidates: TaskFileCandidates | null = candidatesFailed ? null : candidatesRead.data ?? null;

  // Whatever the list now holds, the task's card counts the same.
  useEffect(() => {
    if (filesRead.data) setTaskFileCount(task.id, filesRead.data.length);
  }, [filesRead.data, task.id]);

  const setFiles = (update: (current: TaskFileView[]) => TaskFileView[]) => {
    // A write before the first successful read is not the full list.
    if (!files) {
      void warmRead(taskFilesRead(task.id), { force: true });
      return;
    }
    setReadData(taskFilesRead(task.id), (current) => update(current ?? []));
  };
  // A file the task already had comes back as that entry: keep one of each.
  const keep = (file: TaskFileView) => setFiles((current) => [...current.filter((f) => f.id !== file.id), file]);

  // After an add or a removal, so "Added" stays true; quietly, in the background.
  const refreshCandidates = () => {
    if (canAdd) void warmRead(taskFileCandidatesRead(task.id), { force: true });
  };

  const upload = async (list: FileList | File[]) => {
    for (const file of Array.from(list)) {
      const key = `${file.name}:${file.size}:${Date.now()}`;
      setUploading((current) => [...current, { key, name: file.name }]);
      try {
        keep(await uploadTaskFile(task.id, file));
      } catch (error) {
        toast('error', error instanceof Error ? error.message : `Could not add ${file.name}`);
      } finally {
        setUploading((current) => current.filter((row) => row.key !== key));
      }
    }
    refreshCandidates();
  };

  const remove = async (file: TaskFileView) => {
    try {
      await trashTaskFile(task.id, file.id);
      setFiles((current) => current.filter((f) => f.id !== file.id));
      refreshCandidates();
      toast('success', `Removed ${file.name}. It is in Trash if you need it back.`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not remove the file');
    }
  };

  const download = (file: TaskFileView) => {
    downloadTaskFile(task.id, file.id).catch((error) => toast('error', error instanceof Error ? error.message : 'Could not download the file'));
  };

  // Stable while open: the preview refetches whenever its file object changes.
  const previewFile = useMemo(
    () => (preview ? { name: preview.name, file_url: taskFileViewUrl(task.id, preview.id), mime_type: preview.mime_type } : null),
    [preview, task.id],
  );

  // Files dragged in from outside the browser, anywhere over the page, are
  // the open task's: the whole page shows where they will go, and a drop
  // uploads them. A drag that starts in the page (a card on the board, an
  // image) is not a file from outside and is left alone.
  const uploadRef = useRef(upload);
  useEffect(() => { uploadRef.current = upload; });
  useEffect(() => {
    if (!enabled || !canAdd) return;
    let inside = false;
    let depth = 0;
    const carriesFiles = (event: globalThis.DragEvent) => !inside && !!event.dataTransfer?.types.includes('Files');
    const onDragStart = () => { inside = true; };
    const onDragEnd = () => { inside = false; };
    const onDragEnter = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event)) return;
      depth++;
      setDragging(true);
    };
    const onDragOver = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (event: globalThis.DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      if (event.dataTransfer?.files.length) void uploadRef.current(event.dataTransfer.files);
    };
    window.addEventListener('dragstart', onDragStart);
    window.addEventListener('dragend', onDragEnd);
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragstart', onDragStart);
      window.removeEventListener('dragend', onDragEnd);
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      setDragging(false);
    };
  }, [enabled, canAdd]);

  if (!enabled) return null;

  const toggleMenu = () => setMenuOpen((open) => !open);
  const empty = files !== null && files.length === 0 && uploading.length === 0;
  const firstNewFile = files && isNew ? files.findIndex(isNew) : -1;
  const menu = canAdd && (
      <Popover
        anchorRef={menuRef}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        align={empty ? 'start' : 'end'}
        width={232}
        className="bg-surface-raised rounded-lg shadow-xl border border-white/[0.08] py-1"
      >
        <MenuItem icon={Upload} label="Upload from device" onClick={() => { setMenuOpen(false); inputRef.current?.click(); }} />
        <MenuItem
          icon={Mail}
          label="From emails and meetings"
          hint={shownCandidates ? String(shownCandidates.email_attachments.length) : undefined}
          disabled={shownCandidates?.email_attachments.length === 0}
          onClick={() => { setMenuOpen(false); setPicker('email'); }}
        />
        <MenuItem
          icon={FolderOpen}
          label="From project files"
          hint={shownCandidates ? String(shownCandidates.project_files.length) : undefined}
          disabled={shownCandidates?.project_files.length === 0}
          onClick={() => { setMenuOpen(false); setPicker('project'); }}
        />
        <MenuItem icon={Link2} label="Add a link" onClick={() => { setMenuOpen(false); setAddingLink(true); }} />
      </Popover>
  );
  // Empty, the section's own "+ Add a file" row opens the menu; with files, the heading does.
  const action = canAdd && !empty ? (
    <div ref={menuRef}>
      <CardAction onClick={toggleMenu} aria-expanded={menuOpen} aria-label="Add a file or link">
        <Plus size={14} aria-hidden="true" />
        Add
      </CardAction>
      {menu}
    </div>
  ) : undefined;

  const count = files?.length;
  const body = (
    <div>
      {canAdd && (
        <FileInput
          ref={inputRef}
          className="hidden"
          multiple
          aria-label="Choose files to add to this task"
          onChange={(event) => {
            if (event.target.files?.length) void upload(event.target.files);
            event.target.value = '';
          }}
        />
      )}

      {filesFailed ? (
        <EmptyState compact variant="error" title="Could not load files and links" onRetry={filesRead.reload} />
      ) : files === null ? (
        <FileSkeleton />
      ) : empty ? (
        canAdd ? (
          <div ref={menuRef}>
            <button
              type="button"
              onClick={toggleMenu}
              aria-expanded={menuOpen}
              className="w-full flex items-center gap-2 -mx-2 px-2 py-1.5 rounded-lg text-sm text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.03] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <Plus size={16} aria-hidden="true" />
              Add a file or link, or drop a file here
            </button>
            {menu}
          </div>
        ) : (
          <p className="text-sm text-zinc-500">No files or links.</p>
        )
      ) : (
        <ul className="space-y-1.5">
          {files.map((file, index) => (
            <Fragment key={file.id}>
            {index === firstNewFile && <NewSinceDivider />}
            <FileRow
              taskId={task.id}
              projectId={task.project_id}
              file={file}
              onPreview={() => setPreview(file)}
              onDownload={() => download(file)}
              onRemove={(file.added_by === teamMemberId ? canAdd || canManage : canManage) ? () => void remove(file) : undefined}
            />
            </Fragment>
          ))}
        </ul>
      )}
      {uploading.length > 0 && (
        <ul className="mt-1.5 space-y-1.5">
          {uploading.map((row) => (
            <li key={row.key} className="flex items-center gap-2.5 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2">
              <Loader2 size={16} className="flex-shrink-0 animate-spin text-zinc-400 motion-reduce:animate-none" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-zinc-200">{row.name}</span>
              <span className="text-[11px] text-zinc-400">Uploading</span>
            </li>
          ))}
        </ul>
      )}

      {dragging && createPortal(
        <div className="pointer-events-none fixed inset-0 z-(--z-dialog) flex items-center justify-center bg-black/60 p-4 animate-fadeIn motion-reduce:animate-none sm:p-8">
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-brand-400/70 bg-surface/90 px-6 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-500/15">
              <Upload size={26} className="text-brand-300" aria-hidden="true" />
            </span>
            <p className="text-lg font-semibold text-white">Drop to add to this task</p>
            <p className="max-w-md truncate text-sm text-zinc-300">{task.title}</p>
            <p className="text-xs text-zinc-400">Uploaded as the task&apos;s own files, up to 50 MB each</p>
          </div>
        </div>,
        document.body,
      )}
      <span className="sr-only" aria-live="polite">{uploading.length > 0 ? `Uploading ${uploading.length} file${uploading.length === 1 ? '' : 's'}` : ''}</span>

      <FilePreviewModal isOpen={!!preview} onClose={() => setPreview(null)} file={previewFile} />
      {canAdd && addingLink && <AddLinkDialog taskId={task.id} onClose={() => setAddingLink(false)} onAdded={keep} />}
      {canAdd && picker && (
        <CandidatePicker
          kind={picker}
          candidates={shownCandidates}
          retry={candidatesFailed ? candidatesRead.reload : undefined}
          onClose={() => setPicker(null)}
          onAdd={async (source) => {
            try {
              const file = await linkTaskFile(task.id, source);
              keep(file);
              refreshCandidates();
              return file;
            } catch (error) {
              toast('error', error instanceof Error ? error.message : 'Could not add the file');
              return null;
            }
          }}
          onRemove={async (fileId) => {
            try {
              await trashTaskFile(task.id, fileId);
              setFiles((current) => current.filter((f) => f.id !== fileId));
              refreshCandidates();
              return true;
            } catch (error) {
              toast('error', error instanceof Error ? error.message : 'Could not remove the file');
              return false;
            }
          }}
        />
      )}
    </div>
  );

  return <>{section({ count, action, children: body })}</>;
}

function FileSkeleton() {
  return (
    <Skeleton label="Loading files" className="space-y-1.5">
      <Bone className="h-12 w-full" />
      <Bone className="h-12 w-full" />
    </Skeleton>
  );
}

function MenuItem({ icon: Icon, label, hint, disabled = false, onClick }: { icon: typeof Upload; label: string; hint?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-zinc-300 hover:bg-white/[0.06] hover:text-white transition-colors focus:outline-none focus-visible:bg-white/[0.06] disabled:cursor-not-allowed disabled:text-zinc-500 disabled:hover:bg-transparent"
    >
      <Icon size={14} className="text-zinc-400" aria-hidden="true" />
      {label}
      {hint !== undefined && <span className="ml-auto font-mono text-xs tabular-nums text-zinc-400">{hint}</span>}
    </button>
  );
}

/**
 * Where a linked file comes from, in a few words, with the email or meeting one click
 * away: in the project's Communication tab when the task is open there, as
 * the task's email list links it.
 */
function sourceLabel(file: TaskFileView, emailHref: (threadId: string, messageId: string) => string): ReactNode {
  if (!file.available) return 'No longer available';
  if (file.source?.type === 'email') {
    // A meeting's file is its transcript or notes; its source is a message like an email's.
    if (!file.source.thread_id || !file.source.message_id) return 'From a message';
    return (
      <Link
        href={emailHref(file.source.thread_id, file.source.message_id)}
        className="rounded text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        From &ldquo;{file.source.subject || 'an email'}&rdquo;
      </Link>
    );
  }
  if (file.source?.type === 'project_file') return 'Project file';
  return null;
}

/** A link's address without its scheme, for the row under its name. */
const shownAddress = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/** Adds a link by its address. The name is optional: left out, it is the site's. */
function AddLinkDialog({ taskId, onClose, onAdded }: { taskId: string; onClose: () => void; onAdded: (file: TaskFileView) => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { requestClose, dialog } = useDiscardGuard(!!url || !!name, onClose);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !url.trim()) return;
    setSaving(true);
    setError(null);
    try {
      onAdded(await addTaskLink(taskId, { url: url.trim(), ...(name.trim() ? { name: name.trim() } : {}) }));
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not add the link');
      setSaving(false);
    }
  };

  return (
    <>
    <Modal isOpen preventDismiss={saving} onClose={requestClose} title="Add a link" primaryAction={{ label: 'Add link', form: 'task-add-link', disabled: !url.trim(), busy: saving }}>
      <form id="task-add-link" onSubmit={(event) => void save(event)} className="space-y-4">
        <p className="sr-only">Add a web address to this task, such as a video, a design or a shared document.</p>
        <TextInput
          disabled={saving}
          label="Address"
          value={url}
          onChange={(value) => { setUrl(value); setError(null); }}
          placeholder="https://www.loom.com/share/abc"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          required
          error={error ?? undefined}
        />
        <ModalAdvanced label="Add a name">
          <TextInput disabled={saving} label="Name" value={name} onChange={setName} maxLength={255} autoComplete="off" placeholder="Shown instead of the address" />
        </ModalAdvanced>
      </form>
    </Modal>
    {dialog}
    </>
  );
}

function FileRow({ taskId, projectId, file, onPreview, onDownload, onRemove }: {
  taskId: string;
  projectId: string;
  file: TaskFileView;
  onPreview: () => void;
  onDownload: () => void;
  onRemove?: () => void;
}) {
  const Icon = file.url ? Link2 : file.preview === 'image' ? ImageIcon : FileText;
  const previewable = file.available && file.preview !== null;
  const pathname = usePathname();
  const inProject = !!pathname?.startsWith(`/projects/${projectId}`);
  const source = sourceLabel(file, (threadId, messageId) => inProject
    ? `/projects/${projectId}?tab=communication&thread=${threadId}&message=${messageId}`
    : `/inbox?thread=${threadId}&message=${messageId}`);
  return (
    <li className="flex items-start gap-2.5 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2">
      {file.preview === 'image' && file.available ? (
        // eslint-disable-next-line @next/next/no-img-element -- a signed storage link, not a static asset
        <img src={taskFileViewUrl(taskId, file.id)} alt="" loading="lazy" className="h-9 w-9 flex-shrink-0 rounded-md border border-white/[0.08] object-cover" />
      ) : (
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-md bg-white/[0.04]">
          <Icon size={16} className="text-zinc-400" aria-hidden="true" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        {file.url ? (
          <Tooltip content={file.url} className="max-w-full">
            <a
              href={storedFileHref(file.url)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${file.name} in a new tab`}
              className="block max-w-full truncate rounded text-left text-xs font-medium text-zinc-100 underline decoration-white/20 underline-offset-2 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {file.name}
            </a>
          </Tooltip>
        ) : previewable ? (
          <Tooltip content={file.name} className="max-w-full">
            <button
              type="button"
              onClick={onPreview}
              aria-label={`Preview ${file.name}`}
              className="block max-w-full truncate rounded text-left text-xs font-medium text-zinc-100 underline decoration-white/20 underline-offset-2 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {file.name}
            </button>
          </Tooltip>
        ) : (
          <p className="truncate text-xs font-medium text-zinc-200" title={file.name}>{file.name}</p>
        )}
        <p className="truncate text-[11px] text-zinc-400">
          {file.url ? shownAddress(file.url) : formatBytes(file.file_size)}
          {source && <> · {source}</>}
        </p>
        {file.note && <p className="mt-0.5 break-words text-[11px] leading-snug text-zinc-300">{file.note}</p>}
      </div>
      <div className="flex flex-shrink-0 items-center">
        {file.available && !file.url && (
          <Tooltip content="Download">
            <button
              type="button"
              onClick={onDownload}
              aria-label={`Download ${file.name}`}
              className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <Download size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        {onRemove && (
          <Tooltip content="Remove from task">
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove ${file.name} from this task`}
              className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
      </div>
    </li>
  );
}

/**
 * Picks files that already exist (an email's attachments, the project's
 * files) and links them to the task, or takes them off again. A click shows
 * its result at once; the request runs behind it and a failure puts the row
 * back with a message.
 */
function CandidatePicker({ kind, candidates, retry, onClose, onAdd, onRemove }: {
  kind: Picker;
  candidates: TaskFileCandidates | null;
  retry?: () => void;
  onClose: () => void;
  /** The task file it became, or null when adding failed (the caller says why). */
  onAdd: (source: { email_attachment_id: string } | { entity_file_id: string }) => Promise<TaskFileView | null>;
  /** Whether it came off; the caller says why not. */
  onRemove: (taskFileId: string) => Promise<boolean>;
}) {
  // What a click changed, ahead of the server: candidate id to the task file
  // holding it (null: not on the task). Busy rows wait for their request.
  const [changed, setChanged] = useState<Map<string, string | null>>(new Map());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [previewing, setPreviewing] = useState<{ name: string; file_url: string; mime_type: string } | null>(null);
  const mark = (id: string, fileId: string | null | undefined) => setChanged((current) => {
    const next = new Map(current);
    if (fileId === undefined) next.delete(id);
    else next.set(id, fileId);
    return next;
  });
  const setBusyRow = (id: string, on: boolean) => setBusy((current) => {
    const next = new Set(current);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  });

  // Each file opens where it lives: an email's through the Inbox's own link,
  // a project file at its address. Pasted screenshots are all "image.png",
  // so an image shows itself.
  const rows = candidates
    ? kind === 'email'
      ? candidates.email_attachments.map((a) => ({
          id: a.id, name: a.name, size: a.file_size, mime_type: a.mime_type, taskFileId: a.task_file_id, preview: a.preview,
          url: `/api/workspace/inbox/attachments/${a.id}/view`,
          subject: a.subject || 'No subject', date: a.received_at, conversations: a.conversation_count,
        }))
      : candidates.project_files.map((f) => ({
          id: f.id, name: f.name, size: f.file_size, mime_type: f.mime_type, taskFileId: f.task_file_id, preview: f.preview, url: f.url,
          subject: null, date: f.created_at, conversations: 0,
        }))
    : null;

  const toggle = async (id: string, holding: string | null) => {
    setBusyRow(id, true);
    if (holding) {
      mark(id, null);
      if (!(await onRemove(holding))) mark(id, undefined);
    } else {
      mark(id, 'pending');
      const file = await onAdd(kind === 'email' ? { email_attachment_id: id } : { entity_file_id: id });
      mark(id, file ? file.id : undefined);
    }
    setBusyRow(id, false);
  };

  return (
    <Modal isOpen onClose={onClose} title={kind === 'email' ? 'Files from emails' : 'Project files'} size="2xl">
      <p className="sr-only">
        {kind === 'email' ? 'Files from the emails and meetings linked to this task.' : "Files on this task's project."} Adding links the file; nothing is copied.
      </p>
      {retry ? (
        <EmptyState compact variant="error" title="Could not load files" onRetry={retry} />
      ) : rows === null ? (
        <FileSkeleton />
      ) : rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-zinc-400">
          {kind === 'email' ? 'The emails and meetings linked to this task have no files.' : 'This project has no files yet.'}
        </p>
      ) : (
        <ul className="max-h-[65vh] space-y-2 overflow-y-auto">
          {rows.map((row) => {
            const holding = changed.has(row.id) ? changed.get(row.id)! : row.taskFileId;
            const added = holding !== null;
            const open = () => setPreviewing({ name: row.name, file_url: row.url, mime_type: row.mime_type });
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-3 sm:gap-3.5 rounded-xl border border-white/[0.07] bg-white/[0.02] p-2.5 sm:p-3">
                {row.preview === 'image' ? (
                  // A second way in for the mouse; the eye button is the one keyboards and screen readers get.
                  <button type="button" tabIndex={-1} aria-hidden="true" onClick={open} className="flex-shrink-0 rounded-md">
                    {/* eslint-disable-next-line @next/next/no-img-element -- a signed storage link, not a static asset */}
                    <img src={storedFileHref(row.url)} alt="" loading="lazy" className="h-12 w-12 sm:h-14 sm:w-14 rounded-lg border border-white/[0.08] object-cover transition-opacity hover:opacity-80" />
                  </button>
                ) : (
                  <span className="flex h-12 w-12 sm:h-14 sm:w-14 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.04]">
                    <FileText size={20} className="text-zinc-400" aria-hidden="true" />
                  </span>
                )}
                <div className="min-w-0 flex-[1_1_10rem]">
                  <p className="break-words text-sm font-medium text-zinc-100" title={row.name}>{row.name}</p>
                  {row.subject && <p className="mt-0.5 line-clamp-2 break-words text-xs text-zinc-300" title={row.subject}>{row.subject}</p>}
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                    <span>{formatBytes(row.size)} · {formatFullTime(row.date)}</span>
                    {row.conversations > 1 && (
                      <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[11px] font-medium text-zinc-300">
                        In {row.conversations} conversations
                      </span>
                    )}
                  </p>
                </div>
                <div className="ml-auto flex flex-shrink-0 items-center gap-1.5">
                  {row.preview && (
                    <Tooltip content="Preview">
                      <button
                        type="button"
                        onClick={open}
                        aria-label={`Preview ${row.name}`}
                        className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                      >
                        <Eye size={16} aria-hidden="true" />
                      </button>
                    </Tooltip>
                  )}
                  {added ? (
                    <Tooltip content="Remove from task">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Check size={14} aria-hidden="true" />}
                        onClick={() => void toggle(row.id, holding === 'pending' ? null : holding)}
                        disabled={busy.has(row.id)}
                        aria-label={`${row.name} is on this task. Remove it`}
                      >
                        Added
                      </Button>
                    </Tooltip>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void toggle(row.id, null)}
                      disabled={busy.has(row.id)}
                      aria-label={`Add ${row.name} to this task`}
                    >
                      Add
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <FilePreviewModal isOpen={!!previewing} onClose={() => setPreviewing(null)} file={previewing} />
    </Modal>
  );
}
