import type { ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Logo } from '@/components/ui/Logo';

/**
 * The workspace's logo over a signed-out page. These pages follow the
 * visitor's theme (unlike the sidebar and portal, which pin dark chrome), so
 * the lockup has to follow it too. Both are rendered and CSS picks one: no
 * flash, and nothing to hydrate.
 */
export function AuthLogo({ name }: { name?: string }) {
  return (
    <div className="mb-6 flex flex-col items-center gap-2 text-lg text-white">
      <Logo className="h-8 w-auto max-w-full dark:hidden" />
      <Logo variant="dark" className="hidden h-8 w-auto max-w-full dark:block" />
      {name && <span className="text-xs font-semibold text-zinc-300">{name}</span>}
    </div>
  );
}

/**
 * Every signed-out page a person fills in (sign in, reset, invite): the logo,
 * then one card holding the title, what to do and the form. `footer` is the
 * quiet line under the card. `title` is left out while a link is being read.
 */
export function AuthCard({ title, lead, leadRole, logoName, footer, children }: {
  title?: string;
  lead?: ReactNode;
  leadRole?: 'status';
  /** The workspace's name under its logo, when the brand asks for it. */
  logoName?: string;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <main className="w-full max-w-sm">
      <AuthLogo name={logoName} />
      <Card bodyClassName="p-5">
        <div aria-live={leadRole ? undefined : 'polite'}>
          {title && <h1 className="text-lg font-semibold tracking-tight text-zinc-100">{title}</h1>}
          {lead && <div role={leadRole} className={`text-sm text-zinc-400 ${title ? 'mt-1' : ''}`}>{lead}</div>}
        </div>
        {children && <div className="mt-5 space-y-4 empty:hidden">{children}</div>}
      </Card>
      {footer && <div className="mt-4 text-center text-xs text-zinc-400">{footer}</div>}
    </main>
  );
}

/** What went wrong, above the form. */
export function AuthError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-500/[0.12] p-3 text-sm text-red-300">
      <AlertCircle size={15} className="mt-0.5 flex-shrink-0" aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </div>
  );
}
