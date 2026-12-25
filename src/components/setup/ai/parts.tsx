'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, Check, RefreshCw } from 'lucide-react';
import { CopyButton } from '@/components/agent/ConnectPanel';
import { StepNumber } from '@/components/ui/StepNumber';
import type { FlowStep } from '@/components/ui/Stepper';
import { checkedWords, useNow, type Watch } from './use-watch';

export const AI_SETUP_STEPS: readonly FlowStep[] = [
  { key: 'pick', label: 'Pick your AI' },
  { key: 'connect', label: 'Connect the server' },
  { key: 'try', label: 'See it work' },
];

/** What to do, in order: one instruction a row, with what to copy under it. */
export function Instructions({ children }: { children: ReactNode }) {
  return <ol className="divide-y divide-white/[0.06]">{children}</ol>;
}

export function Instruction({ n, title, line, children }: { n: number; title: string; line?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex items-start gap-3 py-5 first:pt-0 last:pb-0">
      <StepNumber n={n} />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="pt-0.5 text-sm font-medium text-zinc-100">{title}</p>
        {line && <p className="text-sm leading-relaxed text-zinc-400">{line}</p>}
        {children}
      </div>
    </li>
  );
}

/** One command to paste, whole and selectable. */
export function Command({ text }: { text: string }) {
  return (
    <div className="flex flex-wrap items-start gap-2 rounded-lg bg-white/[0.06] px-3 py-2">
      <code className="min-w-0 flex-auto basis-52 select-all whitespace-pre-wrap wrap-anywhere py-1 font-mono text-xs text-white">{text}</code>
      <CopyButton text={text} what="Command" />
    </div>
  );
}

/** Something to know before going on. Amber is for what cannot be got back. */
export function Note({ tone = 'neutral', children }: { tone?: 'neutral' | 'caution'; children: ReactNode }) {
  const caution = tone === 'caution';
  return (
    <div className={`flex items-start gap-2.5 rounded-lg px-3.5 py-3 text-sm leading-relaxed text-zinc-300 ${caution ? 'bg-amber-500/[0.08]' : 'bg-white/[0.04]'}`}>
      {caution && <AlertTriangle size={15} className="mt-1 flex-shrink-0 text-amber-300" aria-hidden="true" />}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** The live line under the instructions: what PM is waiting for, and that it is still looking. */
export function WatchLine({ watch, waitingFor }: { watch: Watch; waitingFor: string }) {
  const now = useNow(1000);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg bg-white/[0.04] px-3.5 py-3">
      <p role="status" className="flex min-w-0 items-center gap-2.5 text-sm text-zinc-200">
        <RefreshCw size={14} className="flex-shrink-0 animate-spin text-zinc-400 [animation-duration:3s] motion-reduce:animate-none" aria-hidden="true" />
        <span className="min-w-0">{waitingFor}</span>
      </p>
      <p className="text-xs tabular-nums text-zinc-400">
        {watch.failing ? 'Could not check. Trying again.' : checkedWords(watch.checkedAt, now)}
      </p>
    </div>
  );
}

/** One fact that holds, ticked. */
export function DoneRow({ title, line }: { title: string; line?: ReactNode }) {
  return (
    <li className="flex items-start gap-3 py-3.5 first:pt-0 last:pb-0">
      <span className="mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-emerald-500/[0.14] text-emerald-300" role="img" aria-label="Done">
        <Check size={13} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-zinc-100">{title}</p>
        {line && <p className="mt-0.5 text-xs text-zinc-400">{line}</p>}
      </div>
    </li>
  );
}

/** One thing to do from here: what it is, one line, its button. */
export function ActionRow({ title, line, action }: { title: string; line: ReactNode; action: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-sm font-medium text-zinc-100">{title}</p>
        <p className="mt-0.5 text-xs text-zinc-400">{line}</p>
      </div>
      {action}
    </li>
  );
}
