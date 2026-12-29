'use client';

import Image from 'next/image';
import { Tooltip } from '@/components/ui/Tooltip';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, CornerDownRight, Eye, ExternalLink, MessageCircleQuestion, MoreHorizontal, PanelTopOpen, ShieldCheck } from 'lucide-react';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { agentWriteRow } from '@/lib/autonomy-levels';
import { useAuth } from '@/lib/auth-context';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { TemplateDraftReviewPanel } from '@/components/templates/TemplateDraftReviewPanel';
import { invalidateTables } from '@/lib/query-cache';
import { toast } from '@/components/ui/Toast';
import { decidedView, useNeedsYouActions, type ActionResult } from '@/lib/needs-you-actions';
import { usePending } from '@/lib/action-outbox';
import { PendingMark } from '@/components/ui/PendingMark';
import { ANSWER_MAX, answerLine, approvalDetailCount, approvalDetailRows, approvalReady, approvalTypeLabel, decisionLine, externalLinkHost, performedFailure, textAnswers, type QuestionView } from '@/lib/questions';
import { timeAgo } from '@/lib/task-times';
import { groupTargetLabel } from '@/lib/groups';
import { formatTime, formatDay, formatFull } from '@/lib/time-format';
import { waitedWords } from '@/lib/ai-home';
import { appTimeZone, dayKeyIn } from '@/lib/time-zone';

/**
 * One question, answered where it shows: on the task panel, on a board card,
 * and as a row in My Tasks' "Needs you now". The choices are buttons, an
 * answer box takes words when the question allows them, and Answer sends it.
 * The asker (and the Owner or a team manager) can withdraw it. A sent answer
 * turns the card into one plain line until live sync takes the question off
 * the open list.
 *
 * - panel: a soft filled card under the task's title.
 * - card: compact, inside a board card (clicks stay inside it).
 * - band: a My Tasks row (icon square, question, context line), with its
 *   controls under it.
 *
 * An approval (kind approval) reads as the action to allow: its summary, any
 * context under it, its type and every detail (plain-text rows; folded on a
 * board card), an optional note, and Approve and Reject buttons that send at
 * once. Whoever it names, or the Owner, decides it; once decided it says by
 * whom and how ("Approved by Mia in the app", "Approved by Reviewer AI").
 * A template run an agent drafted leads with Review, which opens the draft's
 * review panel: approving makes tasks, so it is approved there, where the
 * tasks are listed (the card keeps Reject). When the question was decided
 * or withdrawn meanwhile (409), the card says so and asks for a fresh list.
 *
 * A question asked to a group reads "Asked to Finance (any member)", and is
 * yours to answer when you are in that group. One an agent asked for someone
 * names them quietly in the from line.
 *
 * An answer that does something (proposed_actions) shows the app's own
 * sentence for it above the buttons in every variant ("Approving turns time
 * tracking on for Acme Site."), never the agent's words. When the reader may
 * answer but cannot do the action, the line says so and that choice (or
 * Approve) is off for them; the server refuses it anyway.
 *
 * A write an agent was held on (action agent.write, its autonomy level asked
 * first) reads as what it wants to do ("Aria wants to email Acme Site's
 * client"), never the app's ids: on a hub row, a meta line of its preview
 * and risk, with Approve and Decline together and Open in the menu.
 */

/**
 * - hub: a Needs you row in the AI home: the agent's face, the ask on one
 *   line, who asked, how long it has waited and what it unblocks, then one
 *   tap (a choice, Approve or Reject); everything else behind More.
 */
type Variant = 'panel' | 'card' | 'band' | 'hub';

function expiresLabel(iso: string): string {
  const when = new Date(iso);
  const zone = appTimeZone();
  const sameDay = dayKeyIn(when, zone) === dayKeyIn(new Date(), zone);
  return sameDay ? `Closes at ${formatTime(when)}` : `Closes ${formatDay(when)}`;
}

export function QuestionCard({ question, variant = 'panel', review = false, dense = false, place, section, onOpenTask, lead, menu, menuActions }: {
  question: QuestionView;
  variant?: Variant;
  review?: boolean;
  /** hub: tighter padding (the bell). */
  dense?: boolean;
  /** hub: the row's menu (Snooze), on the right. */
  menu?: ReactNode;
  /** hub: the same menu's actions, for a row that adds its own (a held agent write's Open). */
  menuActions?: RowAction[] | null;
  /** band and hub: show where it hangs (task or project), opening the task on click. */
  place?: boolean;
  /** The section its task is in, by name: said after the task. */
  section?: string | null;
  onOpenTask?: (taskId: string) => void;
  /** hub: who asked, as their avatar. */
  lead?: ReactNode;
}) {
  const { teamMemberId } = useAuth();
  const actions = useNeedsYouActions();
  const [choice, setChoice] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'answer' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<QuestionView | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
  const [showAllDetails, setShowAllDetailsState] = useState(false);
  /** Every row has been on screen once: Show less afterwards keeps Approve usable. */
  const [seenAllDetails, setSeenAllDetails] = useState(false);
  const setShowAllDetails = (next: boolean | ((open: boolean) => boolean)) => setShowAllDetailsState((open) => {
    const value = typeof next === 'function' ? next(open) : next;
    if (value) setSeenAllDetails(true);
    return value;
  });
  const [reviewing, setReviewing] = useState(false);
  /** hub: the context, details and a written answer are open. */
  const [more, setMore] = useState(false);
  /** The server's word when it refused because the question is no longer open. */
  const [closed, setClosed] = useState<string | null>(null);
  const detailsId = useId();
  const readHintId = useId();
  const actionLineId = useId();
  /** hub: the ask is longer than its two lines, so it is read in full (More) before answering. */
  const headlineRef = useRef<HTMLParagraphElement>(null);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = headlineRef.current;
    if (variant !== 'hub' || more || !el) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [variant, more, question.question, question.action?.summary]);

  const forYou = question.asked_to === teamMemberId || question.asked_to_you === true;
  const group = question.asked_to_group ? groupTargetLabel(question.asked_to_group_name) : null;
  const askedByYou = question.asked_by === teamMemberId;
  const approval = question.kind === 'approval';
  const heldWrite = agentWriteRow(question);
  const [imageStatus, setImageStatus] = useState<{ id: string; view: 'original' | 'fit' | 'actual' | 'failed' } | null>(null);
  const privatePhoto = question.write_review?.photo;
  const photo = privatePhoto && more && question.can_answer && !!teamMemberId && question.asked_to === teamMemberId
    && heldWrite && !heldWrite.blocked && !heldWrite.unavailable ? privatePhoto : null;
  const photoId = photo && `${question.id}:${photo.message}:${photo.index}`;
  const photoView = imageStatus?.id === photoId ? imageStatus.view : null;
  const photoReady = photoView !== null && photoView !== 'failed';
  // Money and access changes require review on every surface. A short legacy
  // preview is never a substitute for the pending write the app will execute.
  const readyToApprove = heldWrite
    ? (!privatePhoto || photoReady) && !heldWrite.unavailable && !heldWrite.blocked && (more || (!heldWrite.requiresReview && (variant !== 'hub' || approvalReady(question.action, false))))
    : !approval || approvalReady(question.action, seenAllDetails);
  const choices = approval ? [] : question.choices ?? [];
  const words = textAnswers(question);
  const canSend = !busy && (choice !== null || (words && text.trim().length > 0));
  const compact = variant === 'card';
  const Icon = approval ? ShieldCheck : MessageCircleQuestion;
  // A template run an agent drafted: Review opens what approving would make.
  const draftId = approval && question.action?.type === 'template_run' && typeof question.action.details?.draft_id === 'string'
    ? question.action.details.draft_id : null;
  // The answer that does something: the app's sentence, or why this reader cannot.
  const act = question.status === 'open' ? question.proposed_actions?.[0] ?? null : null;
  const actOff = !!act && question.can_answer && act.you_may_perform === false;
  const actWords = act ? (actOff ? act.you_cannot ?? null : act.sentence ?? null) : null;
  /** Whether this answer is the one that acts and is off for the reader. */
  const offFor = (answerChoice: string) => actOff && !!act && act.on_choice.toLowerCase() === answerChoice.toLowerCase();
  const actsOn = (answerChoice: string) => !!act && act.on_choice.toLowerCase() === answerChoice.toLowerCase() ? actionLineId : undefined;

  const label = group
    ? `Asked to ${group}`
    : approval
      ? (forYou ? 'Approval needed' : `Needs ${question.asked_to_name ?? 'a teammate'}'s approval`)
      : (forYou ? 'Waiting on you' : `Question for ${question.asked_to_name ?? 'a teammate'}`);
  const from = `${askedByYou ? 'You asked' : `From ${question.asked_by_name ?? 'a teammate'}`}${question.principal_name ? ` for ${question.principal_name}` : ''}`;
  // An approval leads with what will happen; its question is context, shown when it adds any.
  const headline = heldWrite?.headline ?? (approval ? question.action?.summary ?? question.question : question.question);
  // A held write's question repeats its headline and preview: Open shows them as rows instead.
  const context = approval && !heldWrite && question.question !== headline ? question.question : null;

  // The card shows its outcome line the moment the answer is sent (with a
  // quiet Saving mark), and the question reads as decided wherever it shows
  // ('in-place'): every count and Needs you list drops it in the same frame.
  // A refusal puts the question back open, and the toast says why.
  // One decision per tap: a second click before the first re-renders is dropped.
  const inFlight = useRef(false);
  const answer = async (decide?: 'approve' | 'reject') => {
    if (!decide && !canSend) return;
    // Approve only once every detail row has been on screen (security review, finding 4).
    if (decide === 'approve' && !readyToApprove) return;
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy('answer');
    setDeciding(decide ?? null);
    setError(null);
    const body: { choice?: string; text?: string } = {};
    if (decide) body.choice = decide;
    else if (choice !== null) body.choice = choice;
    if (text.trim()) body.text = text.trim();
    setResult(decidedView(question, teamMemberId ?? null, body));
    settle(await actions.answer(question, body, { optimistic: 'in-place' }));
    inFlight.current = false;
    setBusy(null);
    setDeciding(null);
  };

  const cancel = async () => {
    setBusy('cancel');
    setError(null);
    setResult({ ...question, status: 'cancelled' });
    settle(await actions.cancel(question, { optimistic: 'in-place' }));
    setBusy(null);
  };

  // Decided or withdrawn by someone else meanwhile ("Already answered by
  // Mia."): say so and drop the controls; the lists refetch and it leaves.
  function settle(outcome: ActionResult<QuestionView>) {
    if (outcome.status === 'done') setResult(outcome.data);
    else if (outcome.status === 'handled') { setResult(null); setClosed(outcome.message); }
    else {
      setResult(null);
      setError(outcome.message);
      // The card may have left a list while the answer was on its way: the toast says it wherever the person is.
      toast('error', outcome.message);
    }
  }
  // An answer sent before a reload (still in this browser's outbox): shown as on its way.
  const pending = usePending(question.id);

  // Clicks inside a board card must not open the task.
  const stop = compact
    ? { onClick: (e: React.MouseEvent) => e.stopPropagation(), onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation() }
    : {};

  const surface = forYou ? 'bg-amber-500/[0.10]' : 'bg-white/[0.04]';
  const wrapper = variant === 'hub' ? 'px-4 py-3 lg:px-5' : variant === 'band'
    ? 'px-4 py-3'
    : `${surface} ${compact ? 'mt-2 rounded-[10px] px-3 py-2.5' : 'rounded-xl p-3.5'}`;

  if (closed) {
    return (
      <div className={wrapper} role="status" {...stop}>
        <p className={`flex items-start gap-2 ${compact ? 'text-xs' : 'text-sm'} text-zinc-300`}>
          <Check size={compact ? 13 : 15} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="min-w-0 break-words">{closed}</span>
        </p>
      </div>
    );
  }

  // Decided here, or shown decided by this person's answer on its way from another card of the same question.
  const settled = result ?? (question.status === 'open' ? null : question);
  if (settled) {
    const result = settled;
    const yours = result.answered_by === teamMemberId;
    const line = result.status !== 'answered'
      ? (approval ? 'Approval request cancelled' : 'Question cancelled')
      : approval
        ? decisionLine(result, yours)
        : `${yours ? 'You answered' : 'Answered'}: ${answerLine(result)}`;
    // Approved, but the app could not do it (a held write the server turned down): never shown as a success.
    const failed = result.status === 'answered' && approval && result.decision === 'approved' && !!performedFailure(result);
    const Mark = failed ? AlertTriangle : Check;
    return (
      <div className={wrapper} role="status" {...stop}>
        <p className={`flex items-start gap-2 ${compact ? 'text-xs' : 'text-sm'} text-zinc-300`}>
          <Mark size={compact ? 13 : 15} className={`mt-0.5 flex-shrink-0 ${failed ? 'text-amber-300' : 'text-emerald-300'}`} aria-hidden="true" />
          <span className="min-w-0 break-words">{line}</span>
          <PendingMark pending={pending} />
        </p>
      </div>
    );
  }
  if (pending && pending.state !== 'failed') {
    return (
      <div className={wrapper} role="status" {...stop}>
        <p className={`flex items-start gap-2 ${compact ? 'text-xs' : 'text-sm'} text-zinc-300`}>
          <Check size={compact ? 13 : 15} className="mt-0.5 flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="min-w-0 break-words">{approval ? 'Your decision is on its way' : 'Your answer is on its way'}</span>
          <PendingMark pending={pending} />
        </p>
      </div>
    );
  }

  const header: ReactNode = (
    <div className={`flex items-center gap-2 ${compact ? 'text-[11px]' : 'text-xs'}`}>
      <Icon size={compact ? 13 : 14} className={forYou ? 'text-amber-300' : 'text-zinc-400'} aria-hidden="true" />
      <span className={`font-medium ${forYou ? 'text-amber-300' : 'text-zinc-300'}`}>{label}</span>
      <span className="ml-auto flex min-w-0 items-center gap-1 text-zinc-500">
        <span className="truncate">{from}</span>
        <span aria-hidden="true">·</span>
        <time dateTime={question.created_at} className="flex-shrink-0 tabular-nums">{timeAgo(question.created_at)}</time>
      </span>
    </div>
  );

  const placeLine = place && (question.task_title || question.project_name) ? (
    // Named only when the person may open it (the server leaves the title out otherwise).
    question.task_id && question.task_title && onOpenTask ? (
      <>
        <button
          type="button"
          onClick={() => onOpenTask(question.task_id!)}
          className="max-w-full truncate rounded text-left text-zinc-400 underline decoration-white/20 underline-offset-2 hover:text-brand-300 hover:decoration-brand-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          {question.task_title}
        </button>
        {section && <><span className="text-zinc-600" aria-hidden="true">·</span><span className="min-w-0 wrap-anywhere">{section}</span></>}
      </>
    ) : (
      <span className="truncate text-zinc-400">{question.task_title ?? question.project_name}</span>
    )
  ) : null;

  const contextText = context && (
    <p className={`whitespace-pre-wrap break-words text-zinc-400 ${compact ? 'mt-1 text-xs leading-relaxed line-clamp-4' : 'mt-1 text-sm leading-relaxed'}`}>
      {context}
    </p>
  );

  // What exactly is being approved: the action's type, and its details as
  // plain-text rows (text nodes only, so markup in them stays text). Long
  // details are cut to fit; Show all reveals every row whole, so a person
  // approving money or a client email can read every fact before deciding.
  const shortDetails = approval && !heldWrite ? approvalDetailRows(question.action) : null;
  const detailCount = approval ? approvalDetailCount(question.action) : 0;
  const details = approval && showAllDetails ? approvalDetailRows(question.action, { all: true }) : shortDetails;
  const detailList = details && details.rows.length > 0 && (
    <div className={`rounded-lg bg-white/[0.04] px-2.5 py-2 ${compact ? 'text-[11px]' : 'text-xs'}`}>
      <dl id={detailsId} className="space-y-1">
        {details.rows.map((row, index) => (
          <div key={`${row.key}-${index}`} className="flex min-w-0 gap-3">
            <dt className={`max-w-[40%] flex-shrink-0 text-zinc-500 ${showAllDetails ? 'break-words' : 'truncate'}`}>{row.key}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words text-zinc-200">{row.value}</dd>
          </div>
        ))}
      </dl>
      {shortDetails?.truncated && (
        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-zinc-500">
          {!showAllDetails && <span id={readHintId}>{details.hidden > 0 ? `${details.rows.length} of ${detailCount} shown. Read them all to approve.` : 'Some details are shortened. Read them in full to approve.'}</span>}
          <button
            type="button"
            aria-expanded={showAllDetails}
            aria-controls={detailsId}
            onClick={() => setShowAllDetails((open) => !open)}
            className="rounded font-medium text-brand-300 hover:text-brand-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {showAllDetails ? 'Show less' : `Show ${detailCount} details`}
          </button>
        </p>
      )}
    </div>
  );
  // The object in the other system it is about (a bill, a payment), opened
  // in a new tab: only a safe https link is shown.
  const externalHost = approval ? externalLinkHost(question.action) : null;
  // A held write's details are the app's own ids: Open shows what it changes, its risk and the whole preview instead.
  const heldPreview = !privatePhoto && heldWrite?.fullPreview && !actWords?.includes(heldWrite.fullPreview) ? heldWrite.fullPreview : null;
  const changeRows = more && (!privatePhoto || photo) && question.write_review?.rows;
  const heldRows = heldWrite && ([
    heldWrite.target && { key: 'Changes', value: heldWrite.target },
    heldWrite.risk && { key: 'Risk', value: photo ? 'Shared outside this chat' : heldWrite.risk },
    !changeRows && heldPreview && { key: 'Preview', value: heldWrite.requiresReview && !more ? heldWrite.preview : heldPreview },
  ].filter(Boolean) as { key: string; value: string }[]);
  const heldWarning = heldWrite?.warning && <p className="mt-1 break-words text-xs text-amber-300">{heldWrite.warning}</p>;
  const heldText = heldWrite && heldRows && (
    <>
      <dl className={`rounded-lg bg-white/[0.04] px-2.5 py-2 ${compact ? 'mt-2 text-[11px]' : 'mt-3 text-xs'} space-y-1`}>
        {heldRows.map((row) => (
          <div key={row.key} className="flex min-w-0 gap-3">
            <dt className="w-16 flex-shrink-0 text-zinc-500">{row.key}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-words text-zinc-200">{row.value}</dd>
          </div>
        ))}
        {photo && photoId && (
          <div className="min-w-0 space-y-1 border-t border-white/[0.06] pt-2">
            <dt className="flex items-center justify-between gap-2 text-zinc-400">
              Photo to share
              {(photoView === 'fit' || photoView === 'actual') && (
                <Button type="button" size="sm" variant="ghost"
                  onClick={() => setImageStatus({ id: photoId, view: photoView === 'fit' ? 'actual' : 'fit' })}>
                  {photoView === 'fit' ? 'Actual size' : 'Fit photo'}
                </Button>
              )}
            </dt>
            <dd className="min-w-0">
              <div className="max-h-96 overflow-auto rounded-lg" tabIndex={photoView === 'actual' ? 0 : undefined}>
                <Image key={photoId} unoptimized width={480} height={280} alt="Private chat photo selected for sharing"
                  onLoad={({ currentTarget: img }) => setImageStatus({ id: photoId,
                    view: img.naturalWidth > img.clientWidth || img.naturalHeight > img.clientHeight ? 'fit' : 'original' })}
                  onError={() => setImageStatus({ id: photoId, view: 'failed' })}
                  className={photoView === 'actual' ? 'h-auto w-auto max-w-none' : 'max-h-64 w-auto max-w-full rounded-lg object-contain'}
                  src={`/api/workspace/app-chat/messages/${photo.message}/files/${photo.index}`} />
              </div>
              {photoView === 'failed' && <p role="alert" className="mt-1 text-xs text-amber-300">Photo unavailable. Refresh the page to try again, or decline.</p>}
            </dd>
          </div>
        )}
        {changeRows && changeRows.map(({ label, value }, index) => (
          <div key={index} className="min-w-0 border-t border-white/[0.06] pt-1.5">
            <dt className="break-words text-zinc-400">{label}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words font-medium text-white">{value}</dd>
          </div>
        ))}
      </dl>
      {heldWarning}
      {question.can_answer && heldWrite.blocked && more && (
        <p role="alert" className="mt-1 text-xs text-amber-300">Some changes couldn’t be verified. Ask the agent for a clearer request or decline this one.</p>
      )}
      {question.can_answer && heldWrite.unavailable && more && (
        <p role="alert" className="mt-1 text-xs text-amber-300">The full request couldn’t be verified. Reload the details before approving.</p>
      )}
    </>
  );
  const actionText = heldWrite ? heldText : approval && question.action && (
    <div className={compact ? 'mt-2 space-y-2' : 'mt-3 space-y-2'}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className={`inline-flex max-w-full items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-zinc-300 ${compact ? 'text-[11px]' : 'text-xs'}`}>
          <span className="truncate">{approvalTypeLabel(question.action.type)}</span>
        </span>
        {externalHost && (
          <Tooltip content={question.action.external_id ? `${question.action.external_id} in ${externalHost}` : ''} disabled={!question.action.external_id}>
            <a
              href={question.action.external_url}
              target="_blank"
              rel="noopener noreferrer"
              className={`inline-flex max-w-full items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.04] px-2.5 py-1 text-brand-300 hover:bg-white/[0.08] hover:text-brand-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${compact ? 'text-[11px]' : 'text-xs'}`}
            >
              <span className="truncate">Open in {externalHost}</span>
              <ExternalLink size={12} aria-hidden="true" className="flex-shrink-0" />
            </a>
          </Tooltip>
        )}
      </div>
      {detailList && (compact ? (
        <details className="group">
          <summary className="cursor-pointer rounded text-zinc-400 hover:text-zinc-200 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 text-[11px]">
            Details ({(details?.rows.length ?? 0) + (details?.hidden ?? 0)})
          </summary>
          <div className="mt-1.5">{detailList}</div>
        </details>
      ) : detailList)}
    </div>
  );

  const questionText = (
    <>
      <p className={`whitespace-pre-wrap break-words text-white ${compact ? 'mt-1.5 text-xs leading-relaxed line-clamp-4' : 'mt-2 text-sm leading-relaxed'}`}>
        {headline}
      </p>
      {contextText}
      {actionText}
    </>
  );

  const actionLine = actWords && (
    <p id={actionLineId} className={`flex items-start gap-1.5 ${compact ? 'mt-2 text-[11px]' : 'mt-2 text-xs'} ${actOff ? 'text-zinc-400' : 'text-zinc-200'}`}>
      <CornerDownRight size={compact ? 12 : 13} className={`mt-px flex-shrink-0 ${actOff ? 'text-zinc-500' : 'text-amber-300'}`} aria-hidden="true" />
      <span className="min-w-0 break-words">{actWords}</span>
    </p>
  );

  const choiceButtons = choices.length > 0 && (
    <div className={`flex flex-wrap gap-1.5 ${compact ? 'mt-2' : 'mt-3'}`} role={question.can_answer ? 'group' : undefined} aria-label={question.can_answer ? 'Choices' : undefined}>
      {choices.map((option) => {
        const picked = choice === option;
        const base = `inline-flex max-w-full items-center gap-1 rounded-lg border px-2.5 py-1 ${compact ? 'text-[11px]' : 'text-xs'} transition-colors`;
        if (!question.can_answer) {
          return <span key={option} className={`${base} border-white/[0.08] bg-white/[0.04] text-zinc-300`}><span className="truncate">{option}</span></span>;
        }
        return (
          <button
            key={option}
            type="button"
            aria-pressed={picked}
            aria-describedby={actsOn(option)}
            disabled={offFor(option)}
            onClick={() => setChoice(picked ? null : option)}
            className={`${base} focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50 ${
              picked
                ? 'border-brand-500/50 bg-brand-500/20 text-brand-200'
                : 'border-white/[0.08] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            {picked && <Check size={12} aria-hidden="true" />}
            <span className="truncate">{option}</span>
          </button>
        );
      })}
    </div>
  );

  // A drafted template run is approved in its review, where the tasks it makes are listed.
  const reviewButton = draftId && (
    <Button type="button" size="sm" icon={<Eye size={13} aria-hidden="true" />} onClick={() => setReviewing(true)}>
      {question.can_answer ? 'Review and approve' : 'Review'}
    </Button>
  );
  const reviewPanel = draftId && reviewing && (
    <TemplateDraftReviewPanel draftId={draftId} approval={question} onClose={() => { setReviewing(false); invalidateTables(['questions']); }} />
  );

  /** The answer box and buttons; `extra` joins the button row (the hub's Less), so it never takes a row of its own. */
  const renderControls = (extra?: ReactNode) => (question.can_answer || question.can_cancel || draftId || extra) && (
    <>
      {question.can_answer && (words || approval) && (
        <Textarea
          value={text}
          onChange={setText}
          placeholder={approval ? 'Add a note (optional)' : choices.length > 0 ? 'Or answer in your own words' : 'Write your answer'}
          aria-label={approval ? 'Note with your decision' : choices.length > 0 ? 'Answer in your own words' : 'Your answer'}
          rows={1}
          autoResize
          maxHeight={compact ? 96 : 160}
          maxLength={ANSWER_MAX}
          className={compact ? 'mt-2' : 'mt-3'}
          onKeyDown={(e) => {
            // An approval is decided with a button, never by a shortcut.
            if (!approval && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void answer();
            }
          }}
        />
      )}
      {error && <p className="mt-2 text-xs text-red-300" role="alert">{error}</p>}
      <div className={`flex flex-wrap items-center gap-2 ${compact ? 'mt-2' : 'mt-3'}`}>
        {reviewButton}
        {question.can_answer && approval && (
          <>
            {!draftId && heldWrite && !more && heldWrite.requiresReview ? (
              <Button type="button" size="sm" variant="secondary" aria-expanded={false} onClick={() => setMore(true)}>Review details</Button>
            ) : !draftId && (heldWrite?.unavailable || heldWrite?.blocked) ? (
              <Button type="button" size="sm" variant="secondary" disabled={!!busy} onClick={() => invalidateTables(['questions'])}>Reload details</Button>
            ) : !draftId && (
              <Button type="button" size="sm" onClick={() => void answer('approve')} disabled={!!busy || offFor('approve') || !readyToApprove} aria-describedby={readyToApprove ? actsOn('approve') : readHintId}>
                {deciding === 'approve' ? 'Approving' : 'Approve'}
              </Button>
            )}
            <Button type="button" size="sm" variant="secondary" onClick={() => void answer('reject')} disabled={!!busy}>
              {heldWrite ? (deciding === 'reject' ? 'Declining' : 'Decline') : (deciding === 'reject' ? 'Rejecting' : 'Reject')}
            </Button>
          </>
        )}
        {question.can_answer && !approval && (
          <Button type="button" size="sm" onClick={() => void answer()} disabled={!canSend || (choice !== null && offFor(choice))}>
            {busy === 'answer' ? 'Sending answer' : 'Answer'}
          </Button>
        )}
        {question.can_cancel && (
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmCancel(true)} disabled={!!busy}>
            {busy === 'cancel' ? 'Cancelling' : approval ? 'Cancel request' : 'Cancel question'}
          </Button>
        )}
        {extra}
        {question.expires_at && (
          <span className="ml-auto text-[11px] text-zinc-500 tabular-nums">{expiresLabel(question.expires_at)}</span>
        )}
      </div>
    </>
  );
  const controls = renderControls();

  const dialog = (
    <ConfirmDialog
      isOpen={confirmCancel}
      onClose={() => setConfirmCancel(false)}
      onConfirm={() => void cancel()}
      title={approval ? 'Cancel this approval request?' : 'Cancel this question?'}
      message={`${group ? question.asked_to_group_name ?? 'The group' : question.asked_to_name ?? 'They'} will no longer be asked, and the ${approval ? 'request' : 'question'} cannot be reopened.`}
      confirmLabel={approval ? 'Cancel request' : 'Cancel question'}
      variant="danger"
    />
  );

  if (variant === 'hub') {
    // One line to read, one tap to answer: a choice sends at once, an
    // approval is Approve or Reject; the context, every detail, a written
    // answer and Cancel wait behind More (owner critique A23).
    const quickChoice = async (option: string) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy('answer');
      setError(null);
      settle(await actions.answer(question, { choice: option }, { optimistic: 'in-place' }));
      inFlight.current = false;
      setBusy(null);
    };
    const hasMore = !!context || !!actionText || words || question.can_cancel || !!question.expires_at;
    const waited = review ? timeAgo(question.created_at) : waitedWords(question.created_at);
    // A one-tap answer only once the whole ask is on screen: a longer one is read in full first.
    const readFirst = clamped && question.can_answer;
    // The optional decision note and full details are in Open.
    const heldActions: RowAction[] = heldWrite ? [
      { label: 'Open', icon: <PanelTopOpen size={14} aria-hidden="true" />, onClick: () => setMore(true) },
      ...(menuActions ?? []).map((action, index) => (index === 0 ? { ...action, divider: true } : action)),
    ] : [];
    const rowMenu = heldWrite
      ? <RowActionsMenu label="Actions" icon={<MoreHorizontal size={16} aria-hidden="true" />} actions={heldActions} />
      : menu;
    return (
      <div className={dense ? 'px-3 py-2.5' : 'px-4 py-3 lg:px-5'}>
        <div className="flex items-start gap-3">
          {lead ?? (
            <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-amber-500/[0.14] text-amber-300">
              <Icon size={15} aria-hidden="true" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p ref={headlineRef} className={`whitespace-pre-wrap break-words text-sm font-medium text-white ${more || heldWrite ? '' : 'line-clamp-2'}`} title={more ? undefined : headline}>{headline}</p>
            {heldWrite ? (
              <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
                {!more && heldPreview && <span className="w-full break-words text-zinc-300">{heldWrite.preview}</span>}
                {heldWrite.risk && <><span className="text-zinc-400">{heldWrite.risk}</span><span className="text-zinc-600" aria-hidden="true">·</span></>}
                <time dateTime={question.created_at} className="flex-shrink-0 tabular-nums" title={formatFull(question.created_at)}>{waited}</time>
                {placeLine && <><span className="text-zinc-600" aria-hidden="true">·</span>{placeLine}</>}
              </p>
            ) : (
            <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
              <span className="flex-shrink-0 font-medium text-zinc-300">{question.asked_by_name ?? 'An agent'}</span>
              {/* "Waiting on you" is already the wait line's own words: said once. */}
              {!(forYou && !approval && !group) && (
                <>
                  <span className="text-zinc-600" aria-hidden="true">·</span>
                  <span className={`flex-shrink-0 ${forYou ? 'text-amber-300' : ''}`}>{label}</span>
                </>
              )}
              <span className="text-zinc-600" aria-hidden="true">·</span>
              {/* The wait reads the same on every Needs you row: plain muted ink. */}
              <time dateTime={question.created_at} className="flex-shrink-0 tabular-nums" title={formatFull(question.created_at)}>{waited}</time>
              {placeLine && <><span className="text-zinc-600" aria-hidden="true">·</span>{!review && question.task_title && <span className="flex-shrink-0">Unblocks</span>}{placeLine}</>}
            </p>
            )}
            {more ? (
              <>
                {contextText}
                {actionText}
                {choiceButtons}
                {actionLine}
                {renderControls(<Button type="button" size="sm" variant="ghost" aria-expanded onClick={() => { setImageStatus(null); setMore(false); }}>Less</Button>)}
              </>
            ) : (
              <>
                {heldWarning}
                {actionLine}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {readFirst ? (
                    <Button type="button" size="sm" variant="secondary" aria-expanded={false} onClick={() => setMore(true)}>Read and answer</Button>
                  ) : (
                    <>
                      {reviewButton}
                      {question.can_answer && approval && !draftId && (readyToApprove ? (
                        <Button type="button" size="sm" onClick={() => void answer('approve')} disabled={!!busy || offFor('approve')} aria-describedby={actsOn('approve')}>{deciding === 'approve' ? 'Approving' : 'Approve'}</Button>
                      ) : heldWrite ? (
                        <Button type="button" size="sm" variant="secondary" aria-expanded={false} onClick={() => setMore(true)}>Review details</Button>
                      ) : (
                        // A long list of what is approved is read in full first: More opens every row.
                        <Button type="button" size="sm" aria-expanded={false} onClick={() => { setMore(true); setShowAllDetails(true); }}>Read all {detailCount} and approve</Button>
                      ))}
                      {question.can_answer && approval && (
                        <Button type="button" size="sm" variant="secondary" onClick={() => void answer('reject')} disabled={!!busy}>
                          {heldWrite ? (deciding === 'reject' ? 'Declining' : 'Decline') : (deciding === 'reject' ? 'Rejecting' : 'Reject')}
                        </Button>
                      )}
                      {question.can_answer && !approval && choices.map((option) => (
                        <Button key={option} type="button" size="sm" variant="secondary" onClick={() => void quickChoice(option)} disabled={!!busy || offFor(option)} aria-describedby={actsOn(option)} className="max-w-full">
                          <span className="truncate">{option}</span>
                        </Button>
                      ))}
                      {question.can_answer && !approval && choices.length === 0 && (
                        <Button type="button" size="sm" variant="secondary" onClick={() => setMore(true)}>Reply</Button>
                      )}
                      {hasMore && !heldWrite && (
                        <Button type="button" size="sm" variant="ghost" aria-expanded={false} onClick={() => setMore(true)}>More</Button>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
            {!more && error && <p className="mt-2 text-xs text-red-300" role="alert">{error}</p>}
          </div>
          {rowMenu && <div className="-mr-1.5 -mt-1 flex-shrink-0">{rowMenu}</div>}
        </div>
        {dialog}
        {reviewPanel}
      </div>
    );
  }

  if (variant === 'band') {
    return (
      <div className={wrapper}>
        <div className="flex items-start gap-3">
          <span className="w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 bg-amber-500/15 text-amber-300">
            <Icon size={15} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="whitespace-pre-wrap break-words text-sm font-medium text-white">{headline}</p>
            {contextText}
            {actionText}
            <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
              <span className={`flex-shrink-0 font-medium ${forYou ? 'text-amber-300' : 'text-zinc-300'}`}>{label}</span>
              <span className="text-zinc-600" aria-hidden="true">·</span>
              <span className="flex-shrink-0">{from}</span>
              {placeLine && <><span className="text-zinc-600" aria-hidden="true">·</span>{placeLine}</>}
              <span className="text-zinc-600" aria-hidden="true">·</span>
              <time dateTime={question.created_at} className="flex-shrink-0 tabular-nums">{timeAgo(question.created_at)}</time>
              {question.expires_at && !question.can_answer && !question.can_cancel && (
                <><span className="text-zinc-600" aria-hidden="true">·</span><span className="flex-shrink-0 tabular-nums">{expiresLabel(question.expires_at)}</span></>
              )}
            </p>
            {choiceButtons}
            {actionLine}
            {controls}
          </div>
        </div>
        {dialog}
        {reviewPanel}
      </div>
    );
  }

  return (
    <div className={wrapper} {...stop}>
      {header}
      {questionText}
      {choiceButtons}
      {actionLine}
      {controls}
      {dialog}
      {reviewPanel}
    </div>
  );
}
