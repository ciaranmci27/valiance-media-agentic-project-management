'use client';

import { Inbox, Mail, MailOpen, ShieldCheck, UserRound } from 'lucide-react';
import { emailCardGuide } from '@/components/settings/email/email-links';
import { useAuth } from '@/lib/auth-context';
import { Button } from '@/components/ui/Button';
import { ICONS } from '@/lib/icons';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { ActionRow, RowList, RowsLoading, StatePill, inboxHref, type Read } from '@/components/settings/email/overview-rows';
import { FORWARDING_PROMISE, mailState, type EmailHomeState, type InboxHealthFields } from '@/lib/email-home';
import { OWNERS_READ_PERSONAL_LINE, type InboxMembershipList, type InboxSettings, type MyInboxList } from '@/lib/communications/inbox-types';

/**
 * Settings > Email, for everyone: the mail you read, as where you stand
 * (emailHomeState yourEmail) says. Nothing yet: a welcome that starts the
 * inbox wizard and says plainly that it is a forward, not access to your
 * mailbox. Receiving not set up (and not yours to set up): who does it. Else
 * your own inbox (connect it, or its address and state) and each team inbox
 * you read, each with its state and Open. Who is in them and who sorts
 * them is for whoever manages inboxes, under Team inboxes.
 */
/** Problems first, so the fix is the first thing seen. */
const sortProblemsFirst = <T extends InboxHealthFields>(list: T[]) => [...list].sort((a, b) => Number(mailState(b) === 'problem') - Number(mailState(a) === 'problem'));

export function YourEmailCard({ mode, guide, hideConnect = false, showMine, showShared, mine, memberships, managed, isOwner, onRetry }: {
  mode: EmailHomeState['yourEmail'];
  /** The first email guide this person can open (emailGuideFor): offered while receiving is not set up, when the header has no inbox guide. */
  guide: string | null;
  /** The setup checklist above already offers Connect your inbox: no second Connect here. */
  hideConnect?: boolean;
  showMine: boolean;
  showShared: boolean;
  mine: Read<MyInboxList>;
  memberships: Read<InboxMembershipList>;
  /** The team inboxes in full, for whoever manages them: their errors show here too. */
  managed?: InboxSettings[];
  isOwner: boolean;
  onRetry: () => void;
}) {
  const { access } = useAuth();
  if (mode === 'hidden') return null;
  // How your inbox works: in the card's header, only when this person may read that guide.
  const inboxGuide = emailCardGuide('yourEmail', access);
  const guideLink = inboxGuide ? <Button size="sm" variant="secondary" icon={<ICONS.guide size={14} aria-hidden="true" />} href={inboxGuide.href} aria-label={inboxGuide.label}>Guide</Button> : undefined;

  if (mode === 'hero') {
    return (
      <Card fill title="Your email" icon={<Mail />} id="your-email" action={guideLink}>
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          <div className="flex flex-shrink-0 items-center gap-2" aria-hidden="true">
            <ProviderLogo provider="gmail" size="lg" tile decorative />
            <ProviderLogo provider="outlook" size="lg" tile decorative />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold text-white">Set up your inbox</h3>
            <p className="mt-1 max-w-xl text-sm text-zinc-300">Read and sort your own email here, next to your work. It takes about two minutes.</p>
            <p className="mt-3 flex max-w-xl items-start gap-2 text-xs leading-relaxed text-zinc-400">
              <ShieldCheck size={14} className="mt-0.5 flex-shrink-0 text-emerald-400" aria-hidden="true" />
              <span>{FORWARDING_PROMISE}</span>
            </p>
            <div className="mt-4">
              <Button href={EMAIL_PAGES.mine}>Set up your inbox</Button>
            </div>
          </div>
        </div>
      </Card>
    );
  }

  if (mode === 'blocked') {
    return (
      <Card fill title="Your email" icon={<Mail />} id="your-email" action={guideLink}>
        <EmptyState compact icon={<MailOpen />} title="Email isn't set up here yet"
          description={showMine
            ? 'An Owner sets up receiving once for the whole workspace. Then you can connect your inbox here.'
            : 'An Owner sets up receiving once for the whole workspace. Then the team inboxes you read show here.'}
          action={guide && !inboxGuide ? <Button size="sm" variant="secondary" href={guide}>How email works</Button> : undefined} />
      </Card>
    );
  }

  const loading = (showMine && mine === undefined) || (showShared && memberships === undefined);
  const failed = (showMine && mine === null) || (showShared && memberships === null);
  const shared = memberships?.inboxes ?? [];
  // Nothing of yours, nothing shared, and nothing to offer here (the checklist above has Connect): one calm line.
  const nothingYet = (!showMine || !mine || (mine.inboxes.length === 0 && hideConnect)) && shared.length === 0 && !!managed && managed.length === 0;

  const open = (id: string, name: string) => (
    <Button size="sm" variant="secondary" href={inboxHref(id)} aria-label={`Open ${name} in Inbox`}>Open</Button>
  );

  return (
    <Card fill title="Your email" icon={<Mail />} id="your-email" description="The mail you read here, and whether it is coming in." action={guideLink}>
      {loading ? (
        <RowsLoading label="Loading your email" />
      ) : failed ? (
        <EmptyState variant="error" compact title="Couldn't load your email" description="Check your connection and try again." onRetry={onRetry} />
      ) : nothingYet ? (
        <EmptyState compact icon={<Inbox />} title="Nothing to read here yet" description="Your own inbox and the team inboxes you read show here once they are set up." />
      ) : (
        // A short list sets its own height; a long one scrolls in its own area (Rule 14).
        <div className={(mine?.inboxes.length ?? 0) + shared.length > 6 ? 'card-scroll' : undefined}>
          <RowList label="Your email">
            {showMine && mine && (mine.inboxes.length === 0 ? (hideConnect ? null : (
              <ActionRow icon={<UserRound />} title="My inbox" meta="Not connected. Forward a copy of your own mail here to sort it with your work."
                actions={<Button size="sm" variant="secondary" href={EMAIL_PAGES.mine}>Connect</Button>} />
            )) : sortProblemsFirst(mine.inboxes).map((item) => (
              <ActionRow key={item.id} icon={<UserRound />} title="My inbox" state={<StatePill inbox={item} />}
                meta={<span className="break-all">{item.address}</span>}
                actions={mailState(item) === 'problem'
                  ? <Button size="sm" href={EMAIL_PAGES.mine} aria-label="Fix my inbox">Fix</Button>
                  : <>
                    <Button size="sm" variant="ghost" href={EMAIL_PAGES.mine} aria-label="My inbox settings">Settings</Button>
                    {open(item.id, 'My inbox')}
                  </>} />
            )))}
            {showShared && sortProblemsFirst(shared.map((item) => managed?.find((inbox) => inbox.id === item.id) ?? item)).map((item) => (
              <ActionRow key={item.id} icon={<Inbox />} title={item.name} state={<StatePill inbox={item} />}
                meta={<span className="break-all">{item.address}</span>}
                actions={open(item.id, item.name)} />
            ))}
            {showShared && shared.length === 0 && !(managed && managed.length === 0) && (
              <ActionRow icon={<Inbox />} title="No team inboxes"
                meta={isOwner && managed ? "You don't read any team inboxes yet. Add yourself to one under Team inboxes."
                  : managed ? "You don't read any team inboxes yet. Ask an Owner to add you."
                    : "You don't read any team inboxes yet. Ask an Admin to add you."} />
            )}
          </RowList>
          {mine?.owners_read_personal && mine.inboxes.length > 0 && <p className="mt-3 text-xs text-zinc-400">{OWNERS_READ_PERSONAL_LINE}.</p>}
        </div>
      )}
    </Card>
  );
}
