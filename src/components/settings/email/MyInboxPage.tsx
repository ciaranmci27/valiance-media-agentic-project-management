'use client';

import { useEffect, useMemo, useState } from 'react';
import { UserRound } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { receivingState } from '@/components/settings/email/ForwardingGuide';
import { PersonalInboxSection } from '@/components/settings/email/PersonalInboxSection';
import { useDemo } from '@/lib/demo-context';
import { inboxSettingsClient } from '@/lib/communications/inbox-client';

/**
 * Settings > Email > My inbox: the guided setup until you have an inbox (and
 * while you are finishing it), then the inbox itself with its settings.
 */
export function MyInboxPage() {
  const { isDemoMode } = useDemo();
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const [state, setState] = useState<'loading' | 'failed' | 'setup' | 'connected'>('loading');

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    client.myInboxes().then(
      ({ inboxes }) => {
        // Still waiting for its first email: the setup resumes at forwarding.
        if (!cancelled) setState(inboxes.length > 1 || inboxes.some((inbox) => receivingState(inbox) !== 'waiting') ? 'connected' : 'setup');
      },
      () => { if (!cancelled) setState('failed'); },
    );
    return () => { cancelled = true; };
  }, [client, attempt]);
  const retry = () => { setState('loading'); setAttempt((n) => n + 1); };

  if (state === 'connected') return <PersonalInboxSection />;
  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-labelledby="my-inbox-heading">
      <SettingsSectionHeader icon={UserRound} title="Connect your inbox" headingId="my-inbox-heading"
        description="About two minutes: your address, a forwarding rule that sends a copy here, and whether your assistant may sort it." />
      {state === 'loading' && <div aria-busy="true" aria-label="Loading your inbox" className="h-48 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" />}
      {state === 'failed' && <EmptyState variant="error" title="Couldn't load your inbox" description="Check your connection and try again." onRetry={retry} />}
      {state === 'setup' && <MyInboxSetup onDone={() => setState('connected')} doneLabel="See my inbox" />}
    </section>
  );
}
