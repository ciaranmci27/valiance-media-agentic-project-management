'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, Inbox, Plus, UserCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import Modal from '@/components/ui/Modal';
import { Select } from '@/components/ui/inputs/Select';
import type { RowAction } from '@/components/ui/RowActionsMenu';
import { toast } from '@/components/ui/Toast';
import { CopyValueButton, EmailConnectChecklist } from '@/components/settings/EmailConnectChecklist';
import { InboxCard, inboxEditButtonId, inboxRowId } from '@/components/settings/email/InboxCard';
import {
  InboxForm,
  emptyInboxForm,
  formFromInbox,
  inboxInput,
  inboxRequest,
  validateInboxForm,
  type InboxFormErrors,
  type InboxFormState,
} from '@/components/settings/email/InboxForm';
import { MxStatusBlock, type MxCheck } from '@/components/settings/email/InboxSetup';
import { InboxMembers } from '@/components/settings/email/InboxMembers';
import { EMAIL_PAGES, useSettingsAccess } from '@/components/settings/settings-groups';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import Link from 'next/link';
import { useTurnOnLine } from './ForwardingGuide';
import { currentError, isWaiting } from '@/components/settings/email/inbox-status';
import { configuredRelay, forwardingAddress } from '@/lib/communications/email/relay';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { allGroupsRead } from '@/lib/reads';
import { useDemo } from '@/lib/demo-context';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import type { InboxSettings, InboxSettingsList } from '@/lib/communications/inbox-types';
import { losingWords } from '@/lib/communications/make-personal';

/**
 * Settings > Email > Shared inboxes: each shared inbox with its handler,
 * readers, retention, switch and triage mode, an add/edit form, what to do
 * right after adding one, and Setup folded below: the relay domain, MX
 * status and each inbox's relay address with its connect checklist. Inboxes
 * are turned off (after asking), never deleted. Replies are never sent from here.
 */

/** How often the list refreshes while an enabled inbox waits for its first email. */
const WAITING_POLL_MS = 20_000;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function domainsOf(data: InboxSettingsList): string[] {
  return [...new Set([data.relay_domain, ...data.inboxes.map((inbox) => inbox.routing_domain)].map(configuredRelay).filter(Boolean))].sort();
}

export function EmailHandlerSection() {
  const { isDemoMode } = useDemo();
  const turnOnLine = useTurnOnLine();
  const { team, visibleProjects: projects, emailsRefreshSignal } = useApp();
  // Only an Owner chooses who gets an inbox's decisions, and makes an inbox someone's personal inbox.
  const auth = useAuth();
  const isOwner = auth.access?.role === 'owner';
  const { show } = useSettingsAccess();
  /** The inbox whose members are open in the side panel. */
  const [membersOf, setMembersOf] = useState<InboxSettings | null>(null);
  const groups = useRead(isDemoMode ? null : allGroupsRead(isDemoMode)).data ?? [];
  const liveProjects = useMemo(() => projects.filter((p) => !p.archived_at).map((p) => ({ id: p.id, name: p.name })), [projects]);
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const setupId = useId();
  const addButtonId = useId();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  /** The list loaded at least once, so the relay domain and rows are real. */
  const [loaded, setLoaded] = useState(false);
  const [relay, setRelay] = useState('');
  const [sortingAgents, setSortingAgents] = useState<InboxSettingsList['sorting_agents']>();
  const [inboxes, setInboxes] = useState<InboxSettings[]>([]);
  const [mx, setMx] = useState<Record<string, MxCheck>>({});
  /** Inboxes whose switch is saving: one change per inbox at a time, each on its own. */
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(new Set());
  const togglingRef = useRef(new Set<string>());
  /** The list as last rendered, so a switch saves from the inbox as it is now. */
  const inboxesRef = useRef<InboxSettings[]>([]);
  /** An inbox about to be turned off, waiting for the person to confirm. */
  const [offTarget, setOffTarget] = useState<InboxSettings | null>(null);
  /** The inbox just created: its next step shows until dismissed. */
  const [createdId, setCreatedId] = useState<string | null>(null);
  /** null until the person opens or closes Setup; until then it follows whether setup is needed. */
  const [setupChoice, setSetupChoice] = useState<boolean | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<InboxSettings | null>(null);
  const [form, setForm] = useState<InboxFormState>(() => emptyInboxForm([]));
  const [errors, setErrors] = useState<InboxFormErrors>({});
  const [saving, setSaving] = useState(false);

  /** Make it personal: the inbox and its person while choosing one (picker) or confirming. */
  const [personalPick, setPersonalPick] = useState<{ inbox: InboxSettings; personId: string } | null>(null);
  const [personalConfirm, setPersonalConfirm] = useState<{ inbox: InboxSettings; personId: string } | null>(null);
  const [makingPersonal, setMakingPersonal] = useState(false);

  // ─── Fetch ──────────────────────────────────────────────────────────────────

  const checkMx = useCallback(
    (domains: string[]) => {
      if (!domains.length) return;
      setMx((current) => {
        const next = { ...current };
        domains.forEach((domain) => {
          next[domain] = { state: 'checking' };
        });
        return next;
      });
      domains.forEach(async (domain) => {
        try {
          const result = await client.mx(domain);
          setMx((current) => ({ ...current, [domain]: { state: 'done', result } }));
        } catch (error) {
          setMx((current) => ({ ...current, [domain]: { state: 'failed', message: errorMessage(error, 'Lookup failed') } }));
        }
      });
    },
    [client],
  );

  /** Quiet loads (refreshes) keep what is shown when they fail. */
  const load = useCallback(async (quiet = false): Promise<InboxSettingsList | null> => {
    try {
      const data = await client.list();
      setRelay(data.relay_domain);
      setSortingAgents(data.sorting_agents);
      setInboxes(data.inboxes);
      setLoadError(null);
      setLoaded(true);
      return data;
    } catch (error) {
      if (!quiet) setLoadError(errorMessage(error, 'Could not load the inbox'));
      return null;
    }
  }, [client]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const data = await load();
      if (cancelled) return;
      setLoading(false);
      if (data) checkMx(domainsOf(data));
    })();
    return () => {
      cancelled = true;
    };
  }, [load, checkMx]);

  /** Reload, then look up only domains that have not been checked yet. */
  const reloadAndCheckNew = async () => {
    const data = await load();
    if (data) checkMx(domainsOf(data).filter((domain) => !mx[domain]));
  };

  const retryLoad = async () => {
    setRetrying(true);
    await reloadAndCheckNew();
    setRetrying(false);
  };

  // Live status: refresh quietly when email data changes (realtime), and
  // every WAITING_POLL_MS while an enabled inbox waits for its first email.
  const firstSignal = useRef(emailsRefreshSignal);
  useEffect(() => {
    if (firstSignal.current === emailsRefreshSignal) return;
    void load(true);
  }, [emailsRefreshSignal, load]);

  const anyWaiting = inboxes.some(isWaiting);
  useEffect(() => {
    if (!anyWaiting || loadError) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, WAITING_POLL_MS);
    return () => clearInterval(timer);
  }, [anyWaiting, loadError, load]);

  const domains = useMemo(() => domainsOf({ relay_domain: relay, inboxes }), [relay, inboxes]);

  // A link from the Email overview (?inbox=<id>, &members=1 for who reads it) opens that inbox once the list is in.
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const linked = useRef(false);
  useEffect(() => {
    if (!loaded || linked.current) return;
    linked.current = true;
    const params = new URLSearchParams(window.location.search);
    const target = inboxesRef.current.find((inbox) => inbox.id === params.get('inbox'));
    if (!target) return;
    setHighlightId(target.id);
    if (params.get('members') === '1') setMembersOf(target);
    requestAnimationFrame(() => {
      const row = document.getElementById(inboxRowId(target.id));
      row?.scrollIntoView({ block: 'center' });
      row?.focus({ preventScroll: true });
    });
  }, [loaded, inboxes]);

  useEffect(() => {
    inboxesRef.current = inboxes;
  }, [inboxes]);

  // ─── Form ───────────────────────────────────────────────────────────────────

  const openForm = (inbox: InboxSettings | null) => {
    // Its switch is saving: the form would start from the old state.
    if (inbox && togglingRef.current.has(inbox.id)) return;
    setForm(inbox ? {
      ...formFromInbox(inbox, team),
      routing_domain: configuredRelay(inbox.routing_domain),
    } : emptyInboxForm(team));
    setErrors({});
    setEditing(inbox);
    setShowForm(true);
  };

  /** Closes the form; focus goes back to what opened it (Edit on its card, or Add inbox). */
  const closeForm = () => {
    const opener = editing ? inboxEditButtonId(editing.id) : addButtonId;
    setForm(emptyInboxForm(team));
    setErrors({});
    setEditing(null);
    setShowForm(false);
    requestAnimationFrame(() => document.getElementById(opener)?.focus());
  };

  const updateField = <K extends keyof InboxFormState>(field: K, value: InboxFormState[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => {
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field as keyof InboxFormErrors];
      return next;
    });
  };

  const handleSave = async () => {
    const found = validateInboxForm(form, relay);
    setErrors(found);
    if (Object.keys(found).length) {
      toast('error', 'Check the highlighted fields');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        // The switch is the card's: send it as it is now, never as it was when the form opened.
        const current = inboxesRef.current.find((inbox) => inbox.id === editing.id) ?? editing;
        const updated = await client.update(editing.id, inboxRequest(form, current.enabled, { decisions: isOwner }));
        setInboxes((list) => list.map((item) => (item.id === updated.id ? updated : item)));
        toast('success', 'Inbox updated');
      } else {
        const created = await client.create(inboxRequest(form, true, { decisions: isOwner }));
        setCreatedId(created.id);
        toast('success', `${created.name} created`);
      }
      announceInboxChange();
      closeForm();
      await reloadAndCheckNew();
    } catch (error) {
      toast('error', errorMessage(error, 'Could not save the inbox'));
    } finally {
      setSaving(false);
    }
  };

  /** Turning off drops mail, so it asks first; turning on does not. */
  const requestToggle = (inbox: InboxSettings) => {
    if (togglingRef.current.has(inbox.id)) return;
    if (inbox.enabled) setOffTarget(inbox);
    else void handleToggle(inbox);
  };

  const setToggling = (id: string, on: boolean) => {
    if (on) togglingRef.current.add(id);
    else togglingRef.current.delete(id);
    setTogglingIds(new Set(togglingRef.current));
  };

  const handleToggle = async (target: InboxSettings) => {
    if (togglingRef.current.has(target.id)) return;
    // The rest of the inbox as it is now, so a switch never undoes an edit saved since.
    const inbox = inboxesRef.current.find((item) => item.id === target.id) ?? target;
    setToggling(inbox.id, true);
    try {
      const updated = await client.update(inbox.id, { ...inboxInput(inbox), enabled: !inbox.enabled });
      setInboxes((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      announceInboxChange();
      toast('success', updated.enabled ? `${updated.name} turned on` : `${updated.name} turned off`);
    } catch (error) {
      toast('error', errorMessage(error, 'Could not update the inbox'));
    } finally {
      setToggling(inbox.id, false);
    }
  };

  // ─── Make it personal ───────────────────────────────────────────────────────

  const memberName = (id: string) => team.find((m) => m.id === id)?.name ?? 'Someone';
  /** Whose inbox, in words: "your" for the signed-in Owner. */
  const whose = (personId: string) => (personId === auth.teamMemberId ? 'your' : `${memberName(personId)}'s`);
  const personOptions = useMemo(() => team
    .filter((m) => (m.role === 'owner' || m.role === 'admin' || m.role === 'member') && m.status !== 'suspended')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((m) => ({ value: m.id, label: m.id === auth.teamMemberId ? `${m.name} (you)` : m.name })), [team, auth.teamMemberId]);

  /** An Owner's menu on a shared inbox: make it someone's personal inbox, or why it cannot be yet. */
  const personalActions = (inbox: InboxSettings): RowAction[] => {
    const state = inbox.make_personal;
    if (!isOwner || !state) return [];
    const label = state.person_id ? `Make it ${whose(state.person_id)} personal inbox` : "Make it someone's personal inbox";
    const icon = <UserCheck size={14} aria-hidden="true" />;
    if (state.losing.length) {
      return [{ label, icon, disabled: true, onClick: () => {}, description: `${losingWords(state.losing)} would lose access. Take them out first.` }];
    }
    return [{
      label,
      icon,
      onClick: () => (state.person_id ? setPersonalConfirm({ inbox, personId: state.person_id }) : setPersonalPick({ inbox, personId: '' })),
    }];
  };

  /** The confirm closes at once; the toast says how it went. */
  const handleMakePersonal = async (target: { inbox: InboxSettings; personId: string }) => {
    if (makingPersonal) return;
    const { inbox, personId } = target;
    setMakingPersonal(true);
    try {
      await client.makePersonal(inbox.id, personId);
      setInboxes((list) => list.filter((item) => item.id !== inbox.id));
      announceInboxChange();
      toast('success', `${inbox.name} is now ${whose(personId)} personal inbox`);
      void load(true);
    } catch (error) {
      toast('error', errorMessage(error, 'Could not make it personal'));
    } finally {
      setMakingPersonal(false);
    }
  };

  // ─── Render ─────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5" aria-busy="true">
        <SectionHeading />
        <SkeletonRows label="Loading team inboxes" action />
      </section>
    );
  }

  const canCreate = isDemoMode || show.receiving || !!configuredRelay(relay);
  const needsSetup = !relay || inboxes.length === 0 || inboxes.some(isWaiting);
  const created = createdId ? inboxes.find((inbox) => inbox.id === createdId) ?? null : null;
  const setupOpen = setupChoice ?? needsSetup;

  return (
    <section id="email-inboxes" className="glass-card rounded-xl p-4 lg:p-5 scroll-mt-6">
      <SectionHeading
        action={!showForm && loaded && canCreate && inboxes.length > 0 ? (
          <Button id={addButtonId} size="sm" className="flex-shrink-0 whitespace-nowrap" href={EMAIL_PAGES.newShared} icon={<Plus size={14} aria-hidden="true" />}>
            <span className="sm:hidden">New</span>
            <span className="hidden sm:inline">New team inbox</span>
          </Button>
        ) : null}
      />

      {showForm && (
        <InboxForm
          sortingAgents={sortingAgents}
          form={form}
          errors={errors}
          editing={editing}
          relay={relay}
          team={team}
          groups={groups}
          projects={liveProjects}
          canSetDecisions={isOwner}
          saving={saving}
          onChange={updateField}
          onSave={handleSave}
          onCancel={closeForm}
        />
      )}

      {created && !showForm && (
        <div className="mb-6 rounded-lg border border-white/[0.08] bg-white/[0.03] p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-medium text-white">{created.name} was created. One step left.</h3>
              <p className="mt-0.5 text-xs text-zinc-400">
                Forward its address to its relay address at your mail host, then send a test email.
              </p>
            </div>
            <Button size="sm" variant="secondary" className="flex-shrink-0" onClick={() => setCreatedId(null)}>Done</Button>
          </div>
          <EmailConnectChecklist
            routingAddress={created.routing_address}
            publicAddress={created.address}
            deliveryError={currentError(created)}
            lastReceivedAt={created.last_received_at}
            verification={{ code: created.verification_code, verifiedAt: created.verified_at }}
            offNote={created.enabled ? null : 'Off. Mail sent here is dropped, not queued. Turn it on to receive again.'}
          />
        </div>
      )}


      {loadError ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-white/[0.03] px-4 py-3">
          <p className="flex items-start gap-2 text-sm text-red-300 min-w-0">
            <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span className="min-w-0">{loadError}</span>
          </p>
          <Button size="sm" variant="secondary" className="flex-shrink-0" onClick={retryLoad} disabled={retrying}>
            {retrying ? 'Retrying...' : 'Retry'}
          </Button>
        </div>
      ) : inboxes.length > 0 ? (
        <>
          <ul className="border border-white/[0.08] rounded-lg divide-y divide-white/[0.06]">
            {inboxes.map((inbox) => (
              <InboxCard
                sortingAgents={sortingAgents}
                key={inbox.id}
                inbox={inbox}
                team={team}
                groups={groups}
                projects={liveProjects}
                highlighted={highlightId === inbox.id}
                toggling={togglingIds.has(inbox.id)}
                editing={showForm && editing?.id === inbox.id}
                onEdit={() => openForm(inbox)}
                onToggle={() => requestToggle(inbox)}
                onMembers={() => setMembersOf(inbox)}
                moreActions={personalActions(inbox)}
              />
            ))}
          </ul>
          <p className="text-xs text-zinc-400 mt-3">
            Inboxes are turned off, never deleted, so stored mail and its files stay until retention removes them.
          </p>
        </>
      ) : !showForm ? (
        <EmptyState compact icon={<Inbox />} title="No team inboxes yet"
          description={canCreate ? "Connect a shared address and choose who reads its mail." : turnOnLine}
          action={canCreate && <Button size="sm" id={addButtonId} href={EMAIL_PAGES.newShared}>Add a team inbox</Button>} />
      ) : null}

      {loaded && (
        <div className="mt-6 border-t border-white/[0.06] pt-5">
          <button
            type="button"
            onClick={() => setSetupChoice(!setupOpen)}
            aria-expanded={setupOpen}
            aria-controls={setupId}
            className="flex w-full items-center justify-between gap-3 rounded-lg text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            <span className="min-w-0">
              <span className="block text-sm font-medium text-white">Setup</span>
              <span className="block text-xs text-zinc-400">Relay domain, MX records and how to connect each inbox.</span>
            </span>
            <ChevronDown
              size={16}
              aria-hidden="true"
              className={`flex-shrink-0 text-zinc-400 transition-transform motion-reduce:transition-none ${setupOpen ? 'rotate-180' : ''}`}
            />
          </button>

          {setupOpen && (
            <div id={setupId} className="mt-4">
              <p className="mb-4 rounded-lg bg-white/[0.03] px-4 py-3 text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.06]">
                {configuredRelay(relay) ? `Relay domain: ${relay}. ` : 'Set up your relay domain first. '}
                {show.receiving
                  ? <Link href={EMAIL_PAGES.receiving} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{configuredRelay(relay) ? 'Change it in Receiving' : 'Set up relay domain'}</Link>
                  : <span className="text-zinc-400">An Owner sets it up in Settings, then Email, then Receiving.</span>}
              </p>
              {domains.length > 0 && <MxStatusBlock domains={domains} checks={mx} onRefresh={() => checkMx(domains)} />}
              {inboxes.length > 0 && (
                <ul className="space-y-4">
                  {inboxes.map((inbox) => (
                    <li key={inbox.id} className="space-y-2">
                      {forwardingAddress(inbox.routing_address) ? (
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="text-xs text-zinc-400 flex-shrink-0">{inbox.name}&apos;s relay address</span>
                          <code title={inbox.routing_address} className="min-w-0 truncate px-1.5 py-0.5 bg-white/[0.06] rounded text-xs font-mono text-zinc-300">
                            {inbox.routing_address}
                          </code>
                          <CopyValueButton value={inbox.routing_address} label={`Copy ${inbox.routing_address}`} />
                        </div>
                      ) : <p className="text-xs text-zinc-400">{inbox.name} · {isDemoMode ? 'Preview only' : 'After relay setup, edit and save this inbox to get its forwarding address.'}</p>}
                      <EmailConnectChecklist
                        routingAddress={inbox.routing_address}
                        publicAddress={inbox.address}
                        deliveryError={currentError(inbox)}
                        lastReceivedAt={inbox.last_received_at}
                        verification={{ code: inbox.verification_code, verifiedAt: inbox.verified_at }}
                        offNote={inbox.enabled ? null : 'Off. Mail sent here is dropped, not queued. Turn it on to receive again.'}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {membersOf && (
        <TaskPanelShell labelledBy="inbox-members-title" onClose={() => { setMembersOf(null); void load(true); }}
          header={<PanelHeader id="inbox-members-title" title={`Who reads ${membersOf.name}`} detail={membersOf.address} onClose={() => { setMembersOf(null); void load(true); }} />}>
          <div className="px-5 pb-5">
            <p className="mb-4 text-sm text-zinc-400">Everyone here reads its mail. Whoever sorts it also files it and acts on it. Managing inboxes alone does not let you read them.</p>
            <InboxMembers sortingAgents={sortingAgents} inboxId={membersOf.id} />
          </div>
        </TaskPanelShell>
      )}

      <ConfirmDialog
        isOpen={!!offTarget}
        onClose={() => setOffTarget(null)}
        onConfirm={() => {
          if (offTarget) void handleToggle(offTarget);
        }}
        title={`Turn off ${offTarget?.name ?? 'this inbox'}?`}
        message={`Mail sent to ${offTarget?.address ?? 'it'}, and to your addresses that deliver to it, is dropped while it is off, not queued. Mail already in it stays. You can turn it back on any time.`}
        confirmLabel="Turn off"
        variant="danger"
      />

      <Modal
        isOpen={!!personalPick}
        onClose={() => setPersonalPick(null)}
        title="Choose its person"
        size="sm"
        primaryAction={{
          label: 'Continue',
          disabled: !personalPick?.personId,
          onClick: () => {
            if (!personalPick?.personId) return;
            setPersonalConfirm(personalPick);
            setPersonalPick(null);
          },
        }}
      >
        <Select
          label="Whose personal inbox"
          value={personalPick?.personId ?? ''}
          onChange={(personId) => setPersonalPick((current) => (current ? { ...current, personId } : current))}
          options={personOptions}
          placeholder="Choose someone"
          searchable
          helperText="Nobody reads it yet, so it can become anyone's."
        />
      </Modal>

      <ConfirmDialog
        isOpen={!!personalConfirm}
        onClose={() => setPersonalConfirm(null)}
        onConfirm={() => { if (personalConfirm) void handleMakePersonal(personalConfirm); }}
        title="Make it personal?"
        message={personalConfirm
          ? `${personalConfirm.inbox.name} becomes ${whose(personalConfirm.personId)} personal inbox. Only ${personalConfirm.personId === auth.teamMemberId ? 'you and your' : `${memberName(personalConfirm.personId)} and their`} own agents read it. Its mail and addresses stay; who new work goes to, its default project and who gets its decisions are cleared. This cannot be undone from here.`
          : ''}
        confirmLabel="Make personal"
        variant="danger"
      />
    </section>
  );
}

function SectionHeading({ action = null }: { action?: React.ReactNode }) {
  return (
    <SettingsSectionHeader
      icon={Inbox}
      title="Team inboxes"
      description="Addresses the team shares: who reads the mail that reaches them, and who sorts it. Nothing is ever sent from here; you reply from your own mail."
      action={action}
    />
  );
}
