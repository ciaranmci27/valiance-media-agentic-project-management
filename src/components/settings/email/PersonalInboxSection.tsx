'use client';

import { useInstantSave } from '@/components/ui/useInstantSave';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Inbox, Pencil, Plus, Trash2 } from 'lucide-react';
import { Pill } from '@/components/ui/Pill';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EmailEditPanel } from './EmailEditPanel';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { Tooltip } from '@/components/ui/Tooltip';
import { toast } from '@/components/ui/Toast';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { CopyValueButton, EmailConnectChecklist, relativeTime } from '@/components/settings/EmailConnectChecklist';
import { currentError, inboxStatus, isWaiting } from '@/components/settings/email/inbox-status';
import { WorkspaceRelayRepair } from './WorkspaceRelayRepair';
import { useTurnOnLine } from '@/components/settings/email/ForwardingGuide';
import { useSettingsAccess } from '@/components/settings/settings-groups';
import { forwardingAddress, RELAY_REQUIRED } from '@/lib/communications/email/relay';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useAiHub } from '@/lib/use-ai-hub';
import { useDemo } from '@/lib/demo-context';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import { OWNERS_READ_PERSONAL_LINE, type InboxSettings, type MyInboxInput } from '@/lib/communications/inbox-types';
import { SortingNotice } from '@/components/inbox/SortingNotice';
import { HandlerNotice } from './HandlerNotice';
import { handlerIssue, handlerOption } from './handler-readiness';
import type { MyInboxList } from '@/lib/communications/inbox-types';
import { AutoApplyToggle } from '@/components/settings/email/InboxForm';
import type { TeamMember } from '@/lib/types';

/**
 * Your inbox, on your assistant's Abilities tab or in Settings > Email without one: connect your own email. Forward your mail to
 * the relay address, verify it, pick the agent that sorts it and, if you
 * like, who else may read it. Nobody else reads it, Owners included, unless
 * the workspace lets Owners read personal inboxes (then a line says so).
 * Turned off, never deleted once it holds mail; an empty one can be removed.
 */

const WAITING_POLL_MS = 20_000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** The Select value for "no agent". */
const NOBODY = 'none';

interface FormState {
  address: string;
  handler: string;
  access_member_ids: string[];
}

const byName = (a: TeamMember, b: TeamMember) => a.name.localeCompare(b.name);

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function inputOf(form: FormState, enabled: boolean): MyInboxInput {
  const handler = form.handler === NOBODY ? null : form.handler || null;
  return {
    address: form.address.trim().toLowerCase(),
    handler_member_id: handler,
    enabled,
    access_member_ids: form.access_member_ids.filter((id) => id !== handler),
  };
}

function inputOfInbox(inbox: InboxSettings, enabled = inbox.enabled): MyInboxInput {
  return {
    address: inbox.address,
    handler_member_id: inbox.handler_member_id,
    enabled,
    access_member_ids: inbox.access_member_ids.filter((id) => id !== inbox.handler_member_id),
  };
}

export function PersonalInboxSection({ initial, approvalsElsewhere = false }: {
  initial?: MyInboxList;
  /** Whether your assistant asks first shows beside its other approval switches, not here. */
  approvalsElsewhere?: boolean;
}) {
  const { isDemoMode } = useDemo();
  const { show } = useSettingsAccess();
  const turnOnLine = useTurnOnLine();
  const { team, emailsRefreshSignal } = useApp();
  const { access } = useAuth();
  const myId = access?.member_id ?? null;
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const connectButtonId = useId();

  const [loading, setLoading] = useState(!initial);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inboxes, setInboxes] = useState<InboxSettings[]>(initial?.inboxes ?? []);
  const [relay, setRelay] = useState(initial?.relay_domain ?? '');
  const [sorting, setSorting] = useState<Pick<MyInboxList, 'inbox_sorting' | 'sorting_agents'>>(initial ?? {});
  const [ownersRead, setOwnersRead] = useState(initial?.owners_read_personal ?? false);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<InboxSettings | null>(null);
  const [form, setForm] = useState<FormState>({ address: '', handler: '', access_member_ids: [] });
  const [addressError, setAddressError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);

  const switches = useInstantSave<boolean>('inbox-switches', 'Could not change your inbox');
  const [repairing, setRepairing] = useState<string | null>(null);
  const inboxesRef = useRef(inboxes);
  useEffect(() => { inboxesRef.current = inboxes; }, [inboxes]);
  const [offTarget, setOffTarget] = useState<InboxSettings | null>(null);
  const [removeTarget, setRemoveTarget] = useState<InboxSettings | null>(null);

  const { assistant } = useAiHub();
  const sorter = assistant?.capabilities?.enabled.includes('sort_inbox') ? assistant.assistant?.id : null;
  const agents = useMemo(() => team.filter((m) => m.role === 'agent' && (!m.delegate_of || m.id === sorter)).sort(byName), [team, sorter]);

  // ─── Fetch ──────────────────────────────────────────────────────────────────

  const generation = useRef(0);
  const load = useCallback(async (quiet = false) => {
    const request = ++generation.current;
    try {
      const data = await client.myInboxes();
      if (request !== generation.current) return;
      setSorting({ inbox_sorting: data.inbox_sorting, sorting_agents: data.sorting_agents });
      setInboxes(data.inboxes);
      setOwnersRead(data.owners_read_personal);
      setRelay(data.relay_domain);
      setLoadError(null);
    } catch (error) {
      if (!quiet) setLoadError(errorMessage(error, 'Could not load your inbox'));
    }
  }, [client]);

  useEffect(() => {
    if (initial) return;
    let cancelled = false;
    void load().then(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [initial, load]);

  // Live status: refresh quietly when email data changes, and while an inbox waits for its first email.
  const firstSignal = useRef(emailsRefreshSignal);
  useEffect(() => {
    if (firstSignal.current === emailsRefreshSignal) return;
    void load(true);
  }, [emailsRefreshSignal, load]);

  const anyWaiting = inboxes.some((inbox) => forwardingAddress(inbox.routing_address) && isWaiting(inbox));
  useEffect(() => {
    if (!anyWaiting || loadError) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, WAITING_POLL_MS);
    return () => clearInterval(timer);
  }, [anyWaiting, loadError, load]);

  // ─── Form ───────────────────────────────────────────────────────────────────

  const openForm = (inbox: InboxSettings | null) => {
    if (inbox && (switches.saving(inbox.id) || switches.saving(autoKey(inbox.id)))) return;
    setForm(inbox
      ? { address: inbox.address, handler: inbox.handler_member_id ?? NOBODY, access_member_ids: inbox.access_member_ids.filter((id) => id !== inbox.handler_member_id) }
      : { address: '', handler: NOBODY, access_member_ids: [] });
    setAddressError(undefined);
    setEditing(inbox);
    setFormOpen(true);
  };

  const closeForm = () => {
    const opener = editing ? `my-inbox-edit-${editing.id}` : connectButtonId;
    setFormOpen(false);
    setEditing(null);
    requestAnimationFrame(() => document.getElementById(opener)?.focus());
  };

  const save = async () => {
    const address = form.address.trim();
    if (!EMAIL_PATTERN.test(address)) {
      setAddressError('Enter your email address, such as you@yourdomain.com');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        const current = inboxes.find((inbox) => inbox.id === editing.id) ?? editing;
        const updated = await client.updateMine(editing.id, inputOf(form, current.enabled));
        setInboxes((list) => list.map((item) => (item.id === updated.id ? updated : item)));
        toast('success', 'Your inbox is saved');
      } else {
        const created = await client.createMine(inputOf(form, true));
        setInboxes((list) => [...list, created]);
        toast('success', 'Inbox added. Forward your mail to finish.');
      }
      announceInboxChange();
      closeForm();
    } catch (error) {
      toast('error', errorMessage(error, 'Could not save your inbox'));
    } finally {
      setSaving(false);
    }
  };

  // ─── Switch and remove ──────────────────────────────────────────────────────

  const toggle = (target: InboxSettings) => void switches.save(target.id, !target.enabled, async () => {
    const inbox = inboxesRef.current.find((item) => item.id === target.id) ?? target;
    const updated = await client.updateMine(inbox.id, inputOfInbox(inbox, !target.enabled));
    inboxesRef.current = inboxesRef.current.map((item) => (item.id === updated.id ? updated : item));
    setInboxes((list) => list.map((item) => (item.id === updated.id ? updated : item)));
    announceInboxChange();
  });

  /** Whether its agent's changes apply on their own. Its own key: it never holds up the inbox's switch. */
  const autoKey = (id: string) => `${id}:auto`;
  const saveAutoApply = (target: InboxSettings, on: boolean) => void switches.save(autoKey(target.id), on, async () => {
    const inbox = inboxesRef.current.find((item) => item.id === target.id) ?? target;
    const updated = await client.updateMine(inbox.id, { ...inputOfInbox(inbox), auto_apply: on });
    inboxesRef.current = inboxesRef.current.map((item) => (item.id === updated.id ? updated : item));
    setInboxes((list) => list.map((item) => (item.id === updated.id ? updated : item)));
  });

  /** Turning off drops mail, so it asks first; turning on does not. */
  const requestToggle = (inbox: InboxSettings) => {
    if (inbox.enabled) setOffTarget(inbox);
    else void toggle(inbox);
  };

  const remove = async (inbox: InboxSettings) => {
    try {
      await client.removeMine(inbox.id);
      setInboxes((list) => list.filter((item) => item.id !== inbox.id));
      announceInboxChange();
      toast('success', `${inbox.address} removed`);
    } catch (error) {
      toast('error', errorMessage(error, 'Could not remove it'));
    }
  };

  // ─── Render ─────────────────────────────────────────────────────────────────

  const heading = (
    <SettingsSectionHeader
      icon={Inbox}
      title="Your inbox"
      description="Forward your own email here to read it alongside your project work. You choose who else can read it."
      action={relay && !formOpen && !loading && !loadError ? (
        <Button id={connectButtonId} size="sm" className="flex-shrink-0 whitespace-nowrap" onClick={() => openForm(null)} icon={<Plus size={14} aria-hidden="true" />}>
          <span className="sm:hidden">{inboxes.length ? 'Add' : 'Connect'}</span>
          <span className="hidden sm:inline">{inboxes.length ? 'Add an address' : 'Connect your email'}</span>
        </Button>
      ) : null}
    />
  );

  if (loading) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5" aria-busy="true">
        {heading}
        <SkeletonRows label="Loading your inbox" action />
      </section>
    );
  }

  return (
    <section id="my-inbox" className="glass-card rounded-xl p-4 lg:p-5 scroll-mt-6">
      {heading}

      {!relay && !loadError && <p className="mb-4 text-sm text-zinc-300">{show.receiving ? RELAY_REQUIRED : turnOnLine}</p>}
      {ownersRead && <p className="-mt-2 mb-4 text-[11px] text-zinc-500">{OWNERS_READ_PERSONAL_LINE}</p>}

      {formOpen && (
        <MyInboxForm
          form={form}
          editing={editing}
          team={team}
          agents={agents}
          sorting={sorting}
          myId={myId}
          addressError={addressError}
          saving={saving}
          onChange={(next) => {
            setForm(next);
            setAddressError(undefined);
          }}
          onSave={save}
          onCancel={closeForm}
        />
      )}

      {loadError ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.08] bg-white/[0.03] px-4 py-3">
          <p className="flex items-start gap-2 text-sm text-red-300 min-w-0">
            <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span className="min-w-0">{loadError}</span>
          </p>
          <Button size="sm" variant="secondary" className="flex-shrink-0" onClick={() => void load()}>Retry</Button>
        </div>
      ) : inboxes.length > 0 ? (
        <>
          <ul className="border border-white/[0.08] rounded-lg divide-y divide-white/[0.06]">
            {inboxes.map((inbox) => (
              <MyInboxCard
                key={inbox.id}
                inbox={{ ...inbox, enabled: switches.value(inbox.id, inbox.enabled), auto_apply: switches.value(autoKey(inbox.id), inbox.auto_apply) }}
                team={team}
                sorting={sorting}
                approvalsElsewhere={approvalsElsewhere}
                toggling={switches.saving(inbox.id) || repairing === inbox.id}
                editing={formOpen && editing?.id === inbox.id}
                repair={!isDemoMode && relay && (
                  <WorkspaceRelayRepair inbox={inbox} relay={relay} disabled={switches.saving(inbox.id) || repairing === inbox.id || editing?.id === inbox.id}
                    onBusy={(busy) => setRepairing(busy ? inbox.id : null)}
                    onSaved={(updated) => {
                      generation.current++;
                      setInboxes((list) => list.map((row) => row.id === updated.id ? updated : row));
                    }} />
                )}
                onAutoApply={(on) => saveAutoApply(inbox, on)}
                onEdit={() => openForm(inbox)}
                onToggle={() => requestToggle({ ...inbox, enabled: switches.value(inbox.id, inbox.enabled) })}
                onRemove={() => setRemoveTarget(inbox)}
              />
            ))}
          </ul>
          <p className="text-xs text-zinc-400 mt-3">
            An inbox that holds mail is turned off, never deleted, so its mail stays until it is 90 days old.
          </p>
        </>
      ) : !formOpen ? (
        <div className="text-center py-6 text-zinc-400">
          <Inbox className="mx-auto mb-2" size={24} aria-hidden="true" />
          <p className="text-sm">Your email is not connected yet</p>
          <p className="text-xs mt-1">Connect it to see your mail sorted by project, with tasks your agent made from it.</p>
        </div>
      ) : null}

      <ConfirmDialog
        isOpen={!!offTarget}
        onClose={() => setOffTarget(null)}
        onConfirm={() => {
          if (offTarget) void toggle(offTarget);
        }}
        title="Turn off your inbox?"
        message={`Mail you forward from ${offTarget?.address ?? 'your address'} is dropped while it is off, not queued. Mail already here stays. You can turn it back on any time.`}
        confirmLabel="Turn off"
        variant="danger"
      />
      <ConfirmDialog
        isOpen={!!removeTarget}
        onClose={() => setRemoveTarget(null)}
        onConfirm={() => {
          if (removeTarget) void remove(removeTarget);
        }}
        title={`Remove ${removeTarget?.address ?? 'this address'}?`}
        message="It holds no mail yet, so nothing is lost. Stop forwarding to its relay address at your mail host too."
        confirmLabel="Remove"
        variant="danger"
      />
    </section>
  );
}

function MyInboxForm({
  form,
  editing,
  team,
  sorting,
  agents,
  myId,
  addressError,
  saving,
  onChange,
  onSave,
  onCancel,
}: {
  form: FormState;
  editing: InboxSettings | null;
  team: TeamMember[];
  sorting: Pick<MyInboxList, 'inbox_sorting' | 'sorting_agents'>;
  agents: TeamMember[];
  myId: string | null;
  addressError: string | undefined;
  saving: boolean;
  onChange: (next: FormState) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const handler = form.handler && form.handler !== NOBODY ? team.find((m) => m.id === form.handler) ?? null : null;
  const issue = form.handler && form.handler !== NOBODY ? handlerIssue(handler ?? undefined, sorting.sorting_agents) : null;
  const blocked = !!issue && form.handler !== editing?.handler_member_id;
  const own = sorting.inbox_sorting?.agent_id;
  const ownIssue = own && !handler && agents.some(agent => agent.id === own) ? handlerIssue(team.find(m => m.id === own), sorting.sorting_agents) : null;
  const notice = issue ?? ownIssue;
  const handlerOptions = useMemo<SelectOption[]>(() => {
    const options: SelectOption[] = [{ value: NOBODY, label: 'Nobody, I read it myself' }, ...agents.map(m => handlerOption(m, sorting.sorting_agents))];
    // A suspended agent this inbox already has stays shown.
    const current = team.find((m) => m.id === form.handler);
    if (current && !agents.includes(current) && current.role === 'agent') options.push({ value: current.id, label: current.name, disabled: true });
    return options;
  }, [agents, team, form.handler, sorting.sorting_agents]);
  const accessOptions = useMemo(
    () => [...team]
      .filter((m) => m.id !== myId && m.id !== handler?.id && m.status !== 'suspended')
      // Existing grants stay removable, including after the assistant loses access.
      .filter(m => !m.delegate_of || agents.includes(m) || editing?.access_member_ids.includes(m.id))
      .sort(byName)
      .map((m) => ({ value: m.id, label: m.role === 'agent' ? `${m.name} (agent)` : m.name })),
    [team, myId, handler, agents, editing],
  );

  return (
    <EmailEditPanel title={editing ? `Edit ${editing.address}` : 'Connect your email'} form={form} saving={saving} blocked={blocked}
      saveLabel={editing ? 'Save' : 'Connect'} onSave={onSave} onCancel={onCancel}>

      <div className="grid grid-cols-1 gap-4">
        <TextInput
          label="Your email address"
          type="email"
          value={form.address}
          onChange={(value) => onChange({ ...form, address: value })}
          placeholder="e.g. you@yourdomain.com"
          description="The address your mail arrives at"
          error={addressError}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <Select
          label="Who sorts it"
          visibleLabel="Who sorts it"
          value={form.handler}
          onChange={(value) => onChange({ ...form, handler: value })}
          options={handlerOptions}
          placeholder="Choose an agent"
          description={handler && !issue ? `${handler.name} can read and file mail in this inbox.` : 'You can receive mail without automatic sorting.'}
          searchable={handlerOptions.length > 8}
        />
      </div>

      {notice && <HandlerNotice issue={notice} personal={!!ownIssue || (!!own && form.handler === own)} agentId={handler?.id} />}
      <div className="max-w-xl space-y-1.5">
        <MultiSelect
          label="Who else can read it"
          options={accessOptions}
          value={form.access_member_ids.filter((id) => id !== handler?.id)}
          onChange={(value) => onChange({ ...form, access_member_ids: value })}
          placeholder={handler ? `Only you and ${handler.name}` : 'Only you'}
          searchable
        />
        <p className="text-xs text-zinc-400">Optional. Choose who else can read this inbox.</p>
      </div>

    </EmailEditPanel>
  );
}

function MyInboxCard({
  inbox,
  team,
  sorting,
  approvalsElsewhere,
  toggling,
  repair,
  editing,
  onAutoApply,
  onEdit,
  onToggle,
  onRemove,
}: {
  inbox: InboxSettings;
  team: TeamMember[];
  sorting: Pick<MyInboxList, 'inbox_sorting' | 'sorting_agents'>;
  approvalsElsewhere: boolean;
  toggling: boolean;
  repair: React.ReactNode;
  editing: boolean;
  onAutoApply: (on: boolean) => void;
  onEdit: () => void;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const handler = inbox.handler_member_id ? team.find((m) => m.id === inbox.handler_member_id) ?? null : null;
  const own = sorting.inbox_sorting;
  const state = own?.inboxes.find(item => item.inbox_id === inbox.id)?.state;
  const secondary = state === 'configured' && own?.agent_id !== inbox.handler_member_id ? own?.name : null;
  const issue = inbox.handler_member_id ? handlerIssue(handler ?? undefined, sorting.sorting_agents) : null;
  const others = inbox.access_member_ids
    .filter((id) => id !== inbox.handler_member_id && (!secondary || id !== own?.agent_id))
    .map((id) => team.find((m) => m.id === id)?.name ?? 'Unknown member')
    .sort((a, b) => a.localeCompare(b));
  const { isDemoMode } = useDemo();
  const status = inboxStatus(inbox, isDemoMode);
  const error = status.tone === 'problem' && currentError(inbox);

  return (
    <li className="px-4 py-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 truncate text-sm font-medium text-white" title={inbox.address}>{inbox.address}</h3>
          </div>
          {forwardingAddress(inbox.routing_address) ? (
            <div className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-zinc-400">
              <span className="flex-shrink-0">Forward to</span>
              <span title={inbox.routing_address} className="min-w-0 break-all font-mono">{inbox.routing_address}</span>
              <CopyValueButton value={inbox.routing_address} label={`Copy ${inbox.routing_address}`} />
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {inbox.message_count === 0 && (
            <Tooltip content="Remove">
              <button
                type="button"
                disabled={toggling}
                onClick={onRemove}
                aria-label={`Remove ${inbox.address}`}
                className="p-1.5 text-zinc-400 hover:text-red-300 hover:bg-red-500/15 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          <Tooltip content="Edit">
            <button
              type="button"
              id={`my-inbox-edit-${inbox.id}`}
              onClick={() => {
                if (!toggling) onEdit();
              }}
              aria-disabled={toggling || undefined}
              aria-label={`Edit ${inbox.address}`}
              className="p-1.5 text-zinc-400 hover:text-brand-300 hover:bg-brand-500/15 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip content={editing ? 'Save or cancel the edit first' : inbox.enabled ? 'Turn off' : 'Turn on'}>
            <Toggle
              size="sm"
              checked={inbox.enabled}
              onChange={() => {
                if (!editing) onToggle();
              }}
              aria-disabled={editing || undefined}
              aria-label={`Receive mail for ${inbox.address}`}
            />
          </Tooltip>
        </div>
      </div>

      {repair}
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
        <div className="min-w-0">
          <dt className="text-zinc-400">Mail handlers</dt>
          <dd className="text-zinc-200 break-words">{[inbox.handler_member_id && (handler?.name ?? 'Former agent'), secondary].filter(Boolean).join(', ') || 'Nobody, you read it yourself'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-zinc-400">Who else can read it</dt>
          <dd className="text-zinc-200 break-words">{others.length ? others.join(', ') : 'Nobody else'}</dd>
        </div>
      </dl>

      {/* Whoever sorts it: its primary handler, or your assistant beside or without one. */}
      {(inbox.handler_member_id || secondary) && !(approvalsElsewhere && (secondary || inbox.handler_member_id === own?.agent_id)) && (
        <div className="max-w-xl">
          <AutoApplyToggle checked={inbox.auto_apply} triageMode={inbox.triage_mode} disabled={editing} onChange={onAutoApply} />
        </div>
      )}

      {/* While waiting, the checklist below says so; the line would repeat it. */}
      {(!!error || !isWaiting(inbox)) && (!inbox.enabled || forwardingAddress(inbox.routing_address)) && (
        <p className="flex flex-wrap items-center gap-2 text-xs">
          <Pill tone={status.tone} dot>{status.label}</Pill>
          {status.detail && <span className="text-zinc-400">{status.detail}</span>}
        </p>
      )}

      {inbox.enabled && (issue
        ? <HandlerNotice issue={issue} personal={inbox.handler_member_id === own?.agent_id} agentId={handler?.id} />
        : (!handler || handler.id === own?.agent_id) && <SortingNotice state={state} personal own id={inbox.id} />)}

      {error && (
        <p className="flex items-start gap-1.5 text-xs text-red-300">
          <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
          <span className="min-w-0 break-words">
            <span className="sr-only">Last error: </span>
            {error}
            {inbox.last_error_at && <span className="text-zinc-400"> ({relativeTime(inbox.last_error_at)})</span>}
          </span>
        </p>
      )}

      {forwardingAddress(inbox.routing_address) && <EmailConnectChecklist
        personal
        routingAddress={inbox.routing_address}
        publicAddress={inbox.address}
        deliveryError={currentError(inbox)}
        lastReceivedAt={inbox.last_received_at}
        verification={{ code: inbox.verification_code, verifiedAt: inbox.verified_at }}
        offNote={inbox.enabled ? null : 'Off. Mail forwarded here is dropped, not queued. Turn it on to receive again.'}
      />}
    </li>
  );
}
