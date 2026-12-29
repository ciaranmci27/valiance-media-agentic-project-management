'use client';

import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { useRouter } from 'next/navigation';
import { Check, Clock, Eye, GitMerge, Lightbulb, MessageSquareWarning, MoreHorizontal, Send, Server, X } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { decidedQuestionsRead, useTaskWarmer } from '@/lib/reads';
import { hasPermission } from '@/lib/access-control';
import { aiHomeHref } from '@/lib/ai-home';
import { budgetTargetName, extendStepOf, usedUpMeta, usedUpTitle } from '@/lib/ai-budgets-ui';
import { Avatar } from '@/components/ui/Avatar';
import { ExtendBudget } from '@/components/ai/budgets/ExtendBudget';
import { useNeedsYouActions } from '@/lib/needs-you-actions';
import { suggestionsInReach } from '@/lib/suggestion-reach';
import { answerLine, decisionLine, performedFailure } from '@/lib/questions';
import { agentWriteRow } from '@/lib/autonomy-levels';
import { getReviewProfile } from '@/lib/autonomy';
import type { AttentionRow as Row } from '@/lib/my-attention';
import { waitedWords } from '@/lib/ai-home';
import { taskPlace } from '@/lib/project-sections';
import { useProjectSectionNames } from '@/components/project-sections/useProjectSectionNames';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { timeAgo } from '@/lib/task-times';
import { formatAgo, formatDateTime, formatFull } from '@/lib/time-format';
import { troubleAction, troubleFix, troubleLine } from '@/lib/agent-trouble';
import { aiServerDownSinceWords } from '@/lib/ai-server';
import { BUDGET_SNOOZE_KIND, SNOOZE_CHOICES, snoozeUntil, type SnoozeChoice, type SnoozeKind } from '@/lib/notifications';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore } from '@/components/ui/ShowMore';
import { QuestionCard } from '@/components/questions/QuestionCard';
import { MergeReviewModal } from '@/components/tasks/MergeReviewModal';
import { toast } from '@/components/ui/Toast';
import { AgentAvatar } from '@/components/agent/AgentAvatar';

/** An outage clears when the AI server is back. */
function snoozeTarget(row: Row): { kind: SnoozeKind; id: string } | null {
  switch (row.kind) {
    case 'question':
    case 'approval': return { kind: 'question', id: row.payload.question.id };
    case 'blocked': return { kind: 'task', id: row.payload.blocked.task.id };
    case 'merge':
    case 'review': return { kind: 'task', id: row.payload.review.task.id };
    case 'budget': return { kind: BUDGET_SNOOZE_KIND, id: row.payload.budget.subject.id };
    default: return null;
  }
}

export function NeedsYouView({ items, onOpenTask, limit, review = false }: {
  review?: boolean;
  items: Row[];
  onOpenTask: (taskId: string) => void;
  limit: number;
}) {
  const { tasks, taskSuggestions, projects, team, timeEntries } = useApp();
  const actions = useNeedsYouActions();
  const warmTask = useTaskWarmer();
  const router = useRouter();
  const [reviewingTaskId, setReviewingTaskId] = useState<string | null>(null);
  /** Rows whose details are open (More). */
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const toggleOpened = (key: string) => setOpened((now) => {
    const next = new Set(now);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const sectionNames = useProjectSectionNames();
  const sectionOfTask = (taskId: string | null) => {
    const id = taskId && tasks.find((task) => task.id === taskId)?.initiative_id;
    return id ? sectionNames.get(id) : null;
  };
  const memberById = useMemo(() => new Map(team.map((m) => [m.id, m])), [team]);
  const rows = items.slice(0, limit);
  /** Rows whose Reply box is open (an agent's blocked comment), and what is typed in each. */
  const [replying, setReplying] = useState<ReadonlySet<string>>(() => new Set());
  const [replies, setReplies] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);
  const [replyError, setReplyError] = useState<Record<string, string>>({});
  const sendingRef = useRef(false);
  const toggleReplying = (key: string) => setReplying((now) => {
    const next = new Set(now);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const sendReply = async (key: string, block: { taskId: string; commentId: string }) => {
    // One send per tap, however fast the second one comes.
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(key);
    setReplyError((now) => ({ ...now, [key]: '' }));
    const outcome = await actions.replyToBlocked(block, replies[key] ?? '');
    sendingRef.current = false;
    setSending(null);
    if (outcome.status === 'done') {
      setReplies((now) => ({ ...now, [key]: '' }));
      toast('success', 'Reply sent');
    } else {
      setReplyError((now) => ({ ...now, [key]: outcome.message }));
    }
  };
  const pad = 'px-4 py-3 lg:px-5';
  const snoozeActions = (row: Row): RowAction[] => {
    const target = snoozeTarget(row);
    if (!target) return [];
    const snooze = async (choice: SnoozeChoice) => {
      const until = snoozeUntil(choice);
      const outcome = await actions.snooze(target.kind, target.id, until);
      if (outcome.status !== 'done') {
        toast('error', outcome.status === 'failed' ? outcome.message : 'Could not snooze it');
        return;
      }
      toast('success', `Snoozed until ${formatDateTime(until)}`, {
        action: { label: 'Undo', onClick: () => void actions.unsnooze(target.kind, target.id) },
      });
    };
    return SNOOZE_CHOICES.map((choice) => ({
      label: `Snooze: ${choice.label.toLowerCase()}`,
      icon: <Clock size={14} aria-hidden="true" />,
      onClick: () => void snooze(choice.key),
    }));
  };
  const snoozeMenu = (row: Row): ReactNode => {
    const items = snoozeActions(row);
    if (items.length === 0) return null;
    return <RowActionsMenu label="Snooze" icon={<MoreHorizontal size={16} aria-hidden="true" />} actions={items} />;
  };

  const reviewingTask = reviewingTaskId ? tasks.find((t) => t.id === reviewingTaskId) ?? null : null;
  const reviewingProfile = reviewingTask
    ? getReviewProfile(
        reviewingTask,
        reviewingTask.source_task_suggestion_id ? taskSuggestions.find((s) => s.id === reviewingTask.source_task_suggestion_id) : undefined,
        timeEntries,
      )
    : null;

  const avatarOf = (agentId: string | null, fallback: ReactNode) => {
    const agent = agentId ? memberById.get(agentId) : undefined;
    // A row no agent raised (the AI server, an unknown agent) keeps its icon in the same 28px slot, so every title lines up.
    return agent ? <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar || null} size="sm" /> : <span className="flex h-7 w-7 flex-none items-center justify-center self-start">{fallback}</span>;
  };

  /**
   * One row: the ask (up to two lines), then who asked, how long it has
   * waited, and what it unblocks (its task, opened on click) in its project;
   * the actions under the text at every width, as on a question row (one
   * list, one place): primary first, More last. `details` opens under the
   * text with More, which sits in the action group, never on a line of its own.
   */
  const decisionRow = (row: Row, opts: {
    icon: ReactNode; title: string; context: string; taskId?: string | null; taskTitle?: string | null; unblocks?: boolean;
    projectId?: string | null; sectionId?: string | null; action: ReactNode; details?: string | null; below?: ReactNode;
    /** The meta line in place of who asked and how long it waited (a row no agent raised). */
    meta?: ReactNode;
  }) => {
    const menu = snoozeMenu(row);
    const agent = row.agentId ? memberById.get(row.agentId) : undefined;
    const project = opts.projectId ? projectById.get(opts.projectId) : undefined;
    const open = opened.has(row.key);
    const detailsId = `needs-you-details-${row.key}`;
    const actions = (
      <>
        {opts.action}
        {opts.details && (
          <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={detailsId} onClick={() => toggleOpened(row.key)}>{open ? 'Less' : 'More'}</Button>
        )}
      </>
    );
    return (
      <div className={`flex items-start gap-3 ${pad}`}>
        {avatarOf(row.agentId, opts.icon)}
        <div className="min-w-0 flex-1">
          <p className={`break-words text-sm font-medium text-white ${open ? 'whitespace-pre-wrap' : 'line-clamp-2'}`} title={open ? undefined : opts.title}>{opts.title}</p>
          <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
            {opts.meta ?? <>
            <span className="wrap-anywhere font-medium text-zinc-300">{agent?.name ?? 'An agent'}</span>
            <span className="text-zinc-600" aria-hidden="true">·</span>
            <span className="wrap-anywhere">{opts.context}</span>
            {row.at && <><span className="text-zinc-600" aria-hidden="true">·</span><time dateTime={row.at} title={formatFull(row.at)} className="flex-shrink-0 tabular-nums">{row.kind === 'blocked' ? waitedWords(row.at) : timeAgo(row.at)}</time></>}
            {opts.taskId && opts.taskTitle && (
              <>
                <span className="text-zinc-600" aria-hidden="true">·</span>
                {opts.unblocks && <span className="flex-shrink-0">Unblocks</span>}
                <button type="button" onClick={() => onOpenTask(opts.taskId!)} {...warmTask(opts.taskId)}
                  className="max-w-full truncate rounded text-left text-zinc-400 underline decoration-white/20 underline-offset-2 transition-colors hover:text-brand-300 hover:decoration-brand-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  {opts.taskTitle}
                </button>
              </>
            )}
            {project && <><span className="text-zinc-600" aria-hidden="true">·</span><span className="wrap-anywhere">{taskPlace(opts.sectionId ? sectionNames.get(opts.sectionId) : null, project.name)}</span></>}
            </>}
          </p>
          {opts.details && open && <p id={detailsId} className="mt-1 whitespace-pre-wrap break-words text-sm text-zinc-300">{opts.details}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-2">{actions}</div>
          {opts.below}
        </div>
        {menu && <div className="-mr-1.5 -mt-1 flex-shrink-0">{menu}</div>}
      </div>
    );
  };

  const renderRow = (row: Row) => {
    switch (row.kind) {
      case 'ai_server': {
        // An Owner's only: nothing on the AI server answers until it is back. Not snoozable; it leaves when the server beats again.
        const { since, account } = row.payload;
        const fix = account && troubleAction(account);
        return decisionRow(row, {
          icon: <Server size={16} className="text-red-300" aria-hidden="true" />,
          title: account ? 'Your AI agents can’t answer' : 'Your AI server stopped responding',
          context: account ? `${troubleLine(account)} ${troubleFix(account, true)}` : '',
          meta: <time dateTime={since} title={formatFull(since)} className="flex-shrink-0 tabular-nums">{account ? `Since ${formatAgo(since, { midSentence: true })}` : aiServerDownSinceWords(since)}</time>,
          action: fix ? <Button size="sm" href={fix.href} {...(fix.external ? { target: '_blank', rel: 'noreferrer' } : {})}>{fix.label}</Button>
            : <Button size="sm" href={account ? aiHomeHref('setup') : COMPANY_AI_SETUP_PATH}>Open AI server</Button>,
        });
      }
      case 'approval':
      case 'question': {
        const question = row.payload.question;
        const agent = memberById.get(question.asked_by);
        return (
          <QuestionCard question={question} variant="hub" review={review} place section={sectionOfTask(question.task_id)} onOpenTask={onOpenTask} menu={snoozeMenu(row)} menuActions={snoozeActions(row)}
            lead={agent?.role === 'agent'
              ? <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar || null} size="sm" />
              : agent && <Avatar id={agent.id} name={agent.name} src={agent.avatar ?? undefined} size="sm" />} />
        );
      }
      case 'blocked': {
        // A block that raised a question opens the task to answer it there; a
        // blocked comment is answered with Reply, in place; an older block
        // just opens the task.
        const { task, question, questionId, commentId } = row.payload.blocked;
        const [first, ...more] = (question || 'Waiting on a person').split('\n');
        const replyOpen = !!commentId && replying.has(row.key);
        const replyId = `needs-you-reply-${row.key}`;
        const agentName = row.agentId ? memberById.get(row.agentId)?.name ?? 'the agent' : 'the agent';
        return decisionRow(row, {
          icon: <MessageSquareWarning size={16} className="text-red-300" aria-hidden="true" />,
          title: first.trim() || 'Stuck, waiting on a person',
          details: more.join('\n').trim() || null,
          context: commentId ? 'Stuck, said on the task' : 'Stuck',
          taskId: task.id, taskTitle: task.title, unblocks: true,
          projectId: task.project_id, sectionId: task.initiative_id,
          action: commentId ? (
            <>
              <Button size="sm" variant={replyOpen ? 'secondary' : 'primary'} aria-expanded={replyOpen} aria-controls={replyId} onClick={() => toggleReplying(row.key)}>{replyOpen ? 'Close reply' : 'Reply'}</Button>
              <Button size="sm" variant="ghost" onClick={() => onOpenTask(task.id)} {...warmTask(task.id)}>Open task</Button>
            </>
          ) : (
            // Answer is the one primary step; Open task is the same quiet button as on a comment row.
            <Button size="sm" variant={questionId ? 'primary' : 'secondary'} onClick={() => onOpenTask(task.id)} {...warmTask(task.id)}>{questionId ? 'Answer' : 'Open task'}</Button>
          ),
          below: replyOpen && commentId ? (
            <form id={replyId} className="mt-2 space-y-2" onSubmit={(e) => { e.preventDefault(); void sendReply(row.key, { taskId: task.id, commentId }); }}>
              <Textarea
                value={replies[row.key] ?? ''}
                onChange={(value) => setReplies((now) => ({ ...now, [row.key]: value }))}
                label={`Reply to ${agentName}`}
                placeholder="Your answer goes on the task"
                rows={2}
                autoResize
                autoFocus
              />
              {replyError[row.key] && <p className="text-xs text-red-300" role="alert">{replyError[row.key]}</p>}
              <Button size="sm" type="submit" disabled={sending === row.key || !(replies[row.key] ?? '').trim()}>
                <Send size={14} aria-hidden="true" />{sending === row.key ? 'Sending' : 'Send reply'}
              </Button>
            </form>
          ) : undefined,
        });
      }
      case 'merge': {
        const { task, reviewerVerdict: verdict } = row.payload.review;
        const context = verdict?.verdict === 'approved' ? 'Reviewed, ready to merge'
          : verdict?.verdict === 'changes_requested' ? `Changes requested, round ${verdict.round}` : 'Built, ready to merge';
        return decisionRow(row, {
          icon: <GitMerge size={16} className="text-emerald-300" aria-hidden="true" />,
          title: task.title,
          context,
          projectId: task.project_id, sectionId: task.initiative_id,
          action: <Button size="sm" onClick={() => setReviewingTaskId(task.id)}>Review changes</Button>,
        });
      }
      case 'review': {
        const { task } = row.payload.review;
        return decisionRow(row, {
          icon: <Eye size={16} className="text-brand-300" aria-hidden="true" />,
          title: task.title,
          context: 'Finished, waiting on review',
          projectId: task.project_id, sectionId: task.initiative_id,
          action: <Button size="sm" variant="secondary" onClick={() => onOpenTask(task.id)} {...warmTask(task.id)}>Review</Button>,
        });
      }
      case 'budget': {
        // A used-up budget: Extend in one tap; Other amount, Open budgets and Snooze in its one menu.
        const { budget } = row.payload;
        const { subject } = budget;
        return (
          <div className={`flex items-start gap-3 ${pad}`}>
            {subject.kind === 'agent'
              ? <AgentAvatar id={subject.id} name={subject.name} src={subject.avatar_url} size="sm" />
              : <Avatar id={subject.id} name={subject.name} src={subject.avatar_url ?? undefined} size="sm" />}
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-medium text-white">{usedUpTitle(subject.name)}</p>
              <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
                {subject.kind === 'person' && subject.assistants.length > 0 && (
                  <><span className="truncate font-medium text-zinc-300">{budgetTargetName(subject)}</span><span className="text-zinc-600" aria-hidden="true">·</span></>
                )}
                <span className="tabular-nums">{usedUpMeta(budget)}</span>
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <ExtendBudget
                  undo="toast"
                  target={{ subjectId: subject.id, name: subject.name, periodStart: budget.period_start, stepUsd: extendStepOf(budget) }}
                  menuLabel={`More for ${subject.name}'s budget`}
                  actions={[
                    { label: 'Open budgets', onClick: () => router.push(aiHomeHref('budgets', { subject: subject.id })) },
                    ...snoozeActions(row).map((action, i) => (i === 0 ? { ...action, divider: true } : action)),
                  ]}
                />
              </div>
            </div>
          </div>
        );
      }
    }
  };

  return (
    <>
      <ul className="divide-y divide-white/[0.06]">
        {rows.map((row) => <li key={row.key}>{renderRow(row)}</li>)}
      </ul>
      <MergeReviewModal
        task={reviewingTask}
        profile={reviewingProfile}
        projectName={reviewingTask ? projectById.get(reviewingTask.project_id)?.name ?? null : null}
        open={!!reviewingTask}
        onClose={() => setReviewingTaskId(null)}
        onOpenTask={(task) => onOpenTask(task.id)}
      />
    </>
  );
}

/** How far back Decided reaches. */
const DECIDED_DAYS = 30;
const DECIDED_PAGE = 5;

interface DecidedEntry {
  id: string;
  agentId: string | null;
  at: string;
  title: string;
  /** Who decided, how and what: "Approved by Mia in the app", "You declined". */
  line: string;
  /** A yes (approved, answered) or a no (rejected, declined). */
  yes: boolean;
  projectId: string | null;
  taskId: string | null;
}

/**
 * What was decided lately on agents' questions, approvals and suggestions:
 * who decided each, how (in the app, with a key, through an agent) and when,
 * so a decision stays visible after the moment for the decider and the team.
 */
export function DecidedList({ onOpenTask }: { onOpenTask: (taskId: string) => void }) {
  const { taskSuggestions, projects, team, loading, loadErrors, retryFailedLoads } = useApp();
  const { teamMemberId, access } = useAuth();
  const mayReview = hasPermission(access, 'suggestions.manage');
  const { isDemoMode } = useDemo();
  const decided = useRead(decidedQuestionsRead(isDemoMode));
  const warmTask = useTaskWarmer();
  const [pages, setPages] = useState(1);
  // When this list was opened: the 30 days it covers.
  const [openedAt] = useState(() => Date.now());

  const memberById = useMemo(() => new Map(team.map((m) => [m.id, m])), [team]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const entries = useMemo(() => {
    const agentIds = new Set(team.filter((m) => m.role === 'agent').map((m) => m.id));
    const since = new Date(openedAt - DECIDED_DAYS * 86_400_000).toISOString();
    const nameOf = (id: string | null | undefined, fallback: string | null | undefined) => (id ? memberById.get(id)?.name : null) ?? fallback ?? 'a teammate';
    const out: DecidedEntry[] = [];
    for (const q of decided.data ?? []) {
      if (!agentIds.has(q.asked_by) || !q.answered_at || q.answered_at < since) continue;
      const approval = q.kind === 'approval';
      const yours = (approval ? q.decided_by ?? q.answered_by : q.answered_by) === teamMemberId;
      out.push({
        id: `q:${q.id}`,
        agentId: q.asked_by,
        at: q.answered_at,
        title: agentWriteRow(q, memberById.get(q.asked_by)?.name)?.headline ?? (approval ? q.action?.summary ?? q.question : q.question),
        line: approval
          ? decisionLine({ ...q, decided_by_name: q.decided_by_name ?? nameOf(q.decided_by, q.answered_by_name) }, yours)
          : `${yours ? 'You answered' : `Answered by ${nameOf(q.answered_by, q.answered_by_name)}`}: ${answerLine(q)}`,
        yes: approval ? q.decision === 'approved' && !performedFailure(q) : true,
        projectId: q.project_id,
        taskId: q.task_id,
      });
    }
    const verbs = { approved: 'approved', rejected: 'rejected', declined: 'declined' } as const;
    for (const s of mayReview ? suggestionsInReach(taskSuggestions, projects) : []) {
      if (!(s.status in verbs) || !s.reviewed_at || s.reviewed_at < since) continue;
      const verb = verbs[s.status as keyof typeof verbs];
      const yours = !!s.reviewed_by && s.reviewed_by === teamMemberId;
      const who = yours ? `You ${verb}` : `${verb.charAt(0).toUpperCase()}${verb.slice(1)}${s.reviewed_by ? ` by ${nameOf(s.reviewed_by, null)}` : ''}`;
      out.push({
        id: `s:${s.id}`,
        agentId: s.proposed_by,
        at: s.reviewed_at,
        title: s.title,
        line: `${who}${s.status === 'rejected' && s.rejection_reason ? `: ${s.rejection_reason}` : ''}`,
        yes: s.status === 'approved',
        projectId: s.project_id,
        taskId: s.status === 'approved' ? s.converted_task_id ?? null : null,
      });
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }, [decided.data, mayReview, taskSuggestions, projects, team, memberById, teamMemberId, openedAt]);

  const incomplete = loadErrors.some((key) => key === 'team' || key === 'projects' || (mayReview && key === 'suggestions'));
  if (decided.failed || incomplete) {
    return <EmptyState variant="error" title="Could not load recent decisions" description="Check your connection and try again."
      onRetry={() => { if (decided.failed) decided.reload(); if (incomplete) void retryFailedLoads(); }} />;
  }
  if (loading || (decided.loading && !decided.data)) {
    return <SkeletonRows label="Loading decisions" leading="avatar" />;
  }
  if (entries.length === 0) {
    return <EmptyState compact icon={<Clock />} title="No recent decisions" description="Answers to questions and reviewed suggestions appear here." />;
  }

  const shown = entries.slice(0, pages * DECIDED_PAGE);
  return (
    <>
      <ul className="divide-y divide-white/[0.06]">
        {shown.map((entry) => {
          const agent = entry.agentId ? memberById.get(entry.agentId) : undefined;
          const project = entry.projectId ? projectById.get(entry.projectId) : undefined;
          const Icon = entry.yes ? Check : X;
          return (
            <li key={entry.id} className="flex items-start gap-3.5 px-4 py-4 sm:px-5">
              {agent ? <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar || null} size="sm" /> : <Lightbulb size={16} className="mt-0.5 text-zinc-500" aria-hidden="true" />}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
                  <span className="font-medium text-zinc-300">{agent?.name ?? 'An agent'}</span>
                  {project && <><span aria-hidden="true">·</span><span>{project.name}</span></>}
                </p>
                {entry.taskId ? (
                  <button type="button" onClick={() => onOpenTask(entry.taskId!)} {...warmTask(entry.taskId)} className="mt-1 block max-w-full rounded text-left text-sm font-medium leading-snug text-white hover:text-brand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                    {entry.title}
                  </button>
                ) : (
                  <p className="mt-1 text-sm font-medium leading-snug text-white">{entry.title}</p>
                )}
                <p className="mt-1 flex items-start gap-1.5 text-xs text-zinc-400">
                  <Icon size={13} className={`mt-px flex-shrink-0 ${entry.yes ? 'text-emerald-300' : 'text-zinc-500'}`} aria-hidden="true" />
                  <span className="min-w-0 break-words">{entry.line}</span>
                  <span aria-hidden="true">·</span>
                  <time dateTime={entry.at} className="flex-shrink-0 tabular-nums">{timeAgo(entry.at)}</time>
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      <ShowMore divider shown={shown.length} total={entries.length} step={DECIDED_PAGE} onMore={() => setPages(pages + 1)} noun="decisions" />
    </>
  );
}
