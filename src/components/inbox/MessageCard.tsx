'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Fold } from '@/components/ui/Fold';
import { Tooltip } from '@/components/ui/Tooltip';
import { formatDateTime, formatDay, formatTime } from '@/lib/time-format';
import { snippetOf } from '@/lib/communications/inbox-view';
import type { InboxAttachment, InboxMessage, SenderWarning } from '@/lib/communications/inbox-types';
import { hasQuotedHtml, inlineImageIds, linkParts, opensAsHtml } from '@/lib/communications/email/display';
import { EmailBodyFrame } from './EmailBodyFrame';
import { FOCUS, FOLD_LINE, LINK, recipientsLine } from './thread-parts';
import { EmailFiles, type ViewUrl } from './thread/EmailFiles';
import { SenderDoubt } from './thread/SenderDoubt';

/** Today's email says its time; an older one says its day too. */
export function mailTime(value: string): string {
  return formatDay(value) === formatDay(new Date()) ? formatTime(value) : formatDateTime(value);
}

/** Plain email text with each web link cut down to its site name, so tracking URLs never spill across the page. */
function EmailText({ text }: { text: string }) {
  const parts = useMemo(() => linkParts(text), [text]);
  return (
    // A div, not a p: each link's tooltip wraps it in a block.
    <div className="max-w-[68ch] whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">
      {parts.map((part, index) => 'url' in part ? (
        // The real address on hover, so a link's words never hide where it goes.
        <Tooltip key={index} content={<span className="block max-w-xs whitespace-normal break-all">{part.url}</span>}>
        <a
          href={part.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className={`inline-flex items-baseline gap-0.5 rounded text-brand-300 underline decoration-brand-300/30 underline-offset-2 hover:text-brand-200 ${FOCUS}`}
        >
          {part.label}
          <ExternalLink size={10} className="flex-shrink-0 self-center" aria-hidden="true" />
        </a>
        </Tooltip>
      ) : <span key={index}>{part.text}</span>)}
    </div>
  );
}

/** An email's words and files: on what is new in a reply, or the whole of anything else, as its sender designed it. */
function EmailBody({ message, sender, viewUrl, onOpenFile }: {
  message: InboxMessage;
  sender: string;
  viewUrl: ViewUrl;
  onOpenFile: (files: InboxAttachment[], file: InboxAttachment) => void;
}) {
  const hasNewText = !!message.new_text?.trim();
  const fullDiffers = !!message.html_body || (!!message.text_body && message.text_body.trim() !== (message.new_text ?? '').trim());
  const asHtml = opensAsHtml(message);
  // Newsletters, notifications and forwards open as the whole email; a reply opens on what is new.
  const [full, setFull] = useState(asHtml || !hasNewText);
  // A reply whose HTML marks its quoted history shows as designed, minus that history.
  const trimmed = !asHtml && hasNewText && hasQuotedHtml(message.html_body);
  const showingHtml = !!message.html_body && (full || trimmed);
  // The same map as long as its pictures are the same, so a refresh never prepares the email's document again.
  const pictures = message.attachments.filter((file) => file.content_id && file.available && file.kind === 'image').map((file) => `${file.id} ${file.content_id}`).join('\n');
  const inlineImages = useMemo(() => {
    const map: Record<string, string> = {};
    for (const line of pictures ? pictures.split('\n') : []) {
      const at = line.indexOf(' ');
      map[line.slice(at + 1)] = viewUrl(line.slice(0, at));
    }
    return map;
  }, [pictures, viewUrl]);
  // Images the HTML already shows in place are not listed again under it.
  const referenced = useMemo(() => inlineImageIds(message.html_body), [message.html_body]);
  const files = showingHtml
    ? message.attachments.filter((file) => !(file.content_id && referenced.has(file.content_id) && inlineImages[file.content_id]))
    : message.attachments;
  return (
    <>
      <div data-words={message.id} className="selection:bg-brand-500/40">
        {showingHtml ? (
          <EmailBodyFrame html={message.html_body!} inlineImages={inlineImages} hideQuoted={!full} title={`Email from ${sender}: ${message.subject || 'no subject'}`} />
        ) : (
          <EmailText text={(full ? message.text_body || message.new_text : message.new_text) || 'This email has no text.'} />
        )}
      </div>
      {/* Only a reply has history to hide; a whole email has nothing to toggle. */}
      {hasNewText && fullDiffers && (message.is_forward || !asHtml) && (
        <button type="button" onClick={() => setFull((value) => !value)} aria-expanded={full} className={`mt-2 inline-flex items-center gap-1 text-xs ${LINK}`}>
          <ChevronDown size={13} className={`transition-transform motion-reduce:transition-none ${full ? 'rotate-180' : ''}`} aria-hidden="true" />
          {full ? (message.is_forward ? 'Show the note only' : 'Hide earlier emails') : 'Show full email'}
        </button>
      )}
      {files.length > 0 && <EmailFiles files={files} viewUrl={viewUrl} onOpen={onOpenFile} />}
      {message.sorting?.superseded_by && (
        <p className="mt-3 text-xs text-zinc-400">A newer alert from the same sender replaced this one.</p>
      )}
    </>
  );
}

/**
 * One email, flat on the page: the agent's card is the only box in a
 * conversation. The newest is always open. One further back is a line that
 * opens and closes; it starts open right before the newest and folded before
 * that, and what a person opened stays open when another email comes in.
 */
export function MessageCard({ message, place, faceOf, doubt = null, viewUrl, onOpenFile }: {
  message: InboxMessage;
  place: 'newest' | 'before' | 'older';
  /** A teammate's own picture, by address. */
  faceOf: (address: string | null | undefined) => string | undefined;
  /** This email may not be from who it says. */
  doubt?: SenderWarning | null;
  viewUrl: ViewUrl;
  onOpenFile: (files: InboxAttachment[], file: InboxAttachment) => void;
}) {
  const newest = place === 'newest';
  const [unfolded, setUnfolded] = useState(place !== 'older');
  const open = newest || unfolded;
  // An email nobody opened never loads its pictures. Once open, it stays ready.
  const [ready, setReady] = useState(open);
  if (open && !ready) setReady(true);
  // A teammate's forward shows the original sender; the teammate is named on the line under it.
  const from = message.original_sender ?? message.from;
  const sender = from?.name || from?.address || 'Unknown sender';
  const time = <time dateTime={message.received_at} className="ml-auto flex-shrink-0 whitespace-nowrap text-xs tabular-nums text-zinc-400">{mailTime(message.received_at)}</time>;
  const face = <Avatar name={sender} src={faceOf(from?.address)} size="sm" />;
  return (
    <article id={`email-${message.id}`} aria-label={`Email from ${sender}`} className={`lg:px-1 ${newest ? 'pb-1' : 'mb-3 border-b border-white/[0.06] pb-3'}`}>
      {newest ? (
        <header className="flex items-start gap-3">
          {face}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-x-2">
              <span className="inline-flex min-w-0 items-center gap-0.5 text-sm font-semibold text-white">
                <span className="truncate">{sender}</span>
                {doubt && <SenderDoubt warning={doubt} />}
              </span>
              {time}
            </div>
            <WhoLine message={message} sender={sender} />
          </div>
        </header>
      ) : (
        <button type="button" onClick={() => setUnfolded((value) => !value)} aria-expanded={open} className={FOLD_LINE}>
          {face}
          <span className="min-w-0 max-w-[60%] flex-shrink-0 truncate text-sm font-semibold text-white">{sender}</span>
          <span className={`min-w-0 flex-1 truncate text-sm text-zinc-400 transition-opacity motion-reduce:transition-none ${open ? 'opacity-0' : ''}`} aria-hidden={open}>{snippetOf(message.new_text || message.text_body)}</span>
          {time}
        </button>
      )}
      {/* A little wider than its words, so a focus ring at the edge is never cut off. */}
      <Fold open={open} className="-mx-1">
        {ready && (
          <div className={`px-1 pb-1 sm:pl-10 ${newest ? 'pt-3' : ''}`}>
            {!newest && (
              <div className="flex items-start gap-0.5 pb-2">
                {doubt && <SenderDoubt warning={doubt} />}
                <WhoLine message={message} sender={sender} />
              </div>
            )}
            <EmailBody message={message} sender={sender} viewUrl={viewUrl} onOpenFile={onOpenFile} />
          </div>
        )}
      </Fold>
    </article>
  );
}

/** The sender's address and who it went to, on one line: "dana@bloomwell.example · to Scout". A long list folds to "and 12 more". */
function WhoLine({ message, sender }: { message: InboxMessage; sender: string }) {
  const [open, setOpen] = useState(false);
  const from = message.original_sender ?? message.from;
  // What a teammate passed on went to them first: who sent it in says more than the inbox's own address.
  const sentInBy = message.routing_basis === 'forwarded_original' ? message.forwarded_by?.name || message.from?.name || message.from?.address || 'a teammate' : null;
  const line = sentInBy ? null : recipientsLine(message.to, message.cc);
  const address = from && from.address !== sender ? from.address : null;
  const rest = [
    sentInBy ? `Sent in by ${sentInBy}` : message.is_forward ? 'Forwarded' : null,
    line && (open ? line.full : line.lead),
  ].filter((part) => !!part) as string[];
  // Only what starts the line keeps its capital.
  const words = [address, ...rest.map((part, index) => (address || index ? part.charAt(0).toLowerCase() + part.slice(1) : part))].filter(Boolean).join(' · ');
  if (!words) return null;
  return (
    <p className={`min-w-0 flex-1 text-xs text-zinc-400 ${open ? 'break-words [overflow-wrap:anywhere]' : 'flex'}`}>
      <span className={open ? '' : 'truncate'}>{words}</span>
      {!!line?.more && (
        <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open}
          className={`flex-shrink-0 whitespace-pre rounded text-zinc-300 underline decoration-white/20 underline-offset-2 hover:text-white ${FOCUS} ${open ? 'ml-1.5' : 'ml-1'}`}>
          {open ? 'Show fewer' : `and ${line.more} more`}
        </button>
      )}
    </p>
  );
}
