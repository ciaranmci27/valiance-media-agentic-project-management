import Link from 'next/link';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { aiHomeHref } from '@/lib/ai-home';
import { useAuth } from '@/lib/auth-context';
import type { InboxSortingState } from '@/lib/communications/inbox-types';
import { sortIssue } from '@/lib/communications/inbox-waiting';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';

export function SortingNotice({ state, personal, own, id }: {
  state?: InboxSortingState; personal: boolean; own: boolean; id: string;
}) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const issue = sortIssue(state);
  const view = useRead(own && issue && isModuleEnabled(access, 'agents') ? myAssistantRead(isDemoMode) : null).data;
  if (own && !view?.capabilities?.configurable.includes('sort_inbox')) return null;
  if (!issue || !isModuleEnabled(access, 'agents') || !isModuleEnabled(access, 'inbox')) return null;
  const assistant = own && state !== 'no_handler';
  const link = assistant ? aiHomeHref('assistant', {}, 'sort-inbox')
    : own ? EMAIL_PAGES.mine
    : !personal && hasPermission(access, 'inbound_email.manage') ? EMAIL_PAGES.handler + '?inbox=' + encodeURIComponent(id) : null;
  return (
    <p className="text-xs leading-relaxed text-zinc-300">
      {issue.message}{' '}
      {link ? <Link className="font-medium text-brand-300 underline underline-offset-2" href={link}>{issue.action}</Link>
        : personal && !own ? 'Ask the inbox owner to check setup.' : 'Ask a workspace owner to check setup.'}
    </p>
  );
}
