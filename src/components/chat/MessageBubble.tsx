'use client';

import { forwardRef, memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { Pencil, RefreshCw } from 'lucide-react';
import type { QuestionView } from '@/lib/questions';
import { idsIn, type AppChatAgent, type AppChatMessageView, type AppChatQuoteView, type AppChatRef, type AppChatRefItem } from '@/lib/chat/app-chat';
import { discardAppChat, retryAppChat } from '@/lib/chat/app-chat-client';
import { APP_CHAT_FILES_GONE } from '@/lib/chat/app-files-shared';
import { sendFailure, singleRecord, splitQuote } from '@/lib/chat/chat-ui';
import { quotePlainText } from '@/lib/chat/plain-text';
import type { AppChatQuoteDraft } from '@/lib/chat/compose';
import { chatProviderLabel } from '@/lib/chat/types';
import { formatFull, formatTime } from '@/lib/time-format';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { QuestionCard } from '@/components/questions/QuestionCard';
import { openTask } from '@/lib/panels';
import { ChatMarkdown, copyText } from './ChatMarkdown';
import { ActionSheet, HoverActions, messageActions, useActionSheet, useLongPress } from './MessageActions';
import { MessageFiles } from './Attachments';
import { MessageQuotes } from './MessageQuotes';
import { QuoteReaderSheet } from './QuoteReaderSheet';
import { RefCard } from './RefCard';
import { openRefRecord, RefPreview } from './RefPreview';
import { RefIcon } from './RefPicker';

/**
 * One sender's run of messages in a conversation, and each message in it:
 * yours on the right in the brand tint, the agent's on the left on glass.
 * A bubble shows the files, the quotes it makes (MessageQuotes) with the
 * reply under each, then the general text (an answer as Markdown with ref
 * pills), an open question it points at as its card, and, when the answer
 * names exactly one record, one compact row for it. Copy, Quote and (on a
 * phone) Quote part from the hover bar or the long-press sheet.
 *
 * Both are memoized: a refresh that keeps a message's object (mergeSince)
 * never draws it again. Callbacks come in one stable object (BubbleActions).
 */

export type ThreadItem = AppChatMessageView & { delivery?: 'sending' | 'failed'; error?: string; sendStatus?: number };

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
export const BUBBLE_AGENT = 'bg-white/[0.05] text-zinc-200 ring-1 ring-inset ring-white/[0.07]';

/** Whether a message's words can be quoted: saved, not a line the app said, with words. */
export const quotable = (message: ThreadItem) => message.from !== 'app' && !message.delivery && quotePlainText(message.text).length > 0;

export const MessageGroup = memo(function MessageGroup({ from, messages, agent, refs, questions, actions, tabbable, current, flash }: {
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
}) {
  const mine = from === 'me';
  const last = messages[messages.length - 1];
  const channel = messages.find((m) => m.provider !== 'app')?.provider ?? null;
  return (
    <div className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}>
      {!mine && agent && <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" className="mb-5" />}
      <div className={`flex min-w-0 max-w-[min(85%,44rem)] flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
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
          />
        ))}
        <GroupMeta mine={mine} last={last} channel={channel} agentName={agent?.name ?? null} onEdit={actions.editFailed} />
      </div>
    </div>
  );
}, (a, b) => a.from === b.from && a.agent === b.agent && a.questions === b.questions && a.actions === b.actions
  && a.tabbable === b.tabbable && a.current === b.current && a.flash === b.flash
  && a.messages.length === b.messages.length && a.messages.every((m, i) => m === b.messages[i])
  && a.messages.every((m) => a.refs.get(m.id) === b.refs.get(m.id)));

/** Under a group: who and when, the channel when it was not the app, and for your newest message how it stands. */
function GroupMeta({ mine, last, channel, agentName, onEdit }: { mine: boolean; last: ThreadItem; channel: string | null; agentName: string | null; onEdit: (message: ThreadItem) => void }) {
  // Refused for what it says (a quote no longer there, too long): the reason, and Edit instead of a Retry that would fail the same way.
  const refused = last.delivery === 'failed' && last.error !== APP_CHAT_FILES_GONE && sendFailure(last.sendStatus) === 'edit';
  const state = last.delivery === 'sending' ? 'Sending'
    : last.delivery === 'failed' ? (last.error === APP_CHAT_FILES_GONE ? `Not sent. ${APP_CHAT_FILES_GONE}.` : refused && last.error ? `Not sent: ${last.error}` : 'Not sent')
      : mine && last.hold === 'approval' ? 'Needs approval'
        : mine && last.status === 'not_sent' ? 'Not sent'
          : mine && last.status === 'waiting' ? 'Sent'
            : null;
  return (
    <div className={`flex items-center gap-1.5 px-1 text-[11px] text-zinc-500 ${mine ? 'flex-row-reverse' : ''}`}>
      {!mine && agentName && <span className="font-medium text-zinc-400">{agentName}</span>}
      <time dateTime={last.at} className="tabular-nums">{formatTime(last.at)}</time>
      {channel && (
        <span className="inline-flex items-center gap-1">
          <ProviderLogo provider={channel} size="xs" decorative />
          <span>via {chatProviderLabel(channel)}</span>
        </span>
      )}
      {state && <span className={last.delivery === 'failed' || state === 'Not sent' ? 'text-red-300' : ''}>{state}</span>}
      {last.delivery === 'failed' && (
        <>
          {refused ? (
            <button type="button" onClick={() => onEdit(last)} className="inline-flex items-center gap-1 rounded px-1 font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <Pencil size={11} aria-hidden="true" /> Edit
            </button>
          ) : (
            <button type="button" onClick={() => retryAppChat(itemKey(last))} className="inline-flex items-center gap-1 rounded px-1 font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              <RefreshCw size={11} aria-hidden="true" /> Retry
            </button>
          )}
          <button type="button" onClick={() => discardAppChat(itemKey(last))} className="rounded px-1 text-zinc-400 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            Remove
          </button>
        </>
      )}
    </div>
  );
}

const NO_SKIP: ReadonlySet<string> = new Set();

const MessageBubble = memo(function MessageBubble({ message, mine, first, agentName, refs, questions, actions, tabbable, current, flash }: {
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
}) {
  const pointsAt = useMemo(() => {
    if (mine) return [];
    const ids = new Set(idsIn(message.text));
    return questions.filter((q) => ids.has(q.id.toLowerCase()));
  }, [mine, message.text, questions]);
  const questionIds = useMemo(() => (pointsAt.length ? new Set(pointsAt.map((q) => q.id.toLowerCase())) : NO_SKIP), [pointsAt]);
  const sheet = useActionSheet();
  const longPress = useLongPress(sheet.show);
  const [reading, setReading] = useState(false);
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
  // A tight stack: the corners between bubbles of one group are small.
  const shape = mine
    ? `rounded-2xl rounded-br-md ${first ? '' : 'rounded-tr-md'}`
    : `rounded-2xl rounded-bl-md ${first ? '' : 'rounded-tl-md'}`;
  const tags: AppChatRef[] = message.refs?.length ? message.refs : message.context ? [{ ...message.context, agent_can_open: true }] : [];
  const author = mine ? 'You' : agentName;
  const quotes = message.quotes ?? [];
  const showText = !!legacy.rest.trim() || (!quotes.length && !message.attachments.length && !legacy.quote);
  return (
    <div className="group/bubble flex min-w-0 max-w-full flex-col gap-1.5" data-message-id={message.id} data-from={message.from} data-pending={message.delivery ? '' : undefined}>
      {tags.length > 0 && first && <RefTags refs={tags} mine={mine} />}
      <MessageFiles messageId={message.delivery ? null : message.id} files={message.attachments} mine={mine} />
      {(message.text || quotes.length > 0 || !message.attachments.length) && (
        <TimeBeside at={message.at} mine={mine} actions={message.delivery ? null : <HoverActions actions={menu} mine={mine} />}>
          <div
            data-bubble=""
            tabIndex={tabbable ? 0 : -1}
            {...longPress}
            className={`min-w-0 max-w-full select-text px-3.5 py-2 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-brand-500 [-webkit-touch-callout:none] ${shape} ${mine ? BUBBLE_MINE : BUBBLE_AGENT} ${message.delivery === 'sending' ? 'opacity-70' : ''} ${message.delivery === 'failed' ? 'ring-red-400/40' : ''} ${flash ? 'chat-flash' : ''}`}
          >
            <span className="sr-only">{author}, {formatTime(message.at)}: </span>
            {legacy.quote && (
              <p data-quote-block="" className="mb-1.5 line-clamp-4 whitespace-pre-wrap rounded-lg bg-white/[0.08] px-2.5 py-1.5 text-xs text-zinc-300">{legacy.quote}</p>
            )}
            {quotes.length > 0 && <MessageQuotes quotes={quotes} onJump={actions.jumpToQuote} />}
            {showText && (
              <div data-quotable={canQuote ? '' : undefined} data-search-text="" className={quotes.length ? 'mt-1.5' : ''}>
                {mine
                  ? <ChatMarkdown plain text={legacy.rest} expanded={current} />
                  : <ChatMarkdown text={message.text} refs={refs} skip={questionIds} expanded={current} />}
              </div>
            )}
          </div>
        </TimeBeside>
      )}
      {pointsAt.map((question) => (
        <div key={question.id} className="w-full min-w-[260px] max-w-full">
          <QuestionCard question={question} variant="card" dense onOpenTask={openTask} />
        </div>
      ))}
      {record && <RefCard item={record} onOpen={openRow} />}
      {preview && <RefPreview item={preview.item} anchor={preview.anchor} onClose={() => setPreview(null)} />}
      {sheet.open && <ActionSheet text={message.text} actions={menu} onClose={sheet.close} />}
      {reading && (
        <QuoteReaderSheet
          message={{ id: message.id, text: message.text, from: mine ? 'me' : 'agent', author }}
          onQuote={actions.addQuote}
          onClose={() => setReading(false)}
        />
      )}
    </div>
  );
});

/** The exact time beside a bubble, and its actions, shown on hover or focus (never a native title). */
const TimeBeside = forwardRef<HTMLDivElement, { at: string; mine: boolean; actions: ReactNode; children: ReactNode }>(function TimeBeside({ at, mine, actions, children }, ref) {
  return (
    <div ref={ref} className={`flex items-center gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
      <div className="relative min-w-0 max-w-full">
        {children}
        {actions}
      </div>
      <time dateTime={at} className="hidden flex-shrink-0 whitespace-nowrap text-[11px] tabular-nums text-zinc-500 opacity-0 transition-opacity group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 sm:block" aria-label={formatFull(at)}>
        {formatTime(at)}
      </time>
    </div>
  );
});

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
