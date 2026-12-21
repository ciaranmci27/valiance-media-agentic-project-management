'use client';

import { useEffect, useMemo, useState } from 'react';
import { Inbox, UserRound } from 'lucide-react';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { receivingState } from '@/components/settings/email/ForwardingGuide';
import { PersonalInboxSection } from '@/components/settings/email/PersonalInboxSection';
import { useAuth } from '@/lib/auth-context';
import type { MyInboxList } from '@/lib/communications/inbox-types';
import { useDemo } from '@/lib/demo-context';
import { inboxSettingsClient } from '@/lib/communications/inbox-client';

/**
 * Settings > Email > My inbox: the guided setup until you have an inbox (and
 * while you are finishing it), then the inbox itself with its settings.
 */
export function MyInboxPage() {
  const { isDemoMode } = useDemo();
  const { teamMemberId } = useAuth();
  return <InboxContent key={`${teamMemberId}/${isDemoMode}`} isDemoMode={isDemoMode} />;
}

function InboxContent({ isDemoMode }: { isDemoMode: boolean }) {
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const [state, setState] = useState<'loading' | 'failed' | 'finished' | MyInboxList>('loading');

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    client.myInboxes().then(
      (list) => { if (!cancelled) setState(list); },
      () => { if (!cancelled) setState('failed'); },
    );
    return () => { cancelled = true; };
  }, [client, attempt]);
  const retry = () => { setState('loading'); setAttempt((n) => n + 1); };

  // Finishing setup may have changed the address or sorting. Read the saved settings afresh.
  if (state === 'finished') return <PersonalInboxSection />;
  if (state === 'loading' || state === 'failed') {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <SettingsSectionHeader icon={Inbox} title="Your inbox" />
        {state === 'loading'
          ? <SkeletonRows label="Loading your inbox" action />
          : <EmptyState variant="error" title="Couldn't load your inbox" description="Check your connection and try again." onRetry={retry} />}
      </section>
    );
  }
  // One inbox still waiting for its first email resumes at forwarding.
  if (state.inboxes.length > 1 || state.inboxes.some((inbox) => receivingState(inbox) !== 'waiting')) {
    return <PersonalInboxSection initial={state} />;
  }
  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-labelledby="my-inbox-heading">
      <SettingsSectionHeader icon={UserRound} title="Connect your inbox" headingId="my-inbox-heading"
        description="About two minutes: enter your address and set up a forwarding rule to send a copy here." />
      <MyInboxSetup initial={state} onDone={() => setState('finished')} doneLabel="See my inbox" />
    </section>
  );
}
