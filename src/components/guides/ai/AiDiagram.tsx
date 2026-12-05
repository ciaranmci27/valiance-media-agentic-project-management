'use client';

import { useId, type ReactNode } from 'react';
import {
  ArrowDown, ArrowRight, BellRing, Bot, BookCheck, Briefcase, CheckSquare, Hand, Lock, MessageCircle, Server, Users,
} from 'lucide-react';
import { ICONS } from '@/lib/icons';

/**
 * The two kinds of AI in the app, as one picture anyone reads at a glance:
 * your assistant on the left (works for you alone, private to you), company
 * AI on the right (works for the whole team, under company rules), the
 * hand-over between them, and Needs you underneath: the one place both ask
 * you. Shared by the "Your assistant" and "Company AI" guides; `compact`
 * for a narrow space (a setup step, a card).
 *
 * Every name comes from the workspace at render (the assistant's name, the
 * workspace's word for it, the lead agent's name), with plain fallbacks, so
 * no install's names are written here. Real text in an ordered list, so a
 * screen reader hears it in order. Lays itself out by its own width (a
 * container): side by side from 36rem, stacked below. Under reduced motion
 * the dots along the hand-over are hidden; the arrow alone says it.
 */

export interface AiDiagramProps {
  /** The viewer's assistant's name, when they have one ("Your assistant" otherwise). */
  assistantName?: string | null;
  /** The lead company agent's name, when known ("your lead agent" otherwise). */
  leadAgentName?: string | null;
  /** Which side the guide is about: drawn a touch brighter. */
  focus?: 'assistant' | 'company';
  /** Tighter: two lines a side, for a narrow space. */
  compact?: boolean;
  className?: string;
}

export function AiDiagram({ assistantName, leadAgentName, focus, compact = false, className = '' }: AiDiagramProps) {
  const titleId = useId();
  const mine = assistantName?.trim() || 'Your assistant';
  const lead = leadAgentName?.trim() || 'your lead agent';

  const assistantFacts: Fact[] = [
    { icon: <Lock />, title: 'Works for you only', detail: 'It acts as you, with what you may see and do. Nobody else gives it work.' },
    { icon: <CheckSquare />, title: 'Your tasks, reminders and inbox', detail: 'It plans your day, reminds you and sorts your own email if you let it.' },
    { icon: <BookCheck />, title: 'Private to you', detail: 'What it remembers about you is yours. You see all of it and can delete any of it.' },
    { icon: <MessageCircle />, title: 'Talks to you in chat', detail: 'In the app, and in your chat app if your workspace connected one.' },
  ];
  const companyFacts: Fact[] = [
    { icon: <Users />, title: 'Works for the whole team', detail: 'Anyone it is shared with can ask it for help.' },
    { icon: <Briefcase />, title: 'Agents with jobs', detail: `Each one has a role, like support or bookkeeping, and ${lead} keeps the work moving.` },
    { icon: <Server />, title: 'Runs on your AI server', detail: 'One place your company set up, which runs every company agent.' },
    { icon: <Hand />, title: 'Follows company rules and asks first', detail: 'Anything risky waits for a person to say yes.' },
  ];

  return (
    <figure aria-labelledby={titleId} className={`@container ${className}`}>
      <figcaption id={titleId} className="sr-only">
        {`Two kinds of AI. ${mine} works for you only and is private to you. Company AI works for the whole team, follows company rules and asks before anything risky. ${mine} can hand company work to company AI. Both ask you for answers and approvals in one place: Needs you.`}
      </figcaption>
      <ol className="flex flex-col @xl:flex-row @xl:items-stretch">
        <Side
          tone="assistant"
          dim={focus === 'company'}
          compact={compact}
          icon={<ICONS.ai />}
          title={mine}
          line="Your own helper. One per person."
          facts={compact ? assistantFacts.slice(0, 2) : assistantFacts}
        />
        <HandOver compact={compact} />
        <Side
          tone="company"
          dim={focus === 'assistant'}
          compact={compact}
          icon={<Bot />}
          title="Company AI"
          line="The team’s agents. Shared by many people."
          facts={compact ? companyFacts.slice(0, 2) : companyFacts}
        />
      </ol>
      <NeedsYouBar compact={compact} />
    </figure>
  );
}

interface Fact {
  icon: ReactNode;
  title: string;
  detail: string;
}

function Side({ tone, dim, compact, icon, title, line, facts }: {
  tone: 'assistant' | 'company';
  dim: boolean;
  compact: boolean;
  icon: ReactNode;
  title: string;
  line: string;
  facts: Fact[];
}) {
  // Your assistant in the brand tone, company AI in quiet ink: two sides at a glance, in both themes.
  const surface = tone === 'assistant' ? 'bg-brand-500/[0.08] ring-brand-500/25' : 'bg-white/[0.03] ring-white/[0.10]';
  const ink = tone === 'assistant' ? 'text-brand-300' : 'text-zinc-300';
  return (
    <li className={`flex min-w-0 flex-1 flex-col rounded-xl ring-1 ring-inset ${surface} ${dim ? 'opacity-90' : ''} ${compact ? 'p-4' : 'p-4 @3xl:p-5'}`}>
      <div className="flex items-start gap-3">
        <span className={`flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.05] ring-1 ring-inset ring-white/[0.08] [&>svg]:h-4 [&>svg]:w-4 ${ink}`} aria-hidden="true">{icon}</span>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white">{title}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{line}</p>
        </div>
      </div>
      <ul className="mt-4 space-y-3">
        {facts.map((fact) => (
          <li key={fact.title} className="flex min-w-0 gap-2.5">
            <span className={`mt-0.5 inline-flex flex-shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5 ${ink}`} aria-hidden="true">{fact.icon}</span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-white">{fact.title}</p>
              {!compact && <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{fact.detail}</p>}
            </div>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** The hand-over: sideways between the sides when they sit side by side, downwards when they stack. */
function HandOver({ compact }: { compact: boolean }) {
  const label = 'Hands company work over';
  return (
    <li className={`flex flex-shrink-0 items-center justify-center ${compact ? '@xl:w-24' : '@xl:w-32'}`}>
      <div className="flex items-center gap-3 py-2 @xl:hidden">
        <div className="flex flex-col items-center">
          <span className="relative block h-10 w-px bg-brand-400/60" aria-hidden="true">
            <Dots axis="y" />
          </span>
          <ArrowDown size={14} className="-mt-1 text-brand-300" aria-hidden="true" />
        </div>
        <span className="text-xs font-medium text-brand-300">{label}</span>
      </div>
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

/** Underneath both sides: the one place either kind asks you. */
function NeedsYouBar({ compact }: { compact: boolean }) {
  return (
    <div className="mt-3 flex items-start gap-3 rounded-xl bg-amber-500/[0.08] p-3 ring-1 ring-inset ring-amber-500/20 @xl:items-center">
      <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-amber-500/[0.14] text-amber-300" aria-hidden="true">
        <BellRing size={16} />
      </span>
      <div className="min-w-0 text-sm leading-relaxed">
        <span className="font-medium text-white">Needs you</span>
        <span className="text-zinc-300">
          {compact ? ': where both ask you.' : ': one place where both ask you. Questions and approvals wait there until you answer.'}
        </span>
      </div>
    </div>
  );
}
