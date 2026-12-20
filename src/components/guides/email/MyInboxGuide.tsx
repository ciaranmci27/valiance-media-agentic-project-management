'use client';

import { useState } from 'react';
import { Select } from '@/components/ui/inputs/Select';
import { BookA, CheckCircle2, CircleHelp, Eye, Forward, Lightbulb, Mail, PauseCircle, Route, Settings2, User, Users } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { EmailJourney } from '@/components/guides/EmailJourney';
import {
  GuideCallout, GuideFacts, GuideGlossary, GuideHero, GuideLiveState, GuidePage, GuideRows, GuideSteps, GuideText, type GuideSection,
} from '@/components/guides/GuidePage';
import { GUIDE_SETUP_HREFS } from '@/components/guides/registry';
import { PersonalForwardingTabs } from '@/components/guides/email/ForwardingTabs';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { useEmailGuideViewer } from '@/components/guides/email/email-guide-data';
import { mailState } from '@/lib/email-home';
import { useRead } from '@/lib/query-cache';
import { useAiHub } from '@/lib/use-ai-hub';
import { myInboxesRead } from '@/lib/reads';
import { formatAgo, formatDay } from '@/lib/time-format';
import { OWNERS_READ_PERSONAL_LINE, type InboxSettings } from '@/lib/communications/inbox-types';

/**
 * The "Your inbox" guide: how a person's own email reaches the app, in plain
 * words. The promise it leads with: we never get access to your mailbox; you
 * forward a copy, and you can stop any time. Live: the viewer's own inbox
 * (Receiving since, waiting, a problem, or not set up), the domain they
 * write from and their assistant's name, all read at render.
 */
export default function MyInboxGuide() {
  const { isDemo, domainFromEmail } = useEmailGuideViewer();
  const read = useRead(myInboxesRead(isDemo));
  const [selectedId, setSelectedId] = useState('');
  const inboxes = read.data?.inboxes ?? [];
  const inbox = inboxes.length === 1 ? inboxes[0] : inboxes.find(item => item.id === selectedId) ?? null;
  const needsSelection = inboxes.length > 1 && !inbox;
  const ownersRead = read.data?.owners_read_personal;
  const domain = inbox ? inbox.address.split('@')[1] : domainFromEmail;
  const view = useAiHub().assistant;
  const sorting = view?.capabilities?.actions.includes('inbox.read');
  const drafting = view?.capabilities?.actions.includes('inbox.drafts');
  const assistant = sorting || drafting ? view?.assistant : null;
  const assistantName = assistant?.name ?? 'Your assistant';
  const setup = (label: string, variant: 'primary' | 'secondary' = 'primary') => (
    <Button href={GUIDE_SETUP_HREFS.myInbox} variant={variant} size="sm">{label}</Button>
  );

  const sections: GuideSection[] = [
    {
      id: 'short-version',
      title: 'The short version',
      icon: <Lightbulb />,
      children: (
        <GuideRows
          rows={[
            { icon: <Mail />, title: 'Your mail stays where it is', detail: 'Gmail, Outlook or whatever you use now keeps working exactly as before. Nothing moves.' },
            { icon: <Forward />, title: 'You forward a copy', detail: 'You turn on forwarding in your own email. A copy of each new email comes here; the original stays with you.' },
            { icon: <PauseCircle />, title: 'You can stop any time', detail: 'Turn forwarding off and nothing new arrives. You never gave us a password, so there is nothing to take back.' },
          ]}
        />
      ),
    },
    {
      id: 'how-it-works',
      title: 'How it works',
      icon: <Route />,
      children: (
        <div className="space-y-4">
          <EmailJourney variant="personal" domain={domain} address={inbox?.address} />
          <GuideText>
            <p>
              Forwarding is something your email already does: it sends a copy of each new email to another address.
              The app gives you a private address to forward to. That is the only connection.
            </p>
          </GuideText>
        </div>
      ),
    },
    {
      id: 'privacy',
      title: 'What we can and can’t see',
      icon: <Eye />,
      children: (
        <div className="space-y-4">
          <GuideFacts
            yesTitle="What the app gets"
            yes={[
              'Only the emails you forward, from the moment you turn it on.',
              'Who sent each one, the subject, the message and its attachments.',
            ]}
            noTitle="What the app never gets"
            no={[
              'Your email password, or any way to sign in to your mailbox.',
              'Older emails, other folders, or anything you don’t forward.',
              'A way to send, change or delete anything in your mailbox.',
            ]}
          />
          <div>
            <p className="mb-3 text-sm font-medium text-white">Who in the app can read it</p>
            <GuideRows
              rows={[
                { icon: <User />, title: 'You', detail: 'It is your inbox. It shows in the Inbox under your name, for you.' },
                ...(assistant ? [{ icon: <ICONS.ai />, title: assistantName, detail: sorting
                  ? 'You let it read and sort your own inbox.'
                  : 'When you ask for a draft, it can read the email you want to answer until it finishes the draft.' }] : []),
                { icon: <Users />, title: 'People you choose', detail: 'People you share your inbox with can read your mail.' },
                {
                  icon: <Eye />,
                  title: 'Owners of this workspace',
                  aside: typeof ownersRead === 'boolean' ? <Pill tone={ownersRead ? 'waiting' : 'good'} dot>{ownersRead ? 'On here' : 'Off here'}</Pill> : null,
                  detail: ownersRead === undefined
                    ? read.loading ? 'Checking who can read your mail.' : 'Couldn’t check Owner access. Check your inbox settings before forwarding mail.'
                    : ownersRead
                    ? `${OWNERS_READ_PERSONAL_LINE}. This is a workspace setting, and your inbox's settings always say so.`
                    : 'Not here. A workspace can turn this on; if it ever does, your inbox’s settings say so.',
                },
              ]}
            />
          </div>
        </div>
      ),
    },
    {
      id: 'set-it-up',
      title: 'Set it up',
      icon: <Settings2 />,
      action: setup(inbox ? 'Open your inbox setup' : 'Connect your inbox', inbox ? 'secondary' : 'primary'),
      children: (
        <div className="space-y-5">
          <GuideSteps
            steps={[
              { title: 'Tell the app your address', detail: 'The one you read every day. It takes a few seconds.' },
              { title: 'Copy your private forwarding address', detail: 'The app makes one just for you.' },
              { title: 'Turn on forwarding in your email', detail: 'Pick where your email lives below for the exact clicks.' },
              { title: 'Send yourself a test', detail: 'Setup turns to Receiving on its own when it arrives. About two minutes in all.' },
            ]}
          />
          {needsSelection ? (
            <p className="text-sm text-zinc-300">Choose your inbox at the top of this guide to see its forwarding address.</p>
          ) : (
            <PersonalForwardingTabs key={inbox?.id} forwardTo={inbox?.routing_address} relayDomain={read.data?.relay_domain} />
          )}
        </div>
      ),
    },
    ...(sorting || drafting ? [{
      id: 'assistant',
      title: `What ${assistant ? assistant.name : 'your assistant'} does with it`,
      icon: <ICONS.ai />,
      children: (
        <div className="space-y-4">
          {sorting && <GuideRows
            rows={[
              { icon: <CheckCircle2 />, title: 'Done', aside: <Pill tone="good" dot>Done</Pill>, detail: 'Small, safe things it did itself, like filing an email on its project. Each one has Undo. Only when you allow it to act on its own.' },
              { icon: <CircleHelp />, title: 'Done, worth a look', aside: <Pill tone="waiting" dot>Check this</Pill>, detail: 'It acted but wasn’t fully sure, so it shows you what it did. Undo is one tap away.' },
              { icon: <Lightbulb />, title: 'Suggested', aside: <Pill tone="info" dot>Suggested</Pill>, detail: 'Review suggestions in your inbox before applying them.' },
            ]}
          />}
          {drafting && (
            <GuideCallout tone="privacy" title="Review replies">
              Read each draft and send it from your own email when you’re ready.
            </GuideCallout>
          )}
        </div>
      ),
    }] : []),
    {
      id: 'stop',
      title: 'Stop or pause',
      icon: <PauseCircle />,
      action: inbox ? <Button href={EMAIL_PAGES.mine} variant="secondary" size="sm">Your inbox settings</Button> : undefined,
      children: (
        <GuideRows
          rows={[
            { icon: <Forward />, title: 'Stop for good', detail: 'Turn off forwarding in Gmail or Outlook. Nothing new arrives from that moment.' },
            { icon: <PauseCircle />, title: 'Pause in the app', detail: 'Turn your inbox off in Settings, Email, Your inbox. Mail forwarded while it is off is dropped, not kept.' },
            ...(sorting ? [{ icon: <ICONS.ai />, title: 'Keep the mail, stop the sorting', detail: 'Turn off Sort my inbox in Assistant settings. Your mail still arrives.' }] : []),
          ]}
        />
      ),
    },
    {
      id: 'words',
      title: 'Words you’ll see',
      icon: <BookA />,
      children: (
        <GuideGlossary
          terms={[
            { term: 'Forwarding', meaning: 'Your email sending a copy of each new email to another address. You turn it on and off.' },
            { term: 'Forwarding address', meaning: 'The private address the app gives you to forward to. Only your copies arrive there.' },
            { term: 'Receiving', meaning: 'Mail is arriving. The app shows since when.' },
            { term: 'Your inbox', meaning: 'Your forwarded email inside the app, in the Inbox under your name.' },
            ...(sorting ? [{ term: 'Suggestion', meaning: 'Something your assistant thinks you should do. Nothing happens until you say yes.' }] : []),
            ...(sorting ? [{ term: 'Undo', meaning: 'Puts back anything your assistant did, right where it did it.' }] : []),
          ]}
        />
      ),
    },
  ];

  return (
    <GuidePage
      hero={(
        <GuideHero
          icon={<Mail />}
          lead="Forward a copy of each new message to see it alongside your work."
          live={(
            <div className="space-y-3">
              {inboxes.length > 1 && (
                <Select
                  label="Your inbox"
                  placeholder="Choose an address"
                  options={inboxes.map(item => ({ value: item.id, label: item.address }))}
                  value={inbox?.id ?? ''}
                  onChange={setSelectedId}
                />
              )}
              {!needsSelection && <LiveState loading={read.loading} failed={read.failed} onRetry={read.reload} inbox={inbox} />}
            </div>
          )}
        >
          <p>You don&apos;t give us access to your email. You set up a forwarder, and only what you forward comes here.</p>
        </GuideHero>
      )}
      sections={sections}
    />
  );
}

function LiveState({ loading, failed, onRetry, inbox }: {
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  inbox: InboxSettings | null;
}) {
  if (loading) return <GuideLiveState tone="waiting" label="" loading />;
  if (failed) {
    return (
      <GuideLiveState
        tone="problem"
        label="Couldn't check"
        detail="Your inbox didn't load."
        action={<Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>}
      />
    );
  }
  if (!inbox) {
    return (
      <GuideLiveState
        tone="waiting"
        label="Not connected"
        detail="About two minutes, start to finish."
        action={<Button href={GUIDE_SETUP_HREFS.myInbox} size="sm">Connect your inbox</Button>}
      />
    );
  }
  const state = mailState(inbox);
  if (state === 'receiving') {
    const since = inbox.verified_at ?? inbox.last_received_at ?? inbox.created_at;
    return (
      <GuideLiveState
        tone="done"
        label={`Receiving since ${formatDay(since)}`}
        detail={inbox.last_received_at ? `Last email ${formatAgo(inbox.last_received_at, { midSentence: true })}.` : undefined}
      />
    );
  }
  if (state === 'problem') {
    return (
      <GuideLiveState
        tone="problem"
        label="Mail isn't arriving"
        detail={inbox.last_error ?? undefined}
        action={<Button href={GUIDE_SETUP_HREFS.myInbox} size="sm">Fix</Button>}
      />
    );
  }
  if (state === 'off') {
    return (
      <GuideLiveState
        tone="off"
        label="Off"
        detail="Mail forwarded while it is off is dropped."
        action={<Button href={EMAIL_PAGES.mine} variant="secondary" size="sm">Turn it on</Button>}
      />
    );
  }
  return (
    <GuideLiveState
      tone="waiting"
      label="Waiting for the first email"
      detail="Turn on forwarding, then send yourself a test."
      action={<Button href={GUIDE_SETUP_HREFS.myInbox} size="sm">Finish setup</Button>}
    />
  );
}
