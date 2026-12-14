import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import type { PersonalInboxHealth } from '@/lib/communications/inbox-types';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';

/** Only the person who owns the inbox can change its forwarding destination. */
export function UnmatchedMailNotice({ personal }: { personal?: PersonalInboxHealth[] }) {
  const { teamMemberId } = useAuth();
  const count = personal?.filter(row => row.enabled && row.needs_repair && row.owner?.id !== teamMemberId).length;
  if (!count) return null;
  return (
    <p role="status" className="rounded-lg bg-amber-500/[0.14] px-4 py-3 text-sm leading-relaxed text-amber-300">
      {count === 1 ? 'One personal inbox still uses an example domain.' : `${count} personal inboxes still use an example domain.`}{' '}
      Mail cannot arrive there. <Link href={EMAIL_PAGES.personal} className="underline">See who needs to reconnect</Link>
    </p>
  );
}
