'use client';

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { BrandLoader } from '@/components/ui/BrandLoader';
import { Logo } from '@/components/ui/Logo';
import { PORTAL_STEPS } from './loaderSteps';
import { PortalRoot } from './PortalShell';

export function PortalLoading({
  steps = PORTAL_STEPS,
  announcement = 'Loading your portal',
}: {
  /** The lines the status reads, in order; the last one holds. */
  steps?: readonly string[];
  /** The one thing a screen reader hears, instead of every line. */
  announcement?: string;
}) {
  return (
    <PortalRoot>
      <main className="flex flex-1 items-center justify-center px-5 sm:px-8">
        <BrandLoader steps={steps} announcement={announcement} />
      </main>
    </PortalRoot>
  );
}

/** Full-page: a centred card for a portal or file that cannot be shown. */
export function PortalError({
  title,
  message,
  backHref,
  onRetry,
}: {
  title: string;
  message: string;
  /** When set, a "Back to portal" link follows the message. */
  backHref?: string;
  onRetry?: () => void;
}) {
  return (
    <PortalRoot>
      <main className="flex flex-1 items-center justify-center px-5 py-16 sm:px-8">
        <div className="vm-glass vm-card vm-rise w-full max-w-[26rem] p-8 sm:p-10">
          <Logo variant="dark" className="h-6 w-auto" />
          <h1 className="vm-h2 mt-8">{title}</h1>
          <p className="vm-muted mt-2.5 text-sm leading-relaxed">{message}</p>
          {onRetry && (
            <button type="button" onClick={onRetry} className="vm-btn vm-btn-primary vm-btn-sm mt-7 mr-2">
              Try again
            </button>
          )}
          {backHref && (
            <Link href={backHref} className="vm-btn vm-btn-ghost vm-btn-sm mt-7">
              <ArrowLeft size={15} aria-hidden="true" />
              Back to portal
            </Link>
          )}
        </div>
      </main>
    </PortalRoot>
  );
}

/** Inside the shell: the portal is live but no section has anything to show. */
export function PortalEmpty() {
  return (
    <div className="vm-glass vm-card vm-rise p-8 text-center sm:p-12">
      <h2 className="vm-h2">Nothing here yet</h2>
      <p className="vm-muted mt-2.5 text-sm">Check back soon for updates.</p>
    </div>
  );
}
