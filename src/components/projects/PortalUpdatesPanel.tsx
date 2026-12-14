'use client';
import { PortalAttachmentError } from '@/lib/portal-update-error';
import { createPortalSubmission } from './portal-submission';
import { portalActions } from './portal-actions';
import { useUndoTrash } from './useUndoTrash';
import { storedFileHref } from '@/lib/storage/stored-file-url';
import { useSignedFileUrls } from '@/lib/storage/use-signed-file-urls';
import { FileInput } from '@/components/ui/inputs/FileInput';

import { useState, useRef } from 'react';
import {
  MessageSquarePlus,
  Pencil,
  Trash2,
  X,
  Paperclip,
  Image as ImageIcon,
  FileText,
  File,
  Loader2,
  Eye,
  Download,
  Globe,
} from 'lucide-react';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { createClient } from '@/lib/supabase/client';
import { toast } from '@/components/ui/Toast';
import { Tooltip } from '@/components/ui/Tooltip';
import { Button } from '@/components/ui/Button';
import { EmptyCard, NoMatches } from './TabLayout';
import type { PortalUpdate, PortalUpdateType, PortalUpdateAttachment } from '@/lib/types';
import { appLocale } from '@/lib/region';
import { pmStorage } from '@/lib/supabase/storage';
import { BUCKETS } from '@/lib/supabase/schema';

interface PortalUpdatesPanelProps {
  projectId: string;
  /** The tab's "Add update" button opens the form; the panel closes it. */
  draft: string | null;
  onDraftChange: (draft: string | null) => void;
  /** The tab toolbar's search and type filter. */
  query?: string;
  typeFilter?: 'all' | PortalUpdateType;
}

interface PendingFile {
  id: string;
  file: globalThis.File;
  name: string;
  mime_type: string;
  file_size: number;
}

const TYPE_CONFIG: Record<
  PortalUpdateType,
  { label: string; bg: string; text: string; dot: string }
> = {
  milestone: {
    label: 'Milestone',
    bg: 'bg-emerald-500/15',
    text: 'text-emerald-300',
    dot: 'bg-emerald-500',
  },
  deliverable: {
    label: 'Deliverable',
    bg: 'bg-blue-500/15',
    text: 'text-blue-300',
    dot: 'bg-blue-500',
  },
  note: { label: 'Note', bg: 'bg-amber-500/15', text: 'text-amber-300', dot: 'bg-amber-500' },
  general: { label: 'General', bg: 'bg-white/[0.06]', text: 'text-zinc-300', dot: 'bg-zinc-400' },
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getAttachmentIcon(mimeType: string) {
  if (mimeType.startsWith('image/')) return ImageIcon;
  if (mimeType === 'text/html') return Globe;
  if (mimeType === 'application/pdf') return FileText;
  return File;
}

function timeAgo(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' });
}

function AttachmentChips({
  attachments,
  onRemove,
}: {
  attachments: PortalUpdateAttachment[];
  onRemove?: (id: string) => void;
}) {
  // Pictures: one signed batch for the update, not a request per picture.
  const imageUrl = useSignedFileUrls(attachments.filter((a) => a.mime_type.startsWith('image/')).map((a) => a.file_url));
  if (attachments.length === 0) return null;
  const images = attachments.filter((a) => a.mime_type.startsWith('image/'));
  const files = attachments.filter((a) => !a.mime_type.startsWith('image/'));

  const downloadFile = async (url: string, name: string) => {
    try {
      const res = await fetch(storedFileHref(url));
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const el = document.createElement('a');
      el.href = blobUrl;
      el.download = name;
      document.body.appendChild(el);
      el.click();
      el.remove();
      URL.revokeObjectURL(blobUrl);
    } catch {
      /* silent */
    }
  };

  return (
    <div className="mt-2 space-y-2">
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((a) => (
            <div key={a.id} className="relative group/att">
              {a.file_url !== '#' ? (
                <img
                  src={imageUrl(a.file_url)}
                  alt={a.name}
                  className="h-16 w-auto rounded-md border border-white/[0.08] object-cover"
                />
              ) : (
                <div className="h-16 w-20 rounded-md border border-white/[0.08] bg-white/[0.06] flex items-center justify-center">
                  <ImageIcon aria-hidden="true" size={16} className="text-zinc-500" />
                </div>
              )}
              {onRemove ? (
                <button
                  aria-label={`Remove ${a.name}`}
                  onClick={() => onRemove(a.id)}
                  className="absolute -top-1.5 -right-1.5 p-0.5 bg-surface-raised border border-white/[0.08] rounded-full text-zinc-500 hover:text-red-500 shadow-sm sm:opacity-0 sm:group-hover/att:opacity-100 sm:focus-within:opacity-100 transition-opacity"
                >
                  <X size={10} />
                </button>
              ) : (
                a.file_url !== '#' && (
                  <div className="absolute inset-0 rounded-md flex items-center justify-center gap-1 transition-colors sm:bg-black/0 sm:group-hover/att:bg-black/40 sm:opacity-0 sm:group-hover/att:opacity-100 sm:focus-within:opacity-100">
                    <Tooltip content="Preview">
                      <button
                        onClick={() => window.open(storedFileHref(a.file_url), '_blank', 'noopener,noreferrer')}
                        className="p-1 bg-white/90 rounded text-zinc-300 hover:bg-surface-raised transition-colors"
                      >
                        <Eye size={11} />
                      </button>
                    </Tooltip>
                    <Tooltip content="Download">
                      <button
                        onClick={() => downloadFile(a.file_url, a.name)}
                        className="p-1 bg-white/90 rounded text-zinc-300 hover:bg-surface-raised transition-colors"
                      >
                        <Download size={11} />
                      </button>
                    </Tooltip>
                  </div>
                )
              )}
            </div>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {files.map((a) => {
            const isHtml = a.mime_type === 'text/html';
            const Icon = getAttachmentIcon(a.mime_type);
            return (
              <span
                key={a.id}
                className="inline-flex items-center gap-1.5 px-2 py-1 text-xs bg-white/[0.06] text-zinc-300 rounded-md group/att"
              >
                <Icon size={12} className="text-zinc-500" />
                <span className="max-w-[120px] truncate">{a.name}</span>
                <span className="text-zinc-500">{formatFileSize(a.file_size)}</span>
                {onRemove ? (
                  <button
                    aria-label={`Remove ${a.name}`}
                    onClick={() => onRemove(a.id)}
                    className="p-0.5 text-zinc-500 hover:text-red-500 transition-colors"
                  >
                    <X size={10} />
                  </button>
                ) : (
                  <>
                    {a.file_url !== '#' && (
                      <Tooltip content="Preview">
                        <button
                          onClick={() => window.open(storedFileHref(a.file_url), '_blank', 'noopener,noreferrer')}
                          className="p-0.5 text-zinc-500 hover:text-brand-300 transition-colors"
                        >
                          <Eye size={11} />
                        </button>
                      </Tooltip>
                    )}
                    {!isHtml && a.file_url !== '#' && (
                      <Tooltip content="Download">
                        <button
                          onClick={() => downloadFile(a.file_url, a.name)}
                          className="p-0.5 text-zinc-500 hover:text-brand-300 transition-colors"
                        >
                          <Download size={11} />
                        </button>
                      </Tooltip>
                    )}
                  </>
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PendingFileChips({
  files,
  onRemove,
}: {
  files: PendingFile[];
  onRemove: (id: string) => void;
}) {
  if (files.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1.5">
      {files.map((f) => {
        const isImage = f.mime_type.startsWith('image/');
        const Icon = getAttachmentIcon(f.mime_type);
        return (
          <span
            key={f.id}
            className="inline-flex items-center gap-1.5 px-2 py-1 text-xs bg-white/[0.06] text-zinc-300 rounded-md"
          >
            {isImage ? (
              <ImageIcon aria-hidden="true" size={12} className="text-violet-400" />
            ) : (
              <Icon size={12} className="text-zinc-500" />
            )}
            <span className="max-w-[120px] truncate">{f.name}</span>
            <span className="text-zinc-500">{formatFileSize(f.file_size)}</span>
            <button
              aria-label={`Remove ${f.name}`}
              onClick={() => onRemove(f.id)}
              className="p-0.5 text-zinc-500 hover:text-red-500 transition-colors"
            >
              <X size={10} />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** The Client portal tab's main column: every update the client sees. */
export function PortalUpdatesPanel({ projectId, draft, onDraftChange, query = '', typeFilter = 'all' }: PortalUpdatesPanelProps) {
  const {
    getPortalUpdates,
    savePortalUpdate,
    deletePortalUpdate,
    getTeamMember,
    getPortalSettings,
    getPortalUpdateAttachments,
  } = useApp();
  const { access } = useAuth();
  const { publish } = portalActions(access);
  const { isDemoMode } = useDemo();

  const portalSettings = getPortalSettings(projectId);
  const isPortalEnabled = portalSettings?.enabled ?? false;
  const allUpdates = getPortalUpdates(projectId);
  const isAdding = publish && draft === 'new';
  const editingId = publish && !isAdding ? draft : null;
  const missingEdit = editingId && !allUpdates.some(update => update.id === editingId);
  const needle = query.trim().toLowerCase();
  const updates = allUpdates.filter((u) => u.id === editingId || (
    (typeFilter === 'all' || u.update_type === typeFilter) &&
    (!needle || u.title.toLowerCase().includes(needle) || (u.content || '').toLowerCase().includes(needle))));

  const [submission] = useState(createPortalSubmission);
  const uploadedUrls = useRef(new Map<string, string>());
  const [saveError, setSaveError] = useState('');
  const undoTrash = useUndoTrash();
  const [uploading, setUploading] = useState(false);

  // Form state
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [updateType, setUpdateType] = useState<PortalUpdateType>('general');
  const [pendingFiles, setPendingFiles] = useState<PendingFile[]>([]);

  // Edit-mode attachment state
  const [removedAttachmentIds, setRemovedAttachmentIds] = useState<string[]>([]);

  const fileRef = useRef<HTMLInputElement>(null);

  const resetForm = () => {
    setTitle('');
    setContent('');
    setUpdateType('general');
    setPendingFiles([]);
    setRemovedAttachmentIds([]);
    uploadedUrls.current.clear();
    setSaveError('');
    submission.discard();
    onDraftChange(null);
  };

  const handleFilePick = (files: FileList | null) => {
    if (!files || uploading) return;
    const picked = Array.from(files).map(file => ({
      id: crypto.randomUUID(), file, name: file.name,
      mime_type: file.type || 'application/octet-stream', file_size: file.size,
    }));
    setPendingFiles(prev => [...prev, ...picked]);
  };

  const handleStartEdit = (update: PortalUpdate) => {
    onDraftChange(update.id);
    setTitle(update.title);
    setContent(update.content);
    setUpdateType(update.update_type);
  };

  const handleSave = async () => {
    if (!publish || !draft || !title.trim() || uploading) return;
    try {
      await submission.save(async draftId => {
        setUploading(true);
        setSaveError('');
        const files = [];
        for (const { file, ...metadata } of pendingFiles) {
          let url = isDemoMode ? '#' : uploadedUrls.current.get(metadata.id);
          if (!url) {
            const bucket = pmStorage(createClient()).from(BUCKETS.portalFiles);
            const path = `updates/${projectId}/${metadata.id}-${metadata.name}`;
            const { error } = await bucket.upload(path, file, { upsert: true });
            if (error) throw error;
            url = bucket.getPublicUrl(path).data.publicUrl;
            uploadedUrls.current.set(metadata.id, url);
          }
          files.push({ ...metadata, file_url: url });
        }
        await savePortalUpdate({
          id: editingId ?? draftId,
          project_id: projectId,
          title: title.trim(),
          content: content.trim(),
          update_type: updateType,
        }, !!editingId, files, removedAttachmentIds);
      }, () => {
        resetForm();
        toast('success', editingId ? 'Update saved' : 'Update posted');
      });
    } catch (error) {
      setSaveError(error instanceof PortalAttachmentError
        ? error.message : 'Could not confirm the update. Your draft is here. Try again.');
    } finally {
      setUploading(false);
    }
  };

  // Acts at once with Undo (DESIGN.md Rule 6).
  const executeDelete = async (id: string) => {
    if (await deletePortalUpdate(id)) undoTrash('portal_updates', id, { message: 'Update moved to Trash and off the client portal' });
  };

  const renderAttachFileButton = () => (
    <>
      <FileInput
        ref={fileRef}
        multiple
        className="hidden"
        onChange={(e) => {
          handleFilePick(e.target.files);
          if (fileRef.current) fileRef.current.value = '';
        }}
      />
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-300 bg-white/[0.06] hover:bg-white/[0.08] rounded-lg transition-colors"
      >
        <Paperclip size={12} aria-hidden="true" />
        Attach
      </button>
    </>
  );

  const typeOptions = [
    { value: 'general', label: 'General' },
    { value: 'milestone', label: 'Milestone' },
    { value: 'deliverable', label: 'Deliverable' },
    { value: 'note', label: 'Note' },
  ];

  // One form for posting and editing; edit mode also lists existing attachments.
  const renderForm = (mode: 'add' | 'edit', existing: PortalUpdateAttachment[] = []) => (
    <fieldset disabled={uploading} aria-busy={uploading} className="glass-card min-w-0 rounded-xl border border-brand-500/30 p-5 space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_160px] gap-2">
        <TextInput
          autoFocus
          aria-label="Update title"
          value={title}
          onChange={setTitle}
          placeholder="What happened?"
        />
        <Select
          disabled={uploading}
          aria-label="Update type"
          value={updateType}
          onChange={(v) => setUpdateType(v as PortalUpdateType)}
          options={typeOptions}
        />
      </div>
      <Textarea
        aria-label="Update details"
        value={content}
        onChange={setContent}
        placeholder="Add details for the client (optional)"
        rows={3}
      />
      {mode === 'edit' && (
        <AttachmentChips
          attachments={existing}
          onRemove={(id) => setRemovedAttachmentIds((prev) => [...prev, id])}
        />
      )}
      <PendingFileChips
        files={pendingFiles}
        onRemove={(id) => setPendingFiles(files => files.filter(file => file.id !== id))}
      />
      {saveError && <p role="alert" className="text-sm text-red-400">{saveError}</p>}
      <div className="flex items-center gap-2 justify-between">
        {renderAttachFileButton()}
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={resetForm}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!title.trim() || uploading || !!missingEdit}
            icon={uploading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : undefined}
          >
            {uploading ? 'Saving' : mode === 'add' ? 'Post update' : 'Save'}
          </Button>
        </div>
      </div>
    </fieldset>
  );

  if (!isPortalEnabled) return null;

  return (
    <>
      {isAdding && renderForm('add')}
      {missingEdit && (
        <>
          <p role="alert" className="text-sm text-amber-300">This update is no longer available. Copy your changes before closing the draft.</p>
          {renderForm('edit')}
        </>
      )}

      {allUpdates.length > 0 && updates.length === 0 ? (
        <div className="glass-card rounded-xl"><NoMatches>No updates match.</NoMatches></div>
      ) : updates.length > 0 ? (
        <section className="glass-card rounded-xl overflow-hidden" aria-label="Portal updates">
          <ul className="divide-y divide-white/[0.05]">
            {updates.map((update) => {
              const config = TYPE_CONFIG[update.update_type];
              const author = update.author_id ? getTeamMember(update.author_id) : null;
              const attachments = getPortalUpdateAttachments(update.id);

              if (editingId === update.id) {
                return (
                  <li key={update.id} className="p-3">
                    {renderForm('edit', attachments.filter((a) => !removedAttachmentIds.includes(a.id)))}
                  </li>
                );
              }

              return (
                <li key={update.id} className="group flex items-start gap-4 px-5 py-4 hover:bg-white/[0.02] transition-colors">
                  <span className={`w-2.5 h-2.5 rounded-full mt-1.5 flex-shrink-0 ${config.dot}`} aria-hidden="true" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <h3 className="text-sm font-semibold text-white">{update.title}</h3>
                        <span className={`inline-flex items-center px-1.5 py-0.5 text-[11px] font-semibold rounded ${config.bg} ${config.text}`}>
                          {config.label}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <span className="text-xs text-zinc-500 whitespace-nowrap">{timeAgo(update.created_at)}</span>
                        {publish && !draft && <div className="flex items-center sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity">
                          <Tooltip content="Edit">
                            <button
                              type="button"
                              aria-label={`Edit ${update.title}`}
                              onClick={() => handleStartEdit(update)}
                              className="p-1.5 rounded-md text-zinc-500 hover:text-brand-300 hover:bg-white/[0.06] transition-colors"
                            >
                              <Pencil size={14} />
                            </button>
                          </Tooltip>
                          <Tooltip content="Delete">
                            <button
                              type="button"
                              aria-label={`Delete ${update.title}`}
                              onClick={() => void executeDelete(update.id)}
                              className="p-1.5 rounded-md text-zinc-500 hover:text-red-400 hover:bg-white/[0.06] transition-colors"
                            >
                              <Trash2 size={14} />
                            </button>
                          </Tooltip>
                        </div>}
                      </div>
                    </div>
                    {update.content && (
                      <p className="mt-1 text-sm text-zinc-400 leading-relaxed whitespace-pre-wrap break-words line-clamp-4">
                        {update.content}
                      </p>
                    )}
                    <AttachmentChips attachments={attachments} />
                    <p className="text-xs text-zinc-500 mt-2">Posted by {author?.name || 'Team'}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : !isAdding && !missingEdit ? (
        <EmptyCard
          icon={<MessageSquarePlus />}
          title="No updates posted yet"
          description={publish ? "Updates show on the client's portal, newest first. Use Add update to post one." : "Updates appear here once the team publishes them."}
        />
      ) : null}

    </>
  );
}
