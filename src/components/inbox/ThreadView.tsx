'use client';

import { GroupLabel } from '@/components/ui/GroupLabel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { answerSeq, loadRead, peekReadBase, setReadData, useOptimisticVersion, useRead, withOptimistic } from '@/lib/query-cache';
import { inboxThreadRead, myAssistantRead } from '@/lib/reads';
import { appLocale } from '@/lib/region';
import Link from 'next/link';
import { aiHomeHref } from '@/lib/ai-home';
import {
  ArrowDown, ArrowLeft, Bell, Check, ChevronDown, CircleHelp, ExternalLink, Eye, Filter, Flame, Hash, Inbox, Link2, MoreHorizontal, CornerUpLeft, Loader2, Paperclip, PenLine, RotateCcw, ShieldAlert, ShieldOff, SquareCheck, Video, X,
} from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { SortingNotice } from './SortingNotice';
import { sortIssue, waitingForSort } from '@/lib/communications/inbox-waiting';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { Avatar } from '@/components/ui/Avatar';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { copyText } from '@/lib/task-copy';
import { toast } from '@/components/ui/Toast';
import { actOnPlanItems, announceInboxChange, inboxClient, INBOX_ITEMS_PATCHED_EVENT, INBOX_PLAN_KIND, optimisticPlanItem, patchThreadItems, type InboxItemsPatched, type PlanItemAction, type PlanItemEdits, type PlanItemPatch } from '@/lib/communications/inbox-client';
import { enqueue, outboxEntries, retry, useOutboxEntries } from '@/lib/action-outbox';
import { addAllWords, type AddAllResult } from '@/lib/communications/plan-item-kinds';
import { headlineText } from './PlanSuggestions';
import { INBOX_TABLES, type AgentWorkUndo, type MeetingDismissUndo, type InboxAttachment, type InboxLinkedTask, type InboxMessage, type InboxPlanItem, type InboxReminder, type InboxThreadDetail, type ThreadProject } from '@/lib/communications/inbox-types';
import { FilePreviewModal } from '@/components/ui/FilePreviewModal';
import { replyLink } from '@/lib/communications/email/reply-link';
import { ProjectChips, messageStanding } from './inbox-badges';
import { ThreadProjectDialog } from './ThreadProjectDialog';
import { LinkTaskDialog } from './LinkTaskDialog';
import { SenderRuleDialog } from './SenderRuleDialog';
import { DRAFT_STATUS, DraftRequestDialog, ReplyDraftCard } from './ReplyDraft';
import { asksDecision } from '@/lib/communications/inbox-decisions';
import { NotePill } from './agent-card';
import { MeetingDetails } from './MeetingParts';
import { DecisionCard } from './DecisionCard';
import { ThreadAttachmentsDialog, threadAttachments } from './ThreadAttachmentsDialog';
import { useInboxUpdates } from './use-inbox-updates';
import { changeThread, startThreadChange } from '@/lib/communications/inbox-actions';
import { reopenChange, type ThreadChange } from '@/lib/communications/inbox-optimistic';
import { MoveTaskDialog, TaskMoveDialog, canMoveTask, type LostAccessChoice, type MovableTask, type MoveRunner } from '@/components/tasks/MoveTaskDialog';
import { taskPath } from '@/lib/task-path';
import { type TaskUndo, TaskUndoContext, linkKey, ProjectLabelsContext, MoveTaskContext, type PlanAction, type PlanActions, PlanActionsContext, shortDate, headerState, heldSend, type HeldSend } from './thread-parts';
import { MessageCard, attachmentViewUrl, previewType } from './MessageCard';
import { AgentCard, type CardDraft } from './ThreadAgentCard';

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

function dayLabel(value: string): string {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return new Intl.DateTimeFormat(appLocale(), { weekday: 'short', month: 'short', day: 'numeric', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' }).format(date);
}

/**
 * How long an action the server cannot take back waits for its Undo before
 * it is sent (Ask the agent to plan it again): the toast's own life.
 */
const UNDO_WINDOW_MS = 8000;

/** What a header action is doing, for its spinner's words. */
type Busy = 'handled' | 'send_back' | 'move' | 'filter';
const BUSY_LABEL: Record<Busy, (agent: string) => string> = {
  handled: () => 'Marking handled',
  send_back: (agent) => `Asking ${agent} to plan it again`,
  move: () => 'Moving to the Inbox',
  filter: () => 'Saving the rule',
};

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

/** The box that scrolls the thread: its message list on desktop; on phones the whole pane, header included. */
function threadScroller(list: HTMLElement | null): HTMLElement | null {
  if (!list) return null;
  return getComputedStyle(list).overflowY === 'auto' ? list : list.parentElement;
}

/**
 * The selected thread: oldest message first, each with what the agent made of
 * it. Never sends email. Viewing is read only: the actions (project, mark
 * handled, send back) show only to members who can triage.
 */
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
  const [busy, setBusy] = useState<Busy | null>(null);
  /** The email whose sender check is saving. */
  const [checking, setChecking] = useState<string | null>(null);
  const [projectDialog, setProjectDialog] = useState(false);
  // A task moved from its receipt, and the agent's tasks offered to follow the thread to a project.
  const [movingTask, setMovingTask] = useState<MovableTask | null>(null);
  const [followTo, setFollowTo] = useState<{ projectId: string; tasks: MovableTask[] } | null>(null);
  // Emails sent back from here, until the agent plans them again (that answer says so).
  const sentBack = useRef(new Set<string>());
  // Ask to plan again, while it waits out its Undo: it still goes when the thread closes.
  const askHeld = useRef<HeldSend | null>(null);
  useEffect(() => {
    const held = askHeld;
    return () => held.current?.flush();
  }, [threadId]);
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
    // Against the viewport, clipped by whichever box scrolls: the thread on desktop, the whole pane (header too) on phones.
    const observer = new IntersectionObserver(([entry]) => setDecisionInView(entry.isIntersecting), { threshold: 0.1 });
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
  const planNow = useCallback((items: InboxPlanItem[], action: PlanItemAction, edits: Record<string, PlanItemEdits> = {}, options: { silent?: boolean } = {}) => {
    const base = shownRef.current;
    const handle = base && base.id === threadId
      ? startThreadChange(isDemoMode, base, { kind: 'plan_items', patches: items.map((item) => optimisticPlanItem(item, action, edits[item.id])) })
      : null;
    const sent = actOnPlanItems(threadId, items, action, edits, options);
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
          toast('success', 'Added');
        } else if (action === 'dismiss') {
          await client.dismissPlanItem(id);
          toast('success', 'Skipped');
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
  const addSuggestion = useCallback(async (item: InboxPlanItem, edits: PlanItemEdits = {}): Promise<boolean> => {
    planNow([item], 'accept', Object.keys(edits).length ? { [item.id]: edits } : {});
    return true;
  }, [planNow]);
  const skipSuggestion = useCallback(async (item: InboxPlanItem) => {
    planNow([item], 'dismiss');
    skipped([item]);
  }, [planNow, skipped]);
  // An undo or a skip taken back: the work returns, or the suggestion waits again.
  const restoreItem = useCallback(async (item: InboxPlanItem) => {
    planNow([item], 'restore');
  }, [planNow]);
  // Add all (or the ones selected), the same for an email and a meeting: one request; each then has its own Undo.
  // One toast says how it went, naming what could not be added and why; each of those also shows its reason with Retry.
  const addAllIn = useCallback(async (_cardKey: string, items: InboxPlanItem[], edits: Record<string, PlanItemEdits> = {}) => {
    const many = items.length > 1;
    const sent = planNow(items, 'accept', edits, { silent: many });
    if (!sent || !many) return;
    const outcome = await sent.result;
    if (outcome.status === 'failed') {
      toast('error', `Could not add them: ${outcome.message}`, { action: { label: 'Retry', onClick: () => { void retry(sent.key); } } });
      return;
    }
    if (outcome.status !== 'done') return;
    const results = (outcome.data as { results?: AddAllResult[] } | null)?.results;
    const words = addAllWords(items.map((item) => ({ id: item.id, name: headlineText(item) })), results);
    const failed = new Set(words.failed);
    toast(words.tone, words.text, failed.size ? {
      action: {
        label: 'Retry',
        onClick: () => {
          for (const entry of outboxEntries()) {
            if (entry.state === 'failed' && entry.scope === threadId && entry.targets.some((id) => failed.has(id))) void retry(entry.key);
          }
        },
      },
    } : {});
  }, [planNow, threadId]);
  // The demo has no outbox: one at a time, then the same one toast.
  const addAllDemo = useCallback(async (_cardKey: string, items: InboxPlanItem[]) => {
    if (items.length === 1) return act('accept', items[0].id);
    const results: AddAllResult[] = [];
    for (const item of items) {
      try {
        await client.acceptPlanItem(item.id);
        results.push({ id: item.id, ok: true });
      } catch (err) {
        results.push({ id: item.id, ok: false, error: err instanceof Error ? err.message : undefined });
      }
    }
    const words = addAllWords(items.map((item) => ({ id: item.id, name: headlineText(item) })), results);
    toast(words.tone, words.text);
    announceInboxChange({ threadId });
    await load(true);
  }, [client, threadId, load, act]);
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
      toast(count ? 'success' : 'info', count ? `Undid ${count}. Restore all puts ${count === 1 ? 'it' : 'them'} back.` : 'Nothing here could be undone');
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
    } : canTriage ? { act, addAll: addAllDemo } : {}),
  }), [planPending, bulk, undoneIn, threadId, canTriage, isDemoMode, act, addSuggestion, skipSuggestion, restoreItem, addAllIn, addAllDemo, skipAll, undoAll, restoreAll]);

  // While the agent writes a requested draft, look again every few seconds,
  // for ten minutes at most; the request closes itself after half an hour.
  const ownAssistant = useRead(detail?.inbox.owner?.id === teamMemberId && isModuleEnabled(access, 'agents') ? myAssistantRead(isDemoMode) : null).data;
  const drafting = detail?.reply_draft?.status === 'requested';
  const draftAskedAt = drafting && !detail?.draft_replies_off ? detail?.reply_draft?.created_at ?? null : null;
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
    // One email opens at the top, header and all; a longer thread lands on its newest.
    const newest = detail.messages.length > 1 ? detail.messages[detail.messages.length - 1]?.id : null;
    const target = focusMessageId ?? (detail.channel === 'meeting' ? null : newest);
    requestAnimationFrame(() => {
      const box = threadScroller(scrollRef.current);
      if (!box) return;
      const node = target ? document.getElementById(`email-${target}`) : null;
      box.scrollTop = node ? Math.max(0, box.scrollTop + node.getBoundingClientRect().top - box.getBoundingClientRect().top - 12) : 0;
    });
  }, [detail, focusMessageId]);

  const agentName = detail?.inbox.handler?.name ?? 'the agent';
  // Done with the thread: the toast says which reply reminders it closed with it.
  // It reads as handled everywhere at once; the write runs behind it.
  // Undo sends back the receipt Mark handled answered (an older server sends none: no Undo then).
  // A thread opened already handled has no receipt: Reopen, in Mark handled's place, makes it need you again instead.
  const markHandled = async () => {
    const done = await changeNow(handledChange(), () => client.markHandled(threadId), 'Could not mark it handled');
    if (!done.ok) return;
    onHandled?.();
    const closed = done.value.closed_reminders ?? [];
    const short = (title: string) => (title.length > 60 ? `${title.slice(0, 57)}...` : title);
    const receipt = done.value.undo;
    // Reads as not handled at once (here, in the list and on the badge), as Mark handled did; the undo runs behind it.
    const undo = receipt ? () => void changeNow({ kind: 'handled_undo', messages: receipt.messages }, () => client.undoHandled(threadId, receipt), 'Could not undo it')
      .then((undone) => { if (undone.ok) toast('success', 'Undone'); }) : null;
    toast('success', closed.length === 1 ? `Marked handled, and "${short(closed[0])}" is done`
      : closed.length > 1 ? `Marked handled, and ${closed.length} reply reminders are done` : 'Marked handled',
    undo ? { action: { label: 'Undo', onClick: undo } } : {});
  };
  /** Reopen a handled thread: its newest handled email needs you again, at once here, in the list and on the badge. */
  const reopen = async () => {
    const change = reopenChange(shownRef.current?.messages ?? []);
    if (!change) return;
    if ((await changeNow(change, () => client.reopenThread(threadId), 'Could not reopen it')).ok) toast('success', 'Reopened. It needs you again.');
  };
  /**
   * Ask the agent to plan it again: the thread shows it at once, and the
   * request waits out the toast's Undo before it is sent, since the agent may
   * start on it the moment it lands. Undo takes it off as if never asked.
   */
  const askAgain = (messageId: string | null) => {
    const base = shownRef.current;
    // One ask at a time: a second tap while the first waits out its Undo does nothing.
    if (!base || base.id !== threadId || askHeld.current?.waiting) return;
    const handle = startThreadChange(isDemoMode, base, { kind: 'send_back', messageId });
    // It goes when the Undo window ends, or at once if the thread closes or the page goes away first.
    const held = heldSend((leaving) => {
      void client.sendBack(threadId, messageId, { keepalive: leaving }).then(({ message_id: sent }) => {
        sentBack.current.add(sent);
        handle.commit();
        announceInboxChange();
      }, (err: unknown) => {
        handle.rollback();
        toast('error', err instanceof Error && err.message ? err.message : `Could not ask ${agentName} to plan it again`);
      });
    }, UNDO_WINDOW_MS);
    askHeld.current = held;
    toast('success', `Asked ${agentName} to plan it again`, {
      duration: UNDO_WINDOW_MS,
      action: { label: 'Undo', onClick: () => { if (held.cancel()) handle.rollback(); } },
    });
  };
  /** Always filter this sender: a rule from now on, with Undo (the rule switched off). */
  const alwaysFilter = async (address: string) => {
    setBusy('filter');
    try {
      const { rule } = await client.createSenderRule({
        match_kind: 'address', match_value: address, topic: null, action: 'ignore', reason: 'Filtered from the thread.',
        ...(canRuleEveryInbox ? {} : { scope: 'inbox' as const, inbox_id: detail?.inbox.id ?? null }),
      });
      toast('success', `Mail from ${address} goes straight to Filtered from now on`, {
        action: {
          label: 'Undo',
          onClick: () => void client.updateSenderRule(rule.id, { enabled: false })
            .then(() => toast('success', `Mail from ${address} is read again`))
            .catch((err: unknown) => toast('error', err instanceof Error ? err.message : 'Could not switch the rule off')),
        },
      });
      announceInboxChange({ threadId });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not save the rule');
    } finally {
      setBusy(null);
    }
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
  const after = async (action: () => Promise<unknown>, success: string, kind: Busy, change?: ThreadChange) => {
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
      <EmptyState variant="error" title="Could not open this thread" description={error} onRetry={() => void load()} className="h-full" />
      </>
    );
  }
  if (!detail) {
    return (
      <>
      {backBar}
      <Skeleton label="Loading thread" className="space-y-4 p-5">
        <Bone className="h-5 w-2/3" />
        {[0, 1].map((i) => (
          <div key={i} className="space-y-2 rounded-xl border border-white/[0.06] p-4">
            <Bone className="h-3.5 w-40" />
            <Bone className="h-3 w-full" />
            <Bone className="h-3 w-5/6" />
          </div>
        ))}
      </Skeleton>
      </>
    );
  }

  const latest = detail.messages[detail.messages.length - 1];
  const canHandle = detail.state === 'needs_you' || detail.state === 'new' || detail.state === 'needs_reply';
  const agentsEnabled = isModuleEnabled(access, 'agents');
  const sorting = agentsEnabled ? detail.inbox.sorting_state : undefined;
  const canSendBack = agentsEnabled && !!latest && latest.status !== 'new' && !sortIssue(sorting);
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
  const canDraft = agentsEnabled && canTriage && !!drafter && !isDemoMode
    && (detail.inbox.owner?.id !== teamMemberId || (!!ownAssistant &&
      (drafter.id !== ownAssistant.assistant?.id || !!ownAssistant.capabilities?.actions.includes('inbox.drafts'))));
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
  // What the More menu offers on the newest email: a filtered one goes back to the Inbox or its sender is filtered for good.
  const newestFiltered = !isMeeting && latest?.status === 'ignored';
  const newestPitch = newestFiltered && latest.triage?.category === 'outreach';
  const filterAddress = (latest?.original_sender ?? latest?.from)?.address ?? null;
  const canReportNewest = canTriage && !isDemoMode && !isMeeting && !!latest && !latest.trust.check && messageStanding(latest.trust) !== 'suspicious';
  const menu: RowAction[] = [
    ...(canDraft && !drafting ? [{ label: isMeeting ? 'Draft a follow-up email' : 'Draft a reply', icon: <PenLine size={14} aria-hidden="true" />, onClick: () => setDraftDialog(true) }] : []),
    ...(canTriage && !isDemoMode ? [{ label: 'Link a task', icon: <Link2 size={14} aria-hidden="true" />, onClick: () => setLinkDialog(true) }] : []),
    ...(canSendBack ? [{ label: `Ask ${agentName} to plan again`, icon: <CornerUpLeft size={14} aria-hidden="true" />, onClick: () => askAgain(null) }] : []),
    ...(newestPitch && canTriage ? [{ label: 'Move to Inbox', icon: <Inbox size={14} aria-hidden="true" />, onClick: () => void after(() => client.moveToInbox(detail.id, latest.id), 'Moved to the Inbox.', 'move', { kind: 'send_back', messageId: latest.id }) }] : []),
    ...(newestFiltered && canManageRules && filterAddress && !latest.sorting?.rule_id ? [{ label: 'Always filter this sender', icon: <Filter size={14} aria-hidden="true" />, onClick: () => void alwaysFilter(filterAddress) }] : []),
    ...(canManageRules && !isMeeting ? [{ label: 'Filter mail like this', icon: <Filter size={14} aria-hidden="true" />, onClick: () => setRuleFor(latest) }] : []),
    ...(canReportNewest ? [{ label: 'Report sender as fake', icon: <ShieldAlert size={14} aria-hidden="true" />, onClick: () => void senderCheck(latest.id, 'fake') }] : []),
    ...(fileCount > 0 ? [{ label: `Attachments (${fileCount})`, icon: <Paperclip size={14} aria-hidden="true" />, onClick: () => setAttachmentsOpen(true) }] : []),
    // The newest message's id: the API and pm-tasks read the whole conversation from any of its messages.
    { label: isMeeting ? 'Copy meeting ID' : 'Copy thread ID', icon: <Hash size={14} aria-hidden="true" />, onClick: () => void copyText(latest.id, isMeeting ? 'Meeting ID' : 'Thread ID'), divider: true },
  ];
  const stateNow = headerState(detail.state, detail.urgent);
  const StateIcon = stateNow?.label === 'Urgent' ? Flame : stateNow?.tone === 'waiting' ? CircleHelp : stateNow ? Check : null;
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
    // Phones: the whole pane scrolls, header and all. Desktop: the header stays and the messages scroll under it.
    <div className="flex h-full min-h-0 flex-col max-lg:overflow-y-auto">
      {/* Header: the title row (subject, state, projects, what it is tied to, actions) and one more row at most. */}
      <div className="border-b border-white/[0.06] px-3 py-2.5 sm:px-5 lg:py-3.5">
        {/* Phones: back and the actions on the first row, then the title at full width. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:flex-nowrap">
          {backButton}
          <div className="order-3 flex min-w-0 basis-full flex-wrap items-center gap-x-3 gap-y-1.5 lg:order-1 lg:flex-1 lg:basis-0">
            <h2 className="min-w-0 break-words text-base font-semibold leading-snug tracking-tight text-white [overflow-wrap:anywhere] sm:text-lg">
              {isMeeting && (
                <>
                  <Video size={17} className="mr-1.5 inline-block -translate-y-px align-middle text-zinc-400" aria-hidden="true" />
                  <span className="sr-only">Meeting: </span>
                </>
              )}
              {detail.subject || (isMeeting ? 'Untitled meeting' : '(no subject)')}
            </h2>
            {/* The state, said once, then what the thread is: its projects and what it is tied to. One row that wraps as one. */}
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
              {stateNow && StateIcon && (
                <Pill tone={stateNow.tone} icon={<StateIcon />}>
                  {stateNow.label}
                  <span className="sr-only">: {stateNow.hint}</span>
                </Pill>
              )}
              <ProjectChips
                projects={detail.projects}
                candidates={detail.candidates}
                agentName={agentName}
                colorOf={projectColor}
                onAdd={canTriage ? () => setProjectDialog(true) : undefined}
                onConfirm={canTriage ? (project) => void confirmProject(project) : undefined}
                onRemove={canTriage ? (project) => void removeProject(project) : undefined}
              />
              <ThreadLinks
                detail={detail}
                canEdit={canTriage && !isDemoMode}
                onUnlink={async (task) => {
                  // Gone from the thread and its row's task count at once.
                  if ((await changeNow({ kind: 'unlink_task', taskId: task.task_id }, () => client.unlinkTask(detail.id, task.task_id), 'Could not unlink the task')).ok) {
                    toast('success', `Unlinked "${task.title ?? 'the task'}"`);
                  }
                }}
              />
              {meeting?.doc_url && (
                <a
                  href={meeting.doc_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-brand-300 transition-colors hover:bg-white/[0.06] hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                >
                  Open in Google Docs
                  <ExternalLink size={11} aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              )}
            </span>
          </div>
          {canTriage ? (
            <div className="order-2 ml-auto flex flex-shrink-0 items-center gap-1.5">
              {busy && busy !== 'handled' && (
                <Loader2 size={14} className="mx-1 animate-spin text-zinc-400 motion-reduce:animate-none" role="status" aria-label={BUSY_LABEL[busy](agentName)} />
              )}
              {/* The thread's completion action, only offered when there is something to clear; its label stays on phones.
                  Its Undo is on the toast, with the receipt Mark handled answered. A handled thread offers Reopen in its place. */}
              {canTriage && canHandle && (
                <Button
                  size="sm"
                  variant="ghost"
                  className={`${TOOLBAR_BUTTON} !px-2.5 !py-0 !text-zinc-100`}
                  icon={busy === 'handled' ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
                  disabled={busy !== null}
                  onClick={() => void markHandled()}
                >
                  Mark handled
                </Button>
              )}
              {canTriage && detail.state === 'handled' && (
                <Tooltip content="Makes it need you again. Reminders stay as they are.">
                  <Button
                    size="sm"
                    variant="ghost"
                    className={`${TOOLBAR_BUTTON} !px-2.5 !py-0 !text-zinc-100`}
                    icon={<RotateCcw size={14} aria-hidden="true" />}
                    disabled={busy !== null}
                    onClick={() => void reopen()}
                  >
                    Reopen
                  </Button>
                </Tooltip>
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
            <span className="order-2 ml-auto flex-shrink-0"><Pill icon={<Eye />}>View only</Pill></span>
          )}
        </div>

        {/* The second row: a meeting's details folded to one line, or where a longer email thread stands. One email says that once, in the agent's card. */}
        {meeting ? <MeetingDetails meeting={meeting} /> : detail.messages.length > 1 && detail.summary ? (
          <ThreadSummary summary={detail.summary} agentName={agentName} avatar={agentAvatar} />
        ) : null}
      </div>

      {sortIssue(sorting) && (canHandle || drafting) && (
        <div className="border-b border-white/[0.08] px-4 py-2.5">
          <SortingNotice state={sorting} id={detail.inbox.id} personal={!!detail.inbox.owner} own={detail.inbox.owner?.id === teamMemberId} />
        </div>
      )}
      {agentsEnabled && canTriage && ownAssistant?.capabilities?.configurable.includes('draft_replies') && detail.draft_replies_off && (drafting || detail.state === 'needs_reply') && (
        <p className="border-b border-white/[0.08] px-4 py-2.5 text-xs leading-relaxed text-zinc-300">
          {drafting ? 'This draft is waiting because Draft replies is off.' : 'Draft replies is off. You can still reply in your mail app.'}{' '}
          <Link className="font-medium text-brand-300 underline underline-offset-2" href={aiHomeHref('assistant', {}, 'draft-replies')}>Review Draft replies</Link>
        </p>
      )}
      {/* Messages */}
      <div ref={scrollRef} data-thread-scroll className="relative px-2 py-3 sm:px-5 sm:py-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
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
                  <div className="my-3 flex items-center gap-3">
                    <div className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
                    <GroupLabel as="span" className="">{day}</GroupLabel>
                    <div className="h-px flex-1 bg-white/[0.06]" aria-hidden="true" />
                  </div>
                )}
                <MessageCard
                  message={message}
                  sortingState={sorting}
                  agentName={agentName}
                  focused={message.id === focusMessageId}
                  viewUrl={isDemoMode ? null : attachmentViewUrl}
                  onPreview={isDemoMode ? undefined : setPreview}
                  onRule={canManageRules && message.channel !== 'meeting' ? () => setRuleFor(message) : undefined}
                  onSenderCheck={canTriage && !isDemoMode ? (verdict) => void senderCheck(message.id, verdict) : undefined}
                  checking={checking === message.id}
                  decision={!isMeeting && asking?.id === message.id ? decisionCard : undefined}
                  inMeetingCard={isMeeting}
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
              detail.messages.some(m => m.status === 'new') ? waitingForSort(sorting) : null,
              cardDraft?.writing ? 'Follow-up requested' : null,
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
                Answer {agentName}
                <ArrowDown size={11} aria-hidden="true" />
              </span>
            </button>
          </div>
        )}
        <p className="mt-5 flex items-center justify-center gap-1.5 text-center text-[11px] text-zinc-400">
          <ShieldOff size={11} aria-hidden="true" />
          {isMeeting ? `View only. ${agentName} never sends email.` : `View only. Reply from your own mail; ${agentName} never sends email.`}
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
            isOpen={draftDialog && canDraft}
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

/**
 * What the thread is tied to, in the title row and only when there is
 * something: every task its emails link to (once each, however many emails
 * link it) and the reminders that came from it. People untie a task here;
 * Link a task is in the More menu.
 */
function ThreadLinks({ detail, canEdit, onUnlink }: {
  detail: InboxThreadDetail;
  canEdit: boolean;
  onUnlink: (task: InboxLinkedTask) => Promise<void>;
}) {
  const tasks = [...new Map(detail.messages.flatMap((message) => message.linked_tasks).map((task) => [task.task_id, task])).values()];
  const reminders: InboxReminder[] = detail.messages.flatMap((message) => message.reminders).filter((reminder) => reminder.status === 'open');
  if (tasks.length === 0 && reminders.length === 0) return null;
  return (
    <>
      {tasks.length > 0 && (
        <NotePill label={`${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}`} icon={<SquareCheck size={11} className="text-emerald-300" aria-hidden="true" />} width={420}>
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
        </NotePill>
      )}
      {reminders.length > 0 && (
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
      )}
    </>
  );
}

/**
 * Where a longer thread stands, by the agent, under the title: two lines at
 * most, the rest behind Show more.
 */
function ThreadSummary({ summary, agentName, avatar }: { summary: string; agentName: string; avatar?: string }) {
  const [open, setOpen] = useState(false);
  const [clamped, setClamped] = useState(false);
  const textRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = textRef.current;
    if (!node || open) return;
    const measure = () => setClamped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [summary, open]);
  return (
    <div className="mt-2 flex items-start gap-2 text-sm leading-snug text-zinc-300">
      <Avatar name={agentName} src={avatar} size="xs" className="mt-px flex-shrink-0" />
      <div className="min-w-0 flex-1">
        <span ref={textRef} className={`break-words [overflow-wrap:anywhere] ${open ? 'block' : 'line-clamp-2'}`}>
          <span className="sr-only">Where it stands, by {agentName}: </span>{summary}
        </span>
        {(clamped || open) && (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="mt-0.5 inline-flex items-center gap-0.5 rounded text-xs font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {open ? 'Show less' : 'Show more'}
            <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

/** Which project a linked task sits in, beside it, for a thread filed on several. */
function TaskProjectLabel({ task }: { task: InboxLinkedTask }) {
  if (!task.project_name) return null;
  return (
    <Tooltip content={task.project_name} className="max-w-[8rem] flex-shrink-0">
      <span className="block truncate text-[11px] text-zinc-400">{task.project_name}</span>
    </Tooltip>
  );
}
