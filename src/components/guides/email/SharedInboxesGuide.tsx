'use client';

import { BookA, Bot, Inbox, ListChecks, Route, Settings2, User, Users } from 'lucide-react';
import { AvatarGroup } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { EmailJourney } from '@/components/guides/EmailJourney';
import {
  GuideCallout, GuideFacts, GuideGlossary, GuideHero, GuideLiveState, GuidePage, GuideRows, GuideSteps, GuideText, type GuideSection,
} from '@/components/guides/GuidePage';
import { GUIDE_SETUP_HREFS, canSetUpSharedInboxes } from '@/components/guides/registry';
import { SharedForwardingTabs } from '@/components/guides/email/ForwardingTabs';
import { useEmailGuideViewer } from '@/components/guides/email/email-guide-data';
import { MAIL_STATE_PILL, mailState } from '@/lib/email-home';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { inboxMembershipsRead } from '@/lib/reads';
import { formatAgo } from '@/lib/time-format';
import type { InboxMembership } from '@/lib/communications/inbox-types';

/**
 * The "Team inboxes" guide (address /guides/shared-inboxes): a team address
 * (hello@, support@) read together in the app, sorted by an agent or a
 * person. Nothing is sent from the app: replies are drafts a person sends.
 * Everyone who reads team inboxes sees how it works and the inboxes they
 * are in; whoever sets them up (inbound_email.manage) also sees the setup
 * chapter. Live: the viewer's team inboxes, their addresses, readers and
 * who sorts them, read at render.
 */
export default function SharedInboxesGuide() {
  const { access } = useAuth();
  const { isDemo, domainFromEmail } = useEmailGuideViewer();
  const canSetUp = canSetUpSharedInboxes(access);
  const read = useRead(inboxMembershipsRead(isDemo));
  const inboxes = read.data?.inboxes ?? [];
  const first = inboxes[0] ?? null;
  const domain = first ? first.address.split('@')[1] : domainFromEmail;
  const host = domain ?? 'yourcompany.com';
  const agent = first ? sorterOf(first) : null;
  const people = first ? first.members.filter((member) => member.kind === 'person' && !member.is_agent).map((member) => ({ id: member.id, name: member.name })) : [];

  const sections: GuideSection[] = [
    {
      id: 'what-it-is',
      title: 'What a team inbox is',
      icon: <Inbox />,
      children: (
        <GuideText>
          <p>
            One address your whole team shares, like <Mono>{`support@${host}`}</Mono> or <Mono>{`hello@${host}`}</Mono>.
            If you have used a Google Group or a shared mailbox, it is the same idea.
          </p>
          <p>
            In the app, its email sits in the Inbox for everyone who reads it, filed on the right client and project,
            with one clear answer to &ldquo;who is sorting this?&rdquo;
          </p>
        </GuideText>
      ),
    },
    {
      id: 'who',
      title: 'Who reads it and who sorts it',
      icon: <Users />,
      children: (
        <GuideRows
          rows={[
            { icon: <Users />, title: 'Readers', detail: 'Everyone added to the inbox, people or whole groups. They see every email in it.' },
            { icon: <Bot />, title: 'Sorted by an agent', detail: 'An AI agent reads each email first, files it and suggests what to do. A person approves anything that matters.' },
            { icon: <User />, title: 'Or sorted by a person', detail: 'A teammate picks each email up instead. You can switch between the two at any time.' },
          ]}
        />
      ),
    },
    {
      id: 'how',
      title: 'How mail gets in',
      icon: <Route />,
      children: (
        <div className="space-y-5">
          <EmailJourney
            variant="shared"
            domain={domain}
            address={first?.address}
            agentName={agent?.name}
            handledByPerson={!!agent && !agent.is_agent}
            people={people}
          />
          <GuideCallout tone="privacy" title="Nobody gives us access to the team mailbox">
            The team address keeps working exactly as it does today. A forwarder sends the app a copy, and turning the forwarder off stops it.
          </GuideCallout>
          <SharedForwardingTabs example={first?.address ?? `hello@${host}`} />
        </div>
      ),
    },
    {
      id: 'agent',
      title: 'What the agent does, and never does',
      icon: <Bot />,
      children: (
        <GuideFacts
          yesTitle="What it does"
          yes={[
            'Reads each new email and files it on the right client and project.',
            'Suggests tasks, reminders and reply drafts for your team to approve.',
            'Does small, safe things itself only when the inbox allows it, each with Undo.',
          ]}
          noTitle="What it never does"
          no={[
            'Send email. Replies are drafts a person sends from the team address.',
            'Mix clients: one client’s email never lands on another client’s work.',
            'Change or delete anything in the team mailbox.',
          ]}
        />
      ),
    },
    {
      id: 'yours',
      title: 'The inboxes you’re in',
      icon: <ListChecks />,
      children: <YourInboxes loading={read.loading} failed={read.failed} onRetry={read.reload} inboxes={inboxes} canSetUp={canSetUp} />,
    },
    ...(canSetUp ? [{
      id: 'set-one-up',
      title: 'Set one up',
      icon: <Settings2 />,
      action: <Button href={GUIDE_SETUP_HREFS.sharedInbox} size="sm">Add a team inbox</Button>,
      children: (
        <GuideSteps
          steps={[
            { title: 'Name it and give its address', detail: <>The address people already write to, like <Mono>{`support@${host}`}</Mono>.</> },
            { title: 'Add who reads it', detail: 'People or whole groups. You can change this later.' },
            { title: 'Choose who sorts it', detail: 'An agent, or a teammate.' },
            { title: 'Turn on forwarding', detail: 'Copy the inbox’s forwarding address into your Google Group or Microsoft 365, as shown above.' },
            { title: 'Send a test', detail: 'The inbox turns to Receiving on its own when it arrives.' },
          ]}
        />
      ),
    } satisfies GuideSection] : []),
    {
      id: 'words',
      title: 'Words you’ll see',
      icon: <BookA />,
      children: (
        <GuideGlossary
          terms={[
            { term: 'Team inbox', meaning: 'A team address read together in the app.' },
            { term: 'Forwarder', meaning: 'A setting on the team address that sends a copy of each email to the app.' },
            { term: 'Reader', meaning: 'Someone who sees the inbox’s email in the app.' },
            { term: 'Sorted by', meaning: 'Who picks each new email up first: an agent or a person. Nothing is sent from the app.' },
            { term: 'Receiving', meaning: 'Mail is arriving in the app.' },
            { term: 'Reply draft', meaning: 'A suggested reply. A person reads it and sends it from the team address.' },
          ]}
        />
      ),
    },
  ];

  return (
    <GuidePage
      hero={(
        <GuideHero
          icon={<Inbox />}
          lead="One team address, read together, with an agent or a teammate sorting each email."
          live={<LiveSummary loading={read.loading} failed={read.failed} onRetry={read.reload} inboxes={inboxes} canSetUp={canSetUp} />}
        >
          <p>The team mailbox stays where it is. A forwarder sends the app a copy of each new email, and that is all the app gets.</p>
        </GuideHero>
      )}
      sections={sections}
    />
  );
}

function Mono({ children }: { children: string }) {
  return <span className="break-words font-mono text-zinc-100">{children}</span>;
}

/** Who sorts an inbox: its main handler, else its first agent. */
function sorterOf(inbox: InboxMembership) {
  return inbox.members.find((member) => member.is_primary) ?? inbox.members.find((member) => member.is_agent) ?? null;
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 'es'}`;
}

function LiveSummary({ loading, failed, onRetry, inboxes, canSetUp }: {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  inboxes: InboxMembership[];
  canSetUp: boolean;
}) {
  if (loading) return <GuideLiveState tone="waiting" label="" loading />;
  if (failed) {
    return <GuideLiveState tone="problem" label="Couldn't check" detail="Your team inboxes didn't load." action={<Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>} />;
  }
  if (inboxes.length === 0) {
    return (
      <GuideLiveState
        tone="waiting"
        label="Not in one yet"
        detail={canSetUp ? 'Set one up for your team in a few minutes.' : 'An Owner or Admin adds you to a team inbox.'}
        action={canSetUp ? <Button href={GUIDE_SETUP_HREFS.sharedInbox} size="sm">Add a team inbox</Button> : undefined}
      />
    );
  }
  const off = inboxes.filter((inbox) => mailState(inbox) === 'off');
  const waiting = inboxes.filter((inbox) => mailState(inbox) === 'waiting');
  const count = `You read ${plural(inboxes.length, 'team inbox')}.`;
  if (off.length > 0) {
    return <GuideLiveState tone="off" label={`${off.length} off`} detail={`${count} ${off.map((inbox) => inbox.name).join(', ')} ${off.length === 1 ? 'is' : 'are'} switched off.`} />;
  }
  if (waiting.length > 0) {
    return <GuideLiveState tone="waiting" label="Waiting for the first email" detail={`${count} ${waiting.map((inbox) => inbox.name).join(', ')} ${waiting.length === 1 ? 'is' : 'are'} waiting for the first email.`} />;
  }
  return <GuideLiveState tone="done" label="Receiving" detail={count} />;
}

function YourInboxes({ loading, failed, onRetry, inboxes, canSetUp }: {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  inboxes: InboxMembership[];
  canSetUp: boolean;
}) {
  if (loading) return <GuideLiveState tone="waiting" label="" loading />;
  if (failed) return <EmptyState variant="error" compact title="Couldn't load your team inboxes" description="Check your connection and try again." onRetry={onRetry} />;
  if (inboxes.length === 0) {
    return (
      <EmptyState
        compact
        icon={<Inbox />}
        title="You're not in a team inbox yet"
        description={canSetUp ? 'Set one up and add your team.' : 'An Owner or Admin adds you, and it shows here.'}
        action={canSetUp ? <Button href={GUIDE_SETUP_HREFS.sharedInbox} size="sm">Add a team inbox</Button> : undefined}
      />
    );
  }
  return (
    <ul className="divide-y divide-white/[0.06]">
      {inboxes.map((inbox) => {
        const pill = MAIL_STATE_PILL[mailState(inbox)];
        const sorter = sorterOf(inbox);
        const readers = inbox.members.filter((member) => !member.is_agent).map((member) => ({ id: member.id, name: member.name }));
        return (
          <li key={inbox.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-white">{inbox.name}</span>
                <Pill tone={pill.tone} dot>{pill.label}</Pill>
              </div>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-400">
                <span className="break-words font-mono">{inbox.address}</span>
                <span aria-hidden="true">·</span>
                <span>{sorter ? `Sorted by ${sorter.name}` : 'Nobody sorts it yet'}</span>
                <span aria-hidden="true">·</span>
                <span>{inbox.role === 'handler' ? 'You sort it' : 'You read it'}</span>
                {inbox.last_received_at && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Last email {formatAgo(inbox.last_received_at, { midSentence: true })}</span>
                  </>
                )}
              </p>
            </div>
            {readers.length > 0 && <AvatarGroup users={readers} max={5} size="xs" />}
          </li>
        );
      })}
    </ul>
  );
}

