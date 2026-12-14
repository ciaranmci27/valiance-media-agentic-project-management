'use client';

import Link from 'next/link';
import { sharedSorting } from '@/components/ai/assistant/inbox-status';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';

/** Powers alone never grant access to a mailbox. Keep people in the editor until they save. */
export function InboxPowersNote({ scopes, liveKeys, saved = false, className = '' }: { scopes: string[]; liveKeys?: { scopes: string[] }[]; saved?: boolean; className?: string }) {
  const { access } = useAuth();
  const message = sharedSorting(scopes, liveKeys);
  if (!message) return null;
  const manage = hasPermission(access, 'inbound_email.manage');
  return (
    <p className={`text-sm text-zinc-300 ${className}`}>
      {!isModuleEnabled(access, 'inbox') ? 'Inbox is off for this workspace. Ask an owner to enable it.' : (
        <>
          {message}{' '}
          {manage ? saved ? (
            <Link href={EMAIL_PAGES.handler} className="font-medium text-brand-300 underline-offset-2 hover:underline">Check shared inbox handlers</Link>
          ) : 'After saving, check handlers in Settings > Email.' : 'Ask an inbox manager to check handlers.'}
        </>
      )}
    </p>
  );
}
