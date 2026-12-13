'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, ChevronDown, Info, MessageCircle, ShieldCheck, X } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Pill, type PillTone } from '@/components/ui/Pill';
import { StepNumber } from '@/components/ui/StepNumber';
import { Bone, Skeleton } from '@/components/projects/TabLayout';

/**
 * The one frame every guide is built from (/guides/<slug>): a hero with the
 * short version and the viewer's live state, a table of contents (sticky
 * beside the guide on desktop, a jump menu above it on phones), then one
 * calm card per section. The pieces below (callouts, facts, steps, the live
 * state, the glossary) are what a guide's content is written with, so every
 * guide reads as one system.
 *
 * Width: the guide is one long text, so it reads at the 880px reading width
 * (Rule 9), with the contents beside it from lg.
 */

export interface GuideSection {
  /** The anchor: /guides/<slug>#<id>. */
  id: string;
  /** Sentence case, the words in the contents. */
  title: string;
  /** A 16px lucide icon element. */
  icon: ReactNode;
  /** Shown in the card header's action slot (a button into the setup). */
  action?: ReactNode;
  children: ReactNode;
}

export function GuidePage({ hero, sections }: {
  /** The top of the guide: `GuideHero`. */
  hero: ReactNode;
  /** In reading order; leave out what this viewer should not see. */
  sections: GuideSection[];
}) {
  const active = useActiveSection(sections.map((section) => section.id));
  return (
    <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,880px)]">
      <nav aria-label="On this page" className="hidden lg:block">
        <div className="sticky top-6">
          <p className="px-3 pb-2 text-xs font-medium text-zinc-400">On this page</p>
          <ul className="space-y-0.5">
            {sections.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  aria-current={active === section.id ? 'location' : undefined}
                  className={`flex items-start gap-2 rounded-lg px-3 py-1.5 text-sm leading-snug transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                    active === section.id ? 'bg-white/[0.06] text-white' : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
                  }`}
                >
                  <span className="mt-[3px] inline-flex flex-shrink-0 [&>svg]:h-3.5 [&>svg]:w-3.5" aria-hidden="true">{section.icon}</span>
                  <span className="min-w-0">{section.title}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </nav>

      <div className="min-w-0 space-y-6 [overflow-wrap:anywhere]">
        <JumpMenu sections={sections} />
        {hero}
        {sections.map((section) => (
          <div key={section.id} id={section.id} className="scroll-mt-6">
            <Card title={section.title} icon={section.icon} action={section.action} id={`${section.id}-title`}>
              {section.children}
            </Card>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Phones and tablets: the contents fold into one line above the guide. */
function JumpMenu({ sections }: { sections: GuideSection[] }) {
  const [open, setOpen] = useState(false);
  return (
    <nav aria-label="On this page" className="glass-card rounded-xl lg:hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-sm font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        Jump to a section
        <ChevronDown size={16} className={`text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
          {sections.map((section) => (
            <li key={section.id}>
              <a
                href={`#${section.id}`}
                onClick={() => setOpen(false)}
                className="flex items-center gap-2.5 px-4 py-2.5 text-sm text-zinc-300 hover:bg-white/[0.04] hover:text-white focus:outline-none focus-visible:bg-white/[0.06]"
              >
                <span className="inline-flex flex-shrink-0 text-zinc-400 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">{section.icon}</span>
                {section.title}
              </a>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}

/** The section in view: the last one whose top has passed the upper third of the screen. */
function useActiveSection(ids: string[]): string | null {
  const [active, setActive] = useState<string | null>(ids[0] ?? null);
  const key = ids.join('|');
  useEffect(() => {
    const list = key ? key.split('|') : [];
    if (list.length === 0) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const line = window.innerHeight / 3;
      let current = list[0];
      for (const id of list) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= line) current = id;
      }
      setActive(current);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    // The page may scroll in the window or in the app's main area: listen to both.
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [key]);
  return active;
}

/** The top of a guide: the short version in a sentence, a line more, and the viewer's live state. */
export function GuideHero({ icon, lead, children, live }: {
  /** A 20px lucide icon element for the guide. */
  icon: ReactNode;
  lead: string;
  children?: ReactNode;
  /** `GuideLiveState`: where this viewer stands, with the one action. */
  live?: ReactNode;
}) {
  return (
    <section className="glass-card rounded-xl p-4 lg:p-5">
      <div className="flex items-start gap-4">
        <span className="hidden h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-brand-500/[0.12] text-brand-300 ring-1 ring-inset ring-brand-500/25 sm:flex [&>svg]:h-5 [&>svg]:w-5" aria-hidden="true">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-lg font-semibold leading-snug tracking-tight text-white">{lead}</p>
          {children && <div className="mt-2 space-y-2 text-sm leading-relaxed text-zinc-300">{children}</div>}
        </div>
      </div>
      {live && <div className="mt-4">{live}</div>}
    </section>
  );
}

export type GuideLiveTone = 'done' | 'waiting' | 'problem' | 'off';

const LIVE_PILL: Record<GuideLiveTone, PillTone> = { done: 'good', waiting: 'waiting', problem: 'problem', off: 'neutral' };

/**
 * "Try it": where this viewer stands right now, from their real data. Done
 * says since when; anything else says the next step, with the button that
 * takes it (never a dead end).
 */
export function GuideLiveState({ tone, label, detail, action, loading = false, leading }: {
  tone: GuideLiveTone;
  /** The Pill's words, three or so ("Receiving", "Not set up yet"). */
  label: string;
  detail?: ReactNode;
  /** The one action: a Button into the right setup (Fix, Set it up, Open). */
  action?: ReactNode;
  /** Still reading: a skeleton in the same space. */
  loading?: boolean;
  /** A logo or face before the state, e.g. a ProviderLogo with its badge. */
  leading?: ReactNode;
}) {
  if (loading) {
    return (
      <Skeleton label="Checking your setup" className="flex items-center gap-3 rounded-lg bg-white/[0.03] p-3 ring-1 ring-inset ring-white/[0.06]">
        <Bone className="h-5 w-20 rounded-full" />
        <Bone className="h-3 max-w-[16rem] flex-1" />
      </Skeleton>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-white/[0.03] p-3 ring-1 ring-inset ring-white/[0.06]" aria-live="polite">
      {leading}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
        <Pill tone={LIVE_PILL[tone]} dot>{label}</Pill>
        {detail && <span className="min-w-0 text-sm text-zinc-300">{detail}</span>}
      </div>
      {action}
    </div>
  );
}

const CALLOUT = {
  info: { icon: <Info />, surface: 'bg-brand-500/[0.08] ring-brand-500/20', ink: 'text-brand-300' },
  privacy: { icon: <ShieldCheck />, surface: 'bg-emerald-500/[0.08] ring-emerald-500/20', ink: 'text-emerald-300' },
} as const;

/** A short note set apart: info for a tip, privacy for a promise about what stays private. */
export function GuideCallout({ tone = 'info', title, children }: {
  tone?: keyof typeof CALLOUT;
  title?: string;
  children: ReactNode;
}) {
  const look = CALLOUT[tone];
  return (
    <div className={`flex gap-3 rounded-lg p-4 ring-1 ring-inset ${look.surface}`}>
      <span className={`mt-0.5 inline-flex flex-shrink-0 [&>svg]:h-4 [&>svg]:w-4 ${look.ink}`} aria-hidden="true">{look.icon}</span>
      <div className="min-w-0 text-sm leading-relaxed text-zinc-300">
        {title && <p className="font-medium text-white">{title}</p>}
        <div className={title ? 'mt-1' : ''}>{children}</div>
      </div>
    </div>
  );
}

/** Two short lists side by side: what is true (ticks) and what never happens (crosses). */
export function GuideFacts({ yesTitle, yes, noTitle, no }: {
  yesTitle: string;
  yes: ReactNode[];
  noTitle: string;
  no: ReactNode[];
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FactList title={yesTitle} items={yes} kind="yes" />
      <FactList title={noTitle} items={no} kind="no" />
    </div>
  );
}

function FactList({ title, items, kind }: { title: string; items: ReactNode[]; kind: 'yes' | 'no' }) {
  return (
    <div className="rounded-lg bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.06]">
      <p className="text-sm font-medium text-white">{title}</p>
      <ul className="mt-3 space-y-2.5">
        {items.map((item, index) => (
          <li key={index} className="flex gap-2.5 text-sm leading-relaxed text-zinc-300">
            <span
              className={`mt-0.5 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-full ${kind === 'yes' ? 'bg-emerald-500/[0.16] text-emerald-300' : 'bg-white/[0.06] text-zinc-400'}`}
              aria-hidden="true"
            >
              {kind === 'yes' ? <Check size={10} strokeWidth={3} /> : <X size={10} strokeWidth={3} />}
            </span>
            <span className="sr-only">{kind === 'yes' ? 'Yes: ' : 'Never: '}</span>
            <span className="min-w-0">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Numbered steps, each a short title and an optional line under it. */
export function GuideSteps({ steps }: { steps: { title: ReactNode; detail?: ReactNode }[] }) {
  return (
    <ol className="space-y-3">
      {steps.map((step, index) => (
        <li key={index} className="flex gap-3">
          <StepNumber n={index + 1} />
          <div className="min-w-0 pt-0.5">
            <p className="text-sm font-medium text-white">{step.title}</p>
            {step.detail && <div className="mt-1 text-sm leading-relaxed text-zinc-400">{step.detail}</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Rows of one thing each: an icon tile, a short title and a line (what the agent does, the kinds of result). */
export function GuideRows({ rows }: { rows: { icon: ReactNode; title: ReactNode; detail: ReactNode; aside?: ReactNode }[] }) {
  return (
    <ul className="divide-y divide-white/[0.06]">
      {rows.map((row, index) => (
        <li key={index} className="flex gap-3 py-3 first:pt-0 last:pb-0">
          <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-zinc-300 ring-1 ring-inset ring-white/[0.06] [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
            {row.icon}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-white">{row.title}{row.aside}</div>
            <div className="mt-0.5 text-sm leading-relaxed text-zinc-400">{row.detail}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Words you'll see: each term in plain words. */
export function GuideGlossary({ terms }: { terms: { term: string; meaning: ReactNode }[] }) {
  return (
    <dl className="divide-y divide-white/[0.06]">
      {terms.map((item) => (
        <div key={item.term} className="grid gap-1 py-3 first:pt-0 last:pb-0 sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
          <dt className="text-sm font-medium text-white">{item.term}</dt>
          <dd className="text-sm leading-relaxed text-zinc-400">{item.meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Example things to say, each a tap that opens the in-app chat with the
 * words already typed, for the person to change or send (`onPick`). Without
 * `onPick` (no one to ask yet, the demo) they read as plain examples.
 */
export function GuidePrompts({ prompts, onPick }: { prompts: string[]; onPick?: (text: string) => void }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {prompts.map((prompt) => (
        <li key={prompt} className="min-w-0">
          {onPick ? (
            <button
              type="button"
              onClick={() => onPick(prompt)}
              aria-label={`Try it in chat: ${prompt}`}
              className="group flex h-full w-full items-start gap-2.5 rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-left text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.07] transition-colors hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <MessageCircle size={14} className="mt-[3px] flex-shrink-0 text-brand-300" aria-hidden="true" />
              <span className="min-w-0 flex-1">{prompt}</span>
              <ArrowUpRight size={14} className="mt-[3px] flex-shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-300" aria-hidden="true" />
            </button>
          ) : (
            <p className="flex h-full items-start gap-2.5 rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.07]">
              <MessageCircle size={14} className="mt-[3px] flex-shrink-0 text-zinc-500" aria-hidden="true" />
              <span className="min-w-0">{prompt}</span>
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A paragraph of guide text at the reading size. */
export function GuideText({ children }: { children: ReactNode }) {
  return <div className="space-y-3 text-sm leading-relaxed text-zinc-300">{children}</div>;
}
