'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EMAIL_GUIDES } from '@/components/settings/email/email-links';
import { Bot, Inbox, ShieldCheck } from 'lucide-react';
import { EmailJourney } from '@/components/guides/EmailJourney';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { StepFooter, StepPanel, Stepper } from '@/components/ui/Stepper';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { CopyAddress, ForwardingGuide, ReceivingNotReady, ReceivingStatus, receivingState } from '@/components/settings/email/ForwardingGuide';
import { aiHomeHref } from '@/lib/ai-home';
import { EMAIL_PAGES, useSettingsAccess } from '@/components/settings/settings-groups';
import { useRead } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import { OWNERS_READ_PERSONAL_LINE, type InboxSettings } from '@/lib/communications/inbox-types';

/**
 * Connect your own mailbox, guided: your address, forwarding it here (Gmail,
 * Outlook or anything else) with a live "Receiving" check, then whether your
 * assistant may sort it. Settings > Email > My inbox shows it while you have
 * no inbox yet, and the assistant wizard embeds it as its inbox step: pass
 * onDone to get control back when the person finishes.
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

export function MyInboxSetup({ onDone, doneLabel = 'Done', intro = true, guideLink = EMAIL_GUIDES.myInboxFromSetup, returnTo = EMAIL_PAGES.mine }: {
  /** Called from the last step; left out, the last step offers the Inbox instead. */
  onDone?: (inbox: InboxSettings) => void;
  doneLabel?: string;
  /** Start with How this works (left out inside another wizard that already explains it). */
  intro?: boolean;
  /** The full guide's link; its Back returns to the wizard this one sits in. */
  guideLink?: string;
  /** Where turning email on (receiving setup) comes back to: this wizard's page (an allowed receivingNext path). */
  returnTo?: string;
}) {
  const steps = intro ? STEPS : STEPS.filter((s) => s.key !== 'how');
  const { isDemoMode } = useDemo();
  const { team } = useApp();
  const { access } = useAuth();
  const { show } = useSettingsAccess();
  const myId = access?.member_id ?? null;
  const me = team.find((m) => m.id === myId) ?? null;
  // The person's own assistant, from the same cached read the sidebar uses.
  const assistantView = useRead(myAssistantRead(isDemoMode));
  const assistant = assistantView.data?.assistant ?? null;
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);

  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [inbox, setInbox] = useState<InboxSettings | null>(null);
  const [ownersRead, setOwnersRead] = useState(false);
  /** The company's mail address: '' until an Owner sets it up. */
  const [relay, setRelay] = useState<string | null>(null);
  const [step, setStep] = useState<StepKey>(intro ? 'how' : 'address');
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState<string | undefined>();
  const [sorts, setSorts] = useState(true);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const load = useCallback(async (quiet = false) => {
    try {
      const list = await client.myInboxes();
      setOwnersRead(list.owners_read_personal);
      setRelay(list.relay_domain);
      const first = list.inboxes[0] ?? null;
      setInbox(first);
      setLoadFailed(false);
      return first;
    } catch {
      if (!quiet) setLoadFailed(true);
      return null;
    } finally {
      setLoaded(true);
    }
  }, [client]);

  // A refresh mid-way resumes where the inbox stands.
  useEffect(() => {
    void load().then((first) => {
      if (!first) return;
      setAddress(first.address);
      const receiving = receivingState(first) === 'receiving';
      // Still forwarding: the assistant question is still ahead, so it starts on (the suggested choice).
      setSorts(receiving ? first.handler_member_id !== null : true);
      setStep(receiving ? 'assistant' : 'forward');
    });
  }, [load]);
  useEffect(() => { if (!address && me?.email) setAddress(me.email); }, [me?.email, address]);

  const waiting = !!inbox && receivingState(inbox) !== 'receiving';
  useEffect(() => {
    if (step !== 'forward' || !waiting) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(true); }, POLL_MS);
    return () => clearInterval(timer);
  }, [step, waiting, load]);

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
      setAddress(me?.email ?? '');
      setStep(intro ? 'how' : 'address');
    } catch (error) {
      setServerError(errorMessage(error, 'Could not remove it'));
    } finally {
      setBusy(false);
    }
  };

  const saveAssistant = async () => {
    if (busy || !inbox) return;
    const handler = assistant && sorts ? assistant.id : null;
    if (handler === inbox.handler_member_id) { setStep('done'); return; }
    setBusy(true);
    setServerError(null);
    try {
      const saved = await client.updateMine(inbox.id, { address: inbox.address, handler_member_id: handler, enabled: inbox.enabled, access_member_ids: inbox.access_member_ids.filter((id) => id !== inbox.handler_member_id && id !== handler) });
      setInbox(saved);
      announceInboxChange();
      toast('success', handler ? `${assistant?.name} sorts your inbox` : 'Saved');
      setStep('done');
    } catch (error) {
      setServerError(errorMessage(error, 'Could not save'));
    } finally {
      setBusy(false);
    }
  };

  if (loadFailed) return <EmptyState variant="error" title="Couldn't load your inbox" description="Check your connection and try again." onRetry={() => void load()} />;
  if (!loaded) return <div aria-busy="true" aria-label="Loading your inbox" className="h-64 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" />;

  // No company mail address yet: nothing to forward to, so say who sets it up (an inbox already made keeps going).
  if (relay === '' && !inbox) return <ReceivingNotReady canSetUp={show.receiving} next={returnTo} />;

  const index = steps.findIndex((s) => s.key === step);
  const domain = (inbox?.address ?? address).split('@')[1]?.trim() || undefined;
  return (
    <div>
      <Stepper steps={steps} current={index} reached={inbox ? steps.length - 1 : Math.max(0, index)} onJump={(i) => { if (inbox || i <= index) setStep(steps[i].key); }} label="Connect your inbox" />
      <div className="mt-8">
        {step === 'how' && (
          <StepPanel stepKey="my-how" title="How this works" description="You keep using your own email. The app gets a copy of new mail, so you can sort it next to your work.">
            <div className="max-w-3xl space-y-6">
              <EmailJourney variant="personal" compact domain={domain} address={inbox?.address ?? (address || undefined)} agentName={assistant?.name} />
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
                <Link href={guideLink} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Read the full guide</Link>
              </p>
            </div>
            <StepFooter onNext={() => setStep('address')} nextLabel="Get started" />
          </StepPanel>
        )}

        {step === 'address' && (
          <StepPanel stepKey="my-address" title="Which address is yours?" description="The mailbox you read every day. Its mail is forwarded here, so you, and your assistant if you like, can sort it with your work.">
            <div className="max-w-md">
              <TextInput label="Your address" type="email" value={address} onChange={(value) => { setAddress(value); setAddressError(undefined); }}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveAddress(); }} placeholder="you@yourcompany.com" error={addressError} autoComplete="email" spellCheck={false} />
            </div>
            <p className="mt-4 max-w-2xl text-xs text-zinc-400">
              {ownersRead ? `${OWNERS_READ_PERSONAL_LINE}.` : 'Only you read it, unless you share it with someone.'}
            </p>
            <StepFooter onBack={intro ? () => setStep('how') : undefined} onNext={() => void saveAddress()} nextLabel={inbox ? 'Save and continue' : 'Connect'} busy={busy} busyLabel="Connecting" error={serverError} />
          </StepPanel>
        )}

        {step === 'forward' && inbox && (
          <StepPanel stepKey="my-forward" title="Forward your mail here" description="Copy this private address, then turn on forwarding in your mail. You keep your mail where it is; a copy comes here.">
            <div className="max-w-3xl space-y-6">
              <CopyAddress label="Forward to" value={inbox.routing_address} />
              <ForwardingGuide personal publicAddress={inbox.address} relayAddress={inbox.routing_address} inboxId={inbox.id} receiving={receivingState(inbox) === 'receiving'} />
              <ReceivingStatus inbox={inbox} testAddress={inbox.address} />
            </div>
            <StepFooter onBack={() => setStep('address')} onNext={() => setStep('assistant')} nextLabel={waiting ? 'Do this later' : 'Next'} error={serverError}
              extra={!inbox.last_received_at ? <Button variant="ghost" onClick={() => setConfirmRemove(true)} disabled={busy}>Remove this address</Button> : undefined} />
          </StepPanel>
        )}

        {step === 'assistant' && inbox && (
          <StepPanel stepKey="my-assistant" title="Should your assistant sort it?" description="Optional. Your assistant reads new mail, files it on the right project and suggests tasks. Only for you: it never reads anyone else's inbox.">
            <div className="max-w-2xl">
              {assistantView.loading ? (
                <div aria-busy="true" aria-label="Loading your assistant" className="h-20 rounded-xl bg-white/[0.03] motion-safe:animate-pulse" />
              ) : assistant ? (
                <div className="rounded-xl bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.06]">
                  <Toggle checked={sorts} onChange={setSorts} label={`Let ${assistant.name} sort my inbox`}
                    description="It suggests; you decide. You can turn this off any time." />
                </div>
              ) : (
                <EmptyState compact icon={<Bot />} title="You don't have an assistant yet"
                  description="Your inbox works without one. Once you have an assistant, you can let it sort this inbox here."
                  action={<Button size="sm" variant="secondary" href={aiHomeHref('assistant')}>Set up your assistant</Button>} />
              )}
            </div>
            <StepFooter onBack={() => setStep('forward')} onNext={() => void saveAssistant()} nextLabel="Next" busy={busy} error={serverError} />
          </StepPanel>
        )}

        {step === 'done' && inbox && (
          <StepPanel stepKey="my-done" title={waiting ? 'Almost there' : 'Your inbox is connected'} description={waiting ? 'Forward your mail to the address from the last step. This turns to Receiving on its own.' : 'New mail shows in the Inbox, under your own inbox.'}>
            <div className="max-w-3xl space-y-6">
              <ReceivingStatus inbox={inbox} testAddress={inbox.address} />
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
