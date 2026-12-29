'use client';

import { Download } from 'lucide-react';
import Modal from '@/components/ui/Modal';
import { IconButton } from '@/components/ui/IconButton';
import { skippedReasonLabel, type InboxAttachment, type InboxMessage } from '@/lib/communications/inbox-types';
import { formatDateTime } from '@/lib/time-format';
import { formatBytes } from './inbox-badges';
import { FOCUS } from './thread-parts';
import { FileFace, type ViewUrl } from './thread/EmailFiles';

/**
 * Every file in the conversation once, oldest first, with the email that
 * first sent it. A reply quoting a pasted screenshot carries the same bytes
 * again; that copy is the same file, not another one.
 */
export function threadAttachments(messages: InboxMessage[]): { attachment: InboxAttachment; message: InboxMessage }[] {
  const seen = new Set<string>();
  return messages
    .flatMap((message) => message.attachments.map((attachment) => ({ attachment, message })))
    .filter(({ attachment }) => {
      const key = attachment.sha256 ?? attachment.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * The conversation's attachments in one list, newest email first, the
 * pictures shown inside its emails included. A row opens the file; one that
 * was not kept says why.
 */
export function ThreadAttachmentsDialog({ isOpen, onClose, messages, viewUrl, onOpen, onDownload }: {
  isOpen: boolean;
  onClose: () => void;
  messages: InboxMessage[];
  viewUrl: ViewUrl;
  onOpen: (files: InboxAttachment[], file: InboxAttachment) => void;
  onDownload: (attachment: InboxAttachment) => void;
}) {
  const files = threadAttachments(messages).reverse();
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={`Attachments (${files.length})`} size="lg">
      <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07]">
        {files.map(({ attachment, message }) => {
          const sender = message.original_sender ?? message.from;
          const from = message.channel === 'meeting' ? 'From the meeting' : `${sender?.name || sender?.address || 'Unknown sender'}, ${formatDateTime(message.received_at)}`;
          const words = <>
            <FileFace file={attachment} viewUrl={viewUrl} size="md" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-zinc-100">{attachment.filename}</span>
              <span className="block truncate text-xs text-zinc-400">
                {[attachment.available ? formatBytes(attachment.size_bytes) : skippedReasonLabel(attachment.skipped_reason), from].filter(Boolean).join(' · ')}
              </span>
              {attachment.agent_label && <span className="block truncate text-xs text-zinc-300">{attachment.agent_label}</span>}
            </span>
          </>;
          return (
            <li key={attachment.id} className="flex items-center gap-1 pr-2">
              {attachment.available ? (
                <button type="button" onClick={() => onOpen(files.map((file) => file.attachment), attachment)} aria-label={`Open ${attachment.filename}`}
                  className={`flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-white/[0.03] ${FOCUS}`}>{words}</button>
              ) : <div className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5">{words}</div>}
              {attachment.available && <IconButton icon={<Download />} label={`Download ${attachment.filename}`} onClick={() => onDownload(attachment)} />}
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
