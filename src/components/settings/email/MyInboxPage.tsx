'use client';

import { useEffect, useMemo, useState } from 'react';
import { Inbox, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { receivingState } from '@/components/settings/email/ForwardingGuide';
import { PersonalInboxSection } from '@/components/settings/email/PersonalInboxSection';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { aiHomeHref } from '@/lib/ai-home';
import { useAiHub } from '@/lib/use-ai-hub';
import { useAuth } from '@/lib/auth-context';
import type { MyInboxList } from '@/lib/communications/inbox-types';
import { useDemo } from '@/lib/demo-context';
import { inboxSettingsClient } from '@/lib/communications/inbox-client';

/** One inbox still waiting for its first email resumes at forwarding. */
const connected = (list: MyInboxList) => list.inboxes.length > 1 || list.inboxes.some((inbox) => receivingState(inbox) !== 'waiting');

/** The inbox itself lives with the assistant that sorts it, when you have one. */
export function useYourInboxHref() {
  const hub = useAiHub();
  return hub.access.assistantContent && hub.assistant?.assistant ? aiHomeHref('assistant', { view: 'settings' }, 'my-inbox') : EMAIL_PAGES.mine;
}

/**
 * Settings > Email > Your inbox: the guided setup until you have an inbox (and
 * while you are finishing it). Then the inbox with its settings, on your
 * assistant's Abilities tab, or here for someone without an assistant.
 */
export function MyInboxPage() {
  const { isDemoMode } = useDemo();
  const { teamMemberId } = useAuth();
  const router = useRouter();
  const href = useYourInboxHref();
  const { state, retry } = useMyInboxes(isDemoMode);
  const ready = typeof state === 'object';
  const elsewhere = ready && connected(state) && href !== EMAIL_PAGES.mine;
  useEffect(() => { if (elsewhere) router.replace(href); }, [elsewhere, href, router]);

  if (!ready || elsewhere) return <InboxUnread failed={state === 'failed'} onRetry={retry} />;
  if (connected(state)) return <PersonalInboxSection key={`${teamMemberId}/${isDemoMode}`} initial={state} />;
  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-labelledby="my-inbox-heading">
      <SettingsSectionHeader icon={UserRound} title="Connect your inbox" headingId="my-inbox-heading"
        description="About two minutes: enter your address and set up a forwarding rule to send a copy here." />
      {/* Finishing setup may have changed the address or sorting. Read the saved settings afresh. */}
      <MyInboxSetup initial={state} onDone={() => (href === EMAIL_PAGES.mine ? retry() : router.push(href))} doneLabel="See my inbox" />
    </section>
  );
}

/** Your inbox on your assistant's Abilities tab. Its approval switch sits with the others, under When it asks first. */
export function YourInboxSettings() {
  const { isDemoMode } = useDemo();
  const { teamMemberId } = useAuth();
  const { state, retry } = useMyInboxes(isDemoMode);
  if (typeof state !== 'object') return <InboxUnread failed={state === 'failed'} onRetry={retry} />;
  if (state.inboxes.length) return <PersonalInboxSection key={`${teamMemberId}/${isDemoMode}`} initial={state} approvalsElsewhere />;
  return (
    <Card title="Your inbox" icon={<Inbox />} id="my-inbox" action={<Button size="sm" href={EMAIL_PAGES.mine}>Connect your inbox</Button>}>
      <p className="text-sm text-zinc-300">Forward your own email here to read it alongside your work and have your assistant sort it.</p>
    </Card>
  );
}

function useMyInboxes(isDemoMode: boolean) {
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const [state, setState] = useState<'loading' | 'failed' | MyInboxList>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    client.myInboxes().then(
      (list) => { if (!cancelled) setState(list); },
      () => { if (!cancelled) setState('failed'); },
    );
    return () => { cancelled = true; };
  }, [client, attempt]);
  return { state, retry: () => { setState('loading'); setAttempt((n) => n + 1); } };
}

function InboxUnread({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  return (
    <Card title="Your inbox" icon={<Inbox />} id="my-inbox">
      {failed ? <EmptyState compact variant="error" title="Couldn't load your inbox" description="Check your connection and try again." onRetry={onRetry} />
        : <SkeletonRows label="Loading your inbox" action className="-mx-4 lg:-mx-5" />}
    </Card>
  );
}
