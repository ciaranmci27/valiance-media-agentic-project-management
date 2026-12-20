'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AtSign, Globe, Inbox, Pencil, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { StepNumber } from '@/components/ui/StepNumber';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ChoiceCard, ChoiceGroup, StepFooter, StepPanel, Stepper } from '@/components/ui/Stepper';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { AppKeyPointer, SecretField, SecretList } from '@/components/settings/SecretField';
import { secretStatus, secretsRead } from '@/components/settings/secrets-data';
import { CopyAddress, RelayPreviewNotice } from '@/components/settings/email/ForwardingGuide';
import { HOSTNAME_PATTERN } from '@/components/settings/email/InboxForm';
import { EMAIL_PAGES, useSettingsAccess } from '@/components/settings/settings-groups';
import { receivingNext } from '@/components/settings/email/email-links';
import { CopyValueButton } from '@/components/settings/EmailConnectChecklist';
import { EXAMPLE_RELAY_ERROR, isExampleDomain } from '@/lib/communications/email/relay';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { inboxSettingsClient } from '@/lib/communications/inbox-client';
import type { MxStatus } from '@/lib/communications/inbox-types';

/**
 * Settings > Email > Mail server > Receiving: the one-time setup behind every
 * inbox. Choose the relay domain mail arrives on, add its MX record (copy
 * buttons, a live check that turns green), and connect the receiving key.
 * Once all three hold, it folds to one line, "{finished ? 'Domain and keys configured' : 'Domain verified'}", with
 * Change. Opened from an inbox wizard (?next=, only an inbox wizard's path),
 * it returns there once done. Saving the keys is an Owner's: they are secrets saved with the app
 * key, never handled by anyone else or by an agent.
 */

const STEPS = [
  { key: 'domain', label: 'Mail address' },
  { key: 'mx', label: 'DNS record' },
  { key: 'key', label: 'Receiving key' },
] as const;

const MX_POLL_MS = 15_000;
/** Resend's own receiving addresses: no DNS to add. */
const isResendDomain = (domain: string) => domain.endsWith('.resend.app');

type Mx = { state: 'idle' } | { state: 'checking' } | { state: 'done'; result: MxStatus } | { state: 'failed'; message: string };

export function ReceivingSetup() {
  const router = useRouter();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const { show } = useSettingsAccess();
  const isOwner = access?.role === 'owner';
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const secrets = useRead(isOwner && !isDemoMode ? secretsRead : null);

  const [relay, setRelay] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [reached, setReached] = useState(0);
  // Quick start first: a free Resend address needs no DNS.
  const [kind, setKind] = useState<'own' | 'resend'>('resend');
  const [draft, setDraft] = useState('');
  const [draftError, setDraftError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [mx, setMx] = useState<Mx>({ state: 'idle' });
  // Opened as an inbox wizard's first step (?next=): once receiving works, carry on with that inbox.
  const [next, setNext] = useState<string | null>(null);
  useEffect(() => { setNext(receivingNext(new URLSearchParams(window.location.search).get('next'))); }, []);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const { relay_domain } = await client.relayDomain();
      setRelay(relay_domain);
      setDraft(relay_domain);
      if (relay_domain) setKind(isResendDomain(relay_domain) ? 'resend' : 'own');
      // A domain already chosen: pick up at its record.
      if (relay_domain) { setStepIndex(1); setReached(2); }
    } catch {
      setLoadFailed(true);
    }
  }, [client]);
  useEffect(() => { void load(); }, [load]);

  const lookup = useRef(0);
  const check = useCallback(async (domain: string) => {
    if (!domain) return;
    const request = ++lookup.current;
    setMx({ state: 'checking' });
    try {
      const result = await client.mx(domain);
      if (request === lookup.current) setMx({ state: 'done', result });
    } catch (error) {
      if (request === lookup.current) setMx({ state: 'failed', message: error instanceof Error ? error.message : 'Lookup failed' });
    }
  }, [client]);

  // The record is checked once the domain is known, and again every few seconds until it is found.
  useEffect(() => { if (relay) void check(relay); }, [relay, check]);
  const mxFound = mx.state === 'done' && mx.result.found;
  const step = STEPS[stepIndex].key;
  useEffect(() => {
    if (!relay || mxFound || step !== 'mx') return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void check(relay); }, MX_POLL_MS);
    return () => clearInterval(timer);
  }, [relay, mxFound, step, check]);

  const keySet = (name: 'resend_api_key' | 'resend_webhook_secret') => {
    const status = secretStatus(secrets.data ?? undefined, name);
    return status.source !== null && !status.unreadable;
  };
  const keysReady = isOwner && (keySet('resend_api_key') && keySet('resend_webhook_secret'));
  const finished = !!relay && mxFound && keysReady;

  const goTo = (index: number) => {
    setServerError(null);
    setStepIndex(index);
    setReached((value) => Math.max(value, index));
  };

  const saveDomain = async () => {
    if (busy) return;
    const domain = draft.trim().toLowerCase().replace(/\.$/, '');
    if (isExampleDomain(domain)) { setDraftError(EXAMPLE_RELAY_ERROR); return; }
    if (!HOSTNAME_PATTERN.test(domain)) {
      setDraftError(kind === 'resend' ? 'Paste the address Resend gave you, such as abc123.resend.app' : 'Enter a domain such as inbox.yourcompany.com');
      return;
    }
    if (kind === 'resend' && !isResendDomain(domain)) {
      setDraftError('A Resend address ends in .resend.app');
      return;
    }
    if (domain === relay) { goTo(1); return; }
    setBusy(true);
    setServerError(null);
    try {
      const saved = await client.setRelayDomain(domain);
      lookup.current++;
      setMx({ state: 'idle' });
      setRelay(saved.relay_domain);
      goTo(1);
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Could not save the relay domain');
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <>
      <SettingsSectionHeader icon={Inbox} title="Turn on email for your company"
        description="Forwarding needs somewhere to forward to. This gives the app an address mail can arrive at: done once for the whole company." />
      <EmailLayers current={finished ? 2 : 1} relay={relay} />
    </>
  );

  if (isDemoMode) return <RelayPreviewNotice />;
  if (loadFailed) {
    return <section className="glass-card rounded-xl p-4 lg:p-5">{header}<EmptyState variant="error" compact title="Couldn't load receiving" description="Check your connection and try again." onRetry={() => void load()} /></section>;
  }
  if (relay === null || (isOwner && secrets.loading)) {
    return <section className="glass-card rounded-xl p-4 lg:p-5">{header}<div aria-busy="true" aria-label="Loading receiving" className="h-40 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" /></section>;
  }

  if ((finished || (!isOwner && relay && mxFound)) && !editing) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        {header}
        <div className="flex flex-wrap items-center gap-4 rounded-xl bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.06]">
          <ProviderLogo provider="resend" size="lg" tile badge={finished ? "done" : "waiting"} />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-white">{finished ? 'Domain and keys configured' : 'Domain verified'}</p>
            <p className="mt-0.5 break-words text-xs text-zinc-400">{relay}. {finished ? 'Send a test to a connected inbox to confirm delivery.' : 'Ask an Owner to confirm both receiving keys before forwarding mail.'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {finished && (next ? <Button size="sm" href={next}>{next === EMAIL_PAGES.newShared ? 'Continue to your team inbox' : next === EMAIL_PAGES.mine ? 'Continue to your inbox' : 'Continue setting up your assistant'}</Button>
              : show.emailInboxes && <Button size="sm" href={EMAIL_PAGES.newShared}>New team inbox</Button>)}
            <Button size="sm" variant="secondary" icon={<Pencil size={13} aria-hidden="true" />} onClick={() => { setEditing(true); goTo(0); }}>Change</Button>
          </div>
        </div>
      </section>
    );
  }

  const webhookUrl = typeof window === 'undefined' ? '/api/inbound-email/resend' : `${window.location.origin}/api/inbound-email/resend`;

  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-label="Receiving setup">
      {header}
      <Stepper steps={STEPS} current={stepIndex} reached={relay ? STEPS.length - 1 : reached} onJump={goTo} />
      <div className="mt-8">
        {step === 'domain' && (
          <StepPanel stepKey="domain" title="Set up your relay domain" description="Choose the domain that receives forwarded mail for your workspace. After setup, each inbox shows its own forwarding address and instructions.">
            <ChoiceGroup label="The app's mail address" className="grid max-w-3xl gap-3 sm:grid-cols-2">
              <ChoiceCard id="relay-resend" selected={kind === 'resend'} focusable={kind === 'resend'} onSelect={() => { setKind('resend'); setDraftError(undefined); if (!isResendDomain(draft)) setDraft(''); }}
                icon={<AtSign size={18} />} title="Quick start: a free Resend address" description="Your Resend account's ready-made address, like acme.resend.app. No DNS to add." meta="Recommended. About 2 minutes" />
              <ChoiceCard id="relay-own" selected={kind === 'own'} focusable={kind === 'own'} onSelect={() => { setKind('own'); setDraftError(undefined); if (isResendDomain(draft)) setDraft(''); }}
                icon={<Globe size={18} />} title="Use your own domain" description="Like relay.yourcompany.com, so addresses look like yours. One MX record, checked live." meta="About 10 minutes" />
            </ChoiceGroup>
            <div className="mt-6 max-w-md">
              <TextInput label={kind === 'resend' ? 'Your Resend address' : 'Subdomain'} value={draft}
                onChange={(value) => { setDraft(value); setDraftError(undefined); }}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveDomain(); }}
                placeholder={kind === 'resend' ? 'Paste your Resend address' : 'Enter your receiving subdomain'} error={draftError} autoComplete="off" spellCheck={false}
                description={kind === 'resend' ? 'In Resend: Emails, Receiving, then the menu beside it, Receiving address.' : 'Use a subdomain that has no email yet, so its mail goes only here.'} />
            </div>
            <StepFooter onNext={() => void saveDomain()} nextLabel="Save and continue" busy={busy} error={serverError}
              extra={editing ? <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button> : undefined} />
          </StepPanel>
        )}

        {step === 'mx' && relay && (
          <StepPanel stepKey="mx" title={isResendDomain(relay) ? 'Nothing to add' : 'Add one DNS record'}
            description={isResendDomain(relay) ? 'Resend manages the DNS record for this address.' : 'At your DNS provider (where you bought the domain), add this MX record. Then add the domain in Resend under Domains, with receiving on.'}>
            {!isResendDomain(relay) && (
              <div className="max-w-3xl overflow-hidden rounded-xl ring-1 ring-inset ring-white/[0.08]">
                <dl className="divide-y divide-white/[0.06] text-sm">
                  <RecordRow label="Type" value="MX" />
                  <RecordRow label="Name or host" value={relay} copy />
                  <RecordRow label="Value or points to" value="The MX value Resend shows for this domain" note="Resend, Domains, your domain, then Receiving. Copy it from there: it differs by region." />
                  <RecordRow label="Priority" value="10" note="It must be the lowest number on this domain." />
                </dl>
              </div>
            )}
            <div className="mt-6 flex max-w-3xl flex-wrap items-center gap-3 rounded-xl bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.06]" aria-live="polite">
              <div className="min-w-0 flex-1">
                {mx.state === 'done' && mx.result.found ? (
                  <>
                    <Pill tone="good" dot>MX record found</Pill>
                    <p className="mt-1.5 break-all text-xs text-zinc-400">{[...mx.result.records].sort((a, b) => a.priority - b.priority).map((r) => `${r.priority} ${r.exchange}`).join(', ')}</p>
                  </>
                ) : mx.state === 'failed' || (mx.state === 'done' && mx.result.error) ? (
                  <>
                    <Pill tone="problem" dot>Couldn&apos;t check</Pill>
                    <p className="mt-1.5 text-xs text-zinc-400">{mx.state === 'failed' ? mx.message : mx.state === 'done' ? mx.result.error : ''}</p>
                  </>
                ) : (
                  <>
                    <Pill tone="waiting" dot>{mx.state === 'checking' ? 'Checking' : 'Waiting for the record'}</Pill>
                    <p className="mt-1.5 text-xs text-zinc-400">New records can take a few minutes to show. This checks again on its own.</p>
                  </>
                )}
              </div>
              <Button size="sm" variant="secondary" icon={<RefreshCw size={13} aria-hidden="true" />} disabled={mx.state === 'checking'} onClick={() => void check(relay)}>Check again</Button>
            </div>
            <StepFooter onBack={() => goTo(0)} onNext={() => goTo(2)} nextLabel={mxFound ? 'Next' : 'Next, check later'} />
          </StepPanel>
        )}

        {step === 'key' && (
          <StepPanel stepKey="key" title="Connect Resend to the app" description="Two values from Resend let the app read arriving mail and prove it came from Resend. They are saved encrypted.">
            {isOwner ? (
              <div className="max-w-3xl space-y-4">
                <CopyAddress label="In Resend, Webhooks: add an email.received webhook to" value={webhookUrl} />
                {secrets.failed || !secrets.data ? (
                  <EmptyState variant="error" compact title="Couldn't load the keys" description="Check your connection and try again." onRetry={secrets.reload} />
                ) : (
                  <>
                    {secrets.data.appKey !== 'set' && <AppKeyPointer invalid={secrets.data.appKey === 'invalid'} />}
                    <SecretList label="Receiving keys">
                      <SecretField status={secretStatus(secrets.data, 'resend_api_key')} label="Resend API key"
                        hint="From Resend, API Keys: one that can read received email. Starts with re_." envName="RESEND_API_KEY" placeholder="re_"
                        locked={secrets.data.appKey !== 'set'} />
                      <SecretField status={secretStatus(secrets.data, 'resend_webhook_secret')} label="Webhook signing secret"
                        hint="From the webhook you just added in Resend. Starts with whsec_." envName="RESEND_INBOUND_WEBHOOK_SECRET" placeholder="whsec_"
                        validate={(value) => (value.startsWith('whsec_') ? null : 'A signing secret starts with whsec_.')}
                        locked={secrets.data.appKey !== 'set'} />
                    </SecretList>
                  </>
                )}
              </div>
            ) : (
              <EmptyState compact icon={<Inbox />} title="An Owner checks the receiving keys"
                description="Ask an Owner to confirm the API key and webhook secret before forwarding mail." />
            )}
            <StepFooter onBack={() => goTo(1)} onNext={() => { if (finished && next) router.push(next); else if (finished) { setEditing(false); goTo(0); } else router.push(EMAIL_PAGES.overview); }} nextLabel={finished ? (next ? 'Continue' : 'Finish') : 'Finish later'} />
          </StepPanel>
        )}
      </div>
    </section>
  );
}

function RecordRow({ label, value, note, copy = false }: { label: string; value: string; note?: string; copy?: boolean }) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4">
      <dt className="text-xs text-zinc-400 sm:pt-0.5">{label}</dt>
      <dd className="min-w-0">
        <span className="inline-flex max-w-full items-center gap-1">
          <span className={`min-w-0 break-all ${copy || value === 'MX' || value === '10' ? 'font-mono text-white' : 'text-zinc-200'}`}>{value}</span>
          {copy && <CopyValueButton value={value} label={`Copy ${value}`} />}
        </span>
        {note && <p className="mt-0.5 text-xs text-zinc-400">{note}</p>}
      </dd>
    </div>
  );
}

/**
 * The two layers of email, so forwarding never looks like it works alone:
 * 1, once for the company, the app gets a mail address (this page); 2, for
 * each inbox, people forward their mail to their inbox's address on it.
 */
export function EmailLayers({ current, relay }: { current: 1 | 2; relay?: string | null }) {
  const layers = [
    { n: 1, title: 'Once for the company', line: relay ? `Saved relay domain: ${relay}.` : 'The app gets a mail address (this page).' },
    { n: 2, title: 'For each inbox', line: 'People forward their mail to their inbox’s address on it, in Gmail, Outlook or their mail host.' },
  ];
  return (
    <ol aria-label="How email reaches the app" className="mb-6 grid gap-3 sm:grid-cols-2">
      {layers.map((layer) => (
        <li key={layer.n} aria-current={layer.n === current ? 'step' : undefined}
          className={`flex items-start gap-3 rounded-xl p-3 ring-1 ring-inset ${layer.n === current ? 'bg-brand-500/[0.08] ring-brand-500/30' : 'bg-white/[0.02] ring-white/[0.06]'}`}>
<StepNumber n={layer.n} done={layer.n < current} />
          <span className="min-w-0">
            <span className="block text-sm font-medium text-white">{layer.title}</span>
            <span className="mt-0.5 block break-words text-xs text-zinc-400">{layer.line}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
