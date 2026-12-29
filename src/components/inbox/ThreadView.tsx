'use client';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft, Check, Eye, Filter, FolderPlus, Hash, Inbox as InboxIcon, Link2, MoreHorizontal, Paperclip, RotateCcw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { aiHomeHref } from '@/lib/ai-home';
import { copyText } from '@/lib/task-copy';
import { APP_CHAT_QUOTE_MAX } from '@/lib/chat/app-chat';
import { SHOW_PLAN_EVENT, openAsk, setAskContext, type AskEmail, type ShowPlanDetail } from '@/lib/chat/app-chat-client';
import { announceInboxChange, inboxClient } from '@/lib/communications/inbox-client';
import { demoAttachmentUrl } from '@/lib/communications/inbox-demo';
import { detailWaiting, reopenChange } from '@/lib/communications/inbox-optimistic';
import type { InboxAttachment, InboxMessage, ThreadProject } from '@/lib/communications/inbox-types';
import { waitsOnYou } from '@/lib/communications/inbox-view';
import { sortIssue } from '@/lib/communications/inbox-waiting';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilePreviewModal } from '@/components/ui/FilePreviewModal';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { toast } from '@/components/ui/Toast';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { canMoveTask, type MovableTask } from '@/components/tasks/MoveTaskDialog';
import { AssistantCard, statusWords, threadStatus, usePlanActions } from './assistant';
import { isSettled } from './assistant/status';
import { messageStanding } from './inbox-badges';
import { LinkTaskDialog } from './LinkTaskDialog';
import { MeetingBody } from './MeetingParts';
import { MessageCard } from './MessageCard';
import { SenderRuleDialog } from './SenderRuleDialog';
import { SortingNotice } from './SortingNotice';
import { ThreadAttachmentsDialog, threadAttachments } from './ThreadAttachmentsDialog';
import { ThreadProjectDialog } from './ThreadProjectDialog';
import { FOCUS, LINK, TOOL, doneToast } from './thread-parts';
import { emailIdeas, knownPeople, quoteIdeas } from './thread/ask-ideas';
import { attachmentViewUrl, previewFile } from './thread/EmailFiles';
import { FollowTasksDialog, tasksToFollow } from './thread/FollowTasks';
import { JumpButton } from './thread/JumpButton';
import { ProjectPicker } from './thread/ProjectPicker';
import { ReadingArea } from './thread/Reading';
import { useThread } from './thread/use-thread';
import { useThreadScroll } from './thread/use-thread-scroll';

interface ThreadViewProps {
  threadId: string;
  focusMessageId?: string | null;
  /** The conversation is gone or out of reach. */
  onMissing?: () => void;
  /** Back to the list on narrow screens, where the list and the conversation take turns. */
  onBack?: () => void;
}

const senderOf = (message: InboxMessage) => {
  const from = message.original_sender ?? message.from;
  return from?.name || from?.address || null;
};

/**
 * The open conversation: its emails flat on the page, oldest first (or a
 * meeting, read as one thing), and under them the agent's one card. Nothing
 * here sends email. Someone who may only read sees the same words without the
 * buttons.
 */
export function ThreadView({ threadId, focusMessageId, onMissing, onBack }: ThreadViewProps) {
  const { isDemoMode } = useDemo();
  const { visibleProjects, team, contacts, contactEmails } = useApp();
  const { access, teamMemberId } = useAuth();
  const client = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const { detail, error, load, changeNow } = useThread(threadId, isDemoMode, onMissing);
  const reload = useCallback(() => void load(true), [load]);
  // Acting is per inbox: the server says (your own inbox, or one shared with you while you hold triage). The demo, which leaves it out, goes by role.
  const canTriage = detail?.can_triage ?? (hasPermission(access, 'inbound_email.triage') || hasPermission(access, 'inbound_email.manage'));
  const actions = usePlanActions(detail, { isDemo: isDemoMode, canTriage, reload });

  const [linkOpen, setLinkOpen] = useState(false);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [ruleFor, setRuleFor] = useState<InboxMessage | null>(null);
  const [follow, setFollow] = useState<{ project: { id: string; name: string }; tasks: MovableTask[] } | null>(null);
  const [preview, setPreview] = useState<{ files: InboxAttachment[]; index: number } | null>(null);
  /** The words of the plan line that is pointed at, and those asked for in the transcript. */
  const [words, setWords] = useState<string | null>(null);
  const [find, setFind] = useState<{ words: string } | null>(null);

  const messages = detail?.messages;
  const newest = messages?.[messages.length - 1] ?? null;
  const isMeeting = detail?.channel === 'meeting';
  const { scroller, subject, mail, card, subjectGone, cardBelow, measure, jump } = useThreadScroll({
    ready: !!detail,
    // A longer conversation opens on its newest email, a linked one on that email; a single email and a meeting open at the top.
    landOn: messages && messages.length > 1 ? focusMessageId ?? (isMeeting ? null : newest!.id) : null,
  });

  const viewUrl = isDemoMode ? demoAttachmentUrl : attachmentViewUrl;
  const openFile = useCallback((files: InboxAttachment[], file: InboxAttachment) => {
    const kept = files.filter((other) => other.available);
    setPreview({ files: kept, index: Math.max(0, kept.findIndex((other) => other.id === file.id)) });
  }, []);
  const previewing = preview?.files[preview.index] ?? null;
  // Stable while it shows: the preview reads the file again whenever this object changes.
  const previewed = useMemo(() => (previewing ? previewFile(previewing, viewUrl) : null), [previewing, viewUrl]);
  const faces = useMemo(() => new Map(team.filter((member) => member.email && member.avatar).map((member) => [member.email.toLowerCase(), member.avatar])), [team]);
  const faceOf = useCallback((address: string | null | undefined) => (address ? faces.get(address.toLowerCase()) : undefined), [faces]);
  const known = useMemo(
    () => (hasPermission(access, 'contacts.manage') ? knownPeople([...contacts, ...contactEmails, ...team]) : null),
    [access, contacts, contactEmails, team],
  );

  // ── The one chat ──
  const title = detail && (isMeeting ? detail.meeting?.title || detail.subject || 'Untitled meeting' : detail.subject || '(no subject)');
  const settled = !!detail && isSettled(detail);
  const isCode = detail?.place === 'codes';
  const from = newest && !isMeeting ? senderOf(newest) : null;
  const email = useMemo<AskEmail | null>(() => (title ? { kind: 'inbox', id: threadId, name: title, meeting: isMeeting, from } : null), [title, threadId, isMeeting, from]);
  const ideas = useMemo(() => (detail ? emailIdeas(detail, actions.plan, threadStatus(detail), settled) : []), [detail, actions.plan, settled]);
  const agent = actions.plan?.agent ?? detail?.inbox.handler ?? null;
  const agentName = agent?.name ?? 'The agent';
  const asked = detail?.ask_agent;
  // Null: nobody to ask here. Left out by the demo: the agent on the card.
  const askName = detail && asked !== null && (canTriage || !!asked) ? asked?.name ?? agentName : null;
  // The chat follows the email on screen. Never a code, nor one nobody here can be asked about.
  const askable = !!askName && !isCode;
  useEffect(() => { if (email) setAskContext(askable ? email : null, ideas); }, [email, ideas, askable]);
  useEffect(() => () => setAskContext(null), []);
  const ask = () => { if (email) openAsk({ agentId: asked?.id, context: email, ideas }); };
  const askAbout = (messageId: string, picked: string) => {
    const message = messages?.find((one) => one.id === messageId);
    if (!email || !message) return;
    openAsk({
      agentId: asked?.id,
      context: email,
      quote: {
        thread_id: threadId, message_id: messageId, excerpt: picked.slice(0, APP_CHAT_QUOTE_MAX),
        author: isMeeting ? (message.meeting_package === 'notes' ? 'Meeting notes' : 'Transcript') : senderOf(message) ?? 'Unknown sender',
      },
      ideas: quoteIdeas(picked, message, actions.plan, known),
    });
  };
  // The chat changed the plan: bring it into view and point at what changed.
  const { light } = actions;
  useEffect(() => {
    const onShow = (event: Event) => {
      const wanted = (event as CustomEvent<ShowPlanDetail>).detail;
      if (wanted.threadId !== threadId) return;
      // An answer lights the plan up by itself: whoever is typing the next message keeps the focus.
      jump(wanted.asked);
      light(wanted.ids);
    };
    window.addEventListener(SHOW_PLAN_EVENT, onShow);
    return () => window.removeEventListener(SHOW_PLAN_EVENT, onShow);
  }, [threadId, jump, light]);

  // The person's own assistant, on their own inbox: what it may do decides whether a reply can be drafted.
  const agentsEnabled = isModuleEnabled(access, 'agents');
  const own = !!detail?.inbox.owner && detail.inbox.owner.id === teamMemberId;
  const ownAssistant = useRead(own && agentsEnabled ? myAssistantRead(isDemoMode) : null).data;
  const drafter = detail ? (detail.reply_drafter !== undefined ? detail.reply_drafter : detail.inbox.handler) : null;
  const canDraft = agentsEnabled && canTriage && !!drafter
    && (!own || (!!ownAssistant && (drafter.id !== ownAssistant.assistant?.id || !!ownAssistant.capabilities?.actions.includes('inbox.drafts'))));

  const projects = useMemo(() => visibleProjects.filter((project) => project.status !== 'archived').sort((a, b) => a.name.localeCompare(b.name)), [visibleProjects]);

  if (!detail || !newest) {
    return (
      <Frame bar={<BackButton onBack={onBack} words="All email" />} header={error ? null : <Bone className="h-5 w-1/2" />}>
        {error ? <EmptyState variant="error" title="Could not open this email" description={error} onRetry={() => void load()} className="h-full" /> : (
          <Skeleton label="Opening the email" className="px-3 sm:px-5 lg:px-6 lg:pt-4">
            <Bone className="mb-4 h-5 w-2/3 lg:hidden" />
            <div className="flex items-center gap-3">
              <Bone className="h-7 w-7 rounded-full" />
              <div className="space-y-1.5"><Bone className="h-3.5 w-32" /><Bone className="h-3 w-48" /></div>
            </div>
            <div className="mt-5 space-y-2.5 sm:pl-10">
              {['w-[90%]', 'w-3/4', 'w-[85%]', 'w-3/5'].map((width) => <Bone key={width} className={`h-3 ${width}`} />)}
            </div>
          </Skeleton>
        )}
      </Frame>
    );
  }

  // ── Done, Reopen, Move to Inbox ──
  const me = team.find((member) => member.id === teamMemberId);
  const done = async () => {
    const answer = await changeNow({ kind: 'handled', at: new Date().toISOString(), by: me ? { id: me.id, name: me.name } : null }, () => client.markHandled(threadId), 'Could not mark it done');
    if (!answer.ok) return;
    const receipt = answer.value.undo;
    // An older server sends no receipt: then there is no Undo, and Reopen stands in the header.
    const undo = receipt && (() => void changeNow({ kind: 'handled_undo', messages: receipt.messages, suggestions: receipt.suggestions, reply_points: receipt.reply_points }, () => client.undoHandled(threadId, receipt), 'Could not undo it'));
    toast('success', doneToast(answer.value), undo ? { action: { label: 'Undo', onClick: undo } } : {});
  };
  const reopen = async () => {
    const change = reopenChange(detail.messages);
    if (change && (await changeNow(change, () => client.reopenThread(threadId), 'Could not reopen it')).ok) toast('success', 'Back in your inbox');
  };
  const moveToInbox = async () => {
    if ((await changeNow({ kind: 'send_back', messageId: newest.id }, () => client.moveToInbox(threadId, newest.id), 'Could not move it')).ok) toast('success', 'Moved to your Inbox');
  };
  const filtered = !isMeeting && (detail.place ? detail.place === 'ignored' : detail.state === 'ignored');
  const waiting = detail.state === 'new' || !!detail.unread || waitsOnYou(detailWaiting(detail));
  // Nothing waits on a quiet email, so it gets no button; one that was filtered can come back.
  const handle = !canTriage || isCode ? null
    : filtered ? { label: 'Move to Inbox', icon: <InboxIcon size={14} aria-hidden="true" />, press: moveToInbox }
      : waiting ? { label: 'Done', icon: <Check size={14} aria-hidden="true" />, press: done }
        : settled && reopenChange(detail.messages) ? { label: 'Reopen', icon: <RotateCcw size={14} aria-hidden="true" />, press: reopen } : null;

  // ── Projects ──
  const keepProject = async (project: ThreadProject) => {
    if ((await changeNow({ kind: 'confirm_project', project }, () => client.addProject(threadId, { project_id: project.id }), 'Could not keep the project')).ok) toast('success', `Kept ${project.name}`);
  };
  const removeProject = async (project: ThreadProject) => {
    if ((await changeNow({ kind: 'remove_project', projectId: project.id }, () => client.removeProject(threadId, project.id), 'Could not remove the project')).ok) toast('success', `Removed ${project.name}`);
  };
  // The server checks each task again; this only decides whether it is offered.
  const canMoveTasks = canTriage && !isDemoMode && canMoveTask(access, { parent_task_id: null }, hasPermission(access, 'tasks.manage_all') || hasPermission(access, 'tasks.manage_assigned'));
  const moveTasksTo = async (project: { id: string; name: string }, offer = false) => {
    try {
      const tasks = await tasksToFollow(threadId, project.id);
      if (tasks.length) { setProjectsOpen(false); setFollow({ project, tasks }); }
      else if (!offer) toast('info', `No tasks from this ${isMeeting ? 'meeting' : 'email'} are on another project`);
    } catch (err) {
      // An offer nobody asked for fails quietly: the project itself is already on it.
      if (!offer) toast('error', err instanceof Error ? err.message : 'Could not look up the tasks');
    }
  };

  // ── The sender ──
  const suspicious = isMeeting ? null : [...detail.messages].reverse().find((message) => messageStanding(message.trust) === 'suspicious' && !message.trust.check) ?? null;
  const senderCheck = async (messageId: string, verdict: 'real' | 'fake' | 'undo') => {
    try {
      await client.senderCheck(threadId, messageId, verdict);
      await load(true);
      announceInboxChange({ threadId });
      if (verdict === 'undo') return;
      toast('success', verdict === 'real' ? 'Marked as really them' : 'Reported as fake', { action: { label: 'Undo', onClick: () => void senderCheck(messageId, 'undo') } });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'That did not work');
    }
  };

  const download = async (file: InboxAttachment) => {
    try {
      const link = await client.attachmentUrl(file.id);
      const anchor = document.createElement('a');
      anchor.href = link.url;
      anchor.rel = 'noopener noreferrer';
      anchor.download = link.filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not download the file');
    }
  };

  // A rule made here filters its open mail now, which acts on it: only where this person may act.
  const canManageRules = hasPermission(access, 'inbound_email.manage') && canTriage;
  const fileCount = threadAttachments(detail.messages).length;
  const menu: RowAction[] = [
    ...(canTriage ? [{ label: 'Link a task', icon: <Link2 size={14} aria-hidden="true" />, onClick: () => setLinkOpen(true) }] : []),
    ...(fileCount > 0 ? [{ label: `Attachments (${fileCount})`, icon: <Paperclip size={14} aria-hidden="true" />, onClick: () => setFilesOpen(true) }] : []),
    ...(canTriage ? [{ label: 'Projects', icon: <FolderPlus size={14} aria-hidden="true" />, onClick: () => setProjectsOpen(true) }] : []),
    ...(canManageRules && !isMeeting ? [{ label: 'Filter mail like this', icon: <Filter size={14} aria-hidden="true" />, onClick: () => setRuleFor(newest), divider: true }] : []),
    ...(canTriage && suspicious ? [{ label: 'It\u2019s really them', icon: <ShieldCheck size={14} aria-hidden="true" />, onClick: () => void senderCheck(suspicious.id, 'real') }]
      : canTriage && !isMeeting && !newest.trust.check ? [{ label: 'Report as fake', icon: <ShieldAlert size={14} aria-hidden="true" />, onClick: () => void senderCheck(newest.id, 'fake') }] : []),
    // The newest email's id: the API and other tools read the whole conversation from any of its emails.
    { label: isMeeting ? 'Copy meeting ID' : 'Copy thread ID', icon: <Hash size={14} aria-hidden="true" />, onClick: () => void copyText(newest.id, isMeeting ? 'Meeting ID' : 'Thread ID'), divider: true },
  ];
  const tools = (
    <div className="flex flex-shrink-0 items-center gap-1.5">
      {!canTriage && <Pill icon={<Eye />}>View only</Pill>}
      {handle && <button type="button" onClick={() => void handle.press()} className={`${TOOL} gap-1.5 px-2.5 text-zinc-100`}>{handle.icon}{handle.label}</button>}
      <RowActionsMenu actions={menu} label="More actions" icon={<MoreHorizontal size={16} aria-hidden="true" />} triggerClassName={`${TOOL} w-8 p-0! text-zinc-300!`} />
    </div>
  );
  const project = (
    <ProjectPicker
      filed={detail.projects}
      projects={projects}
      agentName={agentName}
      onPick={canTriage && (!isCode || detail.projects.length) ? actions.changeProject : undefined}
      onKeep={canTriage ? (kept) => void keepProject(kept) : undefined}
    />
  );

  // One warning, on the email it is about.
  const doubtOn = detail.impostor ? suspicious ?? newest : null;
  const sorting = agentsEnabled ? detail.inbox.sorting_state : undefined;
  const drafting = detail.reply_draft?.status === 'requested';
  const draftsOff = agentsEnabled && canTriage && !!detail.draft_replies_off && !!ownAssistant?.capabilities?.configurable.includes('draft_replies') && (drafting || detail.state === 'needs_reply');
  const jumpWords = isCode ? null : statusWords(detail);
  const last = detail.messages.length - 1;

  return (
    <Frame
      ruled={subjectGone}
      bar={<><BackButton onBack={onBack} words={subjectGone ? title! : 'All email'} strong={subjectGone} />{tools}</>}
      header={(
        <>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
            <h2 className="min-w-0 break-words text-lg font-semibold leading-snug tracking-tight text-white [overflow-wrap:anywhere]">{title}</h2>
            {project}
          </div>
          {tools}
        </>
      )}
    >
      <div ref={scroller} onScroll={measure} data-thread-scroll className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4 sm:px-5 lg:pt-4">
        <div ref={subject} className="-mx-3 mb-3 flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-white/[0.06] px-3 pb-2 sm:-mx-5 sm:mb-4 sm:px-5 lg:hidden">
          <h2 className="min-w-0 break-words text-base font-semibold leading-snug tracking-tight text-white [overflow-wrap:anywhere] sm:text-lg">{title}</h2>
          {project}
        </div>
        {/* Mail an agent should have read says so on its card; this is for an inbox nobody set up to be read. */}
        {sortIssue(sorting) && !detail.unread && (waiting || drafting) && (
          <div className="mb-4 lg:px-1"><SortingNotice state={sorting} id={detail.inbox.id} personal={!!detail.inbox.owner} own={own} /></div>
        )}
        {draftsOff && (
          <p className="mb-4 text-xs leading-relaxed text-zinc-300 lg:px-1">
            {drafting ? 'This reply is waiting because Draft replies is off.' : 'Draft replies is off. You can still reply in your mail app.'}{' '}
            <Link className={LINK} href={aiHomeHref('assistant', {}, 'draft-replies')}>Review Draft replies</Link>
          </p>
        )}
        <div ref={mail}>
          <ReadingArea agentName={isCode || settled ? null : askName} onAsk={askAbout} words={words}>
            {isMeeting ? <MeetingBody detail={detail} isDemo={isDemoMode} find={find} /> : detail.messages.map((message, index) => (
              <MessageCard
                key={message.id}
                message={message}
                // An older email somebody linked to starts open too.
                place={index === last ? 'newest' : index === last - 1 || message.id === focusMessageId ? 'before' : 'older'}
                faceOf={faceOf}
                doubt={message.id === doubtOn?.id ? detail.impostor : null}
                viewUrl={viewUrl}
                onOpenFile={openFile}
              />
            ))}
          </ReadingArea>
        </div>
        <div ref={card}>
          {isCode ? <p className="mt-4 text-xs text-zinc-400 sm:ml-10">Codes are never read by an agent.</p> : (
            <AssistantCard
              detail={detail}
              actions={actions}
              onHighlight={setWords}
              onShowInTranscript={isMeeting ? (said) => setFind({ words: said }) : undefined}
              onAsk={ask}
              canDraft={canDraft}
            />
          )}
        </div>
      </div>
      <JumpButton shown={cardBelow && !!jumpWords} agentName={agentName} avatar={team.find((member) => member.id === agent?.id)?.avatar || undefined} words={jumpWords ?? ''} onJump={() => jump()} />

      {/* One dialog at a time: a file opened from the list takes its place, and closing it brings the list back. */}
      <ThreadAttachmentsDialog isOpen={filesOpen && !preview} onClose={() => setFilesOpen(false)} messages={detail.messages} viewUrl={viewUrl} onOpen={openFile} onDownload={(file) => void download(file)} />
      <FilePreviewModal
        isOpen={!!previewed}
        onClose={() => setPreview(null)}
        file={previewed}
        onDownload={previewing ? () => download(previewing) : undefined}
        position={preview && preview.files.length > 1 ? {
          index: preview.index,
          count: preview.files.length,
          onPrev: () => setPreview((now) => now && { ...now, index: now.index - 1 }),
          onNext: () => setPreview((now) => now && { ...now, index: now.index + 1 }),
        } : undefined}
      />
      {canTriage && (
        <>
          <LinkTaskDialog
            isOpen={linkOpen}
            onClose={() => setLinkOpen(false)}
            detail={detail}
            onLink={(task, relation, write) => changeNow({ kind: 'link_task', messageId: null, task: { ...task, relation } }, write, 'Could not link the task')}
            onUnlink={async (task) => {
              if ((await changeNow({ kind: 'unlink_task', taskId: task.task_id }, () => client.unlinkTask(threadId, task.task_id), 'Could not unlink the task')).ok) toast('success', `Unlinked \u201c${task.title ?? 'the task'}\u201d`);
            }}
          />
          <ThreadProjectDialog
            isOpen={projectsOpen}
            onClose={() => setProjectsOpen(false)}
            detail={detail}
            agentName={agentName}
            onKeep={(kept) => void keepProject(kept)}
            onRemove={(removed) => void removeProject(removed)}
            onMoveTasks={canMoveTasks ? (to) => void moveTasksTo(to) : undefined}
            onSaved={async (added) => {
              setProjectsOpen(false);
              await load(true);
              announceInboxChange({ threadId });
              if (canMoveTasks) await moveTasksTo(added, true);
            }}
          />
          {ruleFor && (
            <SenderRuleDialog
              isOpen
              onClose={() => setRuleFor(null)}
              threadId={threadId}
              inboxId={detail.inbox.id}
              inboxName={detail.inbox.name}
              // A rule for every inbox is receiving setup's; anyone else makes one for this inbox.
              canEveryInbox={hasPermission(access, 'inbound_email.setup')}
              message={ruleFor}
              agentName={agentName}
              onSaved={async () => {
                setRuleFor(null);
                await load(true);
                announceInboxChange({ threadId });
              }}
            />
          )}
          {follow && (
            <FollowTasksDialog
              threadId={threadId}
              project={follow.project}
              tasks={follow.tasks}
              agentName={agentName}
              onMoved={() => { void load(true); announceInboxChange({ threadId }); }}
              onClose={() => setFollow(null)}
            />
          )}
        </>
      )}
    </Frame>
  );
}

/**
 * The bars around the page, the same while it loads. Phones and tablets: the
 * subject scrolls away with the email, then takes the place of "All email" in
 * the bar. Desktop: one header that stays.
 */
function Frame({ bar, header, ruled = false, children }: { bar: ReactNode; header: ReactNode; ruled?: boolean; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`flex min-h-[43px] shrink-0 items-center gap-1.5 border-b px-3 pb-1.5 pt-2 transition-colors sm:px-5 lg:hidden ${ruled ? 'border-white/[0.06]' : 'border-transparent'}`}>{bar}</div>
      <div className="hidden min-h-[61px] shrink-0 items-center gap-x-3 border-b border-white/[0.06] px-5 py-2 lg:flex">{header}</div>
      <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}

function BackButton({ onBack, words, strong = false }: { onBack?: () => void; words: string; strong?: boolean }) {
  if (!onBack) return <span className="mr-auto min-w-0 truncate text-sm font-semibold text-white">{strong ? words : ''}</span>;
  return (
    <button type="button" onClick={onBack} aria-label="All email" className={`-ml-1 mr-auto flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-1 text-sm text-zinc-300 hover:text-white ${FOCUS}`}>
      <ArrowLeft size={16} className="flex-shrink-0" aria-hidden="true" />
      <span key={strong ? 'subject' : 'back'} className={`truncate motion-safe:animate-[fadeIn_150ms_ease-out] ${strong ? 'font-semibold text-white' : ''}`}>{words}</span>
    </button>
  );
}
