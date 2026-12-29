'use client';

import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { Check, ChevronDown, Copy, Folder, ListChecks, MessageCircleQuestion, Reply, RotateCcw, TriangleAlert, X } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Fold } from '@/components/ui/Fold';
import { IconButton } from '@/components/ui/IconButton';
import { Pill } from '@/components/ui/Pill';
import { toast } from '@/components/ui/Toast';
import { Tooltip } from '@/components/ui/Tooltip';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { writeClipboard } from '@/lib/clipboard';
import { ICONS } from '@/lib/icons';
import { ANSWER_MAX, decisionsOf, type DecisionPick } from '@/lib/communications/inbox-decisions';
import type { InboxPlanItem, InboxQuestion, InboxTriage, StartedWork } from '@/lib/communications/inbox-types';
import { formatAgo, formatFull } from '@/lib/time-format';
import { AgentTag, CardSummary, FOCUS, LINK, Working } from './AgentFace';
import { KindMark, PlanList } from './PlanList';
import { ReplyBox } from './ReplyBox';
import { addedHere, claimedName, filedWords, leftWords, lineText, quietWords, replyTo, type Added } from './plan-words';
import { doubtedMessage, isSettled, readyReply } from './status';
import type { AssistantCardProps, PlanActions } from './types';

/**
 * The assistant on a conversation: one card, whatever it holds. What it made
 * of the email, its question, the one plan waiting to be approved, what they
 * asked, the reply it wrote and what came of it all. Its bottom row is always
 * in the same place. Someone who may only read sees the same words, with no
 * ticks and no buttons.
 */
export function AssistantCard({ detail, actions, onHighlight, onShowInTranscript, onAsk, canDraft }: AssistantCardProps) {
  const { plan, canAct, busy } = actions;
  const agentIds = useMemo(() => new Set(actions.people.filter((person) => person.agent).map((person) => person.id)), [actions.people]);
  const applied = plan?.added;
  const added = useMemo(() => addedHere(detail, applied ?? [], agentIds), [detail, applied, agentIds]);
  // While the ticks fill in, the card is still the plan that was approved.
  const settled = isSettled(detail) && !actions.going;
  const notApproved = settled && !added && !plan?.count ? plan?.left.filter((item) => !item.replaced).length ?? 0 : 0;
  // What a fold closes over stays drawn while it closes.
  const shownLeft = useKept(notApproved, notApproved > 0);
  const lines = useKept(plan?.waiting ?? null, !!plan?.waiting.length);
  const shownAdded = useKept(added, !!added);
  const focus = useKeptFocus();
  if (!plan) return null;

  const agent = plan.agent?.name ?? detail.inbox.handler?.name ?? 'The agent';
  const avatar = actions.people.find((person) => person.id === plan.agent?.id)?.avatar;
  const asker = detail.ask_agent;
  const canAsk = asker !== null && (canAct || !!asker);
  const meeting = detail.channel === 'meeting';
  const waits = plan.count > 0;
  const reply = readyReply(detail);
  const copied = !!reply?.copied_at;
  // Marked as replied (or settled), the reply is only there to read and copy again.
  const replyOpen = !!reply && !settled && !actions.answered;
  const writing = detail.reply_draft?.status === 'requested';
  const doubted = doubtedMessage(detail);
  const fake = detail.messages[detail.messages.length - 1]?.trust.check?.verdict === 'fake';
  // Who sent it is settled first: nothing the email asks for matters until then.
  const asking = plan.questionOn && !doubted ? detail.messages.find((message) => message.id === plan.questionOn)?.triage ?? null : null;
  const asked = reply || settled || actions.answered ? [] : plan.asked;
  const filed = filedWords(plan.added);
  // Nothing in the card yet but its words: it was not read, or nothing was needed.
  const bare = !waits && !added && !doubted && !asking && !asked.length && !reply && !writing;
  const unread = !!detail.unread;
  const draftable = canDraft && canAct && !reply && !writing;
  const to = replyTo(detail);

  const copyReply = async (): Promise<boolean> => {
    if (!reply) return false;
    if (!(await writeClipboard(reply.body))) {
      toast('error', 'Could not copy it. Select the words and copy them yourself.');
      return false;
    }
    toast('success', meeting || !to ? 'Copied. Paste it into your own email.' : `Copied. Paste it into your own email to ${to}.`);
    actions.copied();
    return true;
  };
  // Reading it now: what was made of it before, or that it waits to be read, is no longer so.
  const rereading = !!busy && (!plan.summary || detail.messages[detail.messages.length - 1]?.status === 'new');
  const main = waits || added ? plan.summary : rereading ? null : quietWords(detail);

  const replyButton = (variant: 'primary' | 'secondary') => (copied
    ? <Button size="sm" variant={variant} disabled={actions.saving} onClick={actions.replied} icon={<Check size={13} aria-hidden="true" />}>{meeting ? 'I sent it' : 'I replied'}</Button>
    : <Button size="sm" variant={variant} onClick={() => void copyReply()} icon={<Copy size={13} aria-hidden="true" />}>{meeting ? 'Copy email' : 'Copy reply'}</Button>);
  const draftButton = (variant: 'primary' | 'secondary' | 'ghost', className = '') => (
    <Button size="sm" variant={variant} className={className} disabled={actions.saving} aria-label={meeting ? 'Draft email' : 'Draft reply'} onClick={actions.draft}
      icon={<Reply size={13} className={waits ? '@max-[300px]:hidden' : ''} aria-hidden="true" />}>Draft</Button>
  );

  // The bottom row, in the order a person settles things. Done with nothing approved, it is gone.
  const over = settled && !added && !waits;
  const row: ReactNode[] = [];
  if (canAct) {
    if (doubted) {
      row.push(
        <Button key="fake" size="sm" disabled={actions.saving} onClick={() => actions.senderIs('fake')}>It’s fake</Button>,
        <Button key="real" size="sm" variant="secondary" disabled={actions.saving} onClick={() => actions.senderIs('real')}>It’s real</Button>,
      );
    }
    if (waits) {
      row.push(
        <Button key="approve" size="sm" variant={doubted || asking ? 'secondary' : 'primary'} disabled={!actions.ticked.length || actions.going} onClick={actions.approve}
          icon={<Check size={13} className="@max-[300px]:hidden" aria-hidden="true" />}>Approve{actions.ticked.length ? ` ${actions.ticked.length}` : ''}</Button>,
      );
    }
    if (replyOpen) row.push(<span key="reply" className="contents">{replyButton(waits || doubted || asking ? 'secondary' : 'primary')}</span>);
    // Approved, and they still wait for an answer: that is what is left to do.
    if (asked.length > 0 && !waits && draftable) row.push(<span key="draft-first" className="contents">{draftButton('primary')}</span>);
    if ((bare || unread) && !busy && !settled && !fake && detail.inbox.handler) {
      row.push(
        <Button key="plan" size="sm" variant={unread && !waits ? 'primary' : 'secondary'} disabled={actions.saving} onClick={actions.makePlan} icon={<ListChecks size={13} aria-hidden="true" />}>Make a plan</Button>,
      );
    }
  }
  if (canAsk && !over) {
    const name = asker?.name ?? agent;
    row.push(
      <Button key="ask" size="sm" variant="ghost" onClick={onAsk} icon={<ICONS.agent size={14} className={waits ? '@max-[300px]:hidden' : ''} aria-hidden="true" />}>Ask {name}</Button>,
    );
  }
  if (draftable && !asked.length && !bare && !over) row.push(<span key="draft" className="contents">{draftButton('ghost', 'ml-auto')}</span>);

  return (
    <section {...focus} data-agent-card="" tabIndex={-1} aria-label={`${agent} on this ${meeting ? 'meeting' : 'email'}`}
      className="@container mt-4 min-w-0 scroll-mb-4 rounded-xl border border-brand-400/[0.14] bg-brand-500/[0.035] outline-none sm:ml-9">
      <div className="px-3 pb-3 pt-3 sm:px-4 sm:pt-3.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Avatar name={agent} id={plan.agent?.id} src={avatar} size="xs" className={unread && bare ? 'opacity-60' : ''} />
          <span className="min-w-0 truncate text-sm font-semibold text-white">{agent}</span>
          <AgentTag />
          {plan.updated && !busy && <Pill tone="info">Updated</Pill>}
          {busy && <span className="text-xs"><Working text={busy} /></span>}
          {plan.at && (
            <Tooltip content={formatFull(plan.at)} className="ml-auto">
              <time dateTime={plan.at} className="whitespace-nowrap text-xs tabular-nums text-zinc-400">{formatAgo(plan.at).replace(' ago', '')}</time>
            </Tooltip>
          )}
        </div>

        {main && <CardSummary text={main} />}
        {unread && (waits || added) && <p className="mt-2 text-sm leading-relaxed text-amber-300">{detail.unread!.reason}</p>}

        {doubted && (
          <p className="mt-2 text-sm font-medium text-white">Is it really from {claimedName(detail) ?? 'who it says'}?</p>
        )}
        {asking && <Question key={asking.id} triage={asking} actions={actions} agent={agent} onAsk={canAsk ? onAsk : null} />}

        {/* Approved, the plan folds into one line; what waits after that waits on its own under it. */}
        <Fold open={!!added}>
          {shownAdded && <AddedLine added={shownAdded} actions={actions} />}
        </Fold>
        {/* Wider than its words by the lines' own margin, so their highlight and focus rings are not cut. */}
        <Fold open={waits} className="-mx-2">
          {lines && <div className="px-2 pt-2.5"><PlanList lines={lines} actions={actions} onHighlight={onHighlight} onShowInTranscript={onShowInTranscript} /></div>}
        </Fold>
        <Fold open={notApproved > 0}>
          {shownLeft !== null && <p className="pt-2.5 text-sm text-zinc-400">{leftWords(shownLeft)}</p>}
        </Fold>
        {plan.failed.length > 0 && (
          <ul className="mt-2 space-y-1.5" aria-label="Did not go through">
            {plan.failed.map((item) => <FailedLine key={item.id} item={item} actions={actions} />)}
          </ul>
        )}

        {asked.map((point, index) => (
          <div key={point.id} className="mt-1.5 flex items-start gap-2.5 text-sm leading-5 text-zinc-100">
            <MessageCircleQuestion size={16} className="ml-px mt-2 flex-shrink-0 text-amber-300" aria-hidden="true" />
            <p className="min-w-0 flex-1 break-words py-1.5 [overflow-wrap:anywhere]"><span className="text-zinc-400">{point.who.trim().split(/\s+/)[0]} asked:</span> {point.what}</p>
            {/* One reply answers them all, so it is offered once. */}
            {index === 0 && waits && draftable && draftButton('secondary', 'flex-shrink-0')}
          </div>
        ))}
        {filed && (
          <p className="mt-2 flex items-start gap-2.5 text-xs leading-5 text-zinc-400">
            <Folder size={14} className="ml-0.5 mt-[3px] flex-shrink-0 text-zinc-500" aria-hidden="true" />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">{filed}</span>
          </p>
        )}
        {reply && (
          <ReplyBox text={reply.body} title={meeting ? 'Follow-up' : 'Reply'} showTitle={waits || !!added} avoided={reply.avoided_phrases}
            onCopy={copied || !replyOpen || !canAct ? copyReply : undefined} />
        )}
        {detail.reply_draft?.status === 'failed' && !settled && (
          <p className="mt-2 flex items-start gap-2 text-xs leading-5 text-red-300">
            <TriangleAlert size={13} className="mt-[3px] flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0">The {meeting ? 'email' : 'reply'} wasn’t written: {detail.reply_draft.failure ?? 'no reason given'}</span>
          </p>
        )}

        {actions.note && !busy && (
          <p role="status" className="mt-3 border-t border-white/[0.05] pt-3 text-sm leading-relaxed text-zinc-200">
            {actions.note.text}{actions.note.undo && <>{' '}<button type="button" onClick={actions.note.undo} className={LINK}>Undo</button></>}
          </p>
        )}
        {actions.habit && canAct && !busy && <Habit habit={actions.habit} agent={agent} onAnswer={actions.answerHabit} />}
      </div>

      {(row.length > 0 || actions.started) && (
        <div className="border-t border-white/[0.06] px-2.5 py-2 sm:px-3.5">
          <div className="flex min-h-9 flex-wrap items-center gap-1.5 p-0.5 @max-[300px]:gap-0.5 [&_button]:whitespace-nowrap pointer-coarse:[&_button]:min-h-9 @max-[300px]:[&_button]:px-2!">
            {actions.started ? <StartedQuestion started={actions.started} approved={added?.approved.length ?? 0} actions={actions} /> : row}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Pressing a button here often makes it go away (Approve, Undo). Somebody on
 * the keyboard then stays on the card instead of starting over from the top.
 */
function useKeptFocus() {
  const card = useRef<HTMLElement>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onClickCapture = (event: MouseEvent) => {
    const button = (event.target as Element).closest('button');
    window.clearTimeout(timer.current);
    if (!button || document.activeElement !== button) return;
    let left = 20;
    // Until what it did shows: its fold closes, or the server answers.
    const look = () => {
      const at = document.activeElement;
      if (!at || at === document.body) card.current?.focus({ preventScroll: true });
      else if (at === button && (left -= 1) > 0) timer.current = window.setTimeout(look, 100);
    };
    timer.current = window.setTimeout(look, 100);
  };
  return { ref: card, onClickCapture };
}

/** The last value while something shows it, so what closes keeps its words until it has closed. */
function useKept<T>(value: T, showing: boolean): T | null {
  const [kept, setKept] = useState<T | null>(showing ? value : null);
  if (showing && kept !== value) setKept(value);
  return showing ? value : kept;
}

/** "3 tasks added, 1 date moved": what came of it, each a link, with one Undo for the lot. */
function AddedLine({ added, actions }: { added: Added; actions: PlanActions }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="pt-2.5">
      <div className="flex items-start gap-3">
        <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className={`inline-flex min-w-0 items-start gap-2 rounded text-left text-sm leading-5 text-zinc-200 ${FOCUS}`}>
          <Check size={15} className="mt-0.5 flex-shrink-0 text-emerald-300" aria-hidden="true" />
          <span className="min-w-0">{added.words}</span>
          <ChevronDown size={14} className={`mt-[3px] flex-shrink-0 text-zinc-400 transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
        {actions.canAct && !actions.started && (
          <button type="button" disabled={actions.saving} onClick={() => actions.undoApprove()} className={`${LINK} flex-shrink-0 text-xs leading-5 disabled:opacity-50`}>Undo</button>
        )}
      </div>
      <Fold open={open}>
        <ul className="pl-[23px] pt-1">
          {added.things.map((thing) => (
            <li key={thing.key} className="flex items-start gap-2 py-1 text-sm leading-5">
              <KindMark kind={thing.kind} />
              {thing.href
                ? <Link href={thing.href} className={`min-w-0 break-words rounded text-zinc-200 underline decoration-white/20 underline-offset-2 [overflow-wrap:anywhere] hover:text-brand-300 ${FOCUS}`}>{thing.text}</Link>
                : <span className="min-w-0 break-words text-zinc-200 [overflow-wrap:anywhere]">{thing.text}</span>}
            </li>
          ))}
        </ul>
      </Fold>
    </div>
  );
}

/** Something that did not go through: why, and another try. */
function FailedLine({ item, actions }: { item: InboxPlanItem; actions: PlanActions }) {
  const text = lineText(item);
  return (
    <li className="flex items-start gap-2.5 text-sm leading-5">
      <TriangleAlert size={15} className="ml-px mt-0.5 flex-shrink-0 text-red-300" aria-hidden="true" />
      <p className="min-w-0 flex-1 break-words text-zinc-200 [overflow-wrap:anywhere]">
        {text}
        <span className="block text-xs text-red-300">Did not go through: {item.error ?? 'no reason given'}</span>
      </p>
      {actions.canAct && (
        <span className="flex flex-shrink-0 items-center">
          <Button size="sm" variant="ghost" onClick={() => actions.retry(item)} aria-label={`Try again: ${text}`} icon={<RotateCcw size={13} aria-hidden="true" />}>Try again</Button>
          <IconButton size="sm" label={`Leave out: ${text}`} icon={<X />} onClick={() => actions.leaveOut(item)} />
        </span>
      )}
    </li>
  );
}

/**
 * The agent's own question. One question answers with a press; several are
 * picked and sent together, since the agent reads them as one answer.
 * Anything else is said in the chat, or right here where there is no chat.
 */
function Question({ triage, actions, agent, onAsk }: { triage: InboxTriage; actions: PlanActions; agent: string; onAsk: (() => void) | null }) {
  const { questions } = useMemo(() => decisionsOf(triage), [triage]);
  const [picked, setPicked] = useState<number[]>(() => questions.map((question) => question.recommended));
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const many = questions.length > 1;
  // Several at once need an option each to press; without them the answer is in words.
  const pressable = questions.every((question) => question.options.length > 0);
  const send = (picks: DecisionPick[]) => { if (!actions.saving) actions.answer(picks); };
  const inWords = () => (onAsk ? onAsk() : setTyping(true));
  const option = (question: InboxQuestion, index: number, pressed: boolean | undefined, onPress: () => void, primary: boolean) => (
    <Button key={index} size="sm" variant={primary ? 'primary' : 'secondary'} aria-pressed={pressed} disabled={actions.saving} onClick={onPress} className="max-w-full text-left">{question.options[index].label}</Button>
  );
  return (
    <div className="mt-2 space-y-3">
      {questions.map((question, index) => (
        <div key={index} role="group" aria-label={question.question}>
          <p className="break-words text-sm font-medium text-white [overflow-wrap:anywhere]">{question.question}</p>
          {question.why && <p className="mt-0.5 text-xs leading-5 text-zinc-400">{question.why}</p>}
          {question.options.some((choice) => choice.detail) && (
            <ul className="mt-1 text-xs leading-5 text-zinc-400">
              {question.options.map((choice, n) => choice.detail && <li key={n}><span className="text-zinc-300">{choice.label}:</span> {choice.detail}</li>)}
            </ul>
          )}
          {actions.canAct && pressable && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {question.options.map((_, n) => (many
                ? option(question, n, picked[index] === n, () => setPicked((all) => all.map((value, i) => (i === index ? n : value))), picked[index] === n)
                : option(question, n, undefined, () => send([{ option: n }]), n === question.recommended)))}
              {!many && <Button size="sm" variant="ghost" disabled={actions.saving} onClick={inWords}>Something else</Button>}
            </div>
          )}
        </div>
      ))}
      {actions.canAct && many && pressable && (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" disabled={actions.saving} onClick={() => send(picked.map((n) => ({ option: n })))}>Send answers</Button>
          <Button size="sm" variant="ghost" disabled={actions.saving} onClick={inWords}>Something else</Button>
        </div>
      )}
      {actions.canAct && !pressable && !typing && <Button size="sm" onClick={inWords}>Answer</Button>}
      {typing && (
        <div className="space-y-2">
          <Textarea label="Your answer" value={text} onChange={setText} rows={2} autoResize maxHeight={160} maxLength={ANSWER_MAX / 2} placeholder={`Tell ${agent} what to do`} disabled={actions.saving} />
          <Button size="sm" disabled={actions.saving || !text.trim()} onClick={() => send(questions.map((_, index) => (index === 0 || !pressable ? { other: text } : { option: picked[index] })))}>Send</Button>
        </div>
      )}
    </div>
  );
}

/** Undo, once somebody already works on what it would take back. */
function StartedQuestion({ started, approved, actions }: { started: StartedWork[]; approved: number; actions: PlanActions }) {
  const [first] = started;
  const more = started.length - 1;
  return (
    <>
      <p role="alert" className="basis-full pb-0.5 pt-1 text-sm text-zinc-200">{first.by} already started “{first.title}”{more > 0 ? ` and ${more} more ${more === 1 ? 'has' : 'have'} been started` : ''}.</p>
      {approved > started.length && <Button size="sm" disabled={actions.saving} onClick={() => actions.undoApprove('keep')}>Undo the rest</Button>}
      <Button size="sm" variant="secondary" disabled={actions.saving} onClick={() => actions.undoApprove('undo')}>Undo all</Button>
      <Button size="sm" variant="ghost" onClick={actions.leaveStarted}>Cancel</Button>
    </>
  );
}

/** "Do this every time?", with the three it was seen on. No means never asked again. */
function Habit({ habit, agent, onAnswer }: { habit: NonNullable<PlanActions['habit']>; agent: string; onAnswer: PlanActions['answerHabit'] }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-white/[0.03] py-1 pl-3 pr-1 text-xs text-zinc-300">
      {habit.answer === 'yes' ? (
        <>
          <Check size={13} className="text-emerald-300" aria-hidden="true" />
          <span role="status" className="min-w-0 flex-1 py-1.5">{agent} will remember that.</span>
          <Button size="sm" variant="ghost" onClick={() => onAnswer(null)}>Undo</Button>
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 basis-48 py-1.5">
            {habit.question.text}
            {habit.question.evidence.length > 0 && <span className="mt-0.5 block break-words text-zinc-400 [overflow-wrap:anywhere]">{habit.question.evidence.join(', ')}</span>}
          </span>
          <Button size="sm" variant="ghost" className="text-brand-300!" onClick={() => onAnswer('yes')}>Yes, always</Button>
          <IconButton size="sm" label="No, and don’t ask again" icon={<X />} onClick={() => onAnswer('no')} />
        </>
      )}
    </div>
  );
}
