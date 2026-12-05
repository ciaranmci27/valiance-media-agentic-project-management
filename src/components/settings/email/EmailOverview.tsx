'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Mail } from 'lucide-react';
import { Card, CardRow } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { EMAIL_PAGES, settingsHrefForSection, useSettingsAccess } from '@/components/settings/settings-groups';
import { YourEmailCard } from '@/components/settings/email/YourEmailCard';
import { emailGuideFor } from '@/components/settings/email/email-links';
import { TeamInboxesCard } from '@/components/settings/email/TeamInboxesCard';
import { MailSetupCard, type SmtpState } from '@/components/settings/email/MailSetupCard';
import { EmailSetupChecklist } from '@/components/settings/email/EmailSetupChecklist';
import { emailHomeState, type SetupStepKey } from '@/lib/email-home';
import { useRemembered } from '@/lib/use-remembered';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { inboxClient, inboxSettingsClient } from '@/lib/communications/inbox-client';
import type { InboxMembershipList, InboxSettingsList, MyInboxList, YourAddressList } from '@/lib/communications/inbox-types';
import type { InboxSenderRule } from '@/lib/communications/inbox-rules';
import type { Read } from '@/components/settings/email/overview-rows';

/**
 * Settings > Email, the mail you read first and the controls below, as where
 * this person stands says (emailHomeState: their permissions, read through
 * useSettingsAccess and never changed here, and what is set up):
 * - Your email (everyone who reads mail): a welcome into the inbox wizard
 *   while they have nothing, else their own inbox and the team inboxes they read;
 * - Team inboxes (inbound_email.manage, Owners and Admins): every shared inbox,
 *   each opening its settings;
 * - Mail setup (inbound_email.setup and smtp.manage, Owners by default): on a
 *   first run "Set up email in 3 steps" at the top, ticking itself off; then
 *   one health line at the bottom, open with the broken part first.
 */

const SKIPPED_KEY = 'pm.email.setup-skipped';
const isSkipList = (value: unknown): value is SetupStepKey[] => Array.isArray(value) && value.every((v) => v === 'my_inbox' || v === 'team_inbox');

async function readSmtp(): Promise<SmtpState> {
  const response = await fetch('/api/smtp', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load sending');
  const data = await response.json();
  return { accounts: data.accounts ?? [], encryptionConfigured: !!data.encryptionConfigured };
}

export function EmailOverview() {
  const router = useRouter();
  const { show } = useSettingsAccess();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const settings = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const inbox = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const isOwner = access?.role === 'owner';
  const mailSetup = show.receiving || show.mailRules || show.smtp;

  const [inboxes, setInboxes] = useState<Read<InboxSettingsList>>(undefined);
  const [memberships, setMemberships] = useState<Read<InboxMembershipList>>(undefined);
  const [mine, setMine] = useState<Read<MyInboxList>>(undefined);
  const [addresses, setAddresses] = useState<Read<YourAddressList>>(undefined);
  const [rules, setRules] = useState<Read<InboxSenderRule[]>>(undefined);
  const [smtp, setSmtp] = useState<Read<SmtpState>>(undefined);
  const [relay, setRelay] = useState<Read<string>>(undefined);
  const [attempt, setAttempt] = useState(0);
  // The one fix a new install needs before any mail setup: shown once, in place of several load errors.
  const [setupError, setSetupError] = useState<string | null>(null);

  // Old links to a section (/settings/email#email-inboxes) open its page now, and a guide's
  // "Set it up" link (GUIDE_SETUP_HREFS: ?setup=my-inbox, ?setup=shared-inbox) opens its wizard.
  useEffect(() => {
    const setup = new URLSearchParams(window.location.search).get('setup');
    const wizard = setup === 'my-inbox' ? EMAIL_PAGES.mine : setup === 'shared-inbox' ? EMAIL_PAGES.newShared : null;
    if (wizard) { router.replace(wizard); return; }
    const id = window.location.hash.slice(1);
    const target = id ? settingsHrefForSection(id) : null;
    if (target && target !== EMAIL_PAGES.overview) router.replace(`${target}${window.location.hash}`);
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    const settle = <T,>(on: boolean, promise: () => Promise<T>, set: (value: T | null) => void) => {
      if (!on) return;
      promise().then((value) => { if (!cancelled) set(value); }, (error: unknown) => {
        if (cancelled) return;
        set(null);
        if (error instanceof Error && error.message.includes('not set up in Supabase')) setSetupError(error.message);
      });
    };
    settle(show.myInbox, () => settings.myInboxes(), setMine);
    settle(show.sharedYoureIn, () => settings.memberships(), setMemberships);
    settle(show.emailInboxes, () => settings.list(), setInboxes);
    settle(show.emailInboxes, () => settings.yourAddresses(), setAddresses);
    settle(show.mailRules && !isDemoMode, () => inbox.senderRules().then((data) => data.rules), setRules);
    settle(show.receiving, () => settings.relayDomain().then((data) => data.relay_domain), setRelay);
    settle(show.smtp, readSmtp, setSmtp);
    return () => { cancelled = true; };
  }, [show.myInbox, show.sharedYoureIn, show.emailInboxes, show.mailRules, show.receiving, show.smtp, isDemoMode, settings, inbox, attempt]);

  const retry = () => {
    setMine(undefined); setMemberships(undefined); setInboxes(undefined); setAddresses(undefined);
    setRules(undefined); setRelay(undefined); setSmtp(undefined);
    setAttempt((n) => n + 1);
  };

  const [skipped, setSkipped] = useRemembered<SetupStepKey[]>(SKIPPED_KEY, [], isSkipList);
  const state = emailHomeState({
    viewer: {
      myInbox: show.myInbox, sharedYoureIn: show.sharedYoureIn, manageInboxes: show.emailInboxes,
      receiving: show.receiving, mailRules: show.mailRules, smtp: show.smtp,
    },
    // Whichever read carries the relay domain first: receiving's own, the team inboxes' or your inbox's.
    relayDomain: show.receiving ? relay : inboxes ? inboxes.relay_domain : mine ? mine.relay_domain : inboxes === null || mine === null ? null : undefined,
    myInboxes: mine ? mine.inboxes : mine,
    memberships: memberships ? memberships.inboxes : memberships,
    teamInboxes: inboxes ? inboxes.inboxes : inboxes,
    sending: smtp ? { ready: smtp.encryptionConfigured && smtp.accounts.length > 0 } : smtp,
    skipped,
  });
  const yourEmail = state.yourEmail !== 'hidden';

  return (
    <div className="space-y-6">
      {setupError && (
        <p role="alert" className="rounded-lg bg-amber-500/[0.14] px-4 py-3 text-sm leading-relaxed text-amber-300">{setupError}</p>
      )}

      {state.setup === 'error' && (
        // A read the checklist ticks itself from failed: say so, rather than show steps as not done.
        <Card title="Mail setup" icon={<Mail />} id="email-setup">
          <EmptyState variant="error" compact
            title={state.setupError === 'receiving' ? "Couldn't check receiving" : "Couldn't check your email setup"}
            description="Check your connection and try again." onRetry={retry} />
        </Card>
      )}

      {state.setup === 'checklist' && (
        <EmailSetupChecklist state={state} onSkip={(key) => setSkipped((current) => [...new Set([...current, key])])} />
      )}

      {state.setup === 'health' && state.hero === 'fix_setup' && (
        <MailSetupCard
          problems={state.problems}
          relay={show.receiving ? relay : false}
          smtp={show.smtp ? smtp : false}
          rules={show.mailRules ? (isDemoMode ? 'demo' : rules) : false}
          addresses={show.emailInboxes ? addresses : false}
        />
      )}

      {(yourEmail || show.emailInboxes) && (
        <CardRow className={yourEmail && show.emailInboxes ? 'lg:grid-cols-2' : ''}>
          {yourEmail && (
            <YourEmailCard
              mode={state.yourEmail}
              guide={emailGuideFor(access, show.emailInboxes)}
              hideConnect={state.setup === 'checklist' && state.next !== null && state.steps.some((step) => step.key === 'my_inbox' && !step.done && !step.skipped)}
              showMine={show.myInbox}
              showShared={show.sharedYoureIn}
              mine={mine}
              memberships={memberships}
              managed={inboxes?.inboxes}
              isOwner={isOwner}
              onRetry={retry}
            />
          )}
          {show.emailInboxes && (
            <TeamInboxesCard
              inboxes={inboxes}
              members={inboxes?.members ?? {}}
              isOwner={isOwner}
              personal={show.personalInboxes ? inboxes?.personal : undefined}
              addresses={mailSetup ? undefined : addresses}
              lead={state.hero === 'first_team_inbox'}
              onRetry={retry}
            />
          )}
        </CardRow>
      )}


      {state.setup === 'health' && state.hero !== 'fix_setup' && (
        <MailSetupCard
          problems={state.problems}
          relay={show.receiving ? relay : false}
          smtp={show.smtp ? smtp : false}
          rules={show.mailRules ? (isDemoMode ? 'demo' : rules) : false}
          addresses={show.emailInboxes ? addresses : false}
        />
      )}
    </div>
  );
}
