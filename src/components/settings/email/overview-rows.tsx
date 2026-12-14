'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useDemo } from '@/lib/demo-context';
import { Pill } from '@/components/ui/Pill';
import { MAIL_STATE_PILL, mailState, type InboxHealthFields } from '@/lib/email-home';

/** The parts of the Settings > Email overview's cards: one row shape for every list on it. */

/** A read that is loading (undefined), failed (null) or done. */
export type Read<T> = T | null | undefined;

export const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Where an inbox opens in the Inbox. */
export const inboxHref = (inboxId: string) => `/inbox?inbox=${encodeURIComponent(inboxId)}`;

/** An inbox's state on its row: Receiving, Waiting for the first email, Needs a fix or Off. */
export function StatePill({ inbox }: { inbox: InboxHealthFields }) {
  const { isDemoMode } = useDemo();
  const pill = MAIL_STATE_PILL[mailState(inbox, isDemoMode)];
  return <Pill tone={pill.tone} dot>{pill.label}</Pill>;
}

const ROW = 'flex items-center gap-3 px-4 py-3';
const ICON = 'inline-flex flex-shrink-0 text-zinc-400 [&>svg]:h-[18px] [&>svg]:w-[18px]';

function RowText({ icon, title, state, meta }: { icon: ReactNode; title: ReactNode; state?: ReactNode; meta?: ReactNode }) {
  return (
    <>
      <span className={ICON} aria-hidden="true">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 break-words text-sm font-medium text-white">{title}</span>
          {state}
        </span>
        {meta && <span className="mt-0.5 block min-w-0 break-words text-xs text-zinc-400">{meta}</span>}
      </span>
    </>
  );
}

/** A row with its own buttons on the right (Open, Connect, Fix). */
export function ActionRow({ icon, title, state, meta, actions, children }: {
  icon: ReactNode;
  title: ReactNode;
  state?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** A small note under the row, inside it. */
  children?: ReactNode;
}) {
  return (
    <li>
      <div className={ROW}>
        <RowText icon={icon} title={title} state={state} meta={meta} />
        {actions && <span className="flex flex-shrink-0 items-center gap-2">{actions}</span>}
      </div>
      {children}
    </li>
  );
}

/** A row that is itself the link to the page it names. */
export function LinkRow({ href, icon, title, state, meta, children }: {
  href: string;
  icon: ReactNode;
  title: ReactNode;
  state?: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li>
      <Link
        href={href}
        className={`group ${ROW} rounded-lg transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500`}
      >
        <RowText icon={icon} title={title} state={state} meta={meta} />
        <ChevronRight size={16} className="flex-shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-300" aria-hidden="true" />
      </Link>
      {children}
    </li>
  );
}

/** The list the rows sit in. */
export function RowList({ label, children }: { label: string; children: ReactNode }) {
  return <ul aria-label={label} className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">{children}</ul>;
}

/** A loading list: two row-height bars. */
export function RowsLoading({ label }: { label: string }) {
  return (
    <div aria-busy="true" aria-label={label} className="space-y-2">
      <div className="h-14 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" />
      <div className="h-14 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" />
    </div>
  );
}
