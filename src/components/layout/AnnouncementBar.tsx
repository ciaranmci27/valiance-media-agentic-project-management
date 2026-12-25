import type { ReactNode } from 'react';
import Link from 'next/link';
import { CircleArrowUp, TriangleAlert, X } from 'lucide-react';

interface AnnouncementProps {
  tone: 'update' | 'warning';
  children: ReactNode;
  href: string;
  action: string;
  /** The action opens another site, in its own tab. */
  external?: boolean;
  dismissLabel: string;
  onDismiss: () => void;
}

/** One short message, the next action and an accessible way to dismiss it. */
export function AnnouncementBar({ tone, children, href, action, external, dismissLabel, onDismiss }: AnnouncementProps) {
  const warning = tone === 'warning';
  const Icon = warning ? TriangleAlert : CircleArrowUp;
  const accent = warning ? 'text-amber-300' : 'text-brand-300';
  return (
    <div role="status" className={`flex items-center gap-3 border-b border-white/[0.06] px-4 py-2 text-sm ${warning ? 'bg-amber-500/[0.08]' : 'bg-brand-500/[0.08]'}`}>
      <Icon size={15} className={`flex-shrink-0 ${accent}`} aria-hidden="true" />
      <p className="min-w-0 flex-1 text-zinc-200">
        {children}{' '}
        <Link href={href} {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
          className={`rounded font-medium underline underline-offset-2 hover:decoration-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${accent}`}>
          {action}
        </Link>
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={dismissLabel}
        className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}
