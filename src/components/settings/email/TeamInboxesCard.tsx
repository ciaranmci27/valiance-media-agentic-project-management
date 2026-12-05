'use client';

import Link from 'next/link';
import { emailCardGuide } from '@/components/settings/email/email-links';
import { useAuth } from '@/lib/auth-context';
import { Inbox, Plus, Users, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ICONS } from '@/lib/icons';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { ActionRow, LinkRow, RowList, RowsLoading, StatePill, inboxHref, plural, type Read } from '@/components/settings/email/overview-rows';
import { inboxMeta, sortProblemsFirst } from '@/components/settings/email/YourInboxCard';
import { useTurnOnLine } from '@/components/settings/email/ForwardingGuide';
import { useRemembered } from '@/lib/use-remembered';
import type { EmailHomeState } from '@/lib/email-home';
import type { InboxMember, InboxMembershipList, InboxSettingsList, PersonalInboxHealth, YourAddressList } from '@/lib/communications/inbox-types';

/**
 * Settings > Email, Team inboxes (emailHomeState team). Whoever manages shared
 * inboxes (Owners and Admins) sees every shared inbox with its address, how many read it and its state, each
 * opening its settings (who reads it, who sorts it, its rules). For Owners,
 * a quiet line on teammates' own inboxes at the bottom, and a one-time note on
 * an inbox whose people the email groups update added so nobody lost access.
 * Anyone else sees the ones they are in, each "You're in this", or that they
 * are in none yet: never hidden, so the two kinds of inbox are learnable.
 * While email is off, anyone but an Owner reads who turns it on instead of
 * the buttons.
 */

/** Where an inbox's settings open on the Team inboxes page; `members` opens who reads it. */
export const teamInboxHref = (inboxId: string, members = false) =>
  `${EMAIL_PAGES.handler}?inbox=${encodeURIComponent(inboxId)}${members ? '&members=1' : ''}`;

/** `<inbox id>:<member id>` pairs whose "Added so they kept access" note was dismissed in this browser. */
const DISMISSED_KEY = 'pm.email.added-note-dismissed';
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string');

const names = (list: string[]) => (list.length <= 2 ? list.join(' and ') : `${list.slice(0, 2).join(', ')} and ${plural(list.length - 2, 'other', 'others')}`);

function whoReads(members: InboxMember[] | undefined): string | null {
  if (!members) return null;
  const people = members.filter((m) => m.kind === 'person').length;
  const groups = members.filter((m) => m.kind === 'group').length;
  if (people === 0 && groups === 0) return 'Nobody reads it yet';
  return [people > 0 && plural(people, 'person', 'people'), groups > 0 && plural(groups, 'group', 'groups')].filter(Boolean).join(', ');
}

export function TeamInboxesCard({ state, inboxes, memberships, members, isOwner, personal, addresses }: {
  state: EmailHomeState;
  /** Every team inbox, for whoever manages them (state.team 'manage'). */
  inboxes?: Read<InboxSettingsList>;
  /** The team inboxes this person is in (state.team 'read'). */
  memberships?: Read<InboxMembershipList>;
  members: Record<string, InboxMember[]>;
  isOwner: boolean;
  /** Teammates' own inboxes (Owners only): left out, no line. */
  personal?: PersonalInboxHealth[];
  /** Addresses, for someone without Mail setup (where they live otherwise): left out, no line. */
  addresses?: Read<YourAddressList>;
}) {
  const { access } = useAuth();
  const turnOnLine = useTurnOnLine();
  const manage = state.team === 'manage';
  const ready = state.actions === 'ready';
  // How team inboxes work: in the card's header, only when this person may read that guide.
  const guide = emailCardGuide('teamInboxes', access);
  const [dismissed, setDismissed] = useRemembered<string[]>(DISMISSED_KEY, [], isStringList);
  // Only Owners review who the update added (the list counts them for Owners alone).
  const reviewAdded = isOwner && (inboxes?.added_by_update ?? 0) > 0;
  // An inbox with a problem comes first, so the fix is the first thing seen.
  const list = sortProblemsFirst(inboxes?.inboxes ?? []);
  const theirs = sortProblemsFirst(memberships?.inboxes ?? []);

  const footLines: ({ href: string; label: string; value: string } | false | null | undefined)[] = [
    personal && { href: EMAIL_PAGES.personal, label: "Teammates' own inboxes", value: personal.length === 0 ? 'none connected' : `${personal.length} connected` },
    addresses && { href: EMAIL_PAGES.addresses, label: 'Addresses and projects', value: plural(addresses.addresses.length, 'address', 'addresses') },
  ];
  const foot = footLines.filter((line): line is { href: string; label: string; value: string } => !!line);

  return (
    <Card fill title="Team inboxes" icon={<Users />} id="team-inboxes"
      description="Shared addresses, like support@."
      action={(
        <>
          {guide && <Button size="sm" variant="secondary" icon={<ICONS.guide size={14} aria-hidden="true" />} href={guide.href} aria-label={guide.label}>Guide</Button>}
          {manage && ready && state.teamCount > 0 && <Button size="sm" variant="secondary" href={EMAIL_PAGES.newShared} icon={<Plus size={14} aria-hidden="true" />}>New inbox</Button>}
        </>
      )}>
      {state.loading || (manage ? !inboxes : !memberships) ? (
        <RowsLoading label="Loading team inboxes" />
      ) : !manage ? (
        theirs.length === 0 ? (
          <EmptyState compact icon={<Inbox />} title="You're not in a team inbox"
            description="An Admin can add you." />
        ) : (
          <div className={theirs.length > 6 ? 'card-scroll' : undefined}>
            <RowList label="Team inboxes you're in">
              {theirs.map((item) => (
                <ActionRow key={item.id} icon={<Inbox />} title={item.name} state={<StatePill inbox={item} />}
                  meta={<>{inboxMeta(item)}<span className="block">You&apos;re in this</span></>}
                  actions={<Button size="sm" variant="secondary" href={inboxHref(item.id)} aria-label={`Open ${item.name} in Inbox`}>Open</Button>} />
              ))}
            </RowList>
          </div>
        )
      ) : list.length === 0 ? (
        <EmptyState compact icon={<Inbox />} title="No team inboxes yet"
          description={ready ? 'For support@, billing@ or any address the team shares. Choose who reads it and who sorts it: about 5 minutes.' : turnOnLine}
          action={ready ? <Button size="sm" href={EMAIL_PAGES.newShared}>Add a team inbox</Button> : undefined} />
      ) : (
        <div className={list.length > 6 ? 'card-scroll' : undefined}>
          <RowList label="Team inboxes">
            {list.map((inbox) => {
              const added = reviewAdded
                ? (members[inbox.id] ?? []).filter((m) => m.added_by_update && !dismissed.includes(`${inbox.id}:${m.id}`))
                : [];
              const meta = [inbox.address, whoReads(members[inbox.id])].filter(Boolean).join(' · ');
              return (
                <LinkRow key={inbox.id} href={teamInboxHref(inbox.id)} icon={<Inbox />} title={inbox.name}
                  state={<StatePill inbox={inbox} />} meta={<span className="break-all">{meta}</span>}>
                  {added.length > 0 && (
                    <p className="flex items-center gap-2 px-4 pb-3 pl-[46px] text-xs text-zinc-400">
                      <span className="min-w-0">
                        Added {names(added.map((m) => m.name))} so {added.length === 1 ? 'they' : 'they all'} kept access.{' '}
                        <Link href={teamInboxHref(inbox.id, true)} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Check</Link>
                      </span>
                      <IconButton size="sm" icon={<X />} label="Dismiss this note"
                        onClick={() => setDismissed((current) => [...new Set([...current, ...added.map((m) => `${inbox.id}:${m.id}`)])])} />
                    </p>
                  )}
                </LinkRow>
              );
            })}
          </RowList>
        </div>
      )}
      {foot.length > 0 && (
        <ul className="card-foot mt-4 space-y-1 pt-3 text-xs">
          {foot.map((line) => (
            <li key={line.href}>
              <Link href={line.href} className="rounded text-zinc-400 hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                {line.label}: <span className="text-brand-300">{line.value}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
