'use client';

import { formatDay } from '@/lib/time-format';
import { noticeParts, type AppChatAgent, type AppChatContext, type AppChatMessageView } from '@/lib/chat/app-chat';
import type { AskEmail } from '@/lib/chat/app-chat-client';
import { openLink } from '@/lib/panels';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ICONS } from '@/lib/icons';
import { unavailableWords } from './chat-ui';
import { RefIcon } from './RefPicker';

/** The conversation's quiet pieces around the messages (ChatThread): the loading shape, day labels, the New divider, lines the app said, the first look at an agent. */

export function ThreadSkeleton() {
  return (
    <Skeleton label="Loading conversation" className="space-y-4 py-2">
      <Bone className="h-10 w-2/3 rounded-2xl!" />
      <Bone className="ml-auto h-8 w-1/2 rounded-2xl!" />
      <Bone className="h-16 w-3/4 rounded-2xl!" />
    </Skeleton>
  );
}

export function DayLabel({ day }: { day: string }) {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const label = same(date, today) ? 'Today' : same(date, yesterday) ? 'Yesterday' : formatDay(date);
  return (
    <div className="my-3 flex items-center gap-3" role="separator" aria-label={label}>
      <span className="h-px flex-1 bg-white/[0.06]" />
      <GroupLabel as="span" className="">{label}</GroupLabel>
      <span className="h-px flex-1 bg-white/[0.06]" />
    </div>
  );
}

/** Above the first message you had not read when the conversation opened: a brand hairline with "New", kept until you leave it. */
export function NewDivider() {
  return (
    <div data-unread-divider="" className="my-3 flex items-center gap-3" role="separator" aria-label="New messages">
      <span className="h-px flex-1 bg-brand-500/50" />
      <span className="text-[11px] font-medium text-brand-300">New</span>
      <span className="h-px flex-1 bg-brand-500/50" />
    </div>
  );
}

/** Above your first message about another email than the one before: which one it is. */
export function EmailLine({ email }: { email: AppChatContext }) {
  return (
    <p className="mb-3 mt-1 flex items-center gap-1.5 text-[11px] text-zinc-400">
      <RefIcon kind={email.kind} meeting={email.meeting} />
      <span className="truncate">{email.name}</span>
    </p>
  );
}

/** Before anything is said, with an email open: what the agent has in front of it. What to ask waits above the message box. */
export function EmailIntro({ email }: { email: AskEmail }) {
  const what = email.meeting ? email.name : email.from ? `${email.from}’s email` : `“${email.name}”`;
  return (
    <div className="flex min-h-full flex-col justify-end pb-2">
      <p className="text-sm leading-relaxed text-zinc-300 [overflow-wrap:anywhere]">I have {what} open. Ask me about it, or tell me what to change.</p>
    </div>
  );
}

/** A line the app itself said (held, not available, asks its managers first); its link opens in place (a task beside the chat). */
export function AppLine({ message }: { message: AppChatMessageView }) {
  // With a link, the path on its last line is the link: the words alone are shown.
  const words = message.link ? noticeParts(message.text).text : message.text;
  return (
    <p className="mx-auto max-w-[85%] [overflow-wrap:anywhere] text-center text-xs leading-relaxed text-zinc-400" data-message-id={message.id} data-from="app">
      {words}
      {message.link && (
        <>
          {' '}
          <a
            href={message.link.path}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              openLink(message.link!.path);
            }}
            className="font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {message.link.label}
          </a>
        </>
      )}
    </p>
  );
}

/** The first look at an agent: one question and up to three ways to start as chips (the first about the page's task or project, when one is set). The header above already shows who it is and how it is, so no avatar repeats it here. */
export function AgentIntro({ person, examples, onPick }: { agent: AppChatAgent; /** The signed-in person's first name. */ person: string | null; examples: string[]; onPick: (text: string) => void }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-2 py-8 text-center">
      <h3 className="text-base font-semibold text-white [overflow-wrap:anywhere]">{person ? `Hi ${person}, what can I help with?` : 'What can I help with?'}</h3>
      {examples.length > 0 && (
        <ul className="mt-4 flex max-w-md flex-wrap justify-center gap-2" aria-label="Ways to start">
          {examples.slice(0, 3).map((example, index) => (
            <li key={example} className="chat-chip-in" style={{ '--chip-index': index } as React.CSSProperties}>
              <button
                type="button"
                onClick={() => onPick(example)}
                className="rounded-full bg-white/[0.04] px-3 py-1.5 text-left text-xs text-zinc-300 ring-1 ring-inset ring-white/[0.08] transition-colors hover:bg-white/[0.08] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {example}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * An agent that cannot answer until it is reconnected, in place of the
 * conversation (the one empty state pattern): why, who fixes it, the fix
 * when the reader can, and Show past messages when there are some.
 */
export function UnavailableState({ agent, hasHistory, onShowPast }: { agent: AppChatAgent; hasHistory: boolean; onShowPast: () => void }) {
  const words = unavailableWords(agent);
  if (!words) return null;
  const Icon = ICONS.notConnected;
  return (
    <div className="flex min-h-full items-center justify-center animate-fadeIn">
      <EmptyState
        icon={<Icon />}
        title={words.title}
        description={words.description}
        action={(words.action || hasHistory) ? (
          <div className="flex flex-col items-center gap-2">
            {words.action && <Button size="sm" href={words.action.href}>{words.action.label}</Button>}
            {hasHistory && <Button variant="ghost" size="sm" onClick={onShowPast}>Show past messages</Button>}
          </div>
        ) : undefined}
      />
    </div>
  );
}

/**
 * The same can't-connect state while past messages show (read only): one
 * row where the message box was, with the heading, the fix when the reader
 * can, and Hide (back to the centered state). Still the only place that says it.
 */
export function UnavailableBar({ agent, onHide }: { agent: AppChatAgent; onHide: () => void }) {
  const words = unavailableWords(agent);
  if (!words) return null;
  const Icon = ICONS.notConnected;
  return (
    <div role="status" className="flex flex-shrink-0 items-center gap-3 border-t border-white/[0.06] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 animate-fadeIn">
      <Icon size={16} aria-hidden="true" className="flex-shrink-0 text-zinc-400" />
      <p className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-200">{words.title}</p>
      {words.action && <Button size="sm" href={words.action.href}>{words.action.label}</Button>}
      <Button variant="ghost" size="sm" onClick={onHide}>Hide</Button>
    </div>
  );
}
