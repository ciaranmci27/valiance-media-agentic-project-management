'use client';

import { Inbox as InboxIcon, MailWarning, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { EmptyState } from '@/components/ui/EmptyState';
import { EMAIL_PAGES, useSettingsAccess } from '@/components/settings/settings-groups';
import { ActionRow, RowList, RowsLoading, StatePill } from '@/components/settings/email/overview-rows';
import { YourInboxRows, inboxMeta, sortProblemsFirst } from '@/components/settings/email/YourInboxCard';
import { teamInboxHref } from '@/components/settings/email/TeamInboxesCard';
import { useTurnOnLine } from '@/components/settings/email/ForwardingGuide';
import { MAIL_STATE_PILL, emailHomeState, mailState, pickRelayDomain, type InboxHealthFields, type Loaded } from '@/lib/email-home';
import { OWNERS_READ_PERSONAL_LINE } from '@/lib/communications/inbox-types';
import { useDemo } from '@/lib/demo-context';
import { useRead, type ReadState } from '@/lib/query-cache';
import { inboxMembershipsRead, myInboxesRead, relayDomainRead, teamInboxesRead } from '@/lib/reads';

/** A cached read as the state function takes it: loading (undefined), failed (null) or done. */
const loaded = <T,>(read: ReadState<T>): Loaded<T> => (read.failed ? null : read.data);

/**
 * The whole Inbox before any email has arrived: the same two kinds of inbox,
 * in the same words and from the same state (emailHomeState) as Settings >
 * Email, each row with its button into the wizard Settings uses. Its four reads
 * are cached and start together.
 */
export function InboxEmptyState() {
  const { show } = useSettingsAccess();
  const { isDemoMode } = useDemo();
  const turnOnLine = useTurnOnLine();
  const mineRead = useRead(show.myInbox ? myInboxesRead(isDemoMode) : null);
  const teamRead = useRead(show.emailInboxes ? teamInboxesRead(isDemoMode) : null);
  const membershipsRead = useRead(show.sharedYoureIn && !show.emailInboxes ? inboxMembershipsRead(isDemoMode) : null);
  const relayRead = useRead(show.receiving ? relayDomainRead(isDemoMode) : null);
  const mine = loaded(mineRead);
  const team = loaded(teamRead);
  const memberships = loaded(membershipsRead);

  const state = emailHomeState({
    demo: isDemoMode,
    // The Inbox shows no sending or mail rules: only what decides the two rows.
    viewer: { myInbox: show.myInbox, sharedYoureIn: show.sharedYoureIn, manageInboxes: show.emailInboxes, receiving: show.receiving, mailRules: false, smtp: false },
    relayDomain: pickRelayDomain(show, { relay: loaded(relayRead), teamInboxes: team, myInboxes: mine }),
    myInboxes: mine ? mine.inboxes : mine,
    memberships: memberships ? memberships.inboxes : memberships,
    teamInboxes: team ? team.inboxes : team,
    sending: undefined,
  });
  const retry = () => { mineRead.reload(); teamRead.reload(); membershipsRead.reload(); relayRead.reload(); };
  const ready = state.actions === 'ready';
  const teamList = sortProblemsFirst<InboxHealthFields & { name: string; address: string }>(state.team === 'manage' ? team?.inboxes ?? [] : memberships?.inboxes ?? []);

  return (
    <div className="flex h-full flex-col overflow-y-auto p-6">
      <div className="m-auto w-full max-w-2xl">
        <div className="text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-white/[0.06]">
            <InboxIcon size={22} className="text-zinc-400" aria-hidden="true" />
          </div>
          <h2 className="text-base font-semibold text-white">No email yet</h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-zinc-400">
            Email from your inbox and your team inboxes lands here, sorted, with the tasks it made. Replies go from your own mail.
          </p>
        </div>

        <div className="mt-8">
          {state.loading ? (
            <RowsLoading label="Loading your email setup" />
          ) : state.failed ? (
            <EmptyState variant="error" compact title="Couldn't load your email setup" description="Check your connection and try again." onRetry={retry} />
          ) : (state.yourInbox !== 'hidden' || state.team !== 'hidden') && (
            <>
              {/* Put the workspace prerequisite before either inbox. */}
              {state.problems.some((problem) => problem.key === 'receiving') && (
                <div className="mb-3">
                  <RowList label="Email for your company">
                    <ActionRow icon={<MailWarning />} title="Email for your company" state={<Pill tone={MAIL_STATE_PILL.problem.tone} dot>{MAIL_STATE_PILL.problem.label}</Pill>}
                      meta={state.receivingSetUp === false ? 'Set up a relay domain first to get your forwarding address.' : "We couldn't check that the app can receive mail."}
                      actions={<Button size="sm" href={EMAIL_PAGES.receiving}>{state.receivingSetUp === false ? 'Set up relay domain' : 'Fix'}</Button>} />
                  </RowList>
                </div>
              )}
              <RowList label="Your email">
                {state.yourInbox === 'connect' && (
                  <ActionRow icon={<UserRound />} title="Your inbox" meta="Forward mail from your own address."
                    actions={ready ? <Button size="sm" href={EMAIL_PAGES.mine}>Connect your inbox</Button> : undefined} />
                )}
                {state.yourInbox === 'list' && mine && <YourInboxRows inboxes={mine.inboxes} open={false} />}
                {state.team !== 'hidden' && teamList.length === 0 && (
                  <ActionRow icon={<InboxIcon />} title="Team inboxes"
                    meta={state.team === 'manage' ? 'Shared addresses, like support@.' : "You're not in one yet. An Admin can add you."}
                    actions={state.team === 'manage' && ready ? <Button size="sm" href={EMAIL_PAGES.newShared}>Add a team inbox</Button> : undefined} />
                )}
                {teamList.map((item) => (
                  <ActionRow key={item.id} icon={<InboxIcon />} title={item.name} state={<StatePill inbox={item} />} meta={inboxMeta(item)}
                    actions={state.team === 'manage' && mailState(item) === 'problem'
                      ? <Button size="sm" href={teamInboxHref(item.id)} aria-label={`Fix ${item.name}`}>Fix</Button>
                      : undefined} />
                ))}
              </RowList>
              {mine?.owners_read_personal && <p className="mt-3 text-center text-xs text-zinc-400">{OWNERS_READ_PERSONAL_LINE}.</p>}
              {!ready && <p className="mt-3 text-center text-xs text-zinc-400">{turnOnLine}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
