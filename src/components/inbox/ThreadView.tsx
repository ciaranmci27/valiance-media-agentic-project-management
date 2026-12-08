'use client';

import { Pill } from '@/components/ui/Pill';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { answerSeq, loadRead, peekReadBase, setReadData, useOptimisticVersion, withOptimistic } from '@/lib/query-cache';
import { inboxThreadRead } from '@/lib/reads';
import { appLocale } from '@/lib/region';
import Link from 'next/link';
import {
  AlertTriangle, ArrowDown, ArrowLeft, AlignLeft, Bell, Bot, Check, CheckCircle2, ChevronDown, Copy, Download, ExternalLink, Eye, FileText, Filter, Flame, Forward, Hash, HelpCircle, History, Image as ImageIcon, Inbox, MoreHorizontal,
  CircleSlash, CornerUpLeft, FolderInput, Link2, ListChecks, Loader2, MessageSquare, MessageSquareReply, Paperclip, PenLine, Plus, RefreshCw, Reply, RotateCcw, ShieldOff, Square, SquareCheck, Tag, Trash2, Undo2, Unlink, Video, X,
} from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { copyText } from '@/lib/task-copy';
import { toast } from '@/components/ui/Toast';
import { actOnPlanItems, announceInboxChange, inboxClient, INBOX_ITEMS_PATCHED_EVENT, INBOX_PLAN_KIND, optimisticPlanItem, patchThreadItems, type InboxItemsPatched, type PlanItemAction, type PlanItemEdits, type PlanItemPatch } from '@/lib/communications/inbox-client';
import { enqueue, useOutboxEntries, useOutboxOnline, usePending } from '@/lib/action-outbox';
import { PendingMark } from '@/components/ui/PendingMark';
import { SelectionBar, useSelectMode } from '@/components/ui/SelectionBar';
import { INBOX_TABLES, MEETING_PACKAGE_LABELS, skippedReasonLabel, type AgentWorkUndo, type InboxAnswer, type MeetingDismissUndo, type InboxAttachment, type InboxLinkedTask, type InboxMessage, type InboxPlan, type InboxPlanItem, type InboxReminder, type InboxReplyPoint, type InboxThreadDetail, type InboxTriage, type ThreadProject, type TriageOutcome } from '@/lib/communications/inbox-types';
import { hasQuotedHtml, inlineImageIds, linkParts, opensAsHtml } from '@/lib/communications/email/display';
import { FilePreviewModal } from '@/components/ui/FilePreviewModal';
import { outreachReason } from '@/lib/communications/outreach';
import { replyLink, type ReplyLink } from '@/lib/communications/email/reply-link';
import { EmailBodyFrame } from './EmailBodyFrame';
import { ProjectChips, ThreadStateDot, SenderStandingNote, SenderWarningPill, formatBytes, formatFullTime, formatListTime } from './inbox-badges';
import { ThreadProjectDialog } from './ThreadProjectDialog';
import { LinkTaskDialog } from './LinkTaskDialog';
import { SenderRuleDialog } from './SenderRuleDialog';
import { DRAFT_STATUS, DraftRequestDialog, ReplyDraftCard } from './ReplyDraft';
import { asksDecision, decisionsOf } from '@/lib/communications/inbox-decisions';
import { AgentCardHeader, CARD_INSET, CardSummary, NoteCardHeader, NotePill, cardChrome, quietCardChrome, useAgentFace } from './agent-card';
import { MeetingDetails, meetingNoteLines, SuggestionRow, TranscriptReader, type MeetingSuggestion, type SuggestionEdits, type SuggestionsOutcome } from './MeetingParts';
import { DecisionCard } from './DecisionCard';
import { ThreadAttachmentsDialog, threadAttachments } from './ThreadAttachmentsDialog';
import { useInboxUpdates } from './use-inbox-updates';
import { changeThread, startThreadChange } from '@/lib/communications/inbox-actions';
import type { ThreadChange } from '@/lib/communications/inbox-optimistic';
import { ICONS } from '@/lib/icons';
import { PLAN_GROUPS, PLAN_GROUP_WORDS, PROPOSAL_DAYS, planItemKind, type PlanGroup } from '@/lib/communications/plan-item-kinds';
import { MoveTaskDialog, TaskMoveDialog, canMoveTask, type LostAccessChoice, type MovableTask, type MoveRunner } from '@/components/tasks/MoveTaskDialog';
import { taskPath } from '@/lib/task-path';

interface ThreadViewProps {
  threadId: string;
  focusMessageId?: string | null;
  /** The thread is gone or out of reach. */
  onMissing?: () => void;
  /** Back to the list on narrow screens, where the list and the thread take turns. */
  onBack?: () => void;
  /** Marked handled here: the Inbox opens the next thread that waits. */
  onHandled?: () => void;
}

const OUTCOME: Record<TriageOutcome, { label: string; icon: typeof Bot; className: string }> = {
  no_action: { label: 'No action needed', icon: CheckCircle2, className: 'text-zinc-300' },
  task: { label: 'Tasks drafted or updated', icon: SquareCheck, className: 'text-emerald-300' },
  needs_reply: { label: 'Reply suggested', icon: MessageSquareReply, className: 'text-amber-300' },
  // The same treatment as the Needs you badge (inbox-badges): amber, a decision waits, not an error.
  needs_human: { label: 'Needs you', icon: HelpCircle, className: 'text-amber-300' },
};

function dayLabel(value: string): string {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return new Intl.DateTimeFormat(appLocale(), { weekday: 'short', month: 'short', day: 'numeric', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' }).format(date);
}

/**
 * The selected thread: oldest message first, each with what the agent made of
 * it. Never sends email. Viewing is read only: the actions (project, mark
 * handled, send back) show only to members who can triage.
 */
/**
 * "Not a task" on a task the agent created from an email: it goes to Trash
 * (restorable), and the receipt stays with an Undo until the thread is left,
 * though the thread itself no longer lists a trashed task.
 */
interface TaskUndo {
  /** Trashed from this thread, by task id, with the email it was linked from. */
  trashed: Record<string, { messageId: string; task: InboxLinkedTask }>;
  /** Absent for members who cannot change tasks. */
  notATask?: (messageId: string, task: InboxLinkedTask) => Promise<void>;
  undo: (taskId: string) => Promise<void>;
  /** The same for a reminder the agent set: "Not needed" to Trash, Undo back. */
  trashedReminders: Record<string, { messageId: string; reminder: InboxReminder }>;
  /** Null when this member cannot move that reminder to Trash, or an agent did not set it. */
  notNeeded: (reminder: InboxReminder) => ((messageId: string) => Promise<void>) | null;
  undoReminder: (reminderId: string) => Promise<void>;
  /** A link the agent made to existing work, taken off here, by linkKey, with what ties it again. */
  unlinked: Record<string, { messageId: string; task: InboxLinkedTask; link: AgentWorkUndo['links'][number] }>;
  /** Absent for members who cannot triage. */
  unlink?: (messageId: string, task: InboxLinkedTask) => Promise<void>;
  relink: (key: string) => Promise<void>;
  pending: string | null;
}
const TaskUndoContext = createContext<TaskUndo>({
  trashed: {}, undo: async () => {}, trashedReminders: {}, notNeeded: () => null, undoReminder: async () => {},
  unlinked: {}, relink: async () => {}, pending: null,
});
/** One link of an email to a task, as a key: the same task can be linked more than one way. */
function linkKey(messageId: string, task: { task_id: string; relation: string }): string {
  return `${messageId}:${task.task_id}:${task.relation}`;
}
/** The thread header's controls: one height, radius and border, side by side. */
const TOOLBAR_BUTTON = 'h-8 rounded-lg border border-white/[0.07] bg-white/[0.02] transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';
const TOOLBAR_ICON = 'inline-flex w-8 items-center justify-center';

/** The thread's tasks follow it to a project (move-tasks): a dry run lists them, then they move. */
async function postThreadMove<T>(threadId: string, body: { project_id: string; dry_run?: boolean; lost_access?: LostAccessChoice; task_ids?: string[] }): Promise<T> {
  const response = await fetch(`/api/workspace/inbox/threads/${encodeURIComponent(threadId)}/move-tasks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'That did not work');
  return payload.data as T;
}
function threadMoveRunner(threadId: string, taskIds: string[], onMoved: (moved: { task_id: string }[], projectId: string) => void): MoveRunner {
  return {
    async plan(projectId) {
      const plan = await postThreadMove<{ tasks: { title: string; refused: string | null }[]; losing: MovePlanLosing; can_unassign: boolean; can_add_members: boolean }>(threadId, { project_id: projectId, task_ids: taskIds, dry_run: true });
      return {
        losing: plan.losing,
        can_unassign: plan.can_unassign,
        can_add_members: plan.can_add_members,
        refused: plan.tasks.filter((task) => task.refused).map((task) => ({ title: task.title, reason: task.refused! })),
      };
    },
    async move(projectId, lostAccess) {
      const result = await postThreadMove<{ moved: { task_id: string }[]; failed: { title: string; reason: string }[] }>(threadId, { project_id: projectId, task_ids: taskIds, lost_access: lostAccess });
      onMoved(result.moved, projectId);
      return { moved: result.moved.length, failed: result.failed };
    },
  };
}
type MovePlanLosing = Awaited<ReturnType<MoveRunner['plan']>>['losing'];

/** True when the thread is filed on several projects: each linked task then names its own. */
const ProjectLabelsContext = createContext(false);
/** Opens Move to project for a task the agent made; absent where the member cannot move it. */
const MoveTaskContext = createContext<((task: MovableTask) => void) | null>(null);

/**
 * What a person does with the agent's plan from the thread: accept or dismiss
 * a proposal, undo one item or the whole plan, mark a reply owed as done.
 * Absent (undefined) for members who only view the inbox.
 */
type PlanAction = 'accept' | 'dismiss' | 'undo' | 'undo_plan' | 'resolve';
interface PlanActions {
  act?: (action: PlanAction, id: string) => Promise<void>;
  /**
   * A suggestion added (as it is, or changed first) or skipped, and an undo
   * or a skip taken back: through the outbox, so each shows at once and the
   * rest of the card stays live. `add` answers false when it was refused.
   */
  add?: (item: InboxPlanItem, edits?: SuggestionEdits) => Promise<boolean>;
  skip?: (item: InboxPlanItem) => Promise<void>;
  restore?: (item: InboxPlanItem) => Promise<void>;
  /** A card's waiting suggestions (all, or the ones selected) added or skipped in one request. */
  addAll?: (cardKey: string, items: InboxPlanItem[]) => Promise<void>;
  skipAll?: (items: InboxPlanItem[]) => Promise<void>;
  /** Everything the agent did in a card taken back (Undo all), and put back (Restore all). */
  undoAll?: (cardKey: string, messageIds: string[] | null) => Promise<void>;
  restoreAll?: (cardKey: string) => Promise<void>;
  /** What each card's Undo all took back, while this thread stays open. */
  undone: Record<string, AgentWorkUndo>;
  /** An item id (replies owed, a plan's undo), or a card's bulk action ("undo-all:<card>"), while it runs. Suggestions show their own Saving dot instead. */
  pending: string | null;
  /** A meeting's Nothing to do, while it runs. */
  bulk: 'nothing' | null;
}
const PlanActionsContext = createContext<PlanActions>({ pending: null, undone: {}, bulk: null });

export function ThreadView({ threadId, focusMessageId, onMissing, onBack, onHandled }: ThreadViewProps) {
  const { isDemoMode } = useDemo();
  const { projects, team, deleteTask, deleteReminder, restoreRecord } = useApp();
  const { access, teamMemberId } = useAuth();
  const client = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  // A thread seen or warmed before (pointing at it in the list) paints at
  // once from the cache; the load below refreshes it behind itself.
  // The server's answer; what shows is it with the person's own changes still on their way laid over it (query-cache.ts).
  const [loaded, setDetail] = useState<InboxThreadDetail | null>(() => peekReadBase(inboxThreadRead(threadId, isDemoMode)) ?? null);
  // When it was read: a change whose write was in before then is already in it, so it is not laid over it again.
  const [loadedSeq, setLoadedSeq] = useState<number | undefined>(() => answerSeq(loaded));
  const optimisticVersion = useOptimisticVersion();
  const detail = useMemo(
    () => (loaded ? withOptimistic(inboxThreadRead(loaded.id, isDemoMode).key, loaded, loadedSeq) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optimisticVersion: a change laid on or taken off
    [loaded, loadedSeq, isDemoMode, optimisticVersion],
  );
  // Acting on a thread is per inbox: the server says (your own inbox, or one
  // shared with you while you hold triage). The demo, which leaves it out, goes by role.
  const canTriage = detail?.can_triage
    ?? (hasPermission(access, 'inbound_email.triage') || hasPermission(access, 'inbound_email.manage'));
  // A rule made from a thread filters that thread's open mail now, which acts
  // on it: only where the viewer may act (never under the Owners switch).
  const canManageRules = hasPermission(access, 'inbound_email.manage') && !isDemoMode && canTriage;
  // A rule for every inbox is receiving setup's (inbound_email.setup); anyone else makes one for this thread's inbox.
  const canRuleEveryInbox = hasPermission(access, 'inbound_email.setup');
  useEffect(() => {
    if (loaded) setReadData(inboxThreadRead(loaded.id, isDemoMode), () => loaded);
  }, [loaded, isDemoMode]);
  // The answer to an Add or a Skip patches its item in place: no thread reload.
  useEffect(() => {
    const onPatched = (event: Event) => {
      const patched = (event as CustomEvent<InboxItemsPatched>).detail;
      if (patched.threadId && patched.threadId !== threadId) return;
      setDetail((current) => (current && current.id === threadId ? patchThreadItems(current, patched.items) : current));
    };
    window.addEventListener(INBOX_ITEMS_PATCHED_EVENT, onPatched);
    return () => window.removeEventListener(INBOX_ITEMS_PATCHED_EVENT, onPatched);
  }, [threadId]);
  // What is still on its way lies over the thread as the server last said it,
  // so a refetch that lands first never brings an added suggestion back.
  const outbox = useOutboxEntries();
  const shown = useMemo(() => {
    if (!detail) return detail;
    const patches: PlanItemPatch[] = [];
    for (const entry of outbox) {
      if (entry.kind !== INBOX_PLAN_KIND || entry.state === 'failed' || entry.scope !== detail.id || !entry.patch) continue;
      for (const [id, fields] of Object.entries(entry.patch)) patches.push({ ...fields, id } as PlanItemPatch);
    }
    return patchThreadItems(detail, patches);
  }, [detail, outbox]);
  // The thread as shown now (with changes still on their way), for actions that work out their change from it.
  const shownRef = useRef(shown);
  useEffect(() => { shownRef.current = shown; });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'handled' | 'send_back' | null>(null);
  /** The email whose sender check is saving. */
  const [checking, setChecking] = useState<string | null>(null);
  const [projectDialog, setProjectDialog] = useState(false);
  // A task moved from its receipt, and the agent's tasks offered to follow the thread to a project.
  const [movingTask, setMovingTask] = useState<MovableTask | null>(null);
  const [followTo, setFollowTo] = useState<{ projectId: string; tasks: MovableTask[] } | null>(null);
  // Emails sent back from here, until the agent plans them again (that answer says so).
  const sentBack = useRef(new Set<string>());
  const [linkDialog, setLinkDialog] = useState(false);
  const [ruleFor, setRuleFor] = useState<InboxMessage | null>(null);
  const [draftDialog, setDraftDialog] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [preview, setPreview] = useState<InboxAttachment | null>(null);
  // Kept per thread: switching threads starts with nothing to undo.
  const [trashedIn, setTrashedIn] = useState<{ threadId: string; tasks: TaskUndo['trashed']; reminders: TaskUndo['trashedReminders']; links: TaskUndo['unlinked'] }>(
    { threadId, tasks: {}, reminders: {}, links: {} });
  // What each card's Undo all took back, for its Restore all, while this thread stays open.
  const [undoneIn, setUndoneIn] = useState<{ threadId: string; cards: Record<string, AgentWorkUndo> }>({ threadId, cards: {} });
  const [taskPending, setTaskPending] = useState<string | null>(null);
  // A meeting's Nothing to do: the line it leaves, with its Undo, while this meeting stays open.
  const [bulk, setBulk] = useState<'nothing' | null>(null);
  const [outcome, setOutcome] = useState<
    { threadId: string; text: string; dismissed?: MeetingDismissUndo } | null
  >(null);
  const [undoingOutcome, setUndoingOutcome] = useState(false);
  const canTrashTasks = canTriage && (hasPermission(access, 'tasks.manage_all') || hasPermission(access, 'tasks.manage_assigned'));
  // Stable while open: the preview refetches whenever its file object changes.
  const previewFile = useMemo(
    () => (preview ? { name: preview.filename, file_url: attachmentViewUrl(preview.id), mime_type: previewType(preview) } : null),
    [preview],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  // The decision card, and whether it shows in the thread's scroll area (else a pill brings it back).
  const decisionNode = useRef<HTMLElement | null>(null);
  const [decisionInView, setDecisionInView] = useState(true);
  const decisionRef = useCallback((node: HTMLElement | null) => {
    decisionNode.current = node;
    if (!node) return;
    // The thread's own scroll area (its ref may not be set yet when this first runs).
    const root = node.closest<HTMLElement>('[data-thread-scroll]');
    const observer = new IntersectionObserver(([entry]) => setDecisionInView(entry.isIntersecting), { root, threshold: 0.1 });
    observer.observe(node);
    return () => {
      observer.disconnect();
      setDecisionInView(true);
    };
  }, []);
  const scrolledFor = useRef<string | null>(null);
  // Only the newest request may write: a slow answer never overwrites a newer one.
  const requestRef = useRef(0);
  // Held in a ref so a parent's new callback never refetches the thread.
  const onMissingRef = useRef(onMissing);
  useEffect(() => {
    onMissingRef.current = onMissing;
  }, [onMissing]);

  const load = useCallback(async (silent = false) => {
    const requestId = ++requestRef.current;
    if (!silent) setError('');
    try {
      // Through the cache: opening joins the warm the list started on hover
      // (or uses its answer); a quiet refresh always reads again.
      const next = await loadRead(inboxThreadRead(threadId, isDemoMode), { force: silent });
      if (requestRef.current === requestId) {
        setDetail(next);
        setLoadedSeq(answerSeq(next));
      }
    } catch (err) {
      if (requestRef.current !== requestId) return;
      const message = err instanceof Error ? err.message : 'Could not load this thread';
      if (/not found/i.test(message) && onMissingRef.current) {
        toast('info', 'That thread is no longer available');
        onMissingRef.current();
        return;
      }
      if (!silent) setError(message);
    }
  }, [threadId, isDemoMode]);

  useEffect(() => {
    const requests = requestRef;
    void load();
    // Answers that land after unmount or a thread switch are dropped.
    return () => { requests.current++; };
  }, [load]);
  // This view already reloaded for its own changes; anything else refetches.
  useInboxUpdates((change) => {
    if (change?.threadId !== threadId) void load(true);
  });
  // Its own Add, Skip, Undo or Restore landed: the items are already patched,
  // so read the thread quietly once for what they change around them (its
  // state, Mark handled, the open question). One read per burst of answers.
  useEffect(() => {
    let timer: number | null = null;
    const onPatched = (event: Event) => {
      const patched = (event as CustomEvent<InboxItemsPatched>).detail;
      if (patched.threadId && patched.threadId !== threadId) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = null; void load(true); }, 300);
    };
    window.addEventListener(INBOX_ITEMS_PATCHED_EVENT, onPatched);
    return () => {
      window.removeEventListener(INBOX_ITEMS_PATCHED_EVENT, onPatched);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [threadId, load]);
  // A new thread starts with nothing sent back.
  useEffect(() => { sentBack.current = new Set(); }, [threadId]);
  // Sent back, then planned again: the new plan is in, so say so once.
  useEffect(() => {
    if (!detail || detail.id !== threadId) return;
    for (const id of [...sentBack.current]) {
      const message = detail.messages.find((m) => m.id === id);
      if (message && message.status === 'new') continue;
      sentBack.current.delete(id);
      if (message) toast('success', `${detail.inbox.handler?.name ?? 'The agent'} has a new plan for it`);
    }
  }, [detail, threadId]);

  /**
   * A change to this thread, at once everywhere (this view, the list and its
   * counts, the sidebar badge); the write runs behind it, and a failure puts
   * everything back and says what failed. Every view reads the truth after.
   */
  const changeNow = useCallback(async <T,>(change: ThreadChange, write: () => Promise<T>, failed: string): Promise<{ ok: true; value: T } | { ok: false }> => {
    // From the thread as shown, so a second action before the first returns starts where the first left it.
    const base = shownRef.current;
    if (!base || base.id !== threadId) return { ok: false };
    try {
      return { ok: true, value: await changeThread(isDemoMode, base, change, write) };
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : failed);
      return { ok: false };
    }
  }, [threadId, isDemoMode]);
  const handledChange = useCallback((): ThreadChange => {
    const me = team.find((member) => member.id === teamMemberId);
    return { kind: 'handled', at: new Date().toISOString(), by: me ? { id: me.id, name: me.name } : null };
  }, [team, teamMemberId]);

  // An answer to the agent's question sends the email back to it with the answer.
  // The card shows the answer, and the agent acting on it, the moment it is sent; a failure puts the question back.
  const answerQuestion = useCallback(async (messageId: string, text: string): Promise<boolean> => {
    const me = team.find((member) => member.id === teamMemberId);
    const answer = { text, at: new Date().toISOString(), by: me ? { id: me.id, name: me.name } : null };
    // Back with the agent: the thread no longer needs you unless another email still does.
    const sent = await changeNow({ kind: 'answer', messageId, answer }, async () => {
      // Through the outbox when live: saved first and sent once, so leaving the thread mid-send loses nothing.
      if (isDemoMode) return client.answerQuestion(threadId, messageId, text);
      const outcome = await enqueue({
        kind: 'inbox-answer', action: 'answer', targets: [messageId], scope: threadId, url: `/api/workspace/inbox/threads/${threadId}/answer`,
        body: { message_id: messageId, answer: text }, tables: [...INBOX_TABLES], label: 'Answer', silent: true,
      }).result;
      if (outcome.status === 'failed') throw new Error(outcome.message);
      if (outcome.status === 'cancelled') throw new Error('Could not send the answer');
      return outcome;
    }, 'Could not send the answer');
    return sent.ok;
  }, [client, threadId, team, teamMemberId, isDemoMode, changeNow]);

  // This thread's session state, starting clean on another thread.
  const ownTrash = useCallback((prev: typeof trashedIn) => (prev.threadId === threadId ? prev : { threadId, tasks: {}, reminders: {}, links: {} }), [threadId]);
  /**
   * Keeps what an Undo all or an Unlink took back on screen (struck, with
   * Restore), though the thread no longer lists it: the task, reminder or
   * link as the thread showed it before.
   */
  const keepTaken = useCallback((undo: AgentWorkUndo) => {
    if (!detail) return;
    setTrashedIn((prev) => {
      const next = ownTrash(prev);
      const tasks = { ...next.tasks };
      const reminders = { ...next.reminders };
      const links = { ...next.links };
      for (const message of detail.messages) {
        for (const task of message.linked_tasks) {
          if (undo.tasks.includes(task.task_id) && task.relation === 'created') tasks[task.task_id] = { messageId: message.id, task };
        }
        for (const reminder of message.reminders) {
          if (undo.reminders.includes(reminder.id)) reminders[reminder.id] = { messageId: message.id, reminder };
        }
      }
      for (const link of undo.links) {
        const task = detail.messages.find((m) => m.id === link.message_id)?.linked_tasks.find((t) => t.task_id === link.task_id && t.relation === link.relation);
        if (task) links[linkKey(link.message_id, task)] = { messageId: link.message_id, task, link };
      }
      return { ...next, tasks, reminders, links };
    });
  }, [detail, ownTrash]);
  /** Forgets what is back on the thread again. */
  const dropTaken = useCallback((undo: Pick<AgentWorkUndo, 'tasks' | 'reminders' | 'links'>) => {
    setTrashedIn((prev) => {
      const next = ownTrash(prev);
      const tasks = { ...next.tasks };
      const reminders = { ...next.reminders };
      const links = { ...next.links };
      for (const id of undo.tasks) delete tasks[id];
      for (const id of undo.reminders) delete reminders[id];
      for (const link of undo.links) delete links[linkKey(link.message_id, link)];
      return { ...next, tasks, reminders, links };
    });
  }, [ownTrash]);

  const taskUndo = useMemo((): TaskUndo => {
    const own: Pick<typeof trashedIn, 'tasks' | 'reminders' | 'links'> = trashedIn.threadId === threadId ? trashedIn : { tasks: {}, reminders: {}, links: {} };
    const agentIds = new Set(team.filter((member) => member.role === 'agent').map((member) => member.id));
    return {
      trashed: own.tasks,
      trashedReminders: own.reminders,
      unlinked: own.links,
      pending: taskPending,
      // Who may bin a reminder, as the database decides it: its owner, its writer, or a manager of every task.
      notNeeded: (reminder) => !canTriage || reminder.status !== 'open' || !reminder.created_by || !agentIds.has(reminder.created_by)
        || !(reminder.mine || hasPermission(access, 'tasks.manage_all')) ? null : async (messageId) => {
        setTaskPending(reminder.id);
        try {
          if (!(await deleteReminder(reminder.id))) return;
          setTrashedIn((prev) => {
            const next = ownTrash(prev);
            return { ...next, reminders: { ...next.reminders, [reminder.id]: { messageId, reminder } } };
          });
          toast('success', `Moved "${reminder.title}" to Trash`);
          announceInboxChange({ threadId });
          void load(true);
        } finally {
          setTaskPending(null);
        }
      },
      undoReminder: async (reminderId) => {
        setTaskPending(reminderId);
        try {
          if (!(await restoreRecord('reminders', reminderId))) return;
          toast('success', 'Reminder restored');
          announceInboxChange({ threadId });
          // The struck line stays until the thread lists the reminder again, so it never blinks out.
          await load(true);
          dropTaken({ tasks: [], reminders: [reminderId], links: [] });
        } finally {
          setTaskPending(null);
        }
      },
      notATask: canTrashTasks ? async (messageId, task) => {
        setTaskPending(task.task_id);
        try {
          if (!(await deleteTask(task.task_id))) return;
          setTrashedIn((prev) => {
            const next = ownTrash(prev);
            return { ...next, tasks: { ...next.tasks, [task.task_id]: { messageId, task } } };
          });
          toast('success', `Moved "${task.title ?? 'the task'}" to Trash`);
          announceInboxChange({ threadId });
          void load(true);
        } finally {
          setTaskPending(null);
        }
      } : undefined,
      undo: async (taskId) => {
        setTaskPending(taskId);
        try {
          if (!(await restoreRecord('tasks', taskId))) return;
          toast('success', 'Task restored');
          announceInboxChange({ threadId });
          await load(true);
          dropTaken({ tasks: [taskId], reminders: [], links: [] });
        } finally {
          setTaskPending(null);
        }
      },
      unlink: canTriage && !isDemoMode ? async (messageId, task) => {
        setTaskPending(linkKey(messageId, task));
        try {
          const undo = await client.undoAgentWork(threadId, { message_ids: [messageId], task_id: task.task_id });
          keepTaken(undo);
          toast('success', `Unlinked "${task.title ?? 'the task'}"`);
          announceInboxChange({ threadId });
          void load(true);
        } catch (err) {
          toast('error', err instanceof Error ? err.message : 'Could not unlink the task');
        } finally {
          setTaskPending(null);
        }
      } : undefined,
      relink: async (key) => {
        const entry = own.links[key];
        if (!entry) return;
        setTaskPending(key);
        try {
          await client.restoreAgentWork(threadId, { plan_items: [], tasks: [], reminders: [], links: [entry.link], kept: [] });
          toast('success', `Linked "${entry.task.title ?? 'the task'}" again`);
          announceInboxChange({ threadId });
          await load(true);
          dropTaken({ tasks: [], reminders: [], links: [entry.link] });
        } catch (err) {
          toast('error', err instanceof Error ? err.message : 'Could not link it again');
        } finally {
          setTaskPending(null);
        }
      },
    };
  }, [trashedIn, threadId, taskPending, canTrashTasks, canTriage, isDemoMode, access, team, client, deleteTask, deleteReminder, restoreRecord, load, ownTrash, keepTaken, dropTaken]);

  const [planPending, setPlanPending] = useState<string | null>(null);
  // The item as the card shows it, for the outbox's change-at-once.
  const itemById = useCallback((id: string): InboxPlanItem | null => {
    for (const message of detail?.messages ?? []) {
      const found = message.plan?.items.find((item) => item.id === id) ?? message.plan?.earlier?.items.find((item) => item.id === id);
      if (found) return found;
    }
    return null;
  }, [detail]);
  /**
   * Suggestions acted on through the outbox, with the list row's waiting
   * count following in the same frame (the card already does): kept once
   * sent, taken back if refused or cancelled.
   */
  const planNow = useCallback((items: InboxPlanItem[], action: PlanItemAction, edits: Record<string, PlanItemEdits> = {}) => {
    const base = shownRef.current;
    const handle = base && base.id === threadId
      ? startThreadChange(isDemoMode, base, { kind: 'plan_items', patches: items.map((item) => optimisticPlanItem(item, action, edits[item.id])) })
      : null;
    const sent = actOnPlanItems(threadId, items, action, edits);
    if (!sent) handle?.rollback();
    else void sent.result.then((outcome) => (outcome.status === 'done' || outcome.status === 'handled' ? handle?.commit() : handle?.rollback()));
    return sent;
  }, [threadId, isDemoMode]);
  // A skip has no row to show it once the settled list is folded: the toast carries its Undo.
  const skipped = useCallback((items: InboxPlanItem[]) => {
    toast('success', items.length === 1 ? 'Skipped' : `Skipped ${items.length}`, {
      action: { label: 'Undo', onClick: () => { planNow(items.map((item) => ({ ...item, state: 'dismissed' as const })), 'restore'); } },
    });
  }, [planNow]);
  const act = useCallback(async (action: PlanAction, id: string) => {
      const item = action === 'accept' || action === 'dismiss' || action === 'undo' ? itemById(id) : null;
      // Through the outbox: the row changes now, the rest of the card stays live.
      if (item && !isDemoMode) {
        const sent = planNow([item], action as 'accept' | 'dismiss' | 'undo');
        if (action === 'dismiss') skipped([item]);
        if (action === 'undo' && sent) {
          const outcome = await sent.result;
          const data = outcome.status === 'done' ? outcome.data as { changed_since?: boolean; skipped?: string } | null : null;
          if (data?.changed_since) toast('info', 'Someone changed it since, so it was left as it is');
          else if (data?.skipped) toast('info', 'That one cannot be undone here');
        }
        return;
      }
      setPlanPending(id);
      try {
        if (action === 'accept') {
          await client.acceptPlanItem(id);
          toast('success', 'Approved');
        } else if (action === 'dismiss') {
          await client.dismissPlanItem(id);
          toast('success', 'Dismissed');
        } else if (action === 'undo') {
          const result = await client.undoPlanItem(id);
          toast(result.changed_since ? 'info' : 'success', result.changed_since ? 'Someone changed it since, so it was left as it is' : result.skipped ? 'That one cannot be undone here' : 'Undone');
        } else if (action === 'undo_plan') {
          await client.undoPlan(id);
          toast('success', 'Undid what was done with this email');
        } else {
          await client.resolveReplyPoint(id);
          toast('success', 'Marked as replied');
        }
        announceInboxChange({ threadId });
        await load(true);
      } catch (err) {
        toast('error', err instanceof Error ? err.message : 'That did not go through');
      } finally {
        setPlanPending(null);
      }
  }, [client, load, threadId, isDemoMode, itemById, skipped, planNow]);

  // Nothing to do: every suggestion skipped, the meeting handled and marked.
  const nothingToDo = useCallback(async () => {
    // The meeting reads as handled at once (here, in the list and on the badge); the line with its Undo follows the answer.
    setBulk('nothing');
    const done = await changeNow(handledChange(), () => client.nothingToDo(threadId), 'That did not go through');
    if (done.ok) setOutcome({ threadId, text: 'Marked nothing to do', dismissed: { skipped: done.value.skipped, handled: done.value.handled } });
    setBulk(null);
  }, [client, threadId, changeNow, handledChange]);
  const undoOutcome = useCallback(async () => {
    if (!outcome || outcome.threadId !== threadId) return;
    setUndoingOutcome(true);
    try {
      if (outcome.dismissed) {
        await client.undoNothingToDo(threadId, outcome.dismissed);
        toast('success', 'Undone');
      }
      setOutcome(null);
      announceInboxChange({ threadId });
      await load(true);
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not undo');
    } finally {
      setUndoingOutcome(false);
    }
  }, [outcome, threadId, client, load]);
  // One suggestion, added (as it is, or changed first) or skipped: at once, through the outbox.
  // A refused add comes back as the suggestion with the reason and Retry (which sends the same edits).
  const addSuggestion = useCallback(async (item: MeetingSuggestion, edits: SuggestionEdits = {}): Promise<boolean> => {
    planNow([item], 'accept', Object.keys(edits).length ? { [item.id]: edits } : {});
    return true;
  }, [planNow]);
  const skipSuggestion = useCallback(async (item: MeetingSuggestion) => {
    planNow([item], 'dismiss');
    skipped([item]);
  }, [planNow, skipped]);
  // An undo or a skip taken back: the work returns, or the suggestion waits again.
  const restoreItem = useCallback(async (item: InboxPlanItem) => {
    planNow([item], 'restore');
  }, [planNow]);
  // Add all (or the ones selected), the same for an email and a meeting: one request; each then has its own Undo.
  const addAllIn = useCallback(async (_cardKey: string, items: InboxPlanItem[]) => {
    const sent = planNow(items, 'accept');
    if (!sent) return;
    const outcome = await sent.result;
    if (outcome.status === 'done' && items.length > 1) {
      const results = (outcome.data as { results?: { ok: boolean }[] } | null)?.results;
      const added = results ? results.filter((r) => r.ok).length : items.length;
      if (added) toast('success', `Added ${added}`);
    }
  }, [planNow]);
  const skipAll = useCallback(async (items: InboxPlanItem[]) => {
    if (!planNow(items, 'dismiss')) return;
    skipped(items);
  }, [planNow, skipped]);
  const undoAll = useCallback(async (cardKey: string, messageIds: string[] | null) => {
    setPlanPending(`undo-all:${cardKey}`);
    try {
      const undo = await client.undoAgentWork(threadId, { message_ids: messageIds });
      keepTaken(undo);
      // A second Undo all adds to the first, so Restore all still puts back both.
      setUndoneIn((prev) => {
        const cards = prev.threadId === threadId ? prev.cards : {};
        const before = cards[cardKey];
        const merged: AgentWorkUndo = before ? {
          plan_items: [...new Set([...before.plan_items, ...undo.plan_items])],
          tasks: [...new Set([...before.tasks, ...undo.tasks])],
          reminders: [...new Set([...before.reminders, ...undo.reminders])],
          links: [...before.links, ...undo.links.filter((l) => !before.links.some((b) => linkKey(b.message_id, b) === linkKey(l.message_id, l)))],
          kept: undo.kept,
        } : undo;
        return { threadId, cards: { ...cards, [cardKey]: merged } };
      });
      const count = undo.plan_items.length + undo.tasks.length + undo.reminders.length + undo.links.length;
      toast(count ? 'success' : 'info', count ? `Took back ${count} ${count === 1 ? 'thing' : 'things'}. Restore all puts them back.` : 'Nothing here could be taken back');
      announceInboxChange({ threadId });
      await load(true);
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not undo it');
    } finally {
      setPlanPending(null);
    }
  }, [client, threadId, keepTaken, load]);
  const restoreAll = useCallback(async (cardKey: string) => {
    const undo = undoneIn.threadId === threadId ? undoneIn.cards[cardKey] : undefined;
    if (!undo) return;
    setPlanPending(`restore-all:${cardKey}`);
    try {
      const result = await client.restoreAgentWork(threadId, undo);
      toast(result.kept.length ? 'info' : 'success', result.kept.length
        ? `Restored ${result.restored}. ${result.kept.length} could not be put back: ${result.kept.map((k) => k.label).join(', ')}.`
        : 'Restored');
      announceInboxChange({ threadId });
      await load(true);
      dropTaken(undo);
      setUndoneIn((prev) => {
        const cards = { ...prev.cards };
        delete cards[cardKey];
        return { ...prev, cards };
      });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not restore it');
    } finally {
      setPlanPending(null);
    }
  }, [client, threadId, undoneIn, dropTaken, load]);
  const planActions = useMemo((): PlanActions => ({
    pending: planPending,
    bulk,
    undone: undoneIn.threadId === threadId ? undoneIn.cards : {},
    ...(canTriage && !isDemoMode ? {
      act, add: addSuggestion, skip: skipSuggestion, restore: restoreItem, addAll: addAllIn, skipAll, undoAll, restoreAll,
    } : canTriage ? { act } : {}),
  }), [planPending, bulk, undoneIn, threadId, canTriage, isDemoMode, act, addSuggestion, skipSuggestion, restoreItem, addAllIn, skipAll, undoAll, restoreAll]);

  // While the agent writes a requested draft, look again every few seconds,
  // for ten minutes at most; the request closes itself after half an hour.
  const drafting = detail?.reply_draft?.status === 'requested';
  const draftAskedAt = drafting ? detail?.reply_draft?.created_at ?? null : null;
  useEffect(() => {
    if (!draftAskedAt) return;
    const timer = window.setInterval(() => {
      if (Date.now() - Date.parse(draftAskedAt) > 10 * 60_000) {
        window.clearInterval(timer);
        return;
      }
      void load(true);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [draftAskedAt, load]);
  // A draft that comes back (or is copied) changes the thread's list row ("Draft ready"): the list reads again.
  const draftState = detail?.reply_draft ? `${detail.reply_draft.id}:${detail.reply_draft.status}:${detail.reply_draft.copied_at ?? ''}` : null;
  const seenDraftState = useRef<string | null>(null);
  useEffect(() => {
    const before = seenDraftState.current;
    seenDraftState.current = draftState;
    if (before && draftState && before !== draftState && before.split(':')[0] === draftState.split(':')[0]) announceInboxChange({ threadId });
  }, [draftState, threadId]);

  // Land on the newest message (or the linked one) once per thread. A
  // meeting opens at the top, its details and words first, with its
  // suggestions under them, unless a link names one of its packages.
  useEffect(() => {
    if (!detail || scrolledFor.current === detail.id) return;
    scrolledFor.current = detail.id;
    const target = focusMessageId ?? (detail.channel === 'meeting' ? null : detail.messages[detail.messages.length - 1]?.id);
    requestAnimationFrame(() => {
      if (!scrollRef.current) return;
      const node = target ? document.getElementById(`email-${target}`) : null;
      scrollRef.current.scrollTop = node ? Math.max(0, node.offsetTop - 12) : 0;
    });
  }, [detail, focusMessageId]);

  const agentName = detail?.inbox.handler?.name ?? 'the agent';
  // Done with the thread: the toast says which reply reminders it closed with it.
  // It reads as handled everywhere at once; the write runs behind it.
  const markHandled = async () => {
    const done = await changeNow(handledChange(), () => client.markHandled(threadId), 'Could not mark it handled');
    if (!done.ok) return;
    onHandled?.();
    const closed = done.value.closed_reminders ?? [];
    const short = (title: string) => (title.length > 60 ? `${title.slice(0, 57)}...` : title);
    toast('success', closed.length === 1 ? `Marked handled, and "${short(closed[0])}" is done`
      : closed.length > 1 ? `Marked handled, and ${closed.length} reply reminders are done` : 'Marked handled');
  };
  /** "This is really them" or "Report as fake": acts at once, with Undo on the toast. */
  const senderCheck = async (messageId: string, verdict: 'real' | 'fake' | 'undo') => {
    // The server works out what the verdict changes: the control shows it is saving until then.
    setChecking(messageId);
    try {
      await client.senderCheck(threadId, messageId, verdict);
      if (verdict === 'undo') toast('success', 'Undone');
      else {
        toast('success', verdict === 'real' ? 'Marked as really them' : 'Reported as fake. The agent will only suggest.', {
          action: { label: 'Undo', onClick: () => void senderCheck(messageId, 'undo') },
        });
      }
      await load(true);
      announceInboxChange({ threadId });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'That did not work');
    } finally {
      setChecking(null);
    }
  };
  const after = async (action: () => Promise<unknown>, success: string, kind: 'handled' | 'send_back', change?: ThreadChange) => {
    // A change the browser can work out shows at once; the rest waits for the server.
    if (change) {
      if ((await changeNow(change, action, 'That did not work')).ok) toast('success', success);
      return;
    }
    setBusy(kind);
    try {
      await action();
      toast('success', success);
      await load(true);
      // The list and the sidebar badge refresh from this; this view already has.
      announceInboxChange({ threadId });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'That did not work');
    } finally {
      setBusy(null);
    }
  };

  const backButton = onBack && (
    <button
      type="button"
      onClick={onBack}
      className="-ml-2 inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 lg:hidden"
    >
      <ArrowLeft size={16} aria-hidden="true" />
      All email
    </button>
  );
  const backBar = backButton && <div className="border-b border-white/[0.06] px-4 py-2 lg:hidden">{backButton}</div>;

  if (error && !detail) {
    return (
      <>
      {backBar}
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <AlertTriangle size={28} className="text-red-400" aria-hidden="true" />
        <p className="text-sm text-zinc-300">{error}</p>
        <Button variant="secondary" size="sm" icon={<RefreshCw size={13} aria-hidden="true" />} onClick={() => void load()}>Try again</Button>
      </div>
      </>
    );
  }
  if (!detail) {
    return (
      <>
      {backBar}
      <div className="space-y-4 p-5" aria-busy="true" aria-label="Loading thread">
        <div className="h-5 w-2/3 animate-pulse rounded bg-white/[0.08] motion-reduce:animate-none" />
        {[0, 1].map((i) => (
          <div key={i} className="space-y-2 rounded-xl border border-white/[0.06] p-4">
            <div className="h-3.5 w-40 animate-pulse rounded bg-white/[0.08] motion-reduce:animate-none" />
            <div className="h-3 w-full animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" />
            <div className="h-3 w-5/6 animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" />
          </div>
        ))}
      </div>
      </>
    );
  }

  const latest = detail.messages[detail.messages.length - 1];
  const canHandle = detail.state === 'needs_you' || detail.state === 'new' || detail.state === 'needs_reply';
  const canSendBack = !!latest && latest.status !== 'new';
  // Remembered until the agent plans it again, which the thread then says.
  const sendBackNow = async (messageId: string | null) => {
    const { message_id: sent } = await client.sendBack(detail.id, messageId);
    sentBack.current.add(sent);
  };
  // Who may move a task the agent made: the server checks each one again.
  const canMoveAgentTasks = canTriage && !isDemoMode && canMoveTask(access, { parent_task_id: null },
    hasPermission(access, 'tasks.manage_all') || hasPermission(access, 'tasks.manage_assigned'));
  // The thread is on a new project: offer the agent's tasks from it, listed once.
  const offerTasksTo = async (projectId: string) => {
    if (!canMoveAgentTasks) return;
    try {
      const plan = await postThreadMove<{ tasks: { task_id: string; title: string; project_id: string; refused: string | null }[] }>(detail.id, { project_id: projectId, dry_run: true });
      const tasks = plan.tasks.map((task) => ({ id: task.task_id, title: task.title, project_id: task.project_id }));
      if (tasks.length) setFollowTo({ projectId, tasks });
    } catch {
      // Only an offer: the project itself is already added.
    }
  };
  const projectColor = (projectId: string) => projects.find((p) => p.id === projectId)?.color;
  // Confirming or removing a project shows on the thread and its list row at once.
  const confirmProject = async (project: ThreadProject) => {
    if (!(await changeNow({ kind: 'confirm_project', project }, () => client.addProject(detail.id, { project_id: project.id }), 'Could not confirm the project')).ok) return;
    toast('success', `Confirmed ${project.name}`);
    await offerTasksTo(project.id);
  };
  const removeProject = async (project: ThreadProject) => {
    if ((await changeNow({ kind: 'remove_project', projectId: project.id }, () => client.removeProject(detail.id, project.id), 'Could not remove the project')).ok) {
      toast('success', `Removed ${project.name}`);
    }
  };
  const multiDay = new Set(detail.messages.map((message) => dayLabel(message.received_at))).size > 1;
  const agentAvatar = team.find((member) => member.id === detail.inbox.handler?.id)?.avatar || undefined;
  const refresh = async () => {
    await load(true);
    announceInboxChange({ threadId });
  };
  const fileCount = threadAttachments(detail.messages).length;
  const downloadAttachment = async (attachment: InboxAttachment) => {
    try {
      const link = await client.attachmentUrl(attachment.id);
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
  // Drafts need an agent to write them (the inbox's, or on a personal inbox its person's assistant), and the real app (not demo mode).
  const drafter = detail.reply_drafter !== undefined ? detail.reply_drafter : detail.inbox.handler;
  const drafterName = drafter?.name ?? agentName;
  const canDraft = canTriage && !!drafter && !isDemoMode;
  // The draft folds once it was used (copied, then the thread handled) or a newer email came in.
  const draft = detail.reply_draft;
  const draftFolded: 'used' | 'outdated' | null = draft?.status === 'ready' && draft.completed_at
    ? draft.copied_at && detail.messages.some((m) => !!m.reviewed_at && Date.parse(m.reviewed_at) >= Date.parse(draft.copied_at!)) ? 'used'
      : detail.messages.some((m) => Date.parse(m.received_at) > Date.parse(draft.completed_at!)) ? 'outdated' : null
    : null;
  const ownReplyReminder = detail.messages.some((m) => m.reminders.some((r) => r.mine && r.status === 'open' && /^reply to /i.test(r.title)));
  // The newest email whose question still waits: answered in the card at the end of the thread.
  const asking = canTriage && !isDemoMode && detail.state === 'needs_you'
    ? [...detail.messages].reverse().find((m) => m.status === 'needs_human' && !!m.triage && asksDecision(m.triage) && !m.answer && !m.reviewed_at) ?? null
    : null;
  // A meeting: no sender to filter or trust, no mail to reply to; a recap email to the attendees instead.
  const meeting = detail.channel === 'meeting' ? detail.meeting : null;
  const isMeeting = detail.channel === 'meeting';
  // An email thread's draft answers its newest email: it sits right under that email, as the agent's next card.
  // A meeting's, or one a newer email overtook, closes the thread.
  const newestId = detail.messages[detail.messages.length - 1]?.id ?? null;
  const draftUnderNewest = !!draft && !isMeeting && draftFolded !== 'outdated';
  const draftCard = (embedded: boolean) => draft && (
    <ReplyDraftCard
      key={draft.id}
      draft={draft}
      agentName={embedded ? agentName : drafterName}
      viewerId={teamMemberId}
      embedded={embedded}
      standalone={isMeeting}
      folded={draftFolded}
      onAskAgain={canTriage ? () => setDraftDialog(true) : undefined}
      onCopied={canTriage && !draft.copied_at ? () => void client.markDraftCopied(detail.id, draft.id).then(() => load(true)).catch(() => undefined) : undefined}
      onMarkHandled={canTriage && canHandle ? () => { if (busy === null) void markHandled(); } : undefined}
      closesReminder={ownReplyReminder}
      busy={busy !== null}
      purpose={isMeeting ? 'follow_up' : 'reply'}
    />
  );
  // The draft as a section of the agent's card that answers it: under the newest email, or in a meeting's card.
  const cardDraft: CardDraft | undefined = draft && (draftUnderNewest || isMeeting) ? {
    node: draftCard(true),
    status: DRAFT_STATUS[isMeeting ? 'follow_up' : 'reply'][draft.status],
    writing: draft.status === 'requested',
  } : undefined;
  // A meeting's card: every package's plan items in one place, said by its newest triage.
  // Plans as they show: the server's, with what is on its way laid over.
  const shownMessages = (shown ?? detail).messages;
  const meetingItems = isMeeting ? shownMessages.flatMap((m) => m.plan?.items ?? []) : [];
  const meetingTriaged = isMeeting ? [...shownMessages].reverse().find((m) => !!m.triage) ?? null : null;
  const meetingWaiting = meetingItems.some((item) => item.state === 'pending' && item.type !== 'ask');
  // A dismissal stands until a newer package arrives.
  const dismissedCurrent = !!meeting?.dismissed && !detail.messages.some((m) => Date.parse(m.received_at) > Date.parse(meeting.dismissed!.at));
  const canSettle = isMeeting && canTriage && !isDemoMode;
  const shownOutcome = outcome?.threadId === threadId ? outcome : null;
  const menu: RowAction[] = [
    ...(canDraft && !drafting ? [{ label: isMeeting ? 'Draft a follow-up email' : 'Draft a reply', icon: <PenLine size={14} aria-hidden="true" />, onClick: () => setDraftDialog(true) }] : []),
    ...(fileCount > 0 ? [{ label: `Attachments (${fileCount})`, icon: <Paperclip size={14} aria-hidden="true" />, onClick: () => setAttachmentsOpen(true) }] : []),
    ...(canManageRules && !isMeeting ? [{ label: 'Filter mail like this', icon: <Filter size={14} aria-hidden="true" />, onClick: () => setRuleFor(latest) }] : []),
    // The newest message's id: the API and pm-tasks read the whole conversation from any of its messages.
    { label: 'Copy thread ID', icon: <Hash size={14} aria-hidden="true" />, onClick: () => void copyText(latest.id, 'Thread ID') },
    ...(canSendBack ? [{ label: `Send back to ${agentName}`, icon: <CornerUpLeft size={14} aria-hidden="true" />, onClick: () => void after(() => sendBackNow(null), `Sent back to ${agentName}. Waiting for a new plan.`, 'send_back', { kind: 'send_back', messageId: null }) }] : []),
  ];
  let lastDay = '';
  // The decision the agent waits on, answered inside the reply that asked it. A meeting's card speaks
  // for its newest note, so a question from an older one is asked on its own at the end instead.
  const decisionInMeetingCard = !!asking && isMeeting && asking.id === meetingTriaged?.id;
  const decisionCard = asking?.triage ? (
    <DecisionCard
      key={asking.triage.id}
      embedded={!isMeeting || decisionInMeetingCard}
      sectionRef={decisionRef}
      triage={asking.triage}
      agentName={agentName}
      canDraft={canDraft && !drafting}
      onSend={async (answer, draft) => {
        // The draft is asked for first, so the answer never says one was asked for when it was not.
        if (draft) {
          try {
            await client.requestDraft(detail.id, draft.instructions);
          } catch (err) {
            toast('error', err instanceof Error ? err.message : 'Could not ask for a draft, so nothing was sent');
            return false;
          }
        }
        return answerQuestion(asking.id, answer);
      }}
      // In a meeting's card, Nothing to do settles the whole meeting: its suggestions skipped too, with Undo.
      onNothing={decisionInMeetingCard && canSettle ? nothingToDo : markHandled}
    />
  ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <div className="border-b border-white/[0.06] px-3 py-2.5 sm:px-5 lg:py-3.5">
        {/* Phones: back and the actions on the first row, then the title at full width. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:flex-nowrap">
          {backButton}
          <div className="order-3 flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1.5 lg:order-1 lg:flex-1 lg:basis-0">
            {/* Phones: at most two lines of subject; the whole subject is its tooltip. */}
            <h2 title={detail.subject || undefined} className="line-clamp-2 min-w-0 break-words text-base font-semibold leading-snug tracking-tight text-white [overflow-wrap:anywhere] sm:line-clamp-none sm:text-lg">
              {isMeeting && (
                <>
                  <Video size={17} className="mr-1.5 inline-block -translate-y-px align-middle text-zinc-400" aria-hidden="true" />
                  <span className="sr-only">Meeting: </span>
                </>
              )}
              {detail.subject || (isMeeting ? 'Untitled meeting' : '(no subject)')}
            </h2>
            {/* Status, project and what the thread is tied to: one row that wraps as one. */}
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
            {/* The status only speaks up when the thread waits on someone; handled and filtered stay quiet. */}
            {(canHandle || detail.urgent || detail.sender_warning) && (
              <span className="inline-flex flex-shrink-0 items-center gap-2 text-xs">
                {canHandle && <ThreadStateDot state={detail.state} />}
                {detail.urgent && (
                  <span className="inline-flex items-center gap-1 font-semibold text-red-300">
                    <Flame size={12} aria-hidden="true" />
                    Urgent
                  </span>
                )}
                {detail.sender_warning && <SenderWarningPill warning={detail.sender_warning} />}
              </span>
            )}
            {/* Then what the thread is: its project, its size, and what it is tied to. Its items wrap one by one with the status. */}
            <span className="contents text-xs text-zinc-400">
              <ProjectChips
                projects={detail.projects}
                candidates={detail.candidates}
                agentName={agentName}
                colorOf={projectColor}
                onAdd={canTriage ? () => setProjectDialog(true) : undefined}
                onConfirm={canTriage ? (project) => void confirmProject(project) : undefined}
                onRemove={canTriage ? (project) => void removeProject(project) : undefined}
              />
              {fileCount > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setAttachmentsOpen(true)}
                    aria-label={`${fileCount} ${fileCount === 1 ? 'attachment' : 'attachments'}: open the list`}
                    className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-xs sm:px-1.5 text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <Paperclip size={12} aria-hidden="true" />
                    {fileCount}
                  </button>
                </>
              )}
              <ThreadLinks
                detail={detail}
                canEdit={canTriage && !isDemoMode}
                onLink={() => setLinkDialog(true)}
                onUnlink={async (task) => {
                  // Gone from the thread and its row's task count at once.
                  if ((await changeNow({ kind: 'unlink_task', taskId: task.task_id }, () => client.unlinkTask(detail.id, task.task_id), 'Could not unlink the task')).ok) {
                    toast('success', `Unlinked "${task.title ?? 'the task'}"`);
                  }
                }}
              />
              {detail.messages.length > 1 && <span>{detail.messages.length} {isMeeting ? 'messages' : 'emails'}</span>}
            </span>
            </span>
          </div>
          {canTriage ? (
            <div className="order-2 ml-auto flex flex-shrink-0 items-center gap-1.5">
              {busy === 'send_back' && <Loader2 size={14} className="mx-1 animate-spin text-zinc-400 motion-reduce:animate-none" aria-label={`Sending back to ${agentName}`} />}
              {/* The thread's completion action, only offered when there is something to clear. Phones: the check alone. */}
              {canHandle && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className={`max-sm:hidden ${TOOLBAR_BUTTON} !px-2.5 !py-0 !text-zinc-100`}
                    icon={busy === 'handled' ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
                    disabled={busy !== null}
                    onClick={() => void markHandled()}
                  >
                    Mark handled
                  </Button>
                  <Tooltip content="Mark handled" className="sm:hidden">
                    <button
                      type="button"
                      aria-label="Mark handled"
                      disabled={busy !== null}
                      onClick={() => void markHandled()}
                      className={`${TOOLBAR_BUTTON} ${TOOLBAR_ICON} text-zinc-100 disabled:cursor-not-allowed disabled:opacity-50`}
                    >
                      {busy === 'handled' ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
                    </button>
                  </Tooltip>
                </>
              )}
              <Tooltip content="More actions">
                <RowActionsMenu
                  actions={menu}
                  label="More actions"
                  icon={<MoreHorizontal size={16} aria-hidden="true" />}
                  triggerClassName={`${TOOLBAR_BUTTON} ${TOOLBAR_ICON} !p-0 !text-zinc-300`}
                />
              </Tooltip>
            </div>
          ) : (
            <span className="order-2 ml-auto inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] text-zinc-300">
              <Eye size={11} aria-hidden="true" />
              View only
            </span>
          )}
        </div>

        {meeting && <MeetingDetails meeting={meeting} />}

        {detail.summary && (
          <p className="mt-2.5 flex items-start gap-2 text-sm leading-snug text-zinc-300">
            <Avatar name={agentName} src={agentAvatar} size="xs" className="mt-px flex-shrink-0" />
            <span><span className="sr-only">Where it stands, by {agentName}: </span>{detail.summary}</span>
          </p>
        )}
      </div>

      {/* Messages */}
      <div ref={scrollRef} data-thread-scroll className="relative min-h-0 flex-1 overflow-y-auto px-2 py-3 sm:px-5 sm:py-4">
        <TaskUndoContext.Provider value={taskUndo}>
        <MoveTaskContext.Provider value={canMoveAgentTasks ? setMovingTask : null}>
        <PlanActionsContext.Provider value={planActions}>
        <ProjectLabelsContext.Provider value={detail.projects.length > 1}>
        <ol className="space-y-3">
          {shownMessages.map((message) => {
            const day = dayLabel(message.received_at);
            // Day dividers only help once a thread spans more than one day.
            const showDay = day !== lastDay && multiDay;
            lastDay = day;
            return (
              <li key={message.id}>
                {showDay && (
                  <div className="my-3 flex items-center gap-3" aria-hidden="true">
                    <div className="h-px flex-1 bg-white/[0.06]" />
                    <GroupLabel as="span" className="">{day}</GroupLabel>
                    <div className="h-px flex-1 bg-white/[0.06]" />
                  </div>
                )}
                <MessageCard
                  message={message}
                  agentName={agentName}
                  focused={message.id === focusMessageId}
                  viewUrl={isDemoMode ? null : attachmentViewUrl}
                  onPreview={isDemoMode ? undefined : setPreview}
                  onSendToAgent={canTriage ? () => void after(() => sendBackNow(message.id), `Sent to ${agentName}`, 'send_back', { kind: 'send_back', messageId: message.id }) : undefined}
                  onMoveToInbox={canTriage ? () => void after(() => client.moveToInbox(detail.id, message.id), `Moved to the Inbox. ${agentName} will read it in full.`, 'send_back', { kind: 'send_back', messageId: message.id }) : undefined}
                  onAlwaysFilter={canManageRules ? (address) => void after(() => client.createSenderRule({
                    match_kind: 'address', match_value: address, topic: null, action: 'ignore', reason: 'Pitched more than once.',
                    ...(canRuleEveryInbox ? {} : { scope: 'inbox' as const, inbox_id: detail.inbox.id }),
                  }), `Mail from ${address} goes straight to Filtered from now on.`, 'send_back') : undefined}
                  onRule={canManageRules && message.channel !== 'meeting' ? () => setRuleFor(message) : undefined}
                  onSenderCheck={canTriage && !isDemoMode ? (verdict) => void senderCheck(message.id, verdict) : undefined}
                  checking={checking === message.id}
                  decision={!isMeeting && asking?.id === message.id ? decisionCard : undefined}
                  inMeetingCard={isMeeting}
                  busy={busy !== null}
                  onDownload={(attachment) => void downloadAttachment(attachment)}
                  draft={draftUnderNewest && message.id === newestId ? cardDraft : undefined}
                  reply={message.channel === 'meeting' ? null : replyLink({
                    inboxAddress: detail.inbox.address,
                    mailHost: detail.mail_host,
                    internetMessageId: message.internet_message_id,
                    subject: message.subject,
                    replyTo: (message.original_sender ?? message.from)?.address,
                    ownCopy: !!detail.inbox.owner && detail.inbox.owner.id === teamMemberId && !message.is_forward,
                  })}
                />
              </li>
            );
          })}
        </ol>
        {/* A meeting reads first (its notes or transcript), then what the agent took from it. */}
        {isMeeting && (
          <AgentCard
            cardKey="meeting"
            scope={null}
            triage={meetingTriaged?.triage ?? null}
            agentName={agentName}
            items={meetingItems}
            tasks={[]}
            reminders={[]}
            points={detail.messages.flatMap((m) => m.reply_points ?? [])}
            handled={!!meetingTriaged?.reviewed_at}
            answer={meetingTriaged?.answer ?? null}
            activity={[
              detail.messages.some((m) => m.status === 'new' && !m.triage) ? 'Reading the notes'
                : meetingTriaged?.status === 'new' ? (meetingTriaged.answer ? 'Acting on your answer' : 'Planning it again') : null,
              cardDraft?.writing ? 'Writing a follow-up email' : null,
            ].filter(Boolean).join(' · ') || null}
            draft={cardDraft}
            decision={decisionInMeetingCard ? decisionCard : undefined}
            earlier={meetingTriaged?.plan?.earlier ?? null}
            meeting={{
              // With its decision inside, the decision's own Nothing to do is the one button (it does this).
              onNothingToDo: !decisionInMeetingCard && canSettle && !dismissedCurrent && (meetingWaiting || canHandle) ? () => void nothingToDo() : undefined,
              outcome: shownOutcome ? {
                text: shownOutcome.text,
                onUndo: canSettle && shownOutcome.dismissed ? () => void undoOutcome() : undefined,
                undoing: undoingOutcome,
              } : null,
            }}
          />
        )}
        </ProjectLabelsContext.Provider>
        </PlanActionsContext.Provider>
        </MoveTaskContext.Provider>
        </TaskUndoContext.Provider>
        {/* The end of the thread reads, then acts: a draft not under its email, and last the decision that waits. */}
        {draft && !draftUnderNewest && !isMeeting && draftCard(false)}
        {/* A meeting whose question came from an older note than the one its card speaks for: asked on its own here. */}
        {asking?.triage && isMeeting && !decisionInMeetingCard && <div className="mt-4">{decisionCard}</div>}
        {/* While the decision card is out of view, a pill brings it back. */}
        {asking && !decisionInView && (
          <div className="pointer-events-none sticky bottom-2 z-10 mt-3 flex justify-center">
            <button
              type="button"
              onClick={() => decisionNode.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })}
              // The Needs you badge's tint over the theme's own solid surface, so the email under it never shows through.
              className="group/pill pointer-events-auto relative isolate overflow-hidden rounded-full bg-surface-overlay text-xs font-medium text-amber-300/90 shadow-lg shadow-black/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <span aria-hidden="true" className="absolute inset-0 -z-10 bg-amber-500/[0.14] transition-colors group-hover/pill:bg-amber-500/[0.22]" />
              <span className="inline-flex items-center gap-1 px-2.5 py-1">
                <HelpCircle size={11} aria-hidden="true" />
                {agentName} needs a decision
                <ArrowDown size={11} aria-hidden="true" />
              </span>
            </button>
          </div>
        )}
        <p className="mt-5 flex items-center justify-center gap-1.5 text-center text-[11px] text-zinc-400">
          <ShieldOff size={11} aria-hidden="true" />
          {isMeeting ? `Read only. ${agentName} never sends email.` : `Read only. Reply from your own mail; ${agentName} never sends email.`}
        </p>
      </div>

      <ThreadAttachmentsDialog
        isOpen={attachmentsOpen}
        onClose={() => setAttachmentsOpen(false)}
        messages={detail.messages}
        viewUrl={isDemoMode ? null : attachmentViewUrl}
        onPreview={isDemoMode ? undefined : setPreview}
        onDownload={(attachment) => void downloadAttachment(attachment)}
      />

      <FilePreviewModal
        isOpen={!!preview}
        onClose={() => setPreview(null)}
        file={previewFile}
      />

      {canTriage && (
        <>
          <LinkTaskDialog
            isOpen={linkDialog}
            onClose={() => setLinkDialog(false)}
            detail={detail}
            onLink={(task, relation, write) => changeNow({ kind: 'link_task', messageId: null, task: { ...task, relation } }, write, 'Could not link the task')}
          />
          {ruleFor && (
            <SenderRuleDialog
              isOpen
              onClose={() => setRuleFor(null)}
              threadId={detail.id}
              inboxId={detail.inbox.id}
              inboxName={detail.inbox.name}
              canEveryInbox={canRuleEveryInbox}
              message={ruleFor}
              agentName={agentName}
              onSaved={async () => {
                setRuleFor(null);
                await refresh();
              }}
            />
          )}
          <DraftRequestDialog
            isOpen={draftDialog}
            onClose={() => setDraftDialog(false)}
            agentName={agentName}
            purpose={isMeeting ? 'follow_up' : 'reply'}
            onAsk={async (instructions) => {
              try {
                await client.requestDraft(detail.id, instructions);
                setDraftDialog(false);
                toast('success', `Asked ${agentName} for a draft`);
                await load(true);
              } catch (err) {
                toast('error', err instanceof Error ? err.message : 'Could not ask for a draft');
              }
            }}
          />
        </>
      )}

      {canTriage && (
        <ThreadProjectDialog
          isOpen={projectDialog}
          onClose={() => setProjectDialog(false)}
          detail={detail}
          onSaved={async (projectId) => {
            setProjectDialog(false);
            await load(true);
            announceInboxChange({ threadId });
            await offerTasksTo(projectId);
          }}
        />
      )}
      {movingTask && (
        <TaskMoveDialog
          tasks={[movingTask]}
          onClose={() => setMovingTask(null)}
          onMoved={() => { void refresh(); }}
        />
      )}
      {followTo && (
        <MoveTaskDialog
          isOpen
          tasks={followTo.tasks}
          targetProjectId={followTo.projectId}
          title={followTo.tasks.length === 1 ? `Move ${agentName}'s task too?` : `Move ${agentName}'s ${followTo.tasks.length} tasks too?`}
          intro={(
            <p className="text-sm text-zinc-300">
              {agentName} made {followTo.tasks.length === 1 ? 'this task' : 'these tasks'} from this email. {followTo.tasks.length === 1 ? 'It moves' : 'They move'} to {projects.find((p) => p.id === followTo.projectId)?.name ?? 'the project'} with subtasks, comments, files and reminders.
            </p>
          )}
          runner={threadMoveRunner(detail.id, followTo.tasks.map((task) => task.id), () => { void refresh(); })}
          onClose={() => setFollowTo(null)}
        />
      )}
    </div>
  );
}

const RELATION_LABELS: Record<InboxLinkedTask['relation'], string> = {
  created: 'Created',
  updated: 'Updated',
  related: 'About',
};

function shortDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric' }).format(new Date(year, month - 1, day));
}

/**
 * What the thread is tied to, in one strip: every task its emails link to
 * (once each, however many emails link it) and the reminders that came from
 * it. People link another task here or untie one.
 */
function ThreadLinks({ detail, canEdit, onLink, onUnlink }: {
  detail: InboxThreadDetail;
  canEdit: boolean;
  onLink: () => void;
  onUnlink: (task: InboxLinkedTask) => Promise<void>;
}) {
  const tasks = [...new Map(detail.messages.flatMap((message) => message.linked_tasks).map((task) => [task.task_id, task])).values()];
  const reminders: InboxReminder[] = detail.messages.flatMap((message) => message.reminders).filter((reminder) => reminder.status === 'open');
  if (tasks.length === 0 && reminders.length === 0 && !canEdit) return null;
  return (
    <>
      {(tasks.length > 0 || canEdit) && (
        <NotePill label={`${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`} icon={<SquareCheck size={11} className={tasks.length ? 'text-emerald-300' : ''} aria-hidden="true" />} width={420}>
          {tasks.length === 0 && <p className="text-xs text-zinc-400">No tasks are tied to this thread yet.</p>}
          <ul className="space-y-1" aria-label="Linked tasks">
            {tasks.map((task) => (
              <li key={task.task_id} className="flex min-w-0 items-center gap-2 text-xs">
                <SquareCheck size={12} className="flex-shrink-0 text-emerald-300" aria-hidden="true" />
                <span className="w-[3.75rem] flex-shrink-0 text-zinc-400">{RELATION_LABELS[task.relation]}</span>
                {task.project_id && task.title !== null ? (
                  <Link
                    href={taskPath(task.task_id)}
                    className="min-w-0 flex-1 truncate rounded font-medium text-zinc-100 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    {task.title}
                  </Link>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-zinc-300">A task in another project</span>
                )}
                {detail.projects.length > 1 && <TaskProjectLabel task={task} />}
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => void onUnlink(task)}
                    aria-label={`Unlink ${task.title ?? 'this task'}`}
                    className="flex-shrink-0 rounded p-0.5 text-zinc-500 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {canEdit && (
            // A last quiet row, lined up with the tasks above it.
            <button
              type="button"
              onClick={onLink}
              className={`flex items-center gap-2 rounded text-xs text-zinc-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${tasks.length ? 'mt-2' : 'mt-1.5'}`}
            >
              <Plus size={12} className="flex-shrink-0" aria-hidden="true" />
              Link a task
            </button>
          )}
        </NotePill>
      )}
      {reminders.length > 0 && (
        <>
          <NotePill label={`${reminders.length} ${reminders.length === 1 ? 'reminder' : 'reminders'}`} icon={<Bell size={11} className="text-amber-300" aria-hidden="true" />} width={380}>
            <ul className="space-y-1.5" aria-label="Open reminders">
              {reminders.map((reminder) => (
                <li key={reminder.id} className="flex min-w-0 items-center gap-1.5 text-xs">
                  <Bell size={12} className="flex-shrink-0 text-amber-300" aria-hidden="true" />
                  <span className="min-w-0 truncate font-medium text-zinc-100">{reminder.title}</span>
                  {reminder.remind_on && <span className="flex-shrink-0 text-zinc-400">{shortDate(reminder.remind_on)}</span>}
                </li>
              ))}
            </ul>
          </NotePill>
        </>
      )}
    </>
  );
}

/** Opens a stored attachment in the browser (a redirect to a fresh signed link). */
function attachmentViewUrl(attachmentId: string): string {
  return `/api/workspace/inbox/attachments/${attachmentId}/view`;
}

/** What the preview renders an attachment as: its kind decides, never the declared type alone. */
function previewType(attachment: InboxAttachment): string {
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

function MessageCard({ message, agentName, focused, busy, viewUrl, onSendToAgent, onMoveToInbox, onAlwaysFilter, onRule, onSenderCheck, checking, decision, inMeetingCard, onDownload, onPreview, draft, reply }: {
  /** "This is really them" or "Report as fake", for people who may act on the thread. */
  onSenderCheck?: (verdict: 'real' | 'fake' | 'undo') => void;
  /** Its sender check is saving. */
  checking?: boolean;
  message: InboxMessage;
  agentName: string;
  focused: boolean;
  busy: boolean;
  /** Where a stored attachment opens in the browser; null in demo mode. */
  viewUrl: ((attachmentId: string) => string) | null;
  /** Absent for members who can only view the inbox. */
  onSendToAgent?: () => void;
  /** A pitch the agent filtered goes back to the Inbox, its sender read in full from now on. */
  onMoveToInbox?: () => void;
  /** A sender who keeps pitching: a rule filters their mail from now on. */
  onAlwaysFilter?: (address: string) => void;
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
  const recipients = meetingPackage ? '' : [
    message.to.length ? `To ${message.to.map((p) => p.name || p.address).join(', ')}` : '',
    message.cc.length ? `Cc ${message.cc.map((p) => p.name || p.address).join(', ')}` : '',
  ].filter(Boolean).join(' · ');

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
            <span className="min-w-0 break-words text-sm font-semibold text-white [overflow-wrap:anywhere]">{sender}</span>
            {/* Phones: the time rides on the name line instead of taking a column. */}
            <time dateTime={message.received_at} className="ml-auto text-xs tabular-nums text-zinc-400 sm:hidden">{formatListTime(message.received_at)}</time>
            {sentInBy && <span className="min-w-0 max-w-full basis-full truncate text-xs text-zinc-400 sm:basis-auto">Sent in by {sentInBy}</span>}
            {!meetingPackage && shownFrom?.name && <span className="min-w-0 max-w-full basis-full truncate text-xs text-zinc-400 sm:basis-auto">{shownFrom.address}</span>}
            {message.is_forward && !forwardedByTeam && !meetingPackage && (
              <span className="inline-flex items-center gap-1 rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] text-zinc-300">
                <Forward size={11} aria-hidden="true" />
                Forwarded
              </span>
            )}
          </div>
          {routedNote && (
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-zinc-300">
              <Forward size={12} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
              <span>{routedNote}</span>
            </p>
          )}
          {recipients && <p className="mt-0.5 truncate text-[11px] text-zinc-400 sm:whitespace-normal sm:break-words">{recipients}</p>}
          {/* The standing is about the outer sender, the one the check was on: a teammate's forward names them. */}
          {!meetingPackage && <SenderStandingNote trust={message.trust} sender={message.from} onCheck={onSenderCheck} checking={checking} />}
        </div>
        <div className="flex flex-shrink-0 items-center gap-1">
          {reply && (
            // Phones show the icon alone; the name stays on the link for screen readers.
            <Button size="sm" variant="ghost" className="!-my-1 !px-2 !py-1" href={reply.href} aria-label={reply.label}
              {...(reply.newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              icon={<Reply size={12} aria-hidden="true" />}>
              <span className="hidden sm:inline">{reply.label}</span>
            </Button>
          )}
          <time dateTime={message.received_at} className="hidden text-xs tabular-nums text-zinc-400 sm:block">{formatFullTime(message.received_at)}</time>
          <Tooltip content={meetingPackage ? 'Copy meeting ID' : 'Copy email ID'}>
            <button
              type="button"
              onClick={() => void copyText(message.id, meetingPackage ? 'Meeting ID' : 'Email ID')}
              aria-label={meetingPackage ? "Copy this meeting's ID" : "Copy this email's ID"}
              className="rounded-md p-1 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <Hash size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        </div>
      </header>

      {message.status === 'ignored' && (
        <div className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-white/[0.03] px-3 py-2 text-xs text-zinc-300">
          <span>{pitch ? outreachReason(agentName) : message.sorting?.reason ?? `Filtered as automatic mail${message.auto_mail_reason ? `: ${message.auto_mail_reason}` : ''}.`}</span>
          <span className="ml-auto flex items-center gap-1">
            {onRule && (
              <Button size="sm" variant="ghost" onClick={onRule} icon={<Filter size={12} aria-hidden="true" />}>
                {message.sorting?.rule_id ? 'Change rule' : 'Make a rule'}
              </Button>
            )}
            {pitch && message.repeat_pitch && onAlwaysFilter && shownFrom?.address && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAlwaysFilter(shownFrom.address)} icon={<Filter size={12} aria-hidden="true" />}>
                Always filter this sender
              </Button>
            )}
            {pitch && onMoveToInbox ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={onMoveToInbox} icon={<Inbox size={12} aria-hidden="true" />}>
                Move to Inbox
              </Button>
            ) : onSendToAgent && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={onSendToAgent} icon={<RefreshCw size={12} aria-hidden="true" />}>
                Send to {agentName}
              </Button>
            )}
          </span>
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
    {!inMeetingCard && (message.triage || message.status === 'new' || draft) && (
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
          message.status === 'new' ? (replanning ? 'Planning it again' : !message.triage ? 'Reading this email' : message.answer ? 'Acting on your answer' : null) : null,
          draft?.writing ? 'Writing a reply draft' : null,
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
                  <p className="truncate text-xs font-medium text-zinc-200" title={attachment.filename}>{attachment.filename}</p>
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

/** The agent who triaged: its name and its photo from the team directory. */
function useTriager(triage: InboxTriage | null, agentName: string): { name: string; avatar?: string } {
  return useAgentFace(triage?.member, agentName);
}

/** Which project a linked task sits in, beside it, for a thread filed on several. */
function TaskProjectLabel({ task }: { task: InboxLinkedTask }) {
  if (!task.project_name) return null;
  return <span className="max-w-[8rem] flex-shrink-0 truncate text-[11px] text-zinc-400" title={task.project_name}>{task.project_name}</span>;
}

/**
 * The agent's question once it is no longer open here: answered (the answer,
 * who gave it and when), handled without one, or waiting on someone who can
 * answer. While it is open the decision itself shows instead (DecisionCard).
 */
function QuestionRecord({ triage, answer, handled, viewerId }: {
  triage: InboxTriage;
  answer: InboxAnswer | null;
  handled: boolean;
  viewerId: string | null;
}) {
  const { questions } = decisionsOf(triage);
  if (!questions.length) return null;
  const answeredBy = answer ? (!answer.by || answer.by.id === viewerId ? 'You answered' : `${answer.by.name} answered`) : null;
  return (
    <section aria-label="Question" className="border-t border-white/[0.06] pt-3">
      <h4 className={`flex items-center gap-1.5 text-[11px] font-semibold ${answer || handled ? 'text-zinc-400' : 'text-amber-300'}`}>
        <HelpCircle size={12} aria-hidden="true" />
        {answer ? (questions.length > 1 ? 'Decisions' : 'Decision') : handled ? 'Handled without an answer' : 'Waiting on an answer'}
      </h4>
      <ul className="mt-1.5 space-y-1">
        {questions.map((question, index) => (
          <li key={index} className="text-sm leading-snug text-zinc-300">{question.question}</li>
        ))}
      </ul>
      {answer && (
        <figure className="mt-2 rounded-lg bg-white/[0.04] px-3 py-2">
          <figcaption className="mb-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-zinc-400">
            <span className="font-medium text-zinc-300">{answeredBy}</span>
            <time dateTime={answer.at}>{formatFullTime(answer.at)}</time>
          </figcaption>
          <blockquote className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-100 [overflow-wrap:anywhere]">{answer.text}</blockquote>
        </figure>
      )}
    </section>
  );
}

type CardGroup = PlanGroup;

/** Each section's mark; a new group in plan-item-kinds.ts needs one here. */
const GROUP_ICON: Record<CardGroup, (size: number, className?: string) => ReactNode> = {
  task: (size, className = 'text-zinc-400') => <Square size={size} className={className} aria-hidden="true" />,
  reminder: (size, className = 'text-amber-300') => <Bell size={size} className={className} aria-hidden="true" />,
  comment: (size, className = 'text-zinc-400') => <MessageSquare size={size} className={className} aria-hidden="true" />,
  existing: (size, className = 'text-zinc-400') => <Link2 size={size} className={className} aria-hidden="true" />,
  lead: (size, className = 'text-zinc-400') => <ICONS.lead size={size} className={className} aria-hidden="true" />,
  other: (size, className = 'text-zinc-400') => <ListChecks size={size} className={className} aria-hidden="true" />,
};

const itemGroup = (item: InboxPlanItem): CardGroup => planItemKind(item.type).group;

/** A group's pieces right under their parent when it shows too; everything else keeps its order. */
function piecesUnderParents(items: InboxPlanItem[]): InboxPlanItem[] {
  const ids = new Set(items.map((item) => item.id));
  const underParent = (item: InboxPlanItem) => !!item.parent_item_id && ids.has(item.parent_item_id);
  return items.flatMap((item) => (underParent(item) ? [] : [item, ...items.filter((piece) => piece.parent_item_id === item.id)]));
}

/** A row's title under its group: the task or reminder itself, without the "Link " or "New task: " the group already says. */
function rowTitle(item: InboxPlanItem): string {
  return item.title || item.label.replace(/^(Link|New task:|Reminder:|Comment on)\s+/, '');
}

function joinWords(parts: string[]): string {
  return parts.length <= 1 ? parts[0] ?? '' : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function countPhrase(groups: CardGroup[], words: 'noun' | 'done', withCount: boolean): string {
  const counts = new Map<CardGroup, number>();
  for (const group of groups) counts.set(group, (counts.get(group) ?? 0) + 1);
  return joinWords(PLAN_GROUPS.filter((g) => counts.has(g)).map((g) => {
    const n = counts.get(g)!;
    const [one, many] = PLAN_GROUP_WORDS[g][words];
    return withCount ? `${n} ${n === 1 ? one : many}` : (n === 1 ? one : many.replace('#', String(n)));
  }));
}

/** The reply draft as a section of the agent's card, with what it says in the card's status line. */
type CardDraft = { node: ReactNode; status: string; writing: boolean };

/** One row of the card: a plan item, or what an older triage left (a linked task, a reminder). */
type CardRow =
  | { kind: 'item'; key: string; group: CardGroup; item: InboxPlanItem }
  | { kind: 'task'; key: string; group: CardGroup; messageId: string; task: InboxLinkedTask }
  | { kind: 'reminder'; key: string; group: CardGroup; messageId: string; reminder: InboxReminder };

/**
 * Everything the agent does on an email (under it) or a meeting (after its
 * words), in one card: who, what it is doing right now (reading, planning
 * again, acting on an answer, writing a draft) and what it suggests or did
 * ("Created 3 tasks and set 3 reminders"), its summary, each thing grouped by
 * kind with its own action (Add, Change, Skip; Undo, Not a task, Unlink), what
 * was taken back (folded, with Restore), its question (open as a decision, or
 * answered), and the reply draft. The footer holds the suggested reply and
 * replies owed, and the actions for the lot: Undo all, Add all. An email it
 * left alone, with nothing else here, gets one quiet line.
 */
function AgentCard({ cardKey, scope, triage, agentName, items, tasks, reminders, points, handled, answer, activity = null, meeting, decision, draft, earlier = null }: {
  /** The email's id, or "meeting": what Undo all and Add all are kept under. */
  cardKey: string;
  /** The emails Undo all covers; the whole thread when null. */
  scope: string[] | null;
  triage: InboxTriage | null;
  agentName: string;
  /** Plan items in any state (the question and replies owed show apart). */
  items: InboxPlanItem[];
  /** What an older triage linked (with any this view took back). */
  tasks: { messageId: string; task: InboxLinkedTask }[];
  reminders: { messageId: string; reminder: InboxReminder }[];
  points: InboxReplyPoint[];
  handled: boolean;
  answer: InboxAnswer | null;
  /** What it is doing right now, said with a spinner beside its name. */
  activity?: string | null;
  /** A meeting's card: Nothing to do, and the line Nothing to do leaves. */
  meeting?: { onNothingToDo?: () => void; outcome: SuggestionsOutcome | null };
  /** The decision the agent waits on, answered right here as part of its reply. */
  decision?: React.ReactNode;
  /** The reply draft that answers this email or meeting, a section of this card. */
  draft?: CardDraft;
  /** The reply a newer one replaced (the message was sent back): Replaced shows it here, read only; Latest comes back. */
  earlier?: InboxPlan | null;
}) {
  const { teamMemberId } = useAuth();
  const { trashed, trashedReminders, unlinked, notNeeded } = useContext(TaskUndoContext);
  const { pending, add, skip, addAll, skipAll, undoAll, restoreAll, undone, bulk } = useContext(PlanActionsContext);
  const projectLabels = useContext(ProjectLabelsContext);
  const { name: who, avatar } = useTriager(triage, agentName);
  const [settledOpen, setSettledOpen] = useState(false);
  // Select mode, once more than two suggestions wait: pick some, then Add or Skip them in one go.
  const waitingIds = useMemo(() => items.filter((item) => item.type !== 'ask' && item.type !== 'reply_owed' && item.state === 'pending').map((item) => item.id), [items]);
  const selectable = !!addAll && !!skipAll && waitingIds.length > 2;
  const actOnChosen = (action: 'add' | 'skip') => {
    const chosen = items.filter((item) => selection.selected.has(item.id) && waitingIds.includes(item.id));
    if (!chosen.length) return;
    if (action === 'add') void addAll?.(cardKey, chosen);
    else void skipAll?.(chosen);
    selection.exit();
  };
  const selection = useSelectMode(waitingIds, { onEnter: () => actOnChosen('add') });
  const online = useOutboxOnline();
  // Everything handled: select mode has nothing left to pick.
  const { active: selecting, exit: exitSelect } = selection;
  useEffect(() => { if (selecting && !waitingIds.length) exitSelect(); }, [selecting, waitingIds.length, exitSelect]);
  const [copied, setCopied] = useState(false);
  // Which reply the card shows: the latest, or the one it replaced. One card, never a second.
  const [showEarlier, setShowEarlier] = useState(false);
  const replacedToggle = earlier && (
    <Tooltip content="Shows the reply this one replaced">
      <Button size="sm" variant="ghost" className="!-my-1 !px-2 !py-1" onClick={() => setShowEarlier(true)}
        icon={<History size={13} aria-hidden="true" />}>
        Replaced
      </Button>
    </Tooltip>
  );
  if (earlier && showEarlier) {
    return <ReplacedReply plan={earlier} who={who} avatar={avatar} meeting={!!meeting} onLatest={() => setShowEarlier(false)} />;
  }

  // Only what waits, what was done and what a person took back: a suggestion the policy
  // rejected, one that expired unanswered, or one still applying is not the agent's work to show.
  const shown = items.filter((item) => item.type !== 'ask' && item.type !== 'reply_owed'
    && ['pending', 'accepting', 'done', 'accepted', 'failed', 'undone', 'dismissed', 'expired'].includes(item.state));
  const waitingItems = piecesUnderParents(shown.filter((item) => item.state === 'pending' || item.state === 'accepting'));
  const rows: CardRow[] = [];
  const settled: CardRow[] = [];
  for (const item of shown) {
    if (item.state === 'pending' || item.state === 'accepting') continue;
    // A suggestion nobody added in PROPOSAL_DAYS lapses: it stays here, folded, as Expired.
    (item.state === 'undone' || item.state === 'dismissed' || item.state === 'expired' ? settled : rows).push({ kind: 'item', key: item.id, group: itemGroup(item), item });
  }
  for (const { messageId, task } of tasks) {
    const key = linkKey(messageId, task);
    const row: CardRow = { kind: 'task', key, group: task.relation === 'created' ? 'task' : 'existing', messageId, task };
    (trashed[task.task_id] || unlinked[key] ? settled : rows).push(row);
  }
  for (const { messageId, reminder } of reminders) {
    (trashedReminders[reminder.id] ? settled : rows).push({ kind: 'reminder', key: reminder.id, group: 'reminder', messageId, reminder });
  }
  const owed = points.filter((point) => point.state === 'open');
  // The question shows as the open decision, or as its record once answered or handled.
  const hasQuestion = !!triage && asksDecision(triage);

  const busy = pending !== null || bulk !== null;
  const undoableCount = rows.filter((row) => row.kind === 'item'
    ? (row.item.state === 'done' || row.item.state === 'accepted') && planItemKind(row.item.type).undo
    : row.kind === 'task'
      ? row.task.by === 'agent' && row.task.title !== null && !(row.task.relation === 'created' && row.task.status === 'done')
      : !!notNeeded(row.reminder)).length;
  // One thing is undone from its own row; Undo all is for the lot.
  const undoable = undoableCount >= 2;
  const addable = waitingItems.filter((item) => item.state === 'pending');
  const tookBack = undone[cardKey];
  const tookBackCount = tookBack ? tookBack.plan_items.length + tookBack.tasks.length + tookBack.reminders.length + tookBack.links.length : 0;
  const mixedProjects = new Set(waitingItems.map((item) => item.project_id)).size > 1;
  const spinner13 = <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />;
  const at = triage?.created_at ?? null;

  const copyReply = async () => {
    if (!triage?.suggested_reply) return;
    try {
      await navigator.clipboard.writeText(triage.suggested_reply);
      setCopied(true);
      toast('success', 'Reply copied. Paste it into your own mail.');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast('error', 'Could not copy to the clipboard');
    }
  };
  const replyPill = triage?.suggested_reply && (
    <NotePill label="Suggested reply" icon={<MessageSquareReply size={11} aria-hidden="true" />} width={440}>
      <NoteCardHeader name={who} avatar={avatar} at={triage.created_at} />
      <blockquote className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg bg-white/[0.03] px-3.5 py-3 text-sm leading-relaxed text-zinc-200">
        {triage.suggested_reply}
      </blockquote>
      <div className="mt-2.5 flex items-center justify-between gap-2">
        <p className="text-[11px] text-zinc-400">Nothing is sent from here.</p>
        <Button size="sm" variant="secondary" onClick={() => void copyReply()} icon={copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </NotePill>
  );

  // Nothing done, nothing waiting, nothing to answer: one quiet line, the summary a click away.
  const quiet = !meeting && !decision && !draft && !activity && !!triage && triage.outcome === 'no_action' && !triage.urgent && !hasQuestion
    && !waitingItems.length && !rows.length && !settled.length && !owed.length && !tookBack;
  if (quiet && triage) {
    return (
      <section data-agent-card aria-label={`${who}: no action needed`} className={quietCardChrome(false)}>
        <Avatar name={who} src={avatar} size="xs" />
        <span className="hidden text-xs font-semibold text-zinc-200 sm:inline">{who}</span>
        <span className="inline-flex min-w-0 items-center gap-1 truncate text-xs text-zinc-400">
          <CheckCircle2 size={12} className="flex-shrink-0" aria-hidden="true" />
          No action needed
        </span>
        <span className="ml-auto flex flex-shrink-0 items-center gap-1.5">
          <NotePill label="Summary" icon={<AlignLeft size={11} aria-hidden="true" />} align="end">
            <NoteCardHeader name={who} avatar={avatar} at={triage.created_at} />
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-200">{triage.summary}</p>
          </NotePill>
          {replyPill}
          {replacedToggle}
        </span>
      </section>
    );
  }
  if (meeting && !triage && !shown.length && !meeting.outcome && !meeting.onNothingToDo && !draft && !activity) return null;

  // What it is doing here, in one line under its name.
  const activeRows = rows.filter((row) => !(row.kind === 'item' && row.item.state === 'failed'));
  const status = [
    waitingItems.length ? `Suggests ${countPhrase(waitingItems.map(itemGroup), 'noun', true)}` : '',
    activeRows.length ? countPhrase(activeRows.map((row) => row.group), 'done', false).replace(/^./, (c) => c.toUpperCase()) : '',
    draft && !draft.writing ? draft.status : '',
  ].filter(Boolean).join(' · ')
    || (settled.length || tookBack ? `Everything here was ${settled.some((row) => row.kind === 'item' && row.item.state === 'expired') ? 'taken back, skipped or expired' : 'taken back or skipped'}` : triage ? OUTCOME[triage.outcome].label : activity ? '' : 'Nothing to add');
  const heading = `${who}: ${[activity, status].filter(Boolean).join(', ')}`;
  const renderRow = (row: CardRow) => row.kind === 'item'
    ? (row.item.state === 'undone' || row.item.state === 'dismissed' || row.item.state === 'expired' ? <SettledItemRow key={row.key} item={row.item} /> : <PlanItemRow key={row.key} item={row.item} />)
    : row.kind === 'task'
      ? <TaskReceipt key={row.key} task={row.task} messageId={row.messageId} />
      : <ReminderReceipt key={row.key} reminder={row.reminder} messageId={row.messageId} />;
  const canUndoAll = !!undoAll && undoable;
  const otherFooter = (!!addAll && addable.length > 0) || !!meeting?.onNothingToDo || !!replyPill || owed.length > 0;
  // Alone, Undo all sits beside the line that says what it undoes; with other actions, in the footer.
  const undoInHeader = canUndoAll && !otherFooter;
  const hasActions = !selection.active && ((canUndoAll && !undoInHeader) || (!!addAll && addable.length > 0) || !!meeting?.onNothingToDo);
  const hasFooter = hasActions || !!replyPill || owed.length > 0;
  const undoAllButton = canUndoAll && (
    <Tooltip content={`Takes back everything ${who} did here. Restore all puts it back.`}>
      <Button size="sm" variant="ghost" className={undoInHeader ? '!-my-1 !px-2 !py-1' : ''} disabled={busy} onClick={() => void undoAll!(cardKey, scope)}
        icon={pending === `undo-all:${cardKey}` ? spinner13 : <Undo2 size={13} aria-hidden="true" />}>
        Undo all {undoableCount}
      </Button>
    </Tooltip>
  );
  const listClass = 'divide-y divide-white/[0.05] overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.02]';
  const settledLabel = settled.some((row) => row.kind === 'item' && row.item.state === 'expired') ? 'Taken back, skipped or expired' : 'Taken back or skipped';

  const hasBody = !!triage?.summary || !!tookBack || !!meeting || waitingItems.length > 0 || rows.length > 0 || settled.length > 0
    || !!decision || hasQuestion || !!draft;

  return (
    <section data-agent-card aria-label={heading} aria-busy={!!activity} className={cardChrome(!!meeting)}>
      <AgentCardHeader
        who={who}
        avatar={avatar}
        at={at}
        status={status}
        activity={activity}
        marks={triage?.urgent && (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-300">
            <Flame size={11} aria-hidden="true" />
            Urgent
          </span>
        )}
        aside={(undoInHeader || replacedToggle) && <>{undoInHeader && undoAllButton}{replacedToggle}</>}
      />

      {!hasBody && !hasFooter && <div className="pb-3" />}
      {hasBody && (
      <div className={`${CARD_INSET} ${hasFooter ? '' : 'pb-3'} mt-2.5 space-y-3`}>
        {triage?.summary && <CardSummary text={triage.summary} />}

        {tookBack && (
          <div className="rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-zinc-200" role="status">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Undo2 size={13} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words">
                {tookBackCount ? `Took back ${tookBackCount} ${tookBackCount === 1 ? 'thing' : 'things'} ${who} did here` : 'Nothing here could be taken back'}
              </span>
              {restoreAll && tookBackCount > 0 && (
                <Button size="sm" variant="ghost" className="!rounded-md !px-2 !py-0.5" disabled={busy} onClick={() => void restoreAll(cardKey)}
                  icon={pending === `restore-all:${cardKey}` ? spinner : <RotateCcw size={12} aria-hidden="true" />}>
                  Restore all
                </Button>
              )}
            </div>
            {tookBack.kept.length > 0 && (
              <ul className="mt-1 space-y-0.5 pl-5 text-[11px] text-zinc-400" aria-label="Left as they were">
                {tookBack.kept.map((kept, index) => (
                  <li key={index} className="break-words [overflow-wrap:anywhere]"><span className="text-zinc-300">{kept.label}</span>: {kept.reason}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        {meeting?.outcome && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-zinc-200" role="status">
            <Check size={13} className="flex-shrink-0 text-emerald-300" aria-hidden="true" />
            <span className="min-w-0 flex-1 break-words">{meeting.outcome.text}</span>
            {meeting.outcome.onUndo && (
              <Button size="sm" variant="ghost" className="!rounded-md !px-2 !py-0.5" disabled={meeting.outcome.undoing || busy} onClick={meeting.outcome.onUndo}
                icon={meeting.outcome.undoing ? spinner : <Undo2 size={12} aria-hidden="true" />}>
                Undo
              </Button>
            )}
          </p>
        )}

        {PLAN_GROUPS.map((group) => {
          const waitingIn = waitingItems.filter((item) => itemGroup(item) === group);
          const doneIn = rows.filter((row) => row.group === group);
          const [one, many] = PLAN_GROUP_WORDS[group].heading;
          const count = waitingIn.length + doneIn.length;
          if (!count) return null;
          return (
            <div key={group} className="min-w-0">
              <h4 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                {GROUP_ICON[group](12, '')}
                {count === 1 ? one : many}
                <span className="tabular-nums text-zinc-500">{count}</span>
              </h4>
              <ul className={listClass} aria-label={count === 1 ? one : many} data-select-list={selection.active || undefined}>
                {waitingIn.map((item) => (
                  <SuggestionRow key={item.id} item={item} onAdd={add} onSkip={skip} busy={bulk !== null}
                    showProject={mixedProjects || projectLabels} className="px-3 py-2.5"
                    select={selection.active && item.state === 'pending'
                      ? { checked: selection.isSelected(item.id), onToggle: (range) => selection.toggle(item.id, range) }
                      : undefined} />
                ))}
                {doneIn.map(renderRow)}
              </ul>
            </div>
          );
        })}
        {!waitingItems.length && !rows.length && !settled.length && meeting && !meeting.outcome && (
          <p className="text-xs text-zinc-400">No suggestions are waiting.</p>
        )}

        {settled.length > 0 && (
          <div className="min-w-0">
            <button type="button" onClick={() => setSettledOpen((value) => !value)} aria-expanded={settledOpen}
              className="inline-flex items-center gap-1 rounded text-[11px] font-medium text-zinc-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${settledOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
              {settledLabel}
              <span className="tabular-nums text-zinc-500">{settled.length}</span>
            </button>
            {settledOpen && <ul className={`mt-1.5 ${listClass}`} aria-label={settledLabel}>{settled.map(renderRow)}</ul>}
          </div>
        )}

        {/* Its question: the open decision, answered right here, or what was answered. */}
        {decision
          ? <div className="border-t border-white/[0.06] pt-3">{decision}</div>
          : hasQuestion && triage && <QuestionRecord triage={triage} answer={answer} handled={handled} viewerId={teamMemberId} />}

        {/* The reply draft: asked for, being written, ready to copy, or used. */}
        {draft && <div className="border-t border-white/[0.06] pt-3">{draft.node}</div>}

        {selection.active && (
          <SelectionBar count={selection.chosen.length} total={waitingIds.length} onSelectAll={selection.toggleAll} onExit={selection.exit}
            offline={!online} label="Selected suggestions">
            <Button size="sm" variant="ghost" disabled={!selection.chosen.length || bulk !== null} onClick={() => actOnChosen('skip')}
              icon={<X size={13} aria-hidden="true" />}>
              {selection.chosen.length ? `Skip ${selection.chosen.length}` : 'Skip'}
            </Button>
            <Button size="sm" disabled={!selection.chosen.length || bulk !== null} onClick={() => actOnChosen('add')}
              icon={<Plus size={13} aria-hidden="true" />}>
              {selection.chosen.length ? `Add ${selection.chosen.length}` : 'Add'}
            </Button>
          </SelectionBar>
        )}
      </div>
      )}

      {hasFooter && (
        <div className={`mt-3 flex flex-wrap items-center gap-2 border-t border-white/[0.06] py-2.5 ${CARD_INSET}`}>
          {replyPill}
          {owed.length > 0 && <RepliesOwedPill points={owed} who={who} avatar={avatar} at={at ?? new Date().toISOString()} />}
          {hasActions && (
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
              {!undoInHeader && undoAllButton}
              {meeting?.onNothingToDo && (
                <Tooltip content={addable.length ? 'Skips every suggestion and marks the meeting handled. Undo puts them back.' : 'Marks the meeting handled, with no new work from it.'}>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={meeting.onNothingToDo}
                    icon={bulk === 'nothing' ? spinner13 : <CircleSlash size={13} aria-hidden="true" />}>
                    Nothing to do
                  </Button>
                </Tooltip>
              )}
              {selectable && (
                <Tooltip content="Pick some to add or skip together">
                  <Button size="sm" variant="ghost" disabled={bulk !== null} onClick={selection.start}
                    icon={<ListChecks size={13} aria-hidden="true" />}>
                    Select
                  </Button>
                </Tooltip>
              )}
              {addAll && addable.length > 0 && (
                <Button size="sm" disabled={bulk !== null} onClick={() => void addAll(cardKey, addable)}
                  icon={<Plus size={13} aria-hidden="true" />}>
                  {addable.length === 1 ? 'Add it' : `Add all ${addable.length}`}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

const spinner = <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />;

/** What an item of a replaced reply came to, in a few words. */
const REPLACED_STATE: Partial<Record<InboxPlanItem['state'], string>> = {
  pending: 'Was suggested', accepting: 'Was suggested', expired: 'Was suggested',
  done: 'Applied', accepted: 'You added it', failed: 'Did not go through',
  dismissed: 'Skipped', undone: 'Undone',
};

/**
 * The reply a newer one replaced, in the same card, read only: what the
 * agent said and what it suggested or did then, marked Replaced, with
 * Latest to go back. Work it applied then is still in place; its Undo lives
 * with the work (the task, the reminder) and with Undo all on the latest reply.
 */
function ReplacedReply({ plan, who, avatar, meeting, onLatest }: {
  plan: InboxPlan;
  who: string;
  avatar?: string;
  meeting: boolean;
  onLatest: () => void;
}) {
  const shown = plan.items.filter((item) => item.type !== 'reply_owed' && !!REPLACED_STATE[item.state]);
  return (
    <section data-agent-card aria-label={`${who}: the reply a newer one replaced`} className={cardChrome(meeting)}>
      <AgentCardHeader
        who={who}
        avatar={avatar}
        at={plan.created_at}
        status="A newer reply replaced this one. Read only."
        marks={<Pill tone="neutral">Replaced</Pill>}
        aside={(
          <Tooltip content="Back to the newest reply">
            <Button size="sm" variant="ghost" className="!-my-1 !px-2 !py-1" onClick={onLatest}>
              Latest
            </Button>
          </Tooltip>
        )}
      />
      <div className={`${CARD_INSET} mt-2.5 space-y-3 pb-3`}>
        {plan.summary && <CardSummary text={plan.summary} />}
        {shown.length > 0 ? (
          <ul className="divide-y divide-white/[0.05] overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.02]" aria-label="What it suggested or did then">
            {shown.map((item) => (
              <CardRowShell
                key={item.id}
                icon={GROUP_ICON[itemGroup(item)](13, 'text-zinc-500')}
                title={rowTitle(item)}
                meta={[REPLACED_STATE[item.state], item.project_name].filter(Boolean).join(' · ')}
              />
            ))}
          </ul>
        ) : (
          <p className="text-xs text-zinc-400">It suggested nothing to add.</p>
        )}
      </div>
    </section>
  );
}

/**
 * One row of the card's lists: what it is (linked where it opens), one quiet
 * line of detail, a status tag, and its action. Taken-back rows are struck.
 */
function CardRowShell({ icon, struck = false, title, meta, tag, action }: {
  icon: ReactNode;
  struck?: boolean;
  title: ReactNode;
  meta?: ReactNode;
  tag?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <li className="flex min-h-10 min-w-0 items-center gap-2.5 px-3 py-2">
      <span className="flex w-4 flex-shrink-0 justify-center" aria-hidden="true">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className={`line-clamp-2 break-words text-sm font-medium leading-snug [overflow-wrap:anywhere] ${struck ? 'text-zinc-400 line-through' : 'text-zinc-100'}`}>{title}</div>
        {meta && <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">{meta}</p>}
      </div>
      {tag}
      {action}
    </li>
  );
}

/** A task's title, opening the task where it lives. */
function TaskLink({ href, children }: { href: string | null; children: ReactNode }) {
  if (!href) return <>{children}</>;
  return (
    <Link href={href} className="rounded underline decoration-white/20 underline-offset-2 hover:text-brand-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {children}
    </Link>
  );
}

function DoneTag() {
  return <Pill tone="good">Done</Pill>;
}

/** A row's own action: a quiet button, its spinner while it runs. */
function RowButton({ label, icon, aria, running, disabled, onClick, tooltip }: {
  label: string;
  icon: ReactNode;
  aria: string;
  running: boolean;
  disabled: boolean;
  onClick: () => void;
  tooltip?: string;
}) {
  const button = (
    <Button size="sm" variant="ghost" className="!rounded-md !p-3 flex-shrink-0 sm:!px-2 sm:!py-1" disabled={disabled} onClick={onClick} aria-label={aria}
      icon={running ? spinner : icon}>
      {/* Phones: the icon alone, so the title keeps the room; the label stays for screen readers. */}
      <span className="hidden sm:inline">{label}</span>
    </Button>
  );
  return tooltip ? <Tooltip content={tooltip}>{button}</Tooltip> : button;
}

/**
 * A task an older triage linked: created by the agent (Not a task sends it to
 * Trash) or existing work it tied the email to (Unlink takes the email off).
 * Taken back, it stays struck with Restore.
 */
function TaskReceipt({ task, messageId }: { task: InboxMessage['linked_tasks'][number]; messageId: string }) {
  const { trashed, notATask, undo, unlinked, unlink, relink, pending } = useContext(TaskUndoContext);
  const projectLabels = useContext(ProjectLabelsContext);
  const moveTask = useContext(MoveTaskContext);
  const title = task.title ?? 'A task in another project';
  const key = linkKey(messageId, task);
  const running = pending === task.task_id || pending === key;
  const href = task.project_id && task.title !== null ? taskPath(task.task_id) : null;
  const project = projectLabels && task.project_name ? task.project_name : null;
  if (trashed[task.task_id] || unlinked[key]) {
    const binned = !!trashed[task.task_id];
    return (
      <CardRowShell
        icon={binned ? <Trash2 size={13} className="text-zinc-500" /> : <Unlink size={13} className="text-zinc-500" />}
        struck
        title={title}
        meta={binned ? 'Moved to Trash' : 'Unlinked from this email'}
        action={<RowButton label="Restore" icon={<RotateCcw size={13} aria-hidden="true" />} aria={`Restore: ${title}`} running={running}
          disabled={pending !== null} onClick={() => void (binned ? undo(task.task_id) : relink(key))} />}
      />
    );
  }
  const created = task.relation === 'created';
  const done = task.status === 'done';
  const dismissable = !!notATask && created && task.by === 'agent' && task.title !== null && !done;
  // A link the agent made to existing work comes off; the task itself stays.
  const unlinkable = !!unlink && !created && task.by === 'agent' && task.title !== null;
  // A task the agent made can go to the right project from here.
  const movable = !!moveTask && created && task.by === 'agent' && task.title !== null && !!task.project_id;
  const meta = [created ? null : task.relation === 'updated' ? 'Updated from this email' : 'Linked to this email', project].filter(Boolean).join(' · ');
  const moveButton = movable ? (
    <RowButton label="Move" icon={<FolderInput size={13} aria-hidden="true" />} aria={`Move "${title}" to another project`} running={false}
      disabled={pending !== null} onClick={() => moveTask!({ id: task.task_id, title, project_id: task.project_id! })} tooltip="Move it to another project" />
  ) : null;
  return (
    <CardRowShell
      icon={created ? (done ? <SquareCheck size={13} className="text-emerald-300" /> : <Square size={13} className="text-zinc-400" />) : <Link2 size={13} className="text-zinc-400" />}
      title={<TaskLink href={href}>{title}</TaskLink>}
      meta={meta || undefined}
      tag={done ? <DoneTag /> : undefined}
      action={dismissable ? (
        <>
          {moveButton}
          <RowButton label="Not a task" icon={<Trash2 size={13} aria-hidden="true" />} aria={`Not a task: move "${title}" to Trash`} running={running}
            disabled={pending !== null} onClick={() => void notATask(messageId, task)} tooltip="Moves it to Trash. Restore brings it back." />
        </>
      ) : moveButton ? moveButton : unlinkable ? (
        <RowButton label="Unlink" icon={<Unlink size={13} aria-hidden="true" />} aria={`Unlink "${title}"`} running={running}
          disabled={pending !== null} onClick={() => void unlink!(messageId, task)}
          tooltip={task.relation === 'updated' ? 'Takes this email off the task. Changes already made to the task stay.' : 'Takes this email off the task. The task stays.'} />
      ) : undefined}
    />
  );
}

/** A reminder the agent set: Not needed sends it to Trash, Restore brings it back. One already done says so. */
function ReminderReceipt({ reminder, messageId }: { reminder: InboxReminder; messageId: string }) {
  const { trashedReminders, notNeeded, undoReminder, pending } = useContext(TaskUndoContext);
  const running = pending === reminder.id;
  if (trashedReminders[reminder.id]) {
    return (
      <CardRowShell
        icon={<Trash2 size={13} className="text-zinc-500" />}
        struck
        title={reminder.title}
        meta="Moved to Trash"
        action={<RowButton label="Restore" icon={<RotateCcw size={13} aria-hidden="true" />} aria={`Restore: ${reminder.title}`} running={running}
          disabled={pending !== null} onClick={() => void undoReminder(reminder.id)} />}
      />
    );
  }
  const done = reminder.status === 'done';
  const dismiss = notNeeded(reminder);
  return (
    <CardRowShell
      icon={<Bell size={13} className={done ? 'text-zinc-500' : 'text-amber-300'} />}
      title={reminder.title}
      meta={reminder.remind_on ? `On ${shortDate(reminder.remind_on)}` : undefined}
      tag={done ? <DoneTag /> : undefined}
      action={dismiss ? (
        <RowButton label="Not needed" icon={<Trash2 size={13} aria-hidden="true" />} aria={`Not needed: move "${reminder.title}" to Trash`} running={running}
          disabled={pending !== null} onClick={() => void dismiss(messageId)} tooltip="Moves it to Trash. Restore brings it back." />
      ) : undefined}
    />
  );
}

/** One thing a plan did: what, where, approved, and Undo. */
function PlanItemRow({ item }: { item: InboxPlanItem }) {
  const { act, pending } = useContext(PlanActionsContext);
  const saving = usePending(item.id);
  const projectLabels = useContext(ProjectLabelsContext);
  const moveTask = useContext(MoveTaskContext);
  const failed = item.state === 'failed';
  const title = rowTitle(item);
  const kind = planItemKind(item.type);
  const href = !!item.task_id && !!item.project_id && kind.opensTask
    ? taskPath(item.task_id) : null;
  // An older plan's apply_unsure reads as applied, with Undo, like any other.
  const finished = !!item.target_done;
  const meta = [
    failed ? `Did not go through: ${item.error ?? 'unknown error'}` : null,
    item.type === 'add_reminder' && item.remind_on ? `On ${shortDate(item.remind_on)}` : null,
    item.type === 'create_task' && item.due_date ? `Due ${shortDate(item.due_date)}` : null,
    item.state === 'accepted' ? 'You approved' : null,
    item.parent_title ? `Subtask of ${item.parent_title}` : null,
    item.suggested_assignee ? `For: ${item.suggested_assignee.name}` : null,
    projectLabels ? item.project_name : null,
  ].filter(Boolean).join(' · ');
  // The same words as an older email's rows: what undoing it does to this kind of thing.
  const words = kind.undoWords ?? { label: 'Undo' };
  const undoAction = {
    label: words.label,
    icon: words.trash ? <Trash2 size={13} aria-hidden="true" /> : item.type === 'link_task' ? <Unlink size={13} aria-hidden="true" /> : <Undo2 size={13} aria-hidden="true" />,
    tip: words.tip,
  };
  return (
    <CardRowShell
      icon={failed ? <AlertTriangle size={13} className="text-red-300" />
        : finished && item.type === 'create_task' ? <SquareCheck size={13} className="text-emerald-300" />
          : GROUP_ICON[itemGroup(item)](13, finished ? 'text-zinc-500' : undefined)}
      title={<TaskLink href={href}>{title}</TaskLink>}
      meta={meta || undefined}
      tag={finished || saving ? <>{finished && <DoneTag />}<PendingMark pending={saving} /></> : undefined}
      action={(() => {
        // A task the agent made can go to the right project from here.
        const move = moveTask && item.type === 'create_task' && (item.state === 'done' || item.state === 'accepted') && !!item.task_id && !!item.project_id ? (
          <RowButton label="Move" icon={<FolderInput size={13} aria-hidden="true" />} aria={`Move "${title}" to another project`} running={false}
            disabled={pending !== null} onClick={() => moveTask({ id: item.task_id!, title, project_id: item.project_id! })} tooltip="Move it to another project" />
        ) : null;
        const undo = act && !finished && (item.state === 'done' || item.state === 'accepted') && kind.undo ? (
          <RowButton label={undoAction.label} icon={undoAction.icon} aria={`${undoAction.label}: ${title}`} running={pending === item.id}
            disabled={pending !== null && (pending === item.id || pending.includes(':'))} onClick={() => void act('undo', item.id)} tooltip={undoAction.tip} />
        ) : null;
        return move || undo ? <>{move}{undo}</> : undefined;
      })()}
    />
  );
}

/** Something taken back (undone), waved off (skipped) or lapsed (expired), struck, with Restore where it can come back. */
function SettledItemRow({ item }: { item: InboxPlanItem }) {
  const { restore, pending } = useContext(PlanActionsContext);
  const saving = usePending(item.id);
  const skipped = item.state === 'dismissed';
  const expired = item.state === 'expired';
  const restorable = !expired && (skipped || planItemKind(item.type).restore);
  const title = rowTitle(item);
  return (
    <CardRowShell
      icon={skipped || expired ? <X size={13} className="text-zinc-500" /> : <Undo2 size={13} className="text-zinc-500" />}
      struck
      title={title}
      meta={expired ? `Expired: nobody added it in ${PROPOSAL_DAYS} days` : skipped ? 'Skipped' : restorable ? 'Undone' : 'Undone. This kind of change cannot be put back from here.'}
      tag={saving ? <PendingMark pending={saving} /> : undefined}
      action={restore && restorable ? (
        <RowButton label="Restore" icon={<RotateCcw size={13} aria-hidden="true" />} aria={`Restore: ${title}`} running={false}
          disabled={!!pending?.includes(':')} onClick={() => void restore(item)} />
      ) : undefined}
    />
  );
}

/** The replies this message says you owe, each marked Done once sent. */
function RepliesOwedPill({ points, who, avatar, at }: { points: InboxReplyPoint[]; who: string; avatar?: string; at: string }) {
  const { act, pending } = useContext(PlanActionsContext);
  return (
    <NotePill
      label={`${points.length} ${points.length === 1 ? 'reply' : 'replies'} owed`}
      icon={<MessageSquareReply size={11} className="text-sky-300" aria-hidden="true" />}
      width={440}
    >
      <NoteCardHeader name={who} avatar={avatar} at={at} />
      <ul className="space-y-2.5">
        {points.map((point) => (
          <li key={point.id} className="flex items-start gap-2 text-xs">
            <MessageSquareReply size={12} className="mt-0.5 flex-shrink-0 text-sky-300" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-sm text-zinc-100">
                <span className="font-semibold">{point.to_agent ? `${who} owes ${point.who}` : point.who}</span>: {point.what}
              </p>
              <p className="mt-0.5 text-[11px] text-zinc-400">
                {REPLY_KIND[point.kind]}{point.by_when ? ` · by ${shortDate(point.by_when)}` : ''}{point.urgent ? ' · urgent' : ''}
              </p>
              {point.note && <p className="mt-1 text-xs text-zinc-300">{point.note}</p>}
            </div>
            {act && (
              <Button size="sm" variant="ghost" className="!rounded-md !px-2 !py-0.5 flex-shrink-0" disabled={pending !== null}
                onClick={() => void act('resolve', point.id)} aria-label={`Mark as replied: ${point.what}`}
                icon={pending === point.id ? spinner : <Check size={12} aria-hidden="true" />}>
                Done
              </Button>
            )}
          </li>
        ))}
      </ul>
    </NotePill>
  );
}

const REPLY_KIND: Record<InboxReplyPoint['kind'], string> = {
  info: 'They want an answer',
  decision: 'Your decision',
  security: 'Access or security',
  schedule: 'Scheduling',
};
