'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EMAIL_GUIDES } from '@/components/settings/email/email-links';
import { WorkspaceRelayRepair } from './WorkspaceRelayRepair';
import { Inbox, MailOpen, ShieldCheck } from 'lucide-react';
import { EmailJourney } from '@/components/guides/EmailJourney';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { StepFooter, StepPanel, Stepper } from '@/components/ui/Stepper';
import { StepFrame } from '@/components/welcome/StepFrame';
import { ASSISTANT_SETUP_PATH } from '@/lib/setup/gate';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { InboxSorting } from '@/components/ai/assistant/InboxSorting';
import { toast } from '@/components/ui/Toast';
import { CopyAddress, ForwardingGuide, ReceivingNotReady, ReceivingStatus, RelayPreviewNotice, receivingState } from '@/components/settings/email/ForwardingGuide';
import { configuredRelay, forwardingAddress } from '@/lib/communications/email/relay';
import { EMAIL_PAGES, useSettingsAccess } from '@/components/settings/settings-groups';
import { isModuleEnabled } from '@/lib/access-control';
import { workspaceApi } from '@/lib/agent-workspace';
import type { EmailSetupState } from '@/lib/communications/email-setup-request';
import { loadRead, peekRead, readSettled, setReadData, useRead } from '@/lib/query-cache';
import { useAiHub } from '@/lib/use-ai-hub';
import { myInboxesRead } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import { OWNERS_READ_PERSONAL_LINE, type InboxSettings, type MyInboxList } from '@/lib/communications/inbox-types';

/**
 * Connect your own mailbox, guided: your address, forwarding it here (Gmail,
 * Outlook or anything else) with a live "Receiving" check, then whether your
 * assistant may sort it. Settings > Email > My inbox shows it while you have
 * no inbox yet. The assistant wizard (/setup/assistant) shows the same steps
 * as its own (`guided`): each one is a full step of that wizard, with its
 * Back and a way on without email, and control returns after forwarding.
 */

const STEPS = [
  { key: 'how', label: 'How this works' },
  { key: 'address', label: 'Your address' },
  { key: 'forward', label: 'Forward mail' },
  { key: 'assistant', label: 'Your assistant' },
  { key: 'done', label: 'Done' },
] as const;
type StepKey = (typeof STEPS)[number]['key'];

const POLL_MS = 8_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** What forwarding means, in the words every personal inbox screen uses. */
const PROMISES = [
  'Your mail stays in Gmail or Outlook. Nothing moves, and nothing is deleted.',
  'We never get your password, and no access to your mailbox.',
  'You add one forwarding rule that sends us a copy of new mail.',
  'Stop forwarding any time, and nothing new arrives.',
];

/** Inside the assistant wizard: Back from the first step, and going on without email. */
export interface GuidedInbox {
  onBack: () => void;
  onSkip: () => void;
}

/** One step, drawn as the flow it sits in: a panel here, a whole wizard step when guided. */
function InboxStep({ guided, stepKey, title, description, children, onBack, onNext, nextLabel, busy, busyLabel, error, extra }: {
  guided?: GuidedInbox;
  stepKey: string;
  title: string;
  description: string;
  children: ReactNode;
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  busy?: boolean;
  busyLabel?: string;
  error?: string | null;
  extra?: ReactNode;
}) {
  if (guided) return (
    <StepFrame key={stepKey} title={title} description={description} onSubmit={onNext ?? guided.onSkip} primaryLabel={onNext ? nextLabel ?? 'Continue' : 'Continue without email'}
      onBack={onBack ?? guided.onBack} onSkip={onNext ? guided.onSkip : undefined} skipLabel="Do this later" busy={busy} busyLabel={busyLabel} error={error}>
      {children}
      {extra && <div className="mt-6">{extra}</div>}
    </StepFrame>
  );
  return (
    <StepPanel stepKey={stepKey} title={title} description={description}>
      {children}
      {(onNext || onBack || extra) && <StepFooter onBack={onBack} onNext={onNext} nextLabel={nextLabel} busy={busy} busyLabel={busyLabel} error={error} extra={extra} />}
    </StepPanel>
  );
}

function resumeStep(inbox: InboxSettings) {
  return receivingState(inbox) === 'receiving' ? 'assistant' : 'forward';
}

/** The list read ahead by the assistant wizard, if nothing changed since. While mail is awaited it is checked again anyway. */
function listReadAhead(isDemo: boolean): MyInboxList | undefined {
  const read = { ...myInboxesRead(isDemo), ttlMs: 5 * 60_000 };
  return readSettled(read) ? peekRead(read) : undefined;
}

export function MyInboxSetup({ initial: given, onDone, doneLabel = 'Done', guided }: {
  /** Settings already read this list. Embedded setup loads its own. */
  initial?: MyInboxList;
  /** Called from the last step; left out, the last step offers the Inbox instead. */
  onDone?: (inbox: InboxSettings) => void;
  doneLabel?: string;
  /** Shown as steps of the assistant wizard, which explains itself: no How this works, no sorting question, no Done. */
  guided?: GuidedInbox;
}) {
  const { isDemoMode } = useDemo();
  const [initial] = useState(() => given ?? listReadAhead(isDemoMode));
  const intro = !guided;
  // Where turning email on (receiving setup) comes back to: this wizard's page.
  const returnTo = guided ? ASSISTANT_SETUP_PATH : EMAIL_PAGES.mine;
  const { team } = useApp();
  const { access } = useAuth();
  const { show } = useSettingsAccess();
  const myId = access?.member_id ?? null;
  const me = team.find((m) => m.id === myId) ?? null;
  // The person's own assistant, from the same cached read the sidebar uses.
  const assistantView = useAiHub().assistant;
  const assistant = assistantView?.assistant;
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);

  const first = initial?.inboxes.length === 1 ? initial.inboxes[0] : null;
  const [loaded, setLoaded] = useState(!!initial);
  const [loadFailed, setLoadFailed] = useState(false);
  const [inbox, setInbox] = useState<InboxSettings | null>(first);
  const [ownersRead, setOwnersRead] = useState(initial?.owners_read_personal ?? false);
  /** The company's mail address: '' until an Owner sets it up. */
  const [relay, setRelay] = useState<string | null>(initial?.relay_domain ?? null);
  const [selected, setStep] = useState<StepKey>(() => first ? intro ? resumeStep(first) : 'forward' : intro ? 'how' : 'address');
  // The assistant wizard offers sorting itself, once an inbox is shared.
  const offerSorting = !guided && !!assistant && !!assistantView?.capabilities?.configurable.includes('sort_inbox');
  const steps = STEPS.filter(s => (intro || s.key !== 'how') && (offerSorting || s.key !== 'assistant'));
  const step = selected === 'assistant' && !offerSorting ? 'done' : selected;
  /** What they typed; null while it is still the address they sign in with. */
  const [typed, setAddress] = useState<string | null>(first?.address ?? null);
  const address = typed ?? me?.email ?? '';
  const [addressError, setAddressError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const [choices, setChoices] = useState<InboxSettings[]>(first ? [] : initial?.inboxes ?? []);
  const generation = useRef<symbol | null>(null);
  const resume = useCallback((item: InboxSettings) => {
    setChoices([]);
    setInbox(item);
    setAddress(item.address);
    // The assistant wizard asks about sharing next, so it only needs the forwarding.
    setStep(intro ? resumeStep(item) : 'forward');
  }, [intro]);

  const load = useCallback(async () => {
    const request = generation.current = Symbol();
    try {
      const list = await loadRead(myInboxesRead(isDemoMode), { force: true });
      if (request !== generation.current) return;
      setOwnersRead(list.owners_read_personal);
      setRelay(list.relay_domain);
      if (list.inboxes.length === 1) resume(list.inboxes[0]);
      else {
        setInbox(null);
        setChoices(list.inboxes);
        setStep(intro ? 'how' : 'address');
      }
      setLoadFailed(false);
    } catch {
      if (request === generation.current) setLoadFailed(true);
    } finally {
      if (request === generation.current) setLoaded(true);
    }
  }, [isDemoMode, intro, resume]);

  useEffect(() => {
    if (!initial) void load();
    return () => { generation.current = null; };
  }, [initial, load]);

  const destination = forwardingAddress(inbox?.routing_address);
  const needsRelay = !!inbox && !destination && !isDemoMode;
  const waiting = !!inbox && receivingState(inbox) !== 'receiving';
  const inboxId = inbox?.id;
  useEffect(() => {
    if ((step !== 'forward' && step !== 'done') || !waiting || !destination || busy || !inboxId) return;
    let pending = false;
    let cancelled = false;
    const refresh = async () => {
      if (document.visibilityState !== 'visible' || pending) return;
      pending = true;
      try {
        const list = await client.myInboxes();
        if (cancelled) return;
        const item = list.inboxes.find((row) => row.id === inboxId);
        if (item) setInbox(item);
        else setLoadFailed(true);
      } catch {
        // Keep the last known status until the next check.
      } finally {
        pending = false;
      }
    };
    const timer = setInterval(refresh, POLL_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [step, waiting, destination, busy, inboxId, client]);

  const saveAddress = async () => {
    if (busy) return;
    const value = address.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(value)) { setAddressError('Enter your address in full, such as you@yourcompany.com'); return; }
    if (inbox && inbox.address === value) { setStep('forward'); return; }
    setBusy(true);
    setServerError(null);
    try {
      const saved = inbox
        ? await client.updateMine(inbox.id, { address: value, handler_member_id: inbox.handler_member_id, enabled: inbox.enabled, access_member_ids: inbox.access_member_ids.filter((id) => id !== inbox.handler_member_id) })
        : await client.createMine({ address: value, handler_member_id: null, enabled: true, access_member_ids: [] });
      setInbox(saved);
      announceInboxChange();
      setStep('forward');
    } catch (error) {
      setServerError(errorMessage(error, 'Could not connect your inbox'));
    } finally {
      setBusy(false);
    }
  };

  // Changed your mind before any mail arrived: the address goes, and the wizard starts again.
  // (Once it holds mail it is turned off instead, on the connected inbox's page.)
  const remove = async () => {
    if (busy || !inbox) return;
    setBusy(true);
    setServerError(null);
    try {
      await client.removeMine(inbox.id);
      announceInboxChange();
      toast('success', `${inbox.address} removed`);
      setInbox(null);
      setAddress(null);
      setStep(intro ? 'how' : 'address');
    } catch (error) {
      setServerError(errorMessage(error, 'Could not remove it'));
    } finally {
      setBusy(false);
    }
  };

  // Guided, what stands in the way is a step too, so there is always a way back and on.
  const blocked = (content: ReactNode, title = 'Connect your email', description = 'Your workspace has to receive mail before you can forward yours here.') => guided
    ? <InboxStep guided={guided} stepKey="my-blocked" title={title} description={description}>{content}</InboxStep> : <>{content}</>;

  if (loadFailed) return blocked(<EmptyState variant="error" title="Couldn't load your inbox" description="Check your connection and try again." onRetry={() => void load()} />,
    undefined, 'Forward a copy of your mail here so it can be sorted with your work.');
  if (!loaded) return <div aria-busy="true" aria-label="Loading your inbox" className="h-64 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" />;

  if (choices.length > 1) return blocked(
    <div className="space-y-3">
      {!guided && <h3 className="text-sm font-semibold">Which inbox do you want to connect?</h3>}
      {choices.map((item) => <Button key={item.id} type="button" variant="secondary" onClick={() => resume(item)}>{item.address}</Button>)}
    </div>, 'Which inbox do you want to connect?', 'You can connect the others later in Settings > Email.');

  if (!isDemoMode && !destination && !configuredRelay(relay ?? '')) {
    if (show.receiving) return blocked(<ReceivingNotReady canSetUp next={returnTo} />);
    const source = guided ? 'assistant' : 'inbox';
    if (myId && show.myInbox && access && access.role !== 'guest' && !access.principal_id
      && (source !== 'assistant' || isModuleEnabled(access, 'agents'))) {
      return blocked(<RequestReceiving key={myId} memberId={myId} source={source} onContinue={load} />);
    }
    return blocked(<ReceivingNotReady canSetUp={false} next={returnTo} />);
  }

  if (needsRelay && inbox) return blocked(<WorkspaceRelayRepair inbox={inbox} relay={relay ?? ''} onSaved={resume} />,
    undefined, 'Your inbox needs a new forwarding address before mail can arrive.');

  const index = steps.findIndex((s) => s.key === step);
  const domain = (inbox?.address ?? address).split('@')[1]?.trim() || undefined;
  return (
    <div>
      {isDemoMode && <RelayPreviewNotice />}
      {!guided && <Stepper steps={steps} current={index} reached={inbox ? steps.length - 1 : Math.max(0, index)} onJump={(i) => { if (inbox || i <= index) setStep(steps[i].key); }} label="Connect your inbox" />}
      <div className={guided ? '' : 'mt-8'}>
        {step === 'how' && (
          <StepPanel stepKey="my-how" title="How this works" description="You keep using your own email. The app gets a copy of new mail, so you can sort it next to your work.">
            <div className="max-w-3xl space-y-6">
              <EmailJourney variant="personal" compact domain={domain} address={inbox?.address ?? (address || undefined)} />
              <ul className="space-y-2.5">
                {PROMISES.map((line) => (
                  <li key={line} className="flex items-start gap-2.5 text-sm text-zinc-300">
                    <ShieldCheck size={16} className="mt-0.5 flex-shrink-0 text-emerald-400" aria-hidden="true" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-zinc-400">
                About two minutes.{' '}
                <Link href={EMAIL_GUIDES.myInboxFromSetup} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Read the full guide</Link>
              </p>
            </div>
            <StepFooter onNext={() => setStep('address')} nextLabel="Get started" />
          </StepPanel>
        )}

        {step === 'address' && (
          <InboxStep key="address" guided={guided} stepKey="my-address" title={isDemoMode ? 'Try a sample mailbox' : 'Which address is yours?'}
            description={isDemoMode ? 'Keep the sample address to preview the steps. You don’t need your real email.'
              : guided ? 'Forward a copy of your mail here. It stays in Gmail or Outlook too, and we never get your password.'
              : 'Use the mailbox you read every day. Its mail is forwarded here so you can sort it with your work.'}
            onBack={intro ? () => setStep('how') : undefined} onNext={() => void saveAddress()}
            nextLabel={isDemoMode ? 'Preview steps' : inbox ? 'Save and continue' : 'Connect'} busy={busy} busyLabel="Connecting" error={serverError}>
            <div className="max-w-md">
              {/* A guided step is a form, so Enter already continues. */}
              <TextInput label={isDemoMode ? 'Sample mailbox' : 'Your address'} type="email" value={address} onChange={(value) => { setAddress(value); setAddressError(undefined); }}
                onKeyDown={guided ? undefined : (e) => { if (e.key === 'Enter') void saveAddress(); }} placeholder="you@yourcompany.com" error={addressError} autoComplete="email" spellCheck={false} />
            </div>
            <p className="mt-4 max-w-2xl text-xs text-zinc-400">
              {ownersRead ? `${OWNERS_READ_PERSONAL_LINE}.` : 'Only you read it, unless you share it with someone.'}
            </p>
          </InboxStep>
        )}

        {step === 'forward' && inbox && (
          <InboxStep key="forward" guided={guided} stepKey="my-forward" title={isDemoMode ? 'Preview forwarding instructions' : 'Forward your mail here'}
            description={isDemoMode ? 'Choose your mail provider to see the steps. Leave your real mailbox unchanged.' : 'Already forwarding to this address? Keep your rule and send a new test email. Otherwise, follow the steps below.'}
            onBack={() => setStep('address')} onNext={() => { if (guided) onDone?.(inbox); else setStep('assistant'); }}
            nextLabel={guided ? 'Continue' : waiting && !isDemoMode ? 'Do this later' : 'Next'} error={serverError}
            extra={!inbox.last_received_at ? <Button type="button" variant="ghost" onClick={() => setConfirmRemove(true)} disabled={busy}>Remove this address</Button> : undefined}>
            <div className="max-w-3xl space-y-6">
              {destination && <CopyAddress label="Forward to" value={destination} />}
              <ForwardingGuide personal publicAddress={inbox.address} relayAddress={inbox.routing_address} inboxId={inbox.id} receiving={receivingState(inbox) === 'receiving'} />
              {destination && <ReceivingStatus inbox={inbox} testAddress={inbox.address} />}
            </div>
          </InboxStep>
        )}

        {step === 'assistant' && assistant && inbox && (
          <StepPanel stepKey="my-assistant" title="Should your assistant sort it?" description="Optional. You can receive mail without automatic sorting.">
            <InboxSorting assistant={assistant} isDemo={isDemoMode} />
            <StepFooter onBack={() => setStep('forward')} onNext={() => setStep('done')} busy={busy} />
          </StepPanel>
        )}

        {step === 'done' && inbox && (
          <StepPanel stepKey="my-done" title={isDemoMode ? 'Preview complete' : waiting ? 'Almost there' : 'Your inbox is connected'} description={isDemoMode ? 'No forwarding rule was created. You can review the steps again at any time.' : waiting ? 'Forward your mail to the address from the last step. This turns to Receiving on its own.' : 'New mail shows in the Inbox, under your own inbox.'}>
            <div className="max-w-3xl space-y-6">
              {destination && <ReceivingStatus inbox={inbox} testAddress={inbox.address} />}
              <div className="flex flex-wrap gap-2">
                {waiting && <Button variant="secondary" onClick={() => setStep('forward')}>Back to forwarding</Button>}
                {onDone
                  ? <Button onClick={() => onDone(inbox)}>{doneLabel}</Button>
                  : !waiting && <Button href="/inbox" icon={<Inbox size={15} aria-hidden="true" />}>Open the Inbox</Button>}
              </div>
            </div>
          </StepPanel>
        )}
      </div>
      <ConfirmDialog
        isOpen={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={() => { setConfirmRemove(false); void remove(); }}
        title={`Remove ${inbox?.address ?? 'this address'}?`}
        message="It holds no mail yet, so nothing is lost. Stop forwarding to its relay address at your mail host too."
        confirmLabel="Remove"
        variant="danger"
      />
    </div>
  );
}

function RequestReceiving({ memberId, source, onContinue }: {
  memberId: string;
  source: 'assistant' | 'inbox';
  onContinue: () => Promise<void>;
}) {
  const path = '/api/workspace/email-inboxes/setup-request';
  const read = {
    key: `email-setup-request:${memberId}:${source}`,
    load: () => workspaceApi<EmailSetupState>(path + '?source=' + source),
    tables: ['business_settings', 'workspace_modules', 'team_member_permissions', 'role_permissions'],
  };
  const { data, failed, reload, revalidating } = useRead(read);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  if (failed) return <EmptyState variant="error" title="Could not check email setup" onRetry={reload} />;
  if (!data) return <p role="status" className="text-sm text-zinc-400">Checking email setup</p>;

  const request = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await workspaceApi<EmailSetupState>(path, { method: 'POST', body: { source } });
      setReadData(read, () => result);
      if (result.state === 'configured') await onContinue();
    } catch (failure) {
      setError(errorMessage(failure, 'Could not send the request. Try again.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const pending = data.state === 'pending';
  const configured = data.state === 'configured';
  const canAsk = data.state === 'available';
  return (
    <div className="space-y-3">
      <EmptyState icon={<MailOpen />}
        title={pending ? 'Email setup requested' : configured ? 'Continue your inbox setup' : 'Your workspace needs to receive mail first'}
        description={pending ? 'We’ll notify you in PM when an owner saves the receiving domain. You can leave this page.'
          : configured ? 'The receiving domain is saved. You still need to set up and test forwarding.'
          : canAsk ? 'Ask an owner to set up receiving. Your request includes no email address or mail.'
          : 'No owner is available. Check again later.'}
        action={<Button type="button" size="sm" variant={canAsk || configured ? 'primary' : 'secondary'} disabled={busy || revalidating}
          onClick={canAsk ? () => void request() : configured ? () => void onContinue() : reload}>
          {busy ? 'Requesting' : canAsk ? 'Request email setup' : configured ? 'Continue' : 'Check again'}
        </Button>} />
      {error && <p role="alert" className="text-center text-xs text-input-error">{error}</p>}
    </div>
  );
}
