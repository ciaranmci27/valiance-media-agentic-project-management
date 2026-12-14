'use client';

import { showWaitingCard, waitingForSort } from '@/lib/communications/inbox-waiting';
import type { InboxSortingState } from '@/lib/communications/inbox-types';
import { useContext, useMemo, useState } from 'react';
import { ChevronDown, Download, ExternalLink, FileText, Filter, Forward, Image as ImageIcon, Paperclip, Reply, Tag } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { Tooltip } from '@/components/ui/Tooltip';
import { formatDateTime, formatDay, formatTime } from '@/lib/time-format';
import { MEETING_PACKAGE_LABELS, skippedReasonLabel, type InboxAttachment, type InboxLinkedTask, type InboxMessage } from '@/lib/communications/inbox-types';
import { hasQuotedHtml, inlineImageIds, linkParts, opensAsHtml } from '@/lib/communications/email/display';
import { outreachReason } from '@/lib/communications/outreach';
import type { ReplyLink } from '@/lib/communications/email/reply-link';
import { EmailBodyFrame } from './EmailBodyFrame';
import { SenderShield, formatBytes } from './inbox-badges';
import { meetingNoteLines, TranscriptReader } from './MeetingParts';
import { ICONS } from '@/lib/icons';
import { TaskUndoContext, recipientsLine, senderShield } from './thread-parts';
import { AgentCard, type CardDraft } from './ThreadAgentCard';

/** Opens a stored attachment in the browser (a redirect to a fresh signed link). */
export function attachmentViewUrl(attachmentId: string): string {
  return `/api/workspace/inbox/attachments/${attachmentId}/view`;
}

/** What the preview renders an attachment as: its kind decides, never the declared type alone. */
export function previewType(attachment: InboxAttachment): string {
  if (attachment.kind === 'pdf') return 'application/pdf';
  if (attachment.kind === 'text') return attachment.content_type.startsWith('text/') ? attachment.content_type.split(';')[0] : 'text/plain';
  return attachment.content_type;
}

/** Plain email text with each web link cut down to its site name, so tracking URLs never spill across the card. */
function EmailText({ text }: { text: string }) {
  const parts = useMemo(() => linkParts(text), [text]);
  return (
    // A div, not a p: each link's tooltip wraps it in a block.
    <div className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere]">
      {parts.map((part, index) => 'url' in part ? (
        // The real address on hover, so a link's words never hide where it goes.
        <Tooltip key={index} content={<span className="block max-w-xs whitespace-normal break-all">{part.url}</span>}>
        <a
          href={part.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          className="inline-flex items-baseline gap-0.5 rounded text-brand-300 underline decoration-brand-300/30 underline-offset-2 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {part.label}
          <ExternalLink size={10} className="flex-shrink-0 self-center" aria-hidden="true" />
        </a>
        </Tooltip>
      ) : <span key={index}>{part.text}</span>)}
    </div>
  );
}

export function MessageCard({ message, sortingState, agentName, focused, viewUrl, onRule, onSenderCheck, checking, decision, inMeetingCard, onDownload, onPreview, draft, reply }: {
  /** "This is really them" or "Report as fake", for people who may act on the thread. */
  onSenderCheck?: (verdict: 'real' | 'fake' | 'undo') => void;
  /** Its sender check is saving. */
  checking?: boolean;
  message: InboxMessage;
  sortingState?: InboxSortingState;
  agentName: string;
  focused: boolean;
  /** Where a stored attachment opens in the browser; null in demo mode. */
  viewUrl: ((attachmentId: string) => string) | null;
  /** Make or change the sender rule for this email's sender. */
  onRule?: () => void;
  /** The decision this email's agent reply waits on, shown inside that reply. */
  decision?: React.ReactNode;
  /** A meeting's package: the meeting's one card, after its words, holds what the agent made of it. */
  inMeetingCard?: boolean;
  /** The reply draft that answers this email, shown inside the agent's card. */
  draft?: CardDraft;
  /** Opens this email, or a reply to it, in the person's own mail: the Inbox never sends. */
  reply?: ReplyLink | null;
  onDownload: (attachment: InboxAttachment) => void;
  onPreview?: (attachment: InboxAttachment) => void;
}) {
  // Sent back: New again with the agent's earlier plan still shown, and no answer since (an answer is
  // the other way back, and its card waits on the agent itself). The earlier plan is superseded.
  const replanning = message.status === 'new' && !!message.triage
    && !(message.answer && Date.parse(message.answer.at) >= Date.parse(message.triage.created_at));
  const hasNewText = !!message.new_text?.trim();
  const fullDiffers = !!message.html_body || (!!message.text_body && message.text_body.trim() !== (message.new_text ?? '').trim());
  const asHtml = opensAsHtml(message);
  // Newsletters, notifications and forwards open as the whole email; a reply opens on what is new.
  const [full, setFull] = useState(asHtml || !hasNewText);
  // A reply whose HTML marks its quoted history shows as designed, minus that history.
  const trimmed = !asHtml && hasNewText && hasQuotedHtml(message.html_body);
  const showingHtml = !!message.html_body && (full || trimmed);
  const inlineImages = useMemo(() => {
    const map: Record<string, string> = {};
    if (!viewUrl) return map;
    for (const attachment of message.attachments) {
      if (attachment.content_id && attachment.available && attachment.kind === 'image') map[attachment.content_id] = viewUrl(attachment.id);
    }
    return map;
  }, [message.attachments, viewUrl]);
  // The agent's note covers what the agent did; people's links live in the thread's strip.
  const { trashed, trashedReminders, unlinked } = useContext(TaskUndoContext);
  // A task trashed or unlinked here stays on its email (with Restore) after the thread stops listing it.
  const agentLinks = useMemo(() => {
    const live = message.linked_tasks.filter((task) => task.by === 'agent');
    const has = (task: InboxLinkedTask) => live.some((t) => t.task_id === task.task_id && t.relation === task.relation);
    const gone = [...Object.values(trashed), ...Object.values(unlinked)]
      .filter((entry) => entry.messageId === message.id && !has(entry.task))
      .map((entry) => entry.task);
    return [...live, ...gone];
  }, [message.linked_tasks, message.id, trashed, unlinked]);
  // So does a reminder.
  const reminders = useMemo(() => [
    ...message.reminders,
    ...Object.values(trashedReminders)
      .filter((entry) => entry.messageId === message.id && !message.reminders.some((reminder) => reminder.id === entry.reminder.id))
      .map((entry) => entry.reminder),
  ], [message.reminders, message.id, trashedReminders]);
  // Images the HTML already shows in place are not listed again under it.
  const referenced = useMemo(() => inlineImageIds(message.html_body), [message.html_body]);
  const listed = showingHtml
    ? message.attachments.filter((attachment) => !(attachment.content_id && referenced.has(attachment.content_id) && inlineImages[attachment.content_id]))
    : message.attachments;
  // A teammate's forward shows the original sender; the teammate gets their own line.
  const shownFrom = message.original_sender ?? message.from;
  // A meeting message is its package; its from is the teammate who sent it in.
  const meetingPackage = message.channel === 'meeting' ? message.meeting_package ?? 'transcript' : null;
  const sender = meetingPackage
    ? MEETING_PACKAGE_LABELS[meetingPackage]
    : shownFrom?.name || shownFrom?.address || 'Unknown sender';
  const sentInBy = meetingPackage ? message.from?.name || message.from?.address || null : null;
  const packageFile = meetingPackage ? message.attachments.find((attachment) => attachment.kind === 'text') ?? null : null;
  const packageNotes = meetingPackage ? meetingNoteLines(message.text_body ?? message.new_text) : [];
  // A pitch the agent filtered (not a rule or bulk mail): it can go back to the Inbox.
  const pitch = message.triage?.category === 'outreach';
  const teammate = message.forwarded_by?.name || message.from?.name || message.from?.address || 'a teammate';
  const forwardedByTeam = message.routing_basis === 'forwarded_original';
  const routedNote = meetingPackage ? null : forwardedByTeam
    ? `Forwarded by ${teammate}`
    : message.routing_basis === 'team_recipients' ? `Sent by ${teammate}, CC'd to the inbox` : null;
  const recipients = meetingPackage ? null : recipientsLine(message.to, message.cc);
  // One small shield, only when it matters, after the name it is about: the sender, or on a teammate's forward the teammate.
  const shield = meetingPackage ? null : senderShield(message);
  const shieldNode = shield && <SenderShield shield={shield} trust={message.trust} onCheck={onSenderCheck} checking={checking} />;
  // Today's email says its time; an older one says its day too.
  const receivedAt = formatDay(message.received_at) === formatDay(new Date()) ? formatTime(message.received_at) : formatDateTime(message.received_at);

  return (
    <>
    <article
      id={`email-${message.id}`}
      aria-label={meetingPackage === 'notes' ? "Meeting notes by Gemini" : meetingPackage ? 'Meeting transcript' : `Email from ${sender}`}
      className={`rounded-xl border bg-white/[0.02] ${focused ? 'border-brand-400/50 ring-1 ring-brand-400/30' : 'border-white/[0.07]'}`}
    >
      <header className="flex items-start gap-3 px-3 pt-3 sm:px-4 sm:pt-3.5">
        {meetingPackage ? (
          // The package, not a person: a soft tile with what it is.
          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-zinc-300" aria-hidden="true">
            {meetingPackage === 'notes' ? <ICONS.ai size={15} /> : <FileText size={15} />}
          </span>
        ) : <Avatar name={sender} size="sm" />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <div className="inline-flex min-w-0 items-center gap-0.5">
              <span className="min-w-0 break-words text-sm font-semibold text-white [overflow-wrap:anywhere]">{sender}</span>
              {shield?.about === 'sender' && shieldNode}
            </div>
            {/* Phones: the time rides on the name line and the address takes the next; wider, the time ends the line. */}
            <time dateTime={message.received_at} className="ml-auto whitespace-nowrap text-xs tabular-nums text-zinc-400 sm:order-last">{receivedAt}</time>
            {sentInBy && <span className="min-w-0 max-w-full basis-full truncate text-xs text-zinc-400 sm:basis-auto">Sent in by {sentInBy}</span>}
            {!meetingPackage && shownFrom?.name && <span className="min-w-0 max-w-full basis-full truncate text-xs text-zinc-400 sm:basis-auto">{shownFrom.address}</span>}
            {message.is_forward && !forwardedByTeam && !meetingPackage && <Pill icon={<Forward />}>Forwarded</Pill>}
          </div>
          {routedNote && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-zinc-300">
              <Forward size={12} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
              <span>{routedNote}</span>
              {shield?.about === 'forwarder' && shieldNode}
            </div>
          )}
          {recipients && <Recipients line={recipients} />}
        </div>
        {reply && (
          // Phones show the icon alone; the name stays on the link for screen readers.
          <Button size="sm" variant="ghost" className="!-my-1 !px-2 !py-1 flex-shrink-0" href={reply.href} aria-label={reply.label}
            {...(reply.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
            icon={<Reply size={12} aria-hidden="true" />}>
            <span className="hidden sm:inline">{reply.label}</span>
          </Button>
        )}
      </header>

      {message.status === 'ignored' && (
        // Why it was filtered, in a line. What to do about it (Move to Inbox, Always filter this sender, Ask the agent to plan it again) is in the thread's More menu.
        <div className="mx-3 mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-white/[0.03] px-3 py-2 text-xs text-zinc-300 sm:mx-4">
          <span className="min-w-0 flex-1">{pitch ? outreachReason(agentName) : message.sorting?.reason ?? `Filtered as automatic mail${message.auto_mail_reason ? `: ${message.auto_mail_reason}` : ''}.`}</span>
          {onRule && (
            <Button size="sm" variant="ghost" className="!-my-1" onClick={onRule} icon={<Filter size={12} aria-hidden="true" />}>
              {message.sorting?.rule_id ? 'Change rule' : 'Make a rule'}
            </Button>
          )}
        </div>
      )}

      {meetingPackage ? (
        <div className="min-w-0 space-y-2.5 px-2 py-3 sm:px-4">
          {packageNotes.length > 0 && (
            <div className="space-y-1 text-xs leading-relaxed text-zinc-300">
              {packageNotes.map((line, index) => <p key={index} className="break-words [overflow-wrap:anywhere]">{line}</p>)}
            </div>
          )}
          {packageFile && <TranscriptReader attachment={packageFile} kind={meetingPackage} />}
        </div>
      ) : (
      <div className="min-w-0 px-2 py-3 sm:px-4">
        {showingHtml ? (
          <EmailBodyFrame html={message.html_body!} inlineImages={inlineImages} hideQuoted={!full} title={`Email from ${sender}: ${message.subject || 'no subject'}`} />
        ) : (
          <EmailText text={(full ? message.text_body || message.new_text : message.new_text) || 'This email has no text.'} />
        )}
        {/* Only a reply has history to hide; a whole email has nothing to toggle. */}
        {hasNewText && fullDiffers && (message.is_forward || !asHtml) && (
          <button
            type="button"
            onClick={() => setFull((value) => !value)}
            aria-expanded={full}
            className="mt-2 inline-flex items-center gap-1 rounded text-xs font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <ChevronDown size={13} className={`transition-transform motion-reduce:transition-none ${full ? 'rotate-180' : ''}`} aria-hidden="true" />
            {full ? (message.is_forward ? 'Show the note only' : 'Hide earlier emails') : 'Show full email'}
          </button>
        )}
      </div>
      )}

      {listed.length > 0 && <AttachmentList attachments={listed} agentName={agentName} viewUrl={viewUrl} onDownload={onDownload} onPreview={onPreview} />}

      {message.sorting?.superseded_by && (
        <p className="mx-4 mb-3 text-[11px] text-zinc-400">Replaced by a newer alert from the same sender, so it no longer waits on anyone.</p>
      )}
    </article>
    {!inMeetingCard && (message.triage || (message.status === 'new' && showWaitingCard(sortingState)) || draft) && (
      <AgentCard
        cardKey={message.id}
        scope={[message.id]}
        // Sent back: the earlier plan is superseded, so the card shows only that it is planning again.
        triage={replanning ? null : message.triage}
        agentName={agentName}
        items={replanning ? [] : message.plan?.items ?? []}
        // An email with a plan is its plan's; an older triage shows what it linked and set.
        tasks={message.plan || replanning ? [] : agentLinks.map((task) => ({ messageId: message.id, task }))}
        reminders={message.plan || replanning ? [] : reminders.map((reminder) => ({ messageId: message.id, reminder }))}
        points={replanning ? [] : message.reply_points ?? []}
        handled={!!message.reviewed_at}
        answer={message.answer ?? null}
        activity={[
          message.status === 'new' ? waitingForSort(sortingState) : null,
          draft?.writing ? 'Reply draft requested' : null,
        ].filter(Boolean).join(' · ') || null}
        decision={decision}
        draft={draft}
        // Sent back and planning again: the reply being replaced is a click away already.
        earlier={replanning ? message.plan ?? null : message.plan?.earlier ?? null}
      />
    )}
    </>
  );
}

/** Who it went to, folded when long: "To Dana Lee, Sam Park and 12 more", the rest a click away. */
function Recipients({ line }: { line: NonNullable<ReturnType<typeof recipientsLine>> }) {
  const [open, setOpen] = useState(false);
  if (!line.more) return <p className="mt-0.5 break-words text-[11px] text-zinc-400 [overflow-wrap:anywhere]">{line.full}</p>;
  return (
    <p className="mt-0.5 break-words text-[11px] text-zinc-400 [overflow-wrap:anywhere]">
      {open ? line.full : <>{line.lead} and </>}
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`rounded font-medium text-zinc-300 underline decoration-white/20 underline-offset-2 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${open ? 'ml-1.5' : ''}`}
      >
        {open ? 'Show fewer' : `${line.more} more`}
      </button>
    </p>
  );
}

function AttachmentList({ attachments, agentName, viewUrl, onDownload, onPreview }: {
  attachments: InboxAttachment[];
  agentName: string;
  viewUrl: ((attachmentId: string) => string) | null;
  onDownload: (a: InboxAttachment) => void;
  onPreview?: (a: InboxAttachment) => void;
}) {
  return (
    <div className="border-t border-white/[0.05] px-4 py-3">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-zinc-400">
        <Paperclip size={12} aria-hidden="true" />
        {attachments.length} {attachments.length === 1 ? 'attachment' : 'attachments'}
      </p>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {attachments.map((attachment) => {
          const Icon = attachment.kind === 'image' ? ImageIcon : FileText;
          const previewable = !!onPreview && attachment.available && attachment.kind !== 'other';
          const thumbnail = attachment.kind === 'image' && attachment.available && viewUrl;
          return (
            <li key={attachment.id} className="flex min-w-0 items-start gap-2.5 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2">
              {thumbnail ? (
                // eslint-disable-next-line @next/next/no-img-element -- a signed storage link, not a static asset
                <img src={viewUrl(attachment.id)} alt="" loading="lazy" className="h-9 w-9 flex-shrink-0 rounded-md border border-white/[0.08] object-cover" />
              ) : (
                <Icon size={16} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                {previewable ? (
                  <Tooltip content={attachment.filename} className="max-w-full">
                    <button
                      type="button"
                      onClick={() => onPreview!(attachment)}
                      aria-label={`Preview ${attachment.filename}`}
                      className="block max-w-full truncate rounded text-left text-xs font-medium text-zinc-100 underline decoration-white/20 underline-offset-2 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                    >
                      {attachment.filename}
                    </button>
                  </Tooltip>
                ) : (
                  <Tooltip content={attachment.filename} className="max-w-full">
                    <p className="truncate text-xs font-medium text-zinc-200">{attachment.filename}</p>
                  </Tooltip>
                )}
                <p className="text-[11px] text-zinc-400">
                  {attachment.available ? formatBytes(attachment.size_bytes) : skippedReasonLabel(attachment.skipped_reason)}
                </p>
                {attachment.agent_label && (
                  <p className="mt-1 flex items-start gap-1 text-[11px] text-zinc-300">
                    <Tag size={10} className="mt-[3px] flex-shrink-0 text-brand-300" aria-hidden="true" />
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]"><span className="sr-only">{agentName}&apos;s label: </span>{attachment.agent_label}</span>
                  </p>
                )}
              </div>
              {attachment.available && (
                <Tooltip content="Download">
                  <button
                    type="button"
                    onClick={() => onDownload(attachment)}
                    aria-label={`Download ${attachment.filename}`}
                    className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <Download size={14} aria-hidden="true" />
                  </button>
                </Tooltip>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
