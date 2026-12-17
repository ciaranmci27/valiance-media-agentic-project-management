'use client';

import { Pill } from '@/components/ui/Pill';
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  AlertTriangle, AlignLeft, Bell, Bot, Check, CheckCircle2, ChevronDown, Copy, Flame, HelpCircle, History, CircleSlash, FolderInput, Link2, ListChecks, Loader2, MessageSquareReply, MoreHorizontal, Plus, RotateCcw, Square, SquareCheck, Trash2, Undo2, Unlink, X,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { toast } from '@/components/ui/Toast';
import { useOutboxOnline, usePending } from '@/lib/action-outbox';
import { PendingMark } from '@/components/ui/PendingMark';
import { SelectionBar, useSelectMode } from '@/components/ui/SelectionBar';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { UndoLine } from '@/components/ui/UndoLine';
import { INBOX_TAB_LABELS } from '@/lib/communications/inbox-types';
import type { InboxAnswer, InboxLinkedTask, InboxMessage, InboxPlan, InboxPlanItem, InboxReminder, InboxReplyPoint, InboxTriage, TriageOutcome } from '@/lib/communications/inbox-types';
import { formatFullTime } from './inbox-badges';
import { asksDecision, decisionsOf } from '@/lib/communications/inbox-decisions';
import { AgentCardHeader, CARD_INSET, CardSummary, NoteCardHeader, NotePill, cardChrome, quietCardChrome, useAgentFace } from './agent-card';
import type { SuggestionsOutcome } from './MeetingParts';
import {
  ChangeSuggestionDialog, GROUP_ICON, NotDoneList, SuggestionGroup, SuggestionRow, dayWords, headlineText, suggestionMeta,
  type ChangeEdits, type SuggestionHandlers,
} from './PlanSuggestions';
import { PLAN_GROUPS, PLAN_GROUP_WORDS, PROPOSAL_DAYS, addAllChoice, planItemKind, ungroupEdits, type PlanGroup } from '@/lib/communications/plan-item-kinds';
import { taskPath } from '@/lib/task-path';
import { TaskUndoContext, linkKey, MoveTaskContext, PlanActionsContext, shortDate } from './thread-parts';

const OUTCOME: Record<TriageOutcome, { label: string; icon: typeof Bot; className: string }> = {
  no_action: { label: 'No action needed', icon: CheckCircle2, className: 'text-zinc-300' },
  task: { label: 'Tasks drafted or updated', icon: SquareCheck, className: 'text-emerald-300' },
  needs_reply: { label: 'Reply suggested', icon: MessageSquareReply, className: 'text-amber-300' },
  // The same treatment as the Needs you badge (inbox-badges): amber, a decision waits, not an error.
  needs_human: { label: INBOX_TAB_LABELS.needs_you, icon: HelpCircle, className: 'text-amber-300' },
};

/** The agent who triaged: its name and its photo from the team directory. */
function useTriager(triage: InboxTriage | null, agentName: string): { name: string; avatar?: string } {
  return useAgentFace(triage?.member, agentName);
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

const itemGroup = (item: InboxPlanItem): CardGroup => planItemKind(item.type).group;

/** A row's title under its group: the task or reminder itself, without the "Link " or "New task: " the group already says. */
function rowTitle(item: InboxPlanItem): string {
  if (item.title) return item.title;
  if (item.target_title) return item.target_title;
  return headlineText(item).replace(/^(Link|New task:|Reminder:|Comment on)\s+/, '');
}

/** What a finished change to existing work did, beside its task's name. */
function doneWords(item: InboxPlanItem): string | null {
  switch (item.type) {
    case 'comment': return 'Comment added';
    case 'attach_file': return item.file_count === 1 ? '1 file attached' : item.file_count ? `${item.file_count} files attached` : 'Files attached';
    case 'link_task': return 'Linked to this email';
    default: return null;
  }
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
export type CardDraft = { node: ReactNode; status: string; writing: boolean };

/** One row of the card: a plan item, or what an older triage left (a linked task, a reminder). */
type CardRow =
  | { kind: 'item'; key: string; group: CardGroup; item: InboxPlanItem }
  | { kind: 'task'; key: string; group: CardGroup; messageId: string; task: InboxLinkedTask }
  | { kind: 'reminder'; key: string; group: CardGroup; messageId: string; reminder: InboxReminder };

/** One entry of a section's waiting list: a suggestion alone, or a group (a new task and its subtasks). */
type WaitingEntry = { parent: InboxPlanItem; pieces: InboxPlanItem[] };

/**
 * The waiting suggestions of a section as entries: a group's pieces under
 * their parent while it waits too (unless ungrouped here); everything else
 * keeps its order, a piece whose parent is settled standing on its own.
 */
function waitingEntries(items: InboxPlanItem[], ungrouped: ReadonlySet<string>): WaitingEntry[] {
  const ids = new Set(items.map((item) => item.id));
  const underParent = (item: InboxPlanItem) => !!item.parent_item_id && ids.has(item.parent_item_id) && !ungrouped.has(item.parent_item_id);
  return items.filter((item) => !underParent(item)).map((item) => ({
    parent: item,
    pieces: ungrouped.has(item.id) ? [] : items.filter((piece) => piece.parent_item_id === item.id),
  }));
}

/** Plan items the card leaves out of its rows: the question and replies owed show apart. */
const apart = (item: InboxPlanItem) => item.type === 'ask' || item.type === 'reply_owed';
const SETTLED_STATES: InboxPlanItem['state'][] = ['undone', 'dismissed', 'expired'];

/**
 * Everything the agent does on an email (under it) or a meeting (after its
 * words), in one card: who, what it is doing right now (reading, planning
 * again, acting on an answer, writing a draft) and what it suggests or did
 * ("Created 3 tasks and set 3 reminders"), its summary, what waits in
 * sections (New work, Updates to existing tasks, Reminders, Leads,
 * Housekeeping), each with its one verb and a menu (Change, Skip), what was
 * done with Undo, what was undone or skipped (folded, with Restore), what the
 * rules did not allow (Not done), its question (open as a decision, or
 * answered), and the reply draft. The footer holds the suggested reply and
 * replies owed, and the actions for the lot: Add all, Nothing to do, and a
 * menu with Skip all and Undo all. An email it left alone, with nothing else
 * here, gets one quiet line.
 */
export function AgentCard({ cardKey, scope, triage, agentName, items, tasks, reminders, points, handled, answer, activity = null, meeting, decision, draft, earlier = null }: {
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
  /** The plan before this one (the email was sent back, or its question answered): Earlier plan shows it here, read only. */
  earlier?: InboxPlan | null;
}) {
  const { teamMemberId } = useAuth();
  const { trashed, trashedReminders, unlinked, notNeeded } = useContext(TaskUndoContext);
  const { act, pending, add, skip, addAll: addAllNow, skipAll: skipAllNow, undoAll, restoreAll, undone, bulk } = useContext(PlanActionsContext);
  // Where this view has no outbox (a demo), the lot goes one at a time.
  const addAll = addAllNow ?? (act ? async (_card: string, list: InboxPlanItem[]) => { for (const item of list) await act('accept', item.id); } : undefined);
  const skipAll = skipAllNow ?? (act ? async (list: InboxPlanItem[]) => { for (const item of list) await act('dismiss', item.id); } : undefined);
  const { name: who, avatar } = useTriager(triage, agentName);
  const [settledOpen, setSettledOpen] = useState(false);
  // Groups a person ungrouped here, by their parent's id: each piece then waits on its own.
  const [ungrouped, setUngrouped] = useState<ReadonlySet<string>>(() => new Set());
  const [changing, setChanging] = useState<InboxPlanItem | null>(null);
  // Select mode, once more than two suggestions wait: pick some, then Add or Skip them in one go.
  const waitingIds = useMemo(() => items.filter((item) => !apart(item) && item.state === 'pending').map((item) => item.id), [items]);
  const selectable = !!addAll && !!skipAll && waitingIds.length > 2;
  const actOnChosen = (action: 'add' | 'skip') => {
    const chosen = items.filter((item) => selection.selected.has(item.id) && waitingIds.includes(item.id));
    if (!chosen.length) return;
    // Each with the Ungroup its rows show.
    if (action === 'add') void addAll?.(cardKey, chosen, ungroupEdits(chosen, ungrouped));
    else void skipAll?.(chosen);
    selection.exit();
  };
  const selection = useSelectMode(waitingIds, { onEnter: () => actOnChosen('add') });
  const online = useOutboxOnline();
  // Everything handled: select mode has nothing left to pick.
  const { active: selecting, exit: exitSelect } = selection;
  useEffect(() => { if (selecting && !waitingIds.length) exitSelect(); }, [selecting, waitingIds.length, exitSelect]);
  const [copied, setCopied] = useState(false);
  // Which plan the card shows: the newest, or the one before it. One card, never a second.
  const [showEarlier, setShowEarlier] = useState(false);
  const earlierToggle = earlier && (
    <Tooltip content={showEarlier ? 'Back to the newest plan' : 'Shows the plan before this one, read only'}>
      <Button size="sm" variant="ghost" className={`!-my-1 !px-2 !py-1 ${showEarlier ? '!bg-white/[0.08] !text-white' : ''}`} onClick={() => setShowEarlier((value) => !value)}
        aria-pressed={showEarlier} icon={<History size={13} aria-hidden="true" />}>
        Earlier plan
      </Button>
    </Tooltip>
  );
  if (earlier && showEarlier) {
    return <EarlierPlan plan={earlier} who={who} avatar={avatar} meeting={!!meeting} toggle={earlierToggle} />;
  }

  // A suggestion added, changed first or skipped: through the outbox where this view has it, else (a demo) one at a time.
  const accept = add
    ? (item: InboxPlanItem, edits?: ChangeEdits) => {
      // A piece of a group ungrouped here goes in as a task of its own; the parent of one, alone.
      const loose = ungrouped.has(item.id) || (!!item.parent_item_id && ungrouped.has(item.parent_item_id));
      void add(item, loose && !edits?.parent_task_id ? { ...edits, parent_item: null } : edits);
    }
    : act ? (item: InboxPlanItem) => { void act('accept', item.id); } : undefined;
  const skipOne = skip ? (item: InboxPlanItem) => { void skip(item); } : act ? (item: InboxPlanItem) => { void act('dismiss', item.id); } : undefined;
  const handlers: SuggestionHandlers = { accept, skip: skipOne, change: accept ? setChanging : undefined };

  // What waits, what was done and what a person undid or skipped. One still applying is not the agent's work to show.
  const shown = items.filter((item) => !apart(item)
    && ['pending', 'accepting', 'done', 'accepted', 'failed', 'undone', 'dismissed', 'expired'].includes(item.state));
  // What the rules did not allow: folded under the card, with why.
  const notDone = items.filter((item) => !apart(item) && item.decision === 'reject' && item.state === 'skipped');
  const waitingItems = shown.filter((item) => item.state === 'pending' || item.state === 'accepting');
  const rows: CardRow[] = [];
  const settled: CardRow[] = [];
  for (const item of shown) {
    if (item.state === 'pending' || item.state === 'accepting') continue;
    (SETTLED_STATES.includes(item.state) ? settled : rows).push({ kind: 'item', key: item.id, group: itemGroup(item), item });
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
  const canUndoAll = !!undoAll && undoableCount >= 2;
  const waitingNow = waitingItems.filter((item) => item.state === 'pending');
  // Add all takes plain suggestions only, groups kept whole and Ungroup kept (addAllChoice); its count includes parents its pieces bring in.
  const { items: addable, count: addCount, edits: addEdits } = addAllChoice(waitingNow, ungrouped);
  const skippable = waitingNow;
  const tookBack = undone[cardKey];
  const tookBackCount = tookBack ? tookBack.plan_items.length + tookBack.tasks.length + tookBack.reminders.length + tookBack.links.length : 0;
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
      <blockquote className="max-h-72 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg bg-white/[0.03] px-3.5 py-3 text-sm leading-relaxed text-zinc-200">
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
    && !waitingItems.length && !rows.length && !settled.length && !owed.length && !tookBack && !notDone.length;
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
          {earlierToggle}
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
    || (settled.length || tookBack ? 'Everything here was undone or skipped' : triage ? OUTCOME[triage.outcome].label : activity ? '' : 'Nothing to add');
  const heading = `${who}: ${[activity, status].filter(Boolean).join(', ')}`;
  const renderRow = (row: CardRow) => row.kind === 'item'
    ? (SETTLED_STATES.includes(row.item.state) ? <SettledItemRow key={row.key} item={row.item} who={who} /> : <PlanItemRow key={row.key} item={row.item} handlers={handlers} />)
    : row.kind === 'task'
      ? <TaskReceipt key={row.key} task={row.task} messageId={row.messageId} />
      : <ReminderReceipt key={row.key} reminder={row.reminder} messageId={row.messageId} />;
  const selectFor = (item: InboxPlanItem) => (selection.active && item.state === 'pending'
    ? { checked: selection.isSelected(item.id), onToggle: (range: boolean) => selection.toggle(item.id, range) }
    : undefined);
  const groupParent = (item: InboxPlanItem) => (item.parent_item_id ? waitingItems.find((other) => other.id === item.parent_item_id) ?? null
    : waitingItems.some((other) => other.parent_item_id === item.id) ? item : null);

  // The footer's menu: the actions for the lot that are not its buttons.
  const lotActions: RowAction[] = [
    ...(selectable ? [{ label: 'Select some', icon: <ListChecks size={14} aria-hidden="true" />, description: 'Pick which to add or skip', onClick: selection.start }] : []),
    ...(skipAll && skippable.length > 1 ? [{ label: `Skip all ${skippable.length}`, icon: <X size={14} aria-hidden="true" />, onClick: () => void skipAll(skippable) }] : []),
    ...(canUndoAll ? [{
      label: `Undo all ${undoableCount}`, icon: <Undo2 size={14} aria-hidden="true" />, divider: selectable || (!!skipAll && skippable.length > 1),
      description: `Undoes everything ${who} did here. Restore all puts it back.`, onClick: () => void undoAll!(cardKey, scope),
    }] : []),
  ];
  const addAllButton = addAll && addable.length > 0 && (
    <Tooltip content={addCount < waitingNow.length ? 'Adds the plain suggestions. Ones to check and housekeeping wait for their own button.' : 'Adds every suggestion here'}>
      <Button size="sm" disabled={bulk !== null} onClick={() => void addAll(cardKey, addable, addEdits)} icon={<Plus size={13} aria-hidden="true" />}>
        {addCount === 1 ? 'Add it' : `Add all ${addCount}`}
      </Button>
    </Tooltip>
  );
  const hasActions = !selection.active && (!!addAllButton || !!meeting?.onNothingToDo || lotActions.length > 0);
  const hasFooter = hasActions || !!replyPill || owed.length > 0;
  const listClass = 'divide-y divide-white/[0.05] overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.02]';
  const settledLabel = 'Undone or skipped';

  const hasBody = !!triage?.summary || !!tookBack || !!meeting || waitingItems.length > 0 || rows.length > 0 || settled.length > 0
    || !!decision || hasQuestion || !!draft || notDone.length > 0;

  return (
    <section data-agent-card aria-label={heading} className={cardChrome(!!meeting)}>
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
        aside={earlierToggle}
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
                {tookBackCount ? `Undid ${tookBackCount} ${tookBackCount === 1 ? 'thing' : 'things'} ${who} did here` : 'Nothing here could be undone'}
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
          <UndoLine
            className="rounded-lg bg-white/[0.04] px-3 py-1.5 !text-xs"
            onUndo={meeting.outcome.onUndo ?? (() => {})}
            busy={meeting.outcome.undoing || busy || !meeting.outcome.onUndo}
          >
            <span className="inline-flex items-center gap-1.5">
              <Check size={13} className="flex-shrink-0 text-emerald-300" aria-hidden="true" />
              {meeting.outcome.text}
            </span>
          </UndoLine>
        )}

        {PLAN_GROUPS.map((group) => {
          const waitingIn = waitingEntries(waitingItems.filter((item) => itemGroup(item) === group), ungrouped);
          const doneIn = rows.filter((row) => row.group === group);
          const [one, many] = PLAN_GROUP_WORDS[group].heading;
          const count = waitingIn.reduce((total, entry) => total + 1 + entry.pieces.length, 0) + doneIn.length;
          if (!count) return null;
          return (
            <div key={group} className="min-w-0">
              <h4 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
                {GROUP_ICON[group](12, '')}
                {count === 1 ? one : many}
                <span className="tabular-nums text-zinc-400">{count}</span>
              </h4>
              <ul className={listClass} aria-label={count === 1 ? one : many} data-select-list={selection.active || undefined}>
                {waitingIn.map(({ parent, pieces }) => (pieces.length
                  ? (
                    <SuggestionGroup key={parent.id} parent={parent} pieces={pieces} handlers={handlers} busy={bulk !== null}
                      onUngroup={accept ? () => setUngrouped((prev) => new Set([...prev, parent.id])) : undefined}
                      select={selection.active ? selectFor : undefined} />
                  ) : (
                    <SuggestionRow key={parent.id} item={parent} handlers={handlers} busy={bulk !== null} select={selectFor(parent)} />
                  )))}
                {doneIn.map(renderRow)}
              </ul>
            </div>
          );
        })}
        {!waitingItems.length && !rows.length && !settled.length && meeting && !meeting.outcome && (
          <p className="text-xs text-zinc-400">No suggestions are waiting.</p>
        )}

        {(settled.length > 0 || notDone.length > 0) && (
          <div className="flex min-w-0 flex-col gap-2">
            {settled.length > 0 && (
              <div className="min-w-0">
                <button type="button" onClick={() => setSettledOpen((value) => !value)} aria-expanded={settledOpen}
                  className="inline-flex items-center gap-1 rounded text-[11px] font-medium text-zinc-400 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  <ChevronDown size={12} className={`transition-transform motion-reduce:transition-none ${settledOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  {settledLabel}
                  <span className="tabular-nums text-zinc-400">({settled.length})</span>
                </button>
                {settledOpen && <ul className={`mt-1.5 ${listClass}`} aria-label={settledLabel}>{settled.map(renderRow)}</ul>}
              </div>
            )}
            <NotDoneList items={notDone} />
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
              {meeting?.onNothingToDo && (
                <Tooltip content={waitingNow.length ? 'Skips every suggestion and marks the meeting handled. Undo puts them back.' : 'Marks the meeting handled, with no new work from it.'}>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={meeting.onNothingToDo}
                    icon={bulk === 'nothing' ? spinner13 : <CircleSlash size={13} aria-hidden="true" />}>
                    Nothing to do
                  </Button>
                </Tooltip>
              )}
              {addAllButton}
              {lotActions.length > 0 && (
                <RowActionsMenu actions={lotActions} label="More for these suggestions" icon={pending === `undo-all:${cardKey}` ? spinner13 : <MoreHorizontal size={16} aria-hidden="true" />} />
              )}
            </div>
          )}
        </div>
      )}
      {changing && (
        <ChangeSuggestionDialog item={changing} groupParent={groupParent(changing)} onClose={() => setChanging(null)}
          onAdd={(item, edits) => accept?.(item, edits)} />
      )}
    </section>
  );
}

const spinner = <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />;

/** What an item of the earlier plan came to, in a few words. */
function earlierState(item: InboxPlanItem, who: string): string | null {
  switch (item.state) {
    case 'pending': case 'accepting': return 'Was suggested';
    case 'expired': return item.sent_back ? `Sent back to ${who}` : `Nobody added it in ${PROPOSAL_DAYS} days`;
    case 'done': return 'Applied';
    case 'accepted': return 'You added it';
    case 'failed': return 'Did not go through';
    case 'dismissed': return 'Skipped';
    case 'undone': return 'Undone';
    case 'skipped': return item.decision === 'reject' ? 'Not done' : null;
    default: return null;
  }
}

/**
 * The plan before the newest one, in the same card, read only: what the
 * agent said and what it suggested or did then, with Earlier plan pressed to
 * go back. Work it applied then is still in place; its Undo lives with the
 * work (the task, the reminder) and with Undo all on the newest plan.
 */
function EarlierPlan({ plan, who, avatar, meeting, toggle }: {
  plan: InboxPlan;
  who: string;
  avatar?: string;
  meeting: boolean;
  toggle: ReactNode;
}) {
  const shown = plan.items.filter((item) => item.type !== 'reply_owed' && !!earlierState(item, who));
  return (
    <section data-agent-card aria-label={`${who}: an earlier plan, read only`} className={cardChrome(meeting)}>
      <AgentCardHeader
        who={who}
        avatar={avatar}
        at={plan.created_at}
        status="The plan before the newest one. Read only."
        aside={toggle}
      />
      <div className={`${CARD_INSET} mt-2.5 space-y-3 pb-3`}>
        {plan.summary && <CardSummary text={plan.summary} />}
        {shown.length > 0 ? (
          <ul className="divide-y divide-white/[0.05] overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.02]" aria-label="What it suggested or did then">
            {shown.map((item) => (
              <CardRowShell
                key={item.id}
                icon={GROUP_ICON[itemGroup(item)](13, 'text-zinc-500')}
                title={headlineText(item)}
                meta={[earlierState(item, who), item.project_name].filter(Boolean).join(' · ')}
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
        {meta && <div className="mt-0.5 text-[11px] leading-snug text-zinc-400">{meta}</div>}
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
 * A task an older triage linked: created by the agent (Undo sends it to
 * Trash) or existing work it tied the email to (Undo takes the email off).
 * Undone, it stays struck with Restore.
 */
function TaskReceipt({ task, messageId }: { task: InboxMessage['linked_tasks'][number]; messageId: string }) {
  const { trashed, notATask, undo, unlinked, unlink, relink, pending } = useContext(TaskUndoContext);
  const moveTask = useContext(MoveTaskContext);
  const title = task.title ?? 'A task in another project';
  const key = linkKey(messageId, task);
  const running = pending === task.task_id || pending === key;
  const href = task.project_id && task.title !== null ? taskPath(task.task_id) : null;
  const project = task.project_name ?? null;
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
          <RowButton label="Undo" icon={<Undo2 size={13} aria-hidden="true" />} aria={`Undo: move "${title}" to Trash`} running={running}
            disabled={pending !== null} onClick={() => void notATask(messageId, task)} tooltip="Moves it to Trash. Restore brings it back." />
        </>
      ) : moveButton ? moveButton : unlinkable ? (
        <RowButton label="Undo" icon={<Undo2 size={13} aria-hidden="true" />} aria={`Undo: unlink "${title}"`} running={running}
          disabled={pending !== null} onClick={() => void unlink!(messageId, task)}
          tooltip={task.relation === 'updated' ? 'Takes this email off the task. Changes already made to the task stay.' : 'Takes this email off the task. The task stays.'} />
      ) : undefined}
    />
  );
}

/** A reminder the agent set: Undo sends it to Trash, Restore brings it back. One already done says so. */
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
      meta={reminder.remind_on ? `On ${dayWords(reminder.remind_on)}` : undefined}
      tag={done ? <DoneTag /> : undefined}
      action={dismiss ? (
        <RowButton label="Undo" icon={<Undo2 size={13} aria-hidden="true" />} aria={`Undo: move "${reminder.title}" to Trash`} running={running}
          disabled={pending !== null} onClick={() => void dismiss(messageId)} tooltip="Moves it to Trash. Restore brings it back." />
      ) : undefined}
    />
  );
}

/**
 * One thing a plan did: what, where, a Done tag once finished, and Undo.
 * One that did not go through says why, with Retry (added as the person's)
 * and Skip.
 */
function PlanItemRow({ item, handlers }: { item: InboxPlanItem; handlers: SuggestionHandlers }) {
  const { act, pending } = useContext(PlanActionsContext);
  const saving = usePending(item.id);
  const moveTask = useContext(MoveTaskContext);
  const failed = item.state === 'failed';
  const title = rowTitle(item);
  const kind = planItemKind(item.type);
  const href = !!item.task_id && !!item.project_id && kind.opensTask
    ? taskPath(item.task_id) : null;
  // An older plan's apply_unsure reads as applied, with Undo, like any other.
  const finished = !!item.target_done;
  const meta = [
    doneWords(item),
    ...suggestionMeta(item),
    item.state === 'accepted' ? 'You added it' : null,
  ].filter(Boolean).join(' · ');
  if (failed) {
    return (
      <CardRowShell
        icon={<AlertTriangle size={13} className="text-red-300" />}
        title={<TaskLink href={href}>{title}</TaskLink>}
        meta={<>
          {meta && <span className="block">{meta}</span>}
          <span className="mt-0.5 block break-words text-xs text-red-300 [overflow-wrap:anywhere]">Did not go through: {item.error ?? 'no reason given'}</span>
        </>}
        tag={saving ? <PendingMark pending={saving} /> : undefined}
        action={handlers.accept || handlers.skip ? (
          <>
            {handlers.skip && (
              <RowButton label="Skip" icon={<X size={13} aria-hidden="true" />} aria={`Skip: ${title}`} running={false}
                disabled={!!saving} onClick={() => handlers.skip!(item)} />
            )}
            {handlers.accept && (
              <RowButton label="Retry" icon={<RotateCcw size={13} aria-hidden="true" />} aria={`Retry: ${title}`} running={false}
                disabled={!!saving} onClick={() => handlers.accept!(item)} tooltip="Tries it again, as yours" />
            )}
          </>
        ) : undefined}
      />
    );
  }
  const words = kind.undoWords ?? {};
  return (
    <CardRowShell
      icon={item.type === 'create_task' ? <SquareCheck size={13} className="text-emerald-300" /> : <Check size={13} className="text-emerald-300" />}
      title={<TaskLink href={href}>{title}</TaskLink>}
      meta={meta || undefined}
      tag={<><DoneTag /><PendingMark pending={saving} /></>}
      action={(() => {
        // A task the agent made can go to the right project from here.
        const move = moveTask && item.type === 'create_task' && (item.state === 'done' || item.state === 'accepted') && !!item.task_id && !!item.project_id ? (
          <RowButton label="Move" icon={<FolderInput size={13} aria-hidden="true" />} aria={`Move "${title}" to another project`} running={false}
            disabled={pending !== null} onClick={() => moveTask({ id: item.task_id!, title, project_id: item.project_id! })} tooltip="Move it to another project" />
        ) : null;
        const undo = act && !finished && (item.state === 'done' || item.state === 'accepted') && kind.undo ? (
          <RowButton label="Undo" icon={<Undo2 size={13} aria-hidden="true" />} aria={`Undo: ${title}`} running={pending === item.id}
            disabled={pending !== null && (pending === item.id || pending.includes(':'))} onClick={() => void act('undo', item.id)} tooltip={words.tip} />
        ) : null;
        return move || undo ? <>{move}{undo}</> : undefined;
      })()}
    />
  );
}

/**
 * Something undone, skipped, sent back with the email or lapsed, struck,
 * with Restore where it can come back.
 */
function SettledItemRow({ item, who }: { item: InboxPlanItem; who: string }) {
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
      meta={expired ? (item.sent_back ? `Sent back to ${who}` : `Nobody added it in ${PROPOSAL_DAYS} days`)
        : skipped ? 'Skipped' : restorable ? 'Undone' : 'Undone. This kind of change cannot be restored from here.'}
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
