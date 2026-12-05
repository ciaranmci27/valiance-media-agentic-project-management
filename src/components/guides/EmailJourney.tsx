'use client';

import { useId, type ReactNode } from 'react';
import { ArrowDown, ArrowRight, Bot, CheckSquare, Inbox, Lock, Send, Users } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { AvatarGroup } from '@/components/ui/Avatar';
import { StepNumber } from '@/components/ui/StepNumber';

/**
 * How an email reaches the app, as one picture anyone reads at a glance: the
 * mailbox on the left stays the person's (or the team's) and nothing about it
 * changes; a copy of what they forward crosses the arrow; on the app side the
 * agent reads it and the result shows. Shared by the email guides and the
 * email setup wizards (`compact`).
 *
 * Real text in an ordered list, so a screen reader hears the journey in
 * order. Lays itself out by its own width (a container), not the screen's:
 * side by side from 36rem, stacked below, so a compact one fits a wizard
 * step (about 600px) and stacks on a phone. Under reduced motion the dots
 * along the arrow are hidden; the arrow alone says it.
 */

export interface EmailJourneyProps {
  /** personal: one person's own mailbox. shared: a team address like hello@. */
  variant: 'personal' | 'shared';
  /** For a wizard step: tighter, the stops always stacked inside each side. */
  compact?: boolean;
  /** The domain the addresses show ("acme.com"); left out, a neutral example. */
  domain?: string;
  /** The exact address, when known (the person's own, or the team inbox's). */
  address?: string;
  /** Who reads it in the app: the assistant's or agent's name. Left out, "Your assistant" or "The agent". */
  agentName?: string;
  /** The shared variant: whether a person, not an agent, sorts it. */
  handledByPerson?: boolean;
  /** The shared variant: the people who read it, shown as faces. */
  people?: { id: string; name: string; avatar?: string }[];
  className?: string;
}

const EXAMPLE_DOMAIN = 'yourcompany.com';

export function EmailJourney({
  variant, compact = false, domain, address, agentName, handledByPerson = false, people, className = '',
}: EmailJourneyProps) {
  const titleId = useId();
  const shared = variant === 'shared';
  const host = domain?.trim() || EXAMPLE_DOMAIN;
  const mailbox = address?.trim() || `${shared ? 'hello' : 'you'}@${host}`;
  const reader = agentName?.trim() || (shared ? (handledByPerson ? 'A teammate' : 'The agent') : 'Your assistant');
  const readerIcon = shared ? (handledByPerson ? <Users /> : <Bot />) : <ICONS.ai />;

  const outside: StopProps[] = [
    {
      n: 1,
      icon: <Send />,
      title: shared ? 'A customer writes' : 'Someone writes to you',
      detail: <>An email is sent to <Address>{mailbox}</Address>.</>,
    },
    {
      n: 2,
      icon: <Inbox />,
      title: shared ? 'Your team address gets it' : 'Your mailbox gets it, unchanged',
      detail: shared
        ? 'It lands where it always has: the group or shared mailbox keeps every email.'
        : 'It stays in Gmail or Outlook, exactly as today.',
      extra: shared && people && people.length > 0 ? <AvatarGroup users={people} max={5} size="xs" /> : null,
    },
  ];
  const inside: StopProps[] = [
    {
      n: 3,
      icon: readerIcon,
      title: `${reader} reads it`,
      detail: shared
        ? (handledByPerson ? 'It is waiting in the Inbox for them to pick up.' : 'It files it on the right client and project, and works out what is needed.')
        : 'It files it on the right project and works out what you need to do.',
    },
    {
      n: 4,
      icon: <CheckSquare />,
      title: shared ? 'Your team sees the result' : 'You see the result',
      detail: shared
        ? 'Tasks, reminders and reply drafts in the Inbox, with who sorts each one.'
        : 'Tasks, reminders and reply drafts, waiting for your OK.',
    },
  ];

  return (
    <figure aria-labelledby={titleId} className={`@container ${className}`}>
      <figcaption id={titleId} className="sr-only">
        {shared
          ? `How mail to ${mailbox} reaches the app: your team address keeps every email, a copy of what you forward comes to the app, ${reader.toLowerCase()} reads it and your team sees the result.`
          : `How your email reaches the app: your mailbox keeps every email, a copy of what you forward comes to the app, ${reader.toLowerCase()} reads it and you see the result.`}
      </figcaption>
      <ol className="flex flex-col @xl:flex-row @xl:items-stretch">
        <Side
          tone="outside"
          compact={compact}
          icon={<Lock />}
          title={shared ? 'Your team address' : 'Your mailbox'}
          line={shared ? 'Stays your company’s. We never get a password or access to it.' : 'Stays yours. We never get your password or access to it.'}
          stops={outside}
        />
        <Arrow compact={compact} />
        <Side
          tone="app"
          compact={compact}
          icon={readerIcon}
          title="In the app"
          line="Only what you forward. Turn forwarding off and it stops."
          stops={inside}
        />
      </ol>
    </figure>
  );
}

function Address({ children }: { children: string }) {
  return <span className="break-words font-mono text-zinc-200">{children}</span>;
}

interface StopProps {
  n: number;
  icon: ReactNode;
  title: string;
  detail: ReactNode;
  extra?: ReactNode;
}

function Side({ tone, compact, icon, title, line, stops }: {
  tone: 'outside' | 'app';
  compact: boolean;
  icon: ReactNode;
  title: string;
  line: string;
  stops: StopProps[];
}) {
  const surface = tone === 'app'
    ? 'bg-brand-500/[0.08] ring-brand-500/25'
    : 'bg-white/[0.03] ring-white/[0.08]';
  return (
    <li className={`@container/side flex min-w-0 flex-1 flex-col rounded-xl ring-1 ring-inset ${surface} ${compact ? 'p-4' : 'p-4 @3xl:p-5'}`}>
      <div className="flex items-start gap-2.5">
        <span className={`mt-0.5 inline-flex flex-shrink-0 [&>svg]:h-4 [&>svg]:w-4 ${tone === 'app' ? 'text-brand-300' : 'text-zinc-400'}`} aria-hidden="true">{icon}</span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">{title}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{line}</p>
        </div>
      </div>
      <ol className={`mt-4 grid gap-3 ${compact ? '' : '@[26rem]/side:grid-cols-2'}`}>
        {stops.map((stop) => <Stop key={stop.n} {...stop} tone={tone} />)}
      </ol>
    </li>
  );
}

function Stop({ n, icon, title, detail, extra, tone }: StopProps & { tone: 'outside' | 'app' }) {
  return (
    <li className="flex min-w-0 gap-3 rounded-lg bg-white/[0.04] p-3 ring-1 ring-inset ring-white/[0.06]">
      <StepNumber n={n} size="sm" className="mt-px" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-sm font-medium text-white">
          <span className={`inline-flex flex-shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5 ${tone === 'app' ? 'text-brand-300' : 'text-zinc-400'}`} aria-hidden="true">{icon}</span>
          <span className="min-w-0">{title}</span>
        </p>
        <p className="mt-1 text-xs leading-relaxed text-zinc-400">{detail}</p>
        {extra && <div className="mt-2">{extra}</div>}
      </div>
    </li>
  );
}

/** The forwarding arrow: sideways between the two sides when they sit side by side, downwards when they stack. */
function Arrow({ compact }: { compact: boolean }) {
  const label = 'A copy of what you forward';
  return (
    <li className={`flex flex-shrink-0 items-center justify-center ${compact ? '@xl:w-24' : '@xl:w-32'}`}>
      {/* Stacked: a short line down with the label beside it. */}
      <div className="flex items-center gap-3 py-2 @xl:hidden">
        <div className="flex flex-col items-center">
          <span className="relative block h-10 w-px bg-brand-400/60" aria-hidden="true">
            <Dots axis="y" />
          </span>
          <ArrowDown size={14} className="-mt-1 text-brand-300" aria-hidden="true" />
        </div>
        <span className="text-xs font-medium text-brand-300">{label}</span>
      </div>
      {/* Side by side: the label over a line that runs right. */}
      <div className="hidden w-full flex-col items-center gap-2 px-2 @xl:flex">
        <span className="text-center text-[11px] font-medium leading-4 text-brand-300">{label}</span>
        <div className="flex w-full items-center">
          <span className="relative block h-px flex-1 bg-brand-400/60" aria-hidden="true">
            <Dots axis="x" />
          </span>
          <ArrowRight size={14} className="-ml-1 flex-shrink-0 text-brand-300" aria-hidden="true" />
        </div>
      </div>
    </li>
  );
}

function Dots({ axis }: { axis: 'x' | 'y' }) {
  const place = axis === 'x' ? '-top-[2.5px]' : '-left-[2.5px]';
  return (
    <>
      <span data-axis={axis} className={`guide-flow-dot ${place}`} />
      <span data-axis={axis} className={`guide-flow-dot ${place}`} />
      <span data-axis={axis} className={`guide-flow-dot ${place}`} />
    </>
  );
}
