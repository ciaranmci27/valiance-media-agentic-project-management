'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Bot, ChevronDown, Inbox, MailOpen, UserRound, UserX } from 'lucide-react';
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
import { CopyAddress, ForwardingGuide, ReceivingStatus, receivingState } from '@/components/settings/email/ForwardingGuide';
import { InboxMembers } from '@/components/settings/email/InboxMembers';
import {
  TRIAGE_MODE_OPTIONS, emptyInboxForm, inboxInput, inboxRequest, validateInboxForm,
  type InboxFormErrors, type InboxFormState,
} from '@/components/settings/email/InboxForm';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import { AGENT_READABLE_TYPES, type AgentReadableType, type InboxSettings } from '@/lib/communications/inbox-types';

/**
 * New shared inbox, one thing per step: its name and address (everything
 * technical under Advanced, with working defaults), forwarding mail to it
 * with a live "Receiving" check, then who is in it and who handles it. The
 * inbox is made at the end of the first step, so the address exists to
 * forward to; the URL keeps the inbox and step, so a refresh resumes here.
 */

const STEPS = [
  { key: 'details', label: 'Name and address' },
  { key: 'forward', label: 'Forward mail' },
  { key: 'members', label: 'Members' },
  { key: 'done', label: 'Done' },
] as const;
type StepKey = (typeof STEPS)[number]['key'];

const POLL_MS = 8_000;
const TYPE_LABELS: Record<AgentReadableType, string> = { image: 'Images', pdf: 'PDFs', text: 'Text files' };

type Handler = 'agent' | 'person' | 'none';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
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
  const stepParam = (params.get('step') ?? 'details') as StepKey;
  const stepIndex = Math.max(0, STEPS.findIndex((s) => s.key === stepParam));
  const step = STEPS[stepIndex].key;

  const [relay, setRelay] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [inbox, setInbox] = useState<InboxSettings | null>(null);
  const [form, setForm] = useState<InboxFormState>(() => ({ ...emptyInboxForm([]), handler_kind: 'none', handler_member_id: '' }));
  const [errors, setErrors] = useState<InboxFormErrors>({});
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [handler, setHandler] = useState<Handler | null>(null);
  const [handlerId, setHandlerId] = useState('');
  /** The link named an inbox that is not there: the wizard started over. */
  const [stale, setStale] = useState(false);

  const go = useCallback((key: StepKey, id: string | null = inboxParam) => {
    const query = new URLSearchParams();
    if (id) query.set('inbox', id);
    query.set('step', key);
    setServerError(null);
    // Each step is its own history entry, so the browser's Back goes back a step.
    router.push(`${EMAIL_PAGES.newShared}?${query.toString()}`, { scroll: false });
  }, [router, inboxParam]);

  const load = useCallback(async (quiet = false) => {
    try {
      const list = await client.list();
      setRelay(list.relay_domain);
      setLoadFailed(false);
      if (inboxParam) {
        const found = list.inboxes.find((item) => item.id === inboxParam) ?? null;
        setInbox(found);
        // An old link to an inbox that is gone (or never was): start again, and say why.
        if (!found && !quiet) {
          setStale(true);
          router.replace(`${EMAIL_PAGES.newShared}?step=details`);
        }
        return found;
      }
    } catch {
      if (!quiet) setLoadFailed(true);
    }
    return null;
  }, [client, inboxParam, router]);

  // First load, and the form from the inbox when resuming one.
  useEffect(() => {
    void load().then((found) => {
      if (!found) return;
      setForm((current) => ({
        ...current, name: found.name, address: found.address, routing_local_part: found.routing_local_part,
        retention_days: found.retention_days, max_attachment_mb: found.max_attachment_mb, summary_interval_minutes: found.summary_interval_minutes,
        agent_readable_types: [...found.agent_readable_types], filter_auto_mail: found.filter_auto_mail, triage_mode: found.triage_mode,
      }));
    });
  }, [load]);

  // Without an inbox only the first step makes sense.
  useEffect(() => {
    if (!inboxParam && step !== 'details') router.replace(`${EMAIL_PAGES.newShared}?step=details`);
  }, [inboxParam, step, router]);

  // Live: while waiting on the forward step, look again every few seconds.
  const waiting = !!inbox && receivingState(inbox) !== 'receiving';
  useEffect(() => {
    if (step !== 'forward' || !waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [step, waiting, load]);

  // The handler step starts from the inbox's main handler.
  useEffect(() => {
    if (!inbox || handler !== null) return;
    const current = inbox.handler_member_id ? team.find((m) => m.id === inbox.handler_member_id) : null;
    setHandler(!current ? 'none' : current.role === 'agent' ? 'agent' : 'person');
    setHandlerId(current?.id ?? '');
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
    setBusy(true);
    setServerError(null);
    try {
      if (inbox) {
        const request = inboxRequest(form, inbox.enabled, { decisions: false });
        // Only this step's fields: members, handlers and defaults stay as they are.
        const saved = await client.update(inbox.id, {
          ...inboxInput(inbox),
          name: request.name, address: request.address, routing_local_part: request.routing_local_part,
          retention_days: request.retention_days, max_attachment_mb: request.max_attachment_mb, summary_interval_minutes: request.summary_interval_minutes,
          agent_readable_types: request.agent_readable_types, triage_mode: request.triage_mode, filter_auto_mail: request.filter_auto_mail,
        });
        setInbox(saved);
        go('forward', saved.id);
      } else {
        const created = await client.create(inboxRequest(form, true, { decisions: false }));
        setInbox(created);
        toast('success', `${created.name} created`);
        go('forward', created.id);
      }
      announceInboxChange();
    } catch (error) {
      setServerError(errorMessage(error, 'Could not save the inbox'));
    } finally {
      setBusy(false);
    }
  };

  const saveHandler = async () => {
    if (busy || !inbox) return;
    if (handler !== 'none' && !handlerId) {
      setServerError(handler === 'agent' ? 'Choose the agent, or pick Nobody yet' : 'Choose the teammate, or pick Nobody yet');
      return;
    }
    const chosen = handler === 'none' ? null : handlerId;
    if (chosen === inbox.handler_member_id) { go('done'); return; }
    setBusy(true);
    setServerError(null);
    try {
      // Read the members as they are now (the list above saves on its own).
      const fresh = (await client.list()).inboxes.find((item) => item.id === inbox.id) ?? inbox;
      const saved = await client.update(inbox.id, { ...inboxInput(fresh), handler_member_id: chosen });
      setInbox(saved);
      announceInboxChange();
      go('done');
    } catch (error) {
      setServerError(errorMessage(error, 'Could not save who handles it'));
    } finally {
      setBusy(false);
    }
  };

  const agents = team.filter((m) => m.role === 'agent' && m.status !== 'suspended' && !m.delegate_of);
  const people = team.filter((m) => m.role !== 'agent' && m.role !== 'guest' && m.status !== 'suspended');
  const local = form.routing_local_part.trim().toLowerCase() || form.address.split('@')[0]?.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'name';

  if (loadFailed) {
    return <section className="glass-card rounded-xl p-4 lg:p-5"><EmptyState variant="error" title="Couldn't load your inboxes" description="Check your connection and try again." onRetry={() => void load()} /></section>;
  }
  if (relay === null || (inboxParam && !inbox && step !== 'details')) {
    return <section className="glass-card rounded-xl p-4 lg:p-5"><div aria-busy="true" aria-label="Loading" className="h-64 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" /></section>;
  }
  if (!relay) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <EmptyState icon={<MailOpen />} title="An Owner needs to finish receiving setup first"
          description="Shared inboxes get their mail through the workspace's relay domain, which isn't chosen yet."
          action={show.receiving ? <Button size="sm" href={EMAIL_PAGES.receiving}>Set up receiving</Button> : undefined} />
      </section>
    );
  }

  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-label="New shared inbox">
      <Stepper steps={STEPS} current={stepIndex} reached={inbox ? STEPS.length - 1 : 0} onJump={inbox ? (index) => go(STEPS[index].key) : undefined} />
      <div className="mt-8">
        {step === 'details' && (
          <StepPanel stepKey="details" title="Name it and give its address" description="The address people already write to, like support@ or billing@. Mail sent there is forwarded here in the next step.">
            {stale && (
              <p role="status" className="mb-4 max-w-3xl rounded-lg bg-white/[0.04] px-3.5 py-2.5 text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.06]">
                That inbox isn&apos;t there any more. Start a new one here.
              </p>
            )}
            <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
              <TextInput label="Name" value={form.name} onChange={(value) => update('name', value)} placeholder="Support" error={errors.name} autoComplete="off" />
              <TextInput label="Address" type="email" value={form.address} onChange={(value) => update('address', value)} placeholder="support@yourcompany.com" error={errors.address} autoComplete="off" spellCheck={false} />
            </div>

            <div className="mt-6 max-w-3xl">
              <button type="button" onClick={() => setAdvanced((value) => !value)} aria-expanded={advanced}
                className="inline-flex items-center gap-1.5 rounded-md text-sm text-zinc-400 transition-colors hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <ChevronDown size={15} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${advanced ? 'rotate-180' : ''}`} />
                Advanced
                <span className="hidden text-zinc-500 sm:inline">(the defaults work for most inboxes)</span>
              </button>
              {advanced && (
                <div className="mt-4 space-y-4 rounded-xl bg-white/[0.02] p-4 ring-1 ring-inset ring-white/[0.06]">
                  <TextInput label="Relay name" value={form.routing_local_part} onChange={(value) => update('routing_local_part', value)}
                    placeholder={local} suffix={`@${relay}`} error={errors.routing_local_part} autoComplete="off" spellCheck={false}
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
            <StepFooter onNext={() => void saveDetails()} nextLabel={inbox ? 'Save and continue' : 'Create inbox'} busy={busy} busyLabel={inbox ? 'Saving' : 'Creating'} error={serverError}
              extra={<Button variant="ghost" href={EMAIL_PAGES.handler}>Cancel</Button>} />
          </StepPanel>
        )}

        {step === 'forward' && inbox && (
          <StepPanel stepKey="forward" title={`Forward ${inbox.address} here`} description="Copy this address, then forward your mail to it where that mailbox lives. Nothing about how people write to you changes.">
            <div className="max-w-3xl space-y-6">
              <CopyAddress label="Forward to" value={inbox.routing_address} />
              <ForwardingGuide publicAddress={inbox.address} relayAddress={inbox.routing_address} />
              <ReceivingStatus inbox={inbox} testAddress={inbox.address} />
            </div>
            <StepFooter onBack={() => go('details')} onNext={() => go('members')} nextLabel={waiting ? 'Do this later' : 'Next'} />
          </StepPanel>
        )}

        {step === 'members' && inbox && (
          <StepPanel stepKey="members" title="Who is in it, and who handles it" description="Members read its mail, like a group. A handler also sorts it and acts on it. Only members read it.">
            <div className="max-w-3xl space-y-8">
              <InboxMembers inboxId={inbox.id} />
              <div>
                <h3 className="text-sm font-semibold text-white">Who handles new mail</h3>
                <p className="mt-1 text-sm text-zinc-400">They sort each email first: file it on its project and turn requests into tasks. You can change it later.</p>
                <ChoiceGroup label="Who handles new mail" className="mt-4 grid gap-3 sm:grid-cols-3">
                  <ChoiceCard id="handler-agent" selected={handler === 'agent'} focusable={handler === 'agent' || handler === null} onSelect={() => { setHandler('agent'); setHandlerId(agents.length === 1 ? agents[0].id : ''); }}
                    icon={<Bot size={18} />} title="An agent" description="An AI agent sorts it as mail arrives." disabled={agents.length === 0} meta={agents.length === 0 ? 'No agents on the team yet' : undefined} />
                  <ChoiceCard id="handler-person" selected={handler === 'person'} focusable={handler === 'person'} onSelect={() => { setHandler('person'); setHandlerId(''); }}
                    icon={<UserRound size={18} />} title="A teammate" description="One person sorts it by hand." />
                  <ChoiceCard id="handler-none" selected={handler === 'none'} focusable={handler === 'none'} onSelect={() => { setHandler('none'); setHandlerId(''); }}
                    icon={<UserX size={18} />} title="Nobody yet" description="Members read it; nobody sorts it for now." />
                </ChoiceGroup>
                {handler === 'agent' && agents.length > 0 && (
                  <div className="mt-4 max-w-sm">
                    <Select label="Agent" value={handlerId} onChange={setHandlerId} placeholder="Choose an agent" options={agents.map((m) => ({ value: m.id, label: m.name }))} />
                  </div>
                )}
                {handler === 'person' && (
                  <div className="mt-4 max-w-sm">
                    <Select label="Teammate" visibleLabel="Teammate" searchable value={handlerId} onChange={setHandlerId} placeholder="Choose a teammate"
                      options={people.filter((m) => isOwner || m.id !== access?.member_id).map((m) => ({ value: m.id, label: m.name }))} />
                  </div>
                )}
              </div>
            </div>
            <StepFooter onBack={() => go('forward')} onNext={() => void saveHandler()} nextLabel="Finish" busy={busy} error={serverError} />
          </StepPanel>
        )}

        {step === 'done' && inbox && (
          <StepPanel stepKey="done" title={`${inbox.name} is ready`} description={waiting ? 'One thing left: forward mail to it. It turns to Receiving on its own.' : 'Mail sent to it arrives in the Inbox for its members.'}>
            <div className="max-w-3xl space-y-6">
              <ReceivingStatus inbox={inbox} testAddress={inbox.address} />
              <div className="flex flex-wrap gap-2">
                {waiting
                  ? <Button onClick={() => go('forward')}>Finish forwarding</Button>
                  : <Button href="/inbox" icon={<Inbox size={15} aria-hidden="true" />}>Open the Inbox</Button>}
                <Button variant="secondary" href={EMAIL_PAGES.handler}>Back to shared inboxes</Button>
              </div>
            </div>
          </StepPanel>
        )}
      </div>
    </section>
  );
}
