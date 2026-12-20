'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { EMAIL_PAGES, useSettingsAccess } from '@/components/settings/settings-groups';

export function emailSubpageTitle(path: string, show: ReturnType<typeof useSettingsAccess>['show']) {
  const pages: Record<string, string | false> = {
    [EMAIL_PAGES.mine]: show.myInbox && 'Your inbox',
    [EMAIL_PAGES.handler]: show.emailInboxes && 'Team inboxes',
    [EMAIL_PAGES.newShared]: show.emailInboxes && 'New team inbox',
    [EMAIL_PAGES.addresses]: show.emailInboxes && 'Addresses and projects',
    [EMAIL_PAGES.personal]: show.personalInboxes && 'Personal inboxes',
    [EMAIL_PAGES.receiving]: show.receiving && 'Receiving',
    [EMAIL_PAGES.rules]: show.mailRules && 'Mail rules',
    [EMAIL_PAGES.sending]: show.smtp && 'Sending',
  };
  return pages[path] || null;
}

export function EmailSubpage({
  need,
  children,
}: {
  /** inbox: inbound_email.manage. mine: inbound_email.personal. smtp: smtp.manage (and not demo mode). receiving and rules: inbound_email.setup. */
  need: 'inbox' | 'mine' | 'smtp' | 'receiving' | 'rules' | 'personal';
  children: ReactNode;
}) {
  const router = useRouter();
  const { show } = useSettingsAccess();
  const allowed = { inbox: show.emailInboxes, mine: show.myInbox, smtp: show.smtp, receiving: show.receiving, rules: show.mailRules, personal: show.personalInboxes }[need];

  useEffect(() => {
    if (!allowed) router.replace(EMAIL_PAGES.overview);
  }, [allowed, router]);

  return allowed ? children : null;
}
