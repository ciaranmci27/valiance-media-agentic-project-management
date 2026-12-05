'use client';

import { formatDay } from '@/lib/time-format';
import { noticeParts, type AppChatAgent, type AppChatMessageView } from '@/lib/chat/app-chat';
import { openLink } from '@/lib/panels';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { chatPresence } from './chat-ui';

/** The conversation's quiet pieces around the bubbles (ChatThread): the loading shape, day labels, the New divider, lines the app said, the first look at an agent. */

export function ThreadSkeleton() {
  return (
    <div className="space-y-4 py-2" aria-hidden="true">
      <div className="h-10 w-2/3 animate-pulse rounded-2xl bg-white/[0.05]" />
      <div className="ml-auto h-8 w-1/2 animate-pulse rounded-2xl bg-white/[0.05]" />
      <div className="h-16 w-3/4 animate-pulse rounded-2xl bg-white/[0.05]" />
    </div>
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

/** A line the app itself said (held, not available, asks its managers first); its link opens in place (a task beside the chat). */
export function AppLine({ message }: { message: AppChatMessageView }) {
  // With a link, the path on its last line is the link: the words alone are shown.
  const words = message.link ? noticeParts(message.text).text : message.text;
  return (
    <p className="mx-auto max-w-[85%] text-center text-xs leading-relaxed text-zinc-400" data-message-id={message.id} data-from="app">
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
            className="whitespace-nowrap font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {message.link.label}
          </a>
        </>
      )}
    </p>
  );
}

/** The first look at an agent: who it is and three ways to start (the first about the page's task or project, when one is set). */
export function AgentIntro({ agent, examples, onPick }: { agent: AppChatAgent; examples: string[]; onPick: (text: string) => void }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-2 py-8 text-center">
      <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="lg" {...chatPresence(agent)} />
      <h3 className="mt-3 text-base font-semibold text-white">{agent.name}</h3>
      <p className="mt-0.5 text-xs text-zinc-400">{agent.role ?? (agent.kind === 'assistant' ? 'Your assistant' : 'Company AI')}{agent.state_words ? ` · ${agent.state_words}` : ''}</p>
      <p className="mt-3 max-w-xs text-sm text-zinc-400">
        {agent.kind === 'assistant'
          ? 'Ask about your work, or have it remember and remind. It answers right here.'
          : `Ask ${agent.name} anything it can help with. It answers right here, for you.`}
      </p>
      <p className="mt-1 max-w-xs text-xs text-zinc-500">Type @ to point at a task, project or person, or / for quick actions.</p>
      {examples.length > 0 && (
        <ul className="mt-5 w-full max-w-sm space-y-2">
          {examples.slice(0, 3).map((example) => (
            <li key={example}>
              <button
                type="button"
                onClick={() => onPick(example)}
                className="w-full rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-left text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.07] transition-colors hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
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
