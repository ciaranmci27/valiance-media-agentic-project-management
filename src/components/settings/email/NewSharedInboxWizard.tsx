'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EMAIL_GUIDES } from '@/components/settings/email/email-links';
import { useRouter, useSearchParams } from 'next/navigation';
import { Bot, ChevronDown, Inbox, Mail, ShieldCheck, UserRound, UserX } from 'lucide-react';
import { EmailJourney } from '@/components/guides/EmailJourney';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ChoiceCard, ChoiceGroup, StepFooter, StepPanel, Stepper } from '@/components/ui/Stepper';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { EMAIL_PAGES, useSettingsAccess } from '@/components/settings/settings-groups';
import { CopyAddress, ForwardingGuide, ReceivingNotReady, ReceivingStatus, RelayPreviewNotice, receivingState } from '@/components/settings/email/ForwardingGuide';
import { InboxMembers } from '@/components/settings/email/InboxMembers';
import {
  TRIAGE_MODE_OPTIONS, emptyInboxForm, inboxInput, inboxRequest, validateInboxForm,
  type InboxFormErrors, type InboxFormState,
} from '@/components/settings/email/InboxForm';
import { configuredRelay, forwardingAddress } from '@/lib/communications/email/relay';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import { HandlerNotice } from './HandlerNotice';
import { handlerIssue, handlerOption, type SortingAgents } from './handler-readiness';
import { AGENT_READABLE_TYPES, type AgentReadableType, type InboxSettings } from '@/lib/communications/inbox-types';

/**
 * New team inbox, one thing per step: how it works, its name and address
 * (everything technical under Advanced, with working defaults), who reads it,
 * who sorts it, then forwarding mail to it with a live "Receiving" check.
 * The inbox is made at the end of the name step, so the people and the
 * address to forward to exist; the URL keeps the inbox and step, so a
 * refresh or a later visit from the link resumes here.
 */

const STEPS = [
  { key: 'how', label: 'How this works' },
  { key: 'details', label: 'Address' },
  { key: 'readers', label: 'Readers' },
  { key: 'answers', label: 'Sorted by' },
  { key: 'forward', label: 'Forward' },
  { key: 'done', label: 'Done' },
] as const;

/** What a team inbox is, in plain words, before anything is made. */
const PROMISES = [
  'The address stays where it is, at Google Workspace, Microsoft 365 or your mail host. Nothing about how people write to you changes.',
  'You add one forwarding rule that sends a copy here. Nobody gives the app a password or access to the mailbox.',
  'Only the people you choose read it, and an agent or a teammate sorts it. Nothing is ever sent from the app.',
];
type StepKey = (typeof STEPS)[number]['key'];

const POLL_MS = 8_000;
const TYPE_LABELS: Record<AgentReadableType, string> = { image: 'Images', pdf: 'PDFs', text: 'Text files' };

type Handler = 'agent' | 'person' | 'none';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function selectedInbox<T extends { id: string }>(loaded: T | null, id: string | null) {
  return loaded?.id === id ? loaded : null;
}

function stepHref(key: StepKey, id: string | null) {
  const query = new URLSearchParams();
  if (id) query.set('inbox', id);
  query.set('step', key);
  return `${EMAIL_PAGES.newShared}?${query.toString()}`;
}

export function rememberCreatedInbox(history: Pick<History, 'replaceState'>, id: string) {
  // Replace synchronously before pushing Readers. Back edits this inbox.
  history.replaceState(null, '', stepHref('details', id));
}

export function NewSharedInboxWizard() {
  const router = useRouter();
  const params = useSearchParams();
  const { isDemoMode } = useDemo();
  const { team } = useApp();
  const { access } = useAuth();
  const { show } = useSettingsAccess();
  const isOwner = access?.role === 'owner';
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);

  const inboxParam = params.get('inbox');
  const stepParam = (params.get('step') ?? (inboxParam ? 'forward' : 'how')) as StepKey;
  const stepIndex = Math.max(0, STEPS.findIndex((s) => s.key === stepParam));
  const step = STEPS[stepIndex].key;

  const [relay, setRelay] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadedInbox, setInbox] = useState<InboxSettings | null>(null);
  const inbox = selectedInbox(loadedInbox, inboxParam);
  const [form, setForm] = useState<InboxFormState>(() => ({ ...emptyInboxForm([]), handler_kind: 'none', handler_member_id: '' }));
  const [errors, setErrors] = useState<InboxFormErrors>({});
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [sortingAgents, setSortingAgents] = useState<SortingAgents>();
  const [handler, setHandler] = useState<Handler | null>(null);
  const [handlerId, setHandlerId] = useState('');
  /** The link named an inbox that is not there: the wizard started over. */
  const [stale, setStale] = useState(false);

  const go = useCallback((key: StepKey, id: string | null = inboxParam) => {
    setServerError(null);
    // Each step is its own history entry, so the browser's Back goes back a step.
    router.push(stepHref(key, id), { scroll: false });
  }, [router, inboxParam]);

  const generation = useRef(0);
  const invalidate = useCallback(() => { generation.current++; }, []);
  const load = useCallback(async (quiet = false) => {
    const request = ++generation.current;
    if (!quiet) {
      setLoadFailed(false);
      setRelay(null);
      setInbox(current => selectedInbox(current, inboxParam));
      setHandler(null);
      setHandlerId('');
      setErrors({});
      setServerError(null);
      if (inboxParam) setStale(false);
      else setForm({ ...emptyInboxForm([]), handler_kind: 'none', handler_member_id: '' });
    }
    try {
      const list = await client.list();
      if (request !== generation.current) return;
      setSortingAgents(list.sorting_agents);
      setRelay(list.relay_domain);
      setLoadFailed(false);
      if (inboxParam) {
        const found = list.inboxes.find((item) => item.id === inboxParam) ?? null;
        setInbox(found);
        // An old link to an inbox that is gone (or never was): start again, and say why.
        if (!found) {
          setStale(true);
          router.replace(`${EMAIL_PAGES.newShared}?step=details`);
        }
        if (found && !quiet) {
          setForm((current) => ({
            ...current, name: found.name, address: found.address, routing_local_part: found.routing_local_part,
            routing_domain: configuredRelay(found.routing_domain),
            retention_days: found.retention_days, max_attachment_mb: found.max_attachment_mb, summary_interval_minutes: found.summary_interval_minutes,
            agent_readable_types: [...found.agent_readable_types], filter_auto_mail: found.filter_auto_mail, triage_mode: found.triage_mode,
          }));
        }
      }
    } catch {
      if (!quiet && request === generation.current) setLoadFailed(true);
    }
  }, [client, inboxParam, router]);

  useEffect(() => {
    void load();
    return invalidate;
  }, [invalidate, load]);

  // Without an inbox only the first step makes sense.
  useEffect(() => {
    if (!inboxParam && step !== 'details' && step !== 'how') router.replace(`${EMAIL_PAGES.newShared}?step=how`);
  }, [inboxParam, step, router]);

  // Keep a test sent after skipping forwarding visible on the final step.
  const destination = forwardingAddress(inbox?.routing_address);
  const needsRelay = !!inbox && !destination && !isDemoMode;
  const status = inbox && receivingState(inbox);
  const waiting = !!inbox && status !== 'receiving';
  useEffect(() => {
    if ((step !== 'forward' && step !== 'done') || !waiting || !destination || !inboxParam) return;
    let checking = false;
    const timer = setInterval(() => {
      if (!checking && document.visibilityState === 'visible') {
        checking = true;
        void load(true).finally(() => { checking = false; });
      }
    }, POLL_MS);
    return () => { clearInterval(timer); invalidate(); };
  }, [step, waiting, destination, load, inboxParam, invalidate]);

  // The handler step starts from the inbox's main handler.
  useEffect(() => {
    if (!inbox || handler !== null) return;
    const current = inbox.handler_member_id ? team.find((m) => m.id === inbox.handler_member_id) : null;
    setHandler(!inbox.handler_member_id ? 'none' : current?.role === 'agent' ? 'agent' : 'person');
    setHandlerId(inbox.handler_member_id ?? '');
  }, [inbox, team, handler]);

  const update = <K extends keyof InboxFormState>(field: K, value: InboxFormState[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => {
      const next = { ...current };
      delete next[field as keyof InboxFormErrors];
      return next;
    });
  };

  const saveDetails = async () => {
    if (busy || relay === null) return;
    const found = validateInboxForm(form, relay);
    setErrors(found);
    if (Object.keys(found).length) {
      if (found.routing_local_part || found.retention_days || found.max_attachment_mb || found.summary_interval_minutes) setAdvanced(true);
      return;
    }
    const requestGeneration = generation.current;
    setBusy(true);
    setServerError(null);
    try {
      if (inbox) {
        const request = inboxRequest(form, inbox.enabled, { decisions: false });
        // Only this step's fields: members, handlers and defaults stay as they are.
        const saved = await client.update(inbox.id, {
          ...inboxInput(inbox),
          ...(needsRelay ? { routing_domain: '' } : {}),
          name: request.name, address: request.address, routing_local_part: request.routing_local_part,
          retention_days: request.retention_days, max_attachment_mb: request.max_attachment_mb, summary_interval_minutes: request.summary_interval_minutes,
          agent_readable_types: request.agent_readable_types, triage_mode: request.triage_mode, filter_auto_mail: request.filter_auto_mail,
        });
        announceInboxChange();
        if (generation.current !== requestGeneration) return;
        setInbox(saved);
        go('readers', saved.id);
      } else {
        const created = await client.create(inboxRequest(form, true, { decisions: false }));
        announceInboxChange();
        if (generation.current !== requestGeneration) return;
        setInbox(created);
        toast('success', `${created.name} created`);
        try {
          rememberCreatedInbox(window.history, created.id);
          go('readers', created.id);
        } catch {
          router.replace(stepHref('readers', created.id), { scroll: false });
        }
      }
    } catch (error) {
      if (generation.current !== requestGeneration) return;
      setServerError(errorMessage(error, 'Could not save the inbox'));
    } finally {
      setBusy(false);
    }
  };

  const selected = handlerId ? team.find(member => member.id === handlerId) : undefined;
  const issue = handlerId ? handlerIssue(selected, sortingAgents) : null;
  const saveHandler = async () => {
    if (busy || !inbox) return;
    if (handler !== 'none' && !handlerId) {
      setServerError(handler === 'agent' ? 'Choose the agent, or pick Nobody yet' : 'Choose the teammate, or pick Nobody yet');
      return;
    }
    const chosen = handler === 'none' ? null : handlerId;
    if (chosen === inbox.handler_member_id) { go('forward'); return; }
    const requestGeneration = generation.current;
    setBusy(true);
    setServerError(null);
    try {
      // Read the members as they are now (the list above saves on its own).
      const list = await client.list();
      if (generation.current !== requestGeneration) return;
      setSortingAgents(list.sorting_agents);
      const fresh = list.inboxes.find(item => item.id === inbox.id);
      if (!fresh) throw new Error('This inbox is no longer available.');
      if (fresh.handler_member_id !== inbox.handler_member_id) {
        setInbox(fresh);
        setHandler(null);
        throw new Error('The handler changed. Check the new selection before saving.');
      }
      const problem = chosen ? handlerIssue(selected, list.sorting_agents) : null;
      if (problem) throw new Error('Choose another handler or Nobody yet.');
      const saved = await client.update(inbox.id, { ...inboxInput(fresh), handler_member_id: chosen });
      announceInboxChange();
      if (generation.current !== requestGeneration) return;
      setInbox(saved);
      go('forward');
    } catch (error) {
      if (generation.current !== requestGeneration) return;
      setServerError(errorMessage(error, 'Could not save who sorts it'));
    } finally {
      setBusy(false);
    }
  };

  const agents = team.filter((m) => m.role === 'agent' && m.status !== 'suspended' && !m.delegate_of);
  const agentOptions = agents.map(member => handlerOption(member, sortingAgents));
  const people = team.filter((m) => m.role !== 'agent' && m.role !== 'guest' && m.status !== 'suspended');
  const local = form.routing_local_part.trim().toLowerCase() || form.address.split('@')[0]?.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'name';

  if (loadFailed) {
    return <section className="glass-card rounded-xl p-4 lg:p-5"><EmptyState variant="error" title="Couldn't load your inboxes" description="Check your connection and try again." onRetry={() => void load()} /></section>;
  }
  if (relay === null || ((inboxParam || loadedInbox) && !inbox)) {
    return <section className="glass-card rounded-xl p-4 lg:p-5"><div aria-busy="true" aria-label="Loading" className="h-64 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" /></section>;
  }
  if (!isDemoMode && !destination && !configuredRelay(relay)) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <ReceivingNotReady canSetUp={show.receiving} next={EMAIL_PAGES.newShared} />
      </section>
    );
  }

  if (needsRelay && step !== 'details') {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <EmptyState icon={<Mail />} title="Finish connecting this team inbox"
          description={`This inbox was created before setup. Save its details again to get a forwarding address on ${relay}.`}
          action={<Button size="sm" onClick={() => go('details')}>Review details</Button>} />
      </section>
    );
  }

  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-label="New team inbox">
      {isDemoMode && <RelayPreviewNotice />}
      <Stepper steps={STEPS} current={stepIndex} reached={inbox ? STEPS.length - 1 : stepIndex} onJump={busy ? undefined : (index) => { if (inbox || index <= stepIndex) go(STEPS[index].key); }} label="New team inbox" />
      <div className="mt-8">
        {step === 'how' && (
          <StepPanel stepKey="how" title="How a team inbox works" description="An address the team shares, like support@ or billing@, read here next to your work.">
            <div className="max-w-3xl space-y-6">
              <EmailJourney variant="shared" compact />
              <ul className="space-y-2.5">
                {PROMISES.map((line) => (
                  <li key={line} className="flex items-start gap-2.5 text-sm text-zinc-300">
                    <ShieldCheck size={16} className="mt-0.5 flex-shrink-0 text-emerald-400" aria-hidden="true" />
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-zinc-400">
                About five minutes.{' '}
                <Link href={EMAIL_GUIDES.sharedFromSetup} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Read the full guide</Link>
              </p>
            </div>
            <StepFooter onNext={() => go('details')} nextLabel="Get started" extra={<Button variant="ghost" href={EMAIL_PAGES.overview}>Cancel</Button>} />
          </StepPanel>
        )}

        {step === 'details' && (
          <StepPanel stepKey="details" title="Name it and give its address" description={isDemoMode ? 'Use a sample team address to try the setup. No mail will be forwarded.' : 'Use the address people already write to. After you choose who reads it, you’ll get instructions for forwarding mail.'}>
            {stale && (
              <p role="status" className="mb-4 max-w-3xl rounded-lg bg-white/[0.04] px-3.5 py-2.5 text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.06]">
                That inbox isn&apos;t there any more. Start a new one here.
              </p>
            )}
            <div inert={busy} className="grid max-w-3xl gap-4 sm:grid-cols-2">
              <TextInput label="Name" value={form.name} onChange={(value) => update('name', value)} placeholder="Support" error={errors.name} autoComplete="off" />
              <TextInput label="Address" type="email" value={form.address} onChange={(value) => update('address', value)} placeholder="support@yourcompany.com" error={errors.address} autoComplete="off" spellCheck={false} />
            </div>

            <div inert={busy} className="mt-6 max-w-3xl">
              <button type="button" onClick={() => setAdvanced((value) => !value)} aria-expanded={advanced}
                className="inline-flex items-center gap-1.5 rounded-md text-sm text-zinc-400 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <ChevronDown size={15} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${advanced ? 'rotate-180' : ''}`} />
                Advanced
                <span className="hidden text-zinc-500 sm:inline">(the defaults work for most inboxes)</span>
              </button>
              {advanced && (
                <div className="mt-4 space-y-4 rounded-xl bg-white/[0.02] p-4 ring-1 ring-inset ring-white/[0.06]">
                  <TextInput label="Relay name" value={form.routing_local_part} onChange={(value) => update('routing_local_part', value)}
                    placeholder={local} suffix={isDemoMode ? undefined : `@${configuredRelay(inbox?.routing_domain ?? '') || relay}`} error={errors.routing_local_part} autoComplete="off" spellCheck={false}
                    description="The private address mail is forwarded to. Left empty, it uses the first part of the address." />
                  <div className="grid gap-4 sm:grid-cols-3">
                    <NumberInput label="Keep mail for" value={form.retention_days} onChange={(value) => update('retention_days', value)} min={1} max={3650} suffix="days" error={errors.retention_days} />
                    <NumberInput label="Largest attachment" value={form.max_attachment_mb} onChange={(value) => update('max_attachment_mb', value)} min={1} max={50} suffix="MB" error={errors.max_attachment_mb} />
                    <NumberInput label="Summary every" value={form.summary_interval_minutes} onChange={(value) => update('summary_interval_minutes', value)} min={5} max={1440} suffix="min" error={errors.summary_interval_minutes} />
                  </div>
                  <fieldset>
                    <legend className="mb-2 text-sm font-medium text-zinc-300">Files an agent may open</legend>
                    <div className="flex flex-wrap gap-x-6 gap-y-2">
                      {AGENT_READABLE_TYPES.map((type) => (
                        <Checkbox key={type} label={TYPE_LABELS[type]} checked={form.agent_readable_types.includes(type)}
                          onChange={(checked) => update('agent_readable_types', checked ? [...new Set([...form.agent_readable_types, type])] : form.agent_readable_types.filter((t) => t !== type))} />
                      ))}
                    </div>
                  </fieldset>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Select label="Triage" value={form.triage_mode} onChange={(value) => update('triage_mode', value as InboxFormState['triage_mode'])} options={TRIAGE_MODE_OPTIONS} />
                    <Toggle label="Filter automatic mail" checked={form.filter_auto_mail} onChange={(checked) => update('filter_auto_mail', checked)}
                      description="Newsletters, out-of-office replies and bounces are kept but set aside" />
                  </div>
                </div>
              )}
            </div>
            <StepFooter onBack={() => go('how')} onNext={() => void saveDetails()} nextLabel={inbox ? 'Save and continue' : 'Create inbox'} busy={busy} busyLabel={inbox ? 'Saving' : 'Creating'} error={serverError} />
          </StepPanel>
        )}

        {step === 'forward' && inbox && (
          <StepPanel stepKey="forward" title={isDemoMode ? 'Preview forwarding instructions' : `Forward ${inbox.address} here`} description={isDemoMode ? 'Choose your mail provider to see the steps. Leave your real mailbox unchanged.' : 'Copy this address, then forward your mail to it where that mailbox lives.'}>
            <div className="max-w-3xl space-y-6">
              {destination && <CopyAddress label="Forward to" value={destination} />}
              <ForwardingGuide publicAddress={inbox.address} relayAddress={inbox.routing_address} inboxId={inbox.id} receiving={receivingState(inbox) === 'receiving'} />
              {destination && <ReceivingStatus inbox={inbox} testAddress={inbox.address} />}
            </div>
            <StepFooter onBack={() => go('answers')} onNext={() => go('done')} nextLabel={waiting && !isDemoMode ? 'Do this later' : 'Next'} />
          </StepPanel>
        )}

        {step === 'readers' && inbox && (
          <StepPanel stepKey="readers" title="Who reads it" description="Everyone you add here sees its mail in their Inbox, like a group. Add people or whole groups; you can change it any time.">
            <div className="max-w-3xl">
              <InboxMembers sortingAgents={sortingAgents} inboxId={inbox.id} />
            </div>
            <StepFooter onBack={() => go('details')} onNext={() => go('answers')} />
          </StepPanel>
        )}

        {step === 'answers' && inbox && (
          <StepPanel stepKey="answers" title="Who sorts it" description="They sort each new email first: file it on its project and turn requests into tasks. You can change it later.">
            <div inert={busy} className="max-w-3xl">
              <div>
                <ChoiceGroup label="Who sorts new mail" className="grid gap-3 sm:grid-cols-3">
                  <ChoiceCard id="handler-agent" selected={handler === 'agent'} focusable={handler === 'agent' || handler === null} onSelect={() => { setHandler('agent'); setHandlerId(''); }}
                    icon={<Bot size={18} />} title="An agent" description="An AI agent sorts it as mail arrives." disabled={agents.length === 0} meta={agents.length === 0 ? 'No agents on the team yet' : undefined} />
                  <ChoiceCard id="handler-person" selected={handler === 'person'} focusable={handler === 'person'} onSelect={() => { setHandler('person'); setHandlerId(''); }}
                    icon={<UserRound size={18} />} title="A teammate" description="One person sorts it by hand." />
                  <ChoiceCard id="handler-none" selected={handler === 'none'} focusable={handler === 'none'} onSelect={() => { setHandler('none'); setHandlerId(''); }}
                    icon={<UserX size={18} />} title="Nobody yet" description="Its readers see it; nobody sorts it for now." />
                </ChoiceGroup>
                {handler === 'agent' && agents.length > 0 && (
                  <div className="mt-4 max-w-sm">
                    <Select label="Agent" value={handlerId} onChange={setHandlerId} placeholder="Choose an agent" options={agentOptions} />
                  </div>
                )}
                {issue && <div className="mt-3"><HandlerNotice issue={issue} agentId={selected?.role === 'agent' ? selected.id : undefined} /></div>}
                {handler === 'person' && (
                  <div className="mt-4 max-w-sm">
                    <Select label="Teammate" visibleLabel="Teammate" searchable value={handlerId} onChange={setHandlerId} placeholder="Choose a teammate"
                      options={people.filter((m) => isOwner || m.id !== access?.member_id).map((m) => ({ value: m.id, label: m.name }))} />
                  </div>
                )}
              </div>
            </div>
            <StepFooter onBack={() => go('readers')} onNext={() => void saveHandler()} busy={busy} error={serverError} />
          </StepPanel>
        )}

        {step === 'done' && inbox && (
          <StepPanel stepKey="done"
            title={isDemoMode ? 'Preview complete' : status === 'off' ? 'Inbox turned off' : status === 'error' ? 'Check forwarding' : waiting ? 'Waiting for mail' : `${inbox.name} is ready`}
            description={isDemoMode ? 'No forwarding rule was created. You can review the steps again at any time.'
              : status === 'off' ? 'Turn this inbox on in Team inboxes before testing.'
              : waiting ? `Check forwarding for ${inbox.address}, then send a test email.` : 'Open the Inbox to see your mail.'}>
            <div className="max-w-3xl space-y-6">
              {destination && <ReceivingStatus inbox={inbox} testAddress={inbox.address} />}
              <div className="flex flex-wrap gap-2">
                {status === 'off' && !isDemoMode ? <Button href={EMAIL_PAGES.handler}>Team inboxes</Button> : waiting
                  ? <Button onClick={() => go('forward')}>{isDemoMode ? 'Review forwarding' : 'Finish forwarding'}</Button>
                  : <Button href="/inbox" icon={<Inbox size={15} aria-hidden="true" />}>Open the Inbox</Button>}
                <Button variant="secondary" href={EMAIL_PAGES.overview}>Back to Email</Button>
              </div>
            </div>
          </StepPanel>
        )}
      </div>
    </section>
  );
}
