'use client';

import { SortingNotice } from '@/components/inbox/SortingNotice';
import { useYourInboxHref } from './MyInboxPage';
import { WorkspaceRelayRepair } from './WorkspaceRelayRepair';
import { useDemo } from '@/lib/demo-context';
import { UserRound } from 'lucide-react';
import { emailCardGuide } from '@/components/settings/email/email-links';
import { useTurnOnLine } from '@/components/settings/email/ForwardingGuide';
import { configuredRelay, forwardingAddress, isExampleDomain } from '@/lib/communications/email/relay';
import { useAuth } from '@/lib/auth-context';
import { Button } from '@/components/ui/Button';
import { ICONS } from '@/lib/icons';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { ActionRow, RowList, RowsLoading, StatePill, inboxHref, type Read } from '@/components/settings/email/overview-rows';
import { mailState, type EmailHomeState, type InboxHealthFields } from '@/lib/email-home';
import { OWNERS_READ_PERSONAL_LINE, type MyInboxList, type InboxSettings } from '@/lib/communications/inbox-types';

/**
 * Settings > Email, Your inbox: the viewer's own address, never a team inbox
 * (emailHomeState yourInbox). None yet: Connect your inbox (an Owner's wizard
 * starts by turning email on while it is off; anyone else reads who does).
 * Connected: each of their own inboxes with its state, Fix first when one
 * has a problem. The Inbox's empty state shows the same rows (YourInboxRows).
 */

/** Problems first, so the fix is the first thing seen. */
export const sortProblemsFirst = <T extends InboxHealthFields>(list: T[]) => [...list].sort((a, b) => Number(mailState(b) === 'problem') - Number(mailState(a) === 'problem'));

/**
 * An inbox's line under its name: the next step while it waits for its first
 * email, else its address. Your own inbox is titled by its address already.
 */
export function inboxMeta(inbox: InboxHealthFields & { address: string }, own = false) {
  const waiting = mailState(inbox) === 'waiting';
  if (inbox.enabled && typeof inbox.routing_address === 'string' && !forwardingAddress(inbox.routing_address)) {
    return 'Finish relay setup before sending a test.';
  }
  if (own) return waiting ? 'Send yourself a test email to check it.' : undefined;
  return <span className="break-words">{waiting ? `Send a test email to ${inbox.address}` : inbox.address}</span>;
}

/** The viewer's own inboxes as rows, with Fix on one that has a problem: Settings and the Inbox's empty state. */
export function YourInboxRows({ inboxes, open = true, relay, onSaved, sorting }: {
  inboxes: InboxSettings[];
  open?: boolean;
  sorting?: MyInboxList['inbox_sorting'];
  relay?: string;
  onSaved?: (updated: InboxSettings) => void;
}) {
  const { isDemoMode } = useDemo();
  const settings = useYourInboxHref();
  return (
    <>
      {sortProblemsFirst(inboxes).map((item) => {
        const repair = !isDemoMode && relay && configuredRelay(relay) && isExampleDomain(item.routing_domain) ? onSaved : undefined;
        return (
          <ActionRow key={item.id} icon={<UserRound />} title={<span className="break-words">{item.address}</span>} state={<StatePill inbox={item} />}
            // Named by its address: a personal inbox is named after its person, and the card already says Your inbox.
            meta={repair || isDemoMode ? undefined : inboxMeta(item, true)}
            actions={repair ? undefined : mailState(item, isDemoMode) === 'problem'
              ? <Button size="sm" href={settings} aria-label="Fix your inbox">Fix</Button>
              : open ? <>
                {/* On a phone the state needs the room; the Guide's Open your inbox setup reaches the same page. */}
                <span className="hidden sm:contents"><Button size="sm" variant="ghost" href={settings} aria-label="Your inbox settings">Settings</Button></span>
                <Button size="sm" variant="secondary" href={inboxHref(item.id)} aria-label="Open your inbox in Inbox">Open</Button>
              </> : undefined}>
            {!repair && item.enabled && sorting && (
              <div className="px-4 pb-3 empty:hidden">
                <SortingNotice state={sorting.inboxes.find(row => row.inbox_id === item.id)?.state} personal own id={item.id} />
              </div>
            )}
            {repair && <div className="px-4 pb-3"><WorkspaceRelayRepair inbox={item} relay={relay ?? ''} onSaved={repair} /></div>}
          </ActionRow>
        );
      })}
    </>
  );
}

export function YourInboxCard({ state, mine, onSaved }: { state: EmailHomeState; mine: Read<MyInboxList>; onSaved: (updated: InboxSettings) => void }) {
  const { access } = useAuth();
  const turnOnLine = useTurnOnLine();
  // How your inbox works: in the card's header, only when this person may read that guide.
  const inboxGuide = emailCardGuide('yourInbox', access);
  const guideLink = inboxGuide ? <Button size="sm" variant="secondary" icon={<ICONS.guide size={14} aria-hidden="true" />} href={inboxGuide.href} aria-label={inboxGuide.label}>Guide</Button> : undefined;

  return (
    <Card fill title="Your inbox" icon={<UserRound />} id="your-inbox" description={mine?.owners_read_personal === true ? `${OWNERS_READ_PERSONAL_LINE}.`
      : mine?.owners_read_personal === false ? 'Only you and people you give access to can read this mail.' : 'Checking who can read your mail.'} action={guideLink}>
      {state.loading || !mine ? (
        <RowsLoading label="Loading your inbox" />
      ) : state.yourInbox === 'connect' ? (
        <EmptyState compact icon={<UserRound />} title="Not connected"
          description={state.actions === 'blocked' ? turnOnLine : 'Your mail provider forwards a copy here. Your mail stays where it is.'}
          action={state.actions === 'ready' ? <Button size="sm" href={EMAIL_PAGES.mine}>Connect your inbox</Button> : undefined} />
      ) : (
        // A short list sets its own height; a long one scrolls in its own area (Rule 14).
        <div className={mine.inboxes.length > 6 ? 'card-scroll' : undefined}>
          <RowList label="Your inbox">
            <YourInboxRows sorting={mine.inbox_sorting} inboxes={mine.inboxes} relay={mine.relay_domain} onSaved={onSaved} />
          </RowList>
        </div>
      )}
    </Card>
  );
}
