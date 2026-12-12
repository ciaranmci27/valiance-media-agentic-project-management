'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Clock, Pencil, RefreshCw } from 'lucide-react';
import type { QuestionView } from '@/lib/questions';
import { idsIn, type AppChatAgent, type AppChatMessageView, type AppChatQuoteView, type AppChatRef, type AppChatRefItem } from '@/lib/chat/app-chat';
import { observeAnswer } from '@/lib/chat/chat-timings';
import { discardAppChat, retryAppChat } from '@/lib/chat/app-chat-client';
import { APP_CHAT_FILES_GONE } from '@/lib/chat/app-files-shared';
import { sendFailure, singleRecord, splitQuote } from '@/lib/chat/chat-ui';
import { ownWords, quotePlainText } from '@/lib/chat/plain-text';
import type { AppChatQuoteDraft } from '@/lib/chat/compose';
import { chatProviderLabel } from '@/lib/chat/types';
import { formatFull, formatTime } from '@/lib/time-format';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { QuestionCard } from '@/components/questions/QuestionCard';
import { openTask } from '@/lib/panels';
import { ChatMarkdown, copyText } from './ChatMarkdown';
import { ActionSheet, HoverActions, messageActions, useActionSheet, useLongPress, type MessageAction } from './MessageActions';
import { MessageFiles, MessageTranscript } from './Attachments';
import { MessageQuotes } from './MessageQuotes';
import { QuoteReaderSheet } from './QuoteReaderSheet';
import { RefCard } from './RefCard';
import { openRefRecord, RefPreview } from './RefPreview';
import { RefIcon } from './RefPicker';
import { StepsFold, streamedHere } from './StepList';
import type { LiveStep } from '@/lib/chat/live-stream';

/**
 * One sender's run of messages in a conversation, and each message in it:
 * yours in a bubble on the right in the brand tint; the agent's as plain
 * text across the thread, its avatar once beside the first line of the run.
 * An answer that streamed its steps shows them first, folded to "Worked
 * for 14 s · 3 steps" (StepsFold). A saved reply that streamed on this
 * screen (streamedHere) arrives unfolded and without motion, in the live
 * row's place. Your message sent while the agent still answers an earlier
 * one reads Queued.
 * A message shows the files, the quotes it makes (MessageQuotes) with the
 * reply under each, then the general text (an answer as Markdown with ref
 * links), an open question it points at as its card, and, when the answer
 * names exactly one record, one compact row for it. Under each message, a
 * quiet row (MetaRow) shows who, when, Copy and Quote on hover or focus; its
 * height is always kept, so nothing moves when it shows. On a touch screen
 * the newest answer shows it always and a tap shows it on any other; a long
 * press opens the action sheet with Quote part too.
 *
 * Both are memoized: a refresh that keeps a message's object (mergeSince)
 * never draws it again. Callbacks come in one stable object (BubbleActions).
 */

export type ThreadItem = AppChatMessageView & {
  delivery?: 'sending' | 'failed'; error?: string; sendStatus?: number;
  /** On an answer that streamed its steps: the steps summary and how long it worked, stored once at the end. */
  steps?: LiveStep[] | null; worked_ms?: number | null;
};

/** What a bubble can ask the thread to do: one object, made once per thread. */
export interface BubbleActions {
  addQuote: (quote: AppChatQuoteDraft) => void;
  quoteWhole: (message: ThreadItem) => void;
  jumpToQuote: (quote: AppChatQuoteView) => Promise<boolean>;
  /** A message the server refused, back into the message box to change. */
  editFailed: (message: ThreadItem) => void;
}

export const itemKey = (message: Pick<AppChatMessageView, 'id' | 'client_id'>) => message.client_id ?? message.id;

const BUBBLE_MINE = 'bg-brand-500/[0.22] text-zinc-100 ring-1 ring-inset ring-brand-400/20';

/** Whether a message's words can be quoted: saved, not a line the app said, with words of its own (its text or a reply under one of its quotes). */
export const quotable = (message: ThreadItem) => message.from !== 'app' && !message.delivery && quotePlainText(ownWords(message)).length > 0;

export const MessageGroup = memo(function MessageGroup({ from, messages, agent, refs, questions, actions, tabbable, current, flash, pinned, queued = null }: {
  from: 'me' | 'agent';
  messages: readonly ThreadItem[];
  agent: AppChatAgent | null;
  /** The records each message names, by message id (only messages that name any). */
  refs: ReadonlyMap<string, Readonly<Record<string, AppChatRefItem>>>;
  questions: readonly QuestionView[];
  actions: BubbleActions;
  /** The message that takes Tab into the list (roving), if it is in this group. */
  tabbable: string | null;
  /** The search match or quote source on show: unfolded. */
  current: string | null;
  /** The message to flash (no highlight API, or the words were not found). */
  flash: string | null;
  /** The newest answer, if it is in this group: its row stays shown on a touch screen. */
  pinned: string | null;
  /** Your message sent while the agent was still answering an earlier one, if it is in this group: it reads Queued. */
  queued?: string | null;
}) {
  const mine = from === 'me';
  return (
    <div className={`flex gap-3 ${mine ? 'justify-end' : 'justify-start'}`}>
      {/* Once per run, level with the first line of text (a 28px avatar beside a 23px line). */}
      {!mine && agent && <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" className="-mt-0.5" />}
      <div className={`flex min-w-0 flex-col ${mine ? 'max-w-[min(85%,44rem)] items-end' : 'flex-1 items-stretch'}`}>
        {messages.map((message, index) => (
          <MessageBubble
            key={itemKey(message)}
            message={message}
            mine={mine}
            first={index === 0}
            last={index === messages.length - 1}
            agentName={agent?.name ?? 'Agent'}
            refs={refs.get(message.id) ?? null}
            questions={questions}
            actions={actions}
            tabbable={tabbable === message.id}
            current={current === message.id}
            flash={flash === message.id}
            pinned={pinned === message.id}
            queued={queued === message.id}
          />
        ))}
      </div>
    </div>
  );
}, (a, b) => a.from === b.from && a.agent === b.agent && a.questions === b.questions && a.actions === b.actions
  && a.tabbable === b.tabbable && a.current === b.current && a.flash === b.flash && a.pinned === b.pinned && a.queued === b.queued
  && a.messages.length === b.messages.length && a.messages.every((m, i) => m === b.messages[i])
  && a.messages.every((m) => a.refs.get(m.id) === b.refs.get(m.id)));

/** A send still going after this long shows its clock; a fast one never flickers. */
const SLOW_SEND_MS = 1000;

/** Whether a message sending since `at` has taken longer than SLOW_SEND_MS (false when not sending). */
function useSlowSend(at: string | null): boolean {
  const [slowFor, setSlowFor] = useState<string | null>(null);
  useEffect(() => {
    if (!at) return;
    const left = Date.parse(at) + SLOW_SEND_MS - Date.now();
    const timer = window.setTimeout(() => setSlowFor(at), Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [at]);
  return !!at && slowFor === at;
}

const Dot = () => <span aria-hidden="true">·</span>;
const META_ACTION = 'inline-flex items-center gap-1 rounded px-1 font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

/**
 * Under your newest message, how it stands, shown at rest (who and when are
 * in the hover row). Sending shows nothing for the first second, then a small
 * clock; not sent reads "Not sent · Retry · Remove" (Edit instead of Retry
 * when the server refused what it says).
 */
function SendState({ last, onEdit, queued }: { last: ThreadItem; onEdit: (message: ThreadItem) => void; queued: boolean }) {
  const slow = useSlowSend(last.delivery === 'sending' ? last.at : null);
  // Refused for what it says (a quote no longer there, too long): the reason, and Edit instead of a Retry that would fail the same way.
  const refused = last.delivery === 'failed' && last.error !== APP_CHAT_FILES_GONE && sendFailure(last.sendStatus) === 'edit';
  const state = last.delivery === 'sending' ? null
    : last.delivery === 'failed' ? (last.error === APP_CHAT_FILES_GONE ? `Not sent. ${APP_CHAT_FILES_GONE}.` : refused && last.error ? `Not sent: ${last.error}` : 'Not sent')
      : last.hold === 'approval' ? 'Needs approval'
        : last.status === 'not_sent' ? 'Not sent'
          : last.status === 'waiting' ? (queued ? 'Queued' : 'Sent')
            : null;
  if (!slow && !state) return null;
  return (
    <span className="inline-flex flex-row-reverse items-center gap-1.5">
      {slow && (
        <span className="inline-flex items-center" role="img" aria-label="Sending">
          <Clock size={11} aria-hidden="true" />
        </span>
      )}
      {state && last.delivery !== 'failed' && <span className={state === 'Not sent' ? 'text-red-300' : ''}>{state}</span>}
      {last.delivery === 'failed' && (
        // One run in reading order (the row itself runs right to left): Not sent · Retry · Remove.
        <span className="inline-flex items-center gap-1.5">
          <span className="text-red-300">{state}</span>
          <Dot />
          {refused ? (
            <button type="button" onClick={() => onEdit(last)} className={META_ACTION}>
              <Pencil size={11} aria-hidden="true" /> Edit
            </button>
          ) : (
            <button type="button" onClick={() => retryAppChat(itemKey(last))} className={META_ACTION}>
              <RefreshCw size={11} aria-hidden="true" /> Retry
            </button>
          )}
          <Dot />
          <button type="button" onClick={() => discardAppChat(itemKey(last))} className="rounded px-1 text-zinc-400 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            Remove
          </button>
        </span>
      )}
    </span>
  );
}

const NO_SKIP: ReadonlySet<string> = new Set();
/** A message this new when it is first drawn arrived while the conversation was open. */
const FRESH_MS = 15_000;

const MessageBubble = memo(function MessageBubble({ message, mine, first, last, agentName, refs, questions, actions, tabbable, current, flash, pinned, queued }: {
  message: ThreadItem;
  mine: boolean;
  first: boolean;
  last: boolean;
  agentName: string;
  refs: Readonly<Record<string, AppChatRefItem>> | null;
  questions: readonly QuestionView[];
  actions: BubbleActions;
  tabbable: boolean;
  current: boolean;
  flash: boolean;
  pinned: boolean;
  queued: boolean;
}) {
  const answerRef = useRef<HTMLDivElement>(null);
  const answered = !mine && message.from === 'agent' ? message.reply_to : null;
  useEffect(() => observeAnswer(answered, answerRef.current), [answered, message.text]);
  const pointsAt = useMemo(() => {
    if (mine) return [];
    const ids = new Set(idsIn(message.text));
    return questions.filter((q) => ids.has(q.id.toLowerCase()));
  }, [mine, message.text, questions]);
  const questionIds = useMemo(() => (pointsAt.length ? new Set(pointsAt.map((q) => q.id.toLowerCase())) : NO_SKIP), [pointsAt]);
  const sheet = useActionSheet();
  const longPress = useLongPress(sheet.show);
  const [reading, setReading] = useState(false);
  // Streamed on this screen: it takes the live row's place as it is, unfolded and without motion.
  const [streamed] = useState(() => !mine && (streamedHere.has(message.id) || (!!message.reply_to && streamedHere.has(message.reply_to))));
  // Just sent or just arrived (not history on opening): it fades and rises in.
  const [fresh] = useState(() => !streamed && Date.now() - Date.parse(message.at) < FRESH_MS);
  // Touch screens: a tap on the message shows or hides its row (a tap on a link, a button or a selection does what it did).
  const [tapped, setTapped] = useState(false);
  const canQuote = quotable(message);
  const menu = useMemo(() => messageActions({
    onCopy: () => void copyText(message.text, 'Message copied'),
    onQuote: canQuote ? () => actions.quoteWhole(message) : undefined,
    onQuotePart: canQuote ? () => setReading(true) : undefined,
  }), [message, canQuote, actions]);
  const legacy = useMemo(() => (mine && !message.quotes?.length ? splitQuote(message.text) : { quote: null, rest: message.text }), [mine, message.text, message.quotes]);
  const record = useMemo(() => (mine || !refs ? null : singleRecord(message.text, refs, questionIds)), [mine, refs, message.text, questionIds]);
  const [preview, setPreview] = useState<{ item: AppChatRefItem; anchor: HTMLElement } | null>(null);
  const openRow = useCallback((item: AppChatRefItem, anchor: HTMLElement) => { if (!openRefRecord(item)) setPreview({ item, anchor }); }, []);
  // A tight stack: the corners between your bubbles of one group are small.
  const shape = `rounded-2xl rounded-br-md ${first ? '' : 'rounded-tr-md'}`;
  const tags: AppChatRef[] = message.refs?.length ? message.refs : message.context ? [{ ...message.context, agent_can_open: true }] : [];
  const author = mine ? 'You' : agentName;
  const quotes = message.quotes ?? [];
  const showText = !!legacy.rest.trim() || (!quotes.length && !message.attachments.length && !legacy.quote);
  const onTap = (event: React.MouseEvent) => {
    if (!window.matchMedia('(hover: none)').matches) return;
    if ((event.target as HTMLElement).closest('a, button, input, textarea, [role="button"]')) return;
    if (document.getSelection()?.isCollapsed === false) return;
    setTapped((value) => !value);
  };
  return (
    <div
      className={`${fresh ? 'chat-msg-new' : ''} group/msg flex min-w-0 max-w-full flex-col gap-1.5 ${mine ? 'items-end' : 'items-stretch'}`}
      data-message-id={message.id}
      data-from={message.from}
      data-pending={message.delivery ? '' : undefined}
      onClick={onTap}
    >
      {tags.length > 0 && first && <RefTags refs={tags} mine={mine} />}
      {!mine && message.steps && message.steps.length > 0 && <StepsFold steps={message.steps} workedMs={message.worked_ms} stopped={message.stopped} />}
      {!mine && message.stopped && !message.steps?.length && <span className="text-xs text-zinc-500">Stopped</span>}
      <MessageFiles messageId={message.delivery ? null : message.id} files={message.attachments} mine={mine} />
      {message.transcript && <MessageTranscript transcript={message.transcript} mine={mine} />}
      {(message.text || quotes.length > 0 || !message.attachments.length) && (
        <div
          data-bubble=""
          tabIndex={tabbable ? 0 : -1}
          {...longPress}
          className={`min-w-0 max-w-full select-text text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-brand-500 [-webkit-touch-callout:none] ${mine
            ? `px-3.5 py-2 ${shape} ${BUBBLE_MINE} ${message.delivery === 'failed' ? 'ring-red-400/40' : ''}`
            : 'rounded-md text-zinc-200 focus-visible:ring-offset-4 focus-visible:ring-offset-transparent'} ${flash ? 'chat-flash' : ''}`}
        >
          <span className="sr-only">{author}, {formatTime(message.at)}: </span>
          {legacy.quote && (
            <p data-quote-block="" className="mb-1.5 line-clamp-4 whitespace-pre-wrap rounded-lg bg-white/[0.08] px-2.5 py-1.5 text-xs text-zinc-300">{legacy.quote}</p>
          )}
          {quotes.length > 0 && <MessageQuotes quotes={quotes} onJump={actions.jumpToQuote} quotable={canQuote} />}
          {showText && (
            <div ref={answerRef} data-quotable={canQuote ? '' : undefined} data-search-text="" className={quotes.length ? 'mt-1.5' : ''}>
              {mine
                ? <ChatMarkdown plain text={legacy.rest} expanded={current} />
                : <ChatMarkdown text={message.text} refs={refs} skip={questionIds} expanded={current || streamed} />}
            </div>
          )}
        </div>
      )}
      {pointsAt.map((question) => (
        <div key={question.id} className="w-full min-w-[260px] max-w-md">
          <QuestionCard question={question} variant="card" dense onOpenTask={openTask} />
        </div>
      ))}
      {record && <RefCard item={record} onOpen={openRow} />}
      <MetaRow
        message={message}
        mine={mine}
        name={mine ? null : agentName}
        shown={pinned || tapped}
        actions={message.delivery ? null : menu}
        state={mine && last ? <SendState last={message} onEdit={actions.editFailed} queued={queued} /> : null}
      />
      {preview && <RefPreview item={preview.item} anchor={preview.anchor} onClose={() => setPreview(null)} />}
      {sheet.open && <ActionSheet text={message.text} actions={menu} onClose={sheet.close} />}
      {reading && (
        <QuoteReaderSheet
          message={{ id: message.id, text: message.text, quotes, from: mine ? 'me' : 'agent', author }}
          onQuote={actions.addQuote}
          onClose={() => setReading(false)}
        />
      )}
    </div>
  );
});

/**
 * The quiet row under a message: the agent's name, the time (the full date
 * for screen readers), the channel when it was not the app, then Copy and
 * Quote. Its height is always kept and it only fades in (hover or focus in
 * the message; on a touch screen when shown), so nothing moves or overlaps.
 * How your newest message stands (Sent, Not sent with Retry) shows at rest.
 */
function MetaRow({ message, mine, name, shown, actions, state }: { message: ThreadItem; mine: boolean; name: string | null; shown: boolean; actions: MessageAction[] | null; state: ReactNode }) {
  const reveal = `transition-opacity duration-150 opacity-0 pointer-events-none group-hover/msg:opacity-100 group-hover/msg:pointer-events-auto group-focus-within/msg:opacity-100 group-focus-within/msg:pointer-events-auto ${shown ? '[@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto' : ''}`;
  return (
    <div className={`flex h-7 min-w-0 items-center gap-2 text-[11px] text-zinc-500 ${mine ? 'flex-row-reverse self-end' : ''}`}>
      {state}
      <div className={`flex min-w-0 items-center gap-1.5 ${mine ? 'flex-row-reverse' : ''} ${reveal}`}>
        {name && <span className="truncate font-medium text-zinc-400">{name}</span>}
        <time dateTime={message.at} className="flex-shrink-0 tabular-nums" aria-label={formatFull(message.at)}>{formatTime(message.at)}</time>
        {message.provider !== 'app' && (
          <span className="inline-flex flex-shrink-0 items-center gap-1">
            <ProviderLogo provider={message.provider} size="xs" decorative />
            <span>via {chatProviderLabel(message.provider)}</span>
          </span>
        )}
        {actions && <HoverActions actions={actions} />}
      </div>
    </div>
  );
}

/** What your message was about, above it: one small tag per thing it pointed at. */
function RefTags({ refs, mine }: { refs: AppChatRef[]; mine: boolean }) {
  return (
    <span className={`flex max-w-full flex-wrap gap-1 ${mine ? 'justify-end self-end' : 'self-start'}`}>
      {refs.map((ref) => (
        <span key={`${ref.kind}:${ref.id}`} className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-zinc-400">
          <RefIcon kind={ref.kind} size={11} />
          <span className="max-w-[12rem] truncate">{ref.name}</span>
        </span>
      ))}
    </span>
  );
}
