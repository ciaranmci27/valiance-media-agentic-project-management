'use client';

import { FileSpreadsheet, FileText, Image as ImageIcon } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { skippedReasonLabel, type InboxAttachment } from '@/lib/communications/inbox-types';
import { formatBytes } from '../inbox-badges';
import { FOCUS } from '../thread-parts';

/** Where a stored attachment opens in the browser: the app's own protected route, or the demo's file. */
export type ViewUrl = (attachmentId: string) => string;
/** A redirect to a fresh signed link, for whoever may read the email. */
export function attachmentViewUrl(attachmentId: string): string {
  return `/api/workspace/inbox/attachments/${attachmentId}/view`;
}

/** An attachment as the preview takes it: its kind decides how it opens, never the type its sender declared alone. */
export function previewFile(attachment: InboxAttachment, viewUrl: ViewUrl): { name: string; file_url: string; mime_type: string } {
  const text = attachment.content_type.startsWith('text/') ? attachment.content_type.split(';')[0] : 'text/plain';
  return {
    name: attachment.filename,
    // Anything but a picture, a PDF or text is only ever downloaded: '#' says there is nothing to show.
    file_url: attachment.kind !== 'other' ? viewUrl(attachment.id) : '#',
    mime_type: attachment.kind === 'pdf' ? 'application/pdf' : attachment.kind === 'text' ? text : attachment.content_type,
  };
}

/** A picture shows itself; anything else shows what kind of file it is. */
export function FileFace({ file, viewUrl, size }: { file: InboxAttachment; viewUrl: ViewUrl; size: 'sm' | 'md' }) {
  const box = size === 'sm' ? 'h-5 w-5' : 'h-9 w-9';
  if (file.kind === 'image' && file.available) {
    // eslint-disable-next-line @next/next/no-img-element -- a signed storage link, not a static asset
    return <img src={viewUrl(file.id)} alt="" loading="lazy" className={`${box} flex-shrink-0 rounded object-cover ring-1 ring-white/[0.1]`} />;
  }
  const Icon = file.kind === 'image' ? ImageIcon : /\.(xlsx?|csv|numbers|ods)$/i.test(file.filename) ? FileSpreadsheet : FileText;
  return <span className={`flex ${box} flex-shrink-0 items-center justify-center rounded bg-white/[0.06] text-zinc-300`}><Icon size={size === 'sm' ? 12 : 16} aria-hidden="true" /></span>;
}

/** The files under an email: one tap opens it. One that was not kept says why instead. */
export function EmailFiles({ files, viewUrl, onOpen }: {
  files: InboxAttachment[];
  viewUrl: ViewUrl;
  /** Opens one of these; the rest are a step away in the preview. */
  onOpen: (files: InboxAttachment[], file: InboxAttachment) => void;
}) {
  return (
    <ul className="mt-3 flex flex-wrap gap-2" aria-label="Attachments">
      {files.map((file) => {
        const words = <>
          <FileFace file={file} viewUrl={viewUrl} size="sm" />
          <span className="truncate font-medium text-zinc-200">{file.filename}</span>
          <span className="flex-shrink-0 text-zinc-400">{file.available ? formatBytes(file.size_bytes) : skippedReasonLabel(file.skipped_reason)}</span>
        </>;
        const box = 'inline-flex max-w-full items-center gap-2 rounded-lg border border-white/[0.07] bg-white/[0.02] py-1.5 pl-1.5 pr-2.5 text-xs';
        return (
          <li key={file.id} className="min-w-0 max-w-full">
            {file.available ? (
              // The agent's own words for the file when it has any: a camera's file name says little.
              <Tooltip content={file.agent_label ?? file.filename} className="max-w-full">
                <button type="button" onClick={() => onOpen(files, file)} aria-label={`Open ${file.filename}`} className={`${box} transition-colors hover:bg-white/[0.05] ${FOCUS}`}>{words}</button>
              </Tooltip>
            ) : <span className={box}>{words}</span>}
          </li>
        );
      })}
    </ul>
  );
}
